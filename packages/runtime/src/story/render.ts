import { execution } from './execution.js';
import { select } from './selection.js';
import {
  assertSync,
  assertJson,
  cloneState,
  invariant,
  normalizeView,
  type Flow,
  type FlowEach,
  type FlowLazy,
  type FlowNode,
  type FlowSuspend,
  type FragmentContext,
  type Json,
  type RenderEvaluation,
  type RenderInput,
  type View,
  type ViewInput,
} from '@gneh/core';

/** Remove control instructions without changing the structure of a revealed paragraph. */
function revealed(views: View[]): View[] {
  return views
    .filter((view) => view.kind !== 'suspend')
    .map((view) => (view.children?.length ? { ...view, children: revealed(view.children) } : view));
}

/** Lift boundaries through nested content only when a single segment is requested. */
function splitBoundaries(view: View): View[] {
  if (view.kind === 'suspend' || !view.children?.length) return [view];
  const flattened = view.children.flatMap(splitBoundaries);
  if (!flattened.some((child) => child.kind === 'suspend')) return [view];
  const output: View[] = [];
  let children: View[] = [];
  let part = 0;
  const flush = () => {
    if (!children.length) return;
    output.push({
      ...view,
      key: view.kind === 'region' ? view.key : view.key ? view.key + ':flow:' + part++ : undefined,
      children,
    });
    children = [];
  };
  for (const child of flattened) {
    if (child.kind === 'suspend') {
      flush();
      output.push(child);
    } else children.push(child);
  }
  flush();
  return output;
}

function current(views: View[]): View[] {
  let result: View[] = [];
  let segment: View[] = [];
  for (const view of views.flatMap(splitBoundaries)) {
    if (view.kind !== 'suspend') segment.push(view);
    else {
      if (segment.length) result = segment;
      segment = [];
    }
  }
  return segment.length ? segment : result;
}

/** Child Fragments propagate boundaries up to the root, which owns the final projection. */
export function evaluateRenderInput(
  context: FragmentContext,
  input: RenderInput,
  path: string,
  projection?: 'revealed' | 'current',
): RenderEvaluation {
  const output: View[] = [];
  const visit = (value: RenderInput | FlowNode, currentPath: string, hasNext: boolean, revisiting = false): void => {
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'gneh.flow') {
      const flow = value as Flow;
      const ids = new Set<string>();
      const segments = flow.nodes.map((node, index) => {
        const id = node && typeof node === 'object' && 'id' in node ? node.id : undefined;
        if (id === undefined) return index;
        invariant(
          typeof id === 'string' && id.trim() && !ids.has(id),
          'DUPLICATE_KEY',
          'Expected a unique nonempty flow ID: ' + id,
        );
        ids.add(id);
        return 'id:' + JSON.stringify(id);
      });
      for (let index = 0; index < flow.nodes.length && !context.suspended; index++) {
        visit(
          flow.nodes[index],
          currentPath + '/' + segments[index],
          hasNext || index + 1 < flow.nodes.length,
          revisiting,
        );
      }
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'gneh.flow.lazy') {
      const lazy = value as FlowLazy;
      visit(assertSync(lazy.render(context)), currentPath + '/lazy', hasNext, revisiting);
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'gneh.flow.suspend') {
      const suspension = value as FlowSuspend;
      const key = currentPath + '/suspend';
      const store = execution(context);
      const bindKey = 'flow:result:' + key;
      const bind = store.slot(bindKey, () => suspension.bind ?? null);
      const reading = suspension.purpose === 'reading' && suspension.resume.type === 'manual' && !bind;
      const active = context.suspend(
        key,
        suspension.resume,
        bind
          ? (resumeValue, actionContext) => {
              actionContext.setSlot(bind, resumeValue ?? null);
            }
          : undefined,
        reading ? (hasNext && !revisiting ? 'boundary' : 'end') : undefined,
      );
      if (!active) store.deleteSlot(bindKey);
      if (reading && !hasNext) return;
      output.push({ kind: 'suspend', key, attrs: { active } });
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'gneh.flow.select') {
      const key = currentPath + '/select';
      const selection = select(
        context,
        key,
        () => evaluateRenderInput(context, assertSync(value.render(context)), key + '/offers').view,
        value.bind ? (action, result) => action.setSlot(value.bind!, result) : undefined,
      );
      if (selection.status === 'empty' && value.empty)
        visit(assertSync(value.empty(context)), key + '/empty', hasNext, revisiting);
      else output.push(...selection.views);
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'gneh.flow.each') {
      const each = value as FlowEach;
      const loopPath = currentPath + '/each';
      // Recompute completed loops reactively without reopening reading steps for new keys.
      const completed = revisiting || execution(context).slot<boolean>(`flow:completed:${loopPath}`, () => false);
      const items = execution(context).slot(`flow:items:${loopPath}`, () => {
        const resolved = typeof each.items === 'function' ? each.items(context) : each.items;
        invariant(Array.isArray(resolved), 'E_ITERABLE', 'A flow loop requires an array.');
        assertJson(resolved);
        return cloneState(resolved as Json[]);
      });
      const seen = new Set<string>();
      for (let index = 0; index < items.length && !context.suspended; index++) {
        const item = items[index];
        const identity = each.key(item, index);
        invariant(
          typeof identity === 'string' || typeof identity === 'number',
          'E_KEY',
          'Flow loop keys must be strings or numbers.',
        );
        const stable = JSON.stringify(identity);
        invariant(!seen.has(stable), 'DUPLICATE_KEY', `Duplicate flow loop key: ${stable}`);
        seen.add(stable);
        visit(
          assertSync(each.render(item, index, context)),
          `${loopPath}/${stable}`,
          hasNext || index + 1 < items.length,
          completed,
        );
      }
      if (!context.suspended) {
        execution(context).deleteSlot(`flow:items:${loopPath}`);
        if (!completed) execution(context).setSlot(`flow:completed:${loopPath}`, true);
      }
      return;
    }
    output.push(...normalizeView(value as ViewInput));
  };
  visit(input, path, false);
  const view = projection === 'current' ? current(output) : projection === 'revealed' ? revealed(output) : output;
  return { view, suspended: context.suspended };
}
