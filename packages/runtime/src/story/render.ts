import {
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
    output.push({ ...view, key: view.key ? view.key + ':flow:' + part++ : undefined, children });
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
      for (let index = 0; index < flow.nodes.length && !context.suspended; index++)
        visit(flow.nodes[index], currentPath + '/' + index, hasNext || index + 1 < flow.nodes.length, revisiting);
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'gneh.flow.lazy') {
      const lazy = value as FlowLazy;
      visit(lazy.render(context), currentPath + '/' + (lazy.id ?? 'lazy'), hasNext, revisiting);
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'gneh.flow.suspend') {
      const suspension = value as FlowSuspend;
      const key = currentPath + '/' + (suspension.id ?? 'suspend');
      const reading = suspension.purpose === 'reading' && suspension.resume.type === 'manual' && !suspension.bind;
      const active = context.suspend(
        key,
        suspension.resume,
        suspension.bind
          ? (resumeValue, actionContext) => {
              actionContext.setContinuation(suspension.bind!, resumeValue ?? null);
            }
          : undefined,
        reading ? (hasNext && !revisiting ? 'boundary' : 'end') : undefined,
      );
      if (reading && !hasNext) return;
      output.push({ kind: 'suspend', key, attrs: { active } });
      return;
    }
    if (value && typeof value === 'object' && !Array.isArray(value) && value.kind === 'gneh.flow.each') {
      const each = value as FlowEach;
      const loopPath = `${currentPath}/${each.id ?? 'each'}`;
      // Recompute completed loops reactively without reopening reading steps for new keys.
      const completed = revisiting || context.continuation<boolean>(`flow:completed:${loopPath}`, () => false);
      const items = context.continuation(`flow:items:${loopPath}`, (initial) => {
        const resolved = typeof each.items === 'function' ? each.items(initial) : each.items;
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
          each.render(item, index, context),
          `${loopPath}/${stable}`,
          hasNext || index + 1 < items.length,
          completed,
        );
      }
      if (!context.suspended) {
        context.deleteContinuation(`flow:items:${loopPath}`);
        if (!completed) context.setContinuation(`flow:completed:${loopPath}`, true);
      }
      return;
    }
    output.push(...normalizeView(value as ViewInput));
  };
  visit(input, path, false);
  const view = projection === 'current' ? current(output) : projection === 'revealed' ? revealed(output) : output;
  return { view, suspended: context.suspended };
}
