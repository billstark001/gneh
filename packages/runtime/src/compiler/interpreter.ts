import { deferredWait } from '../story/wait.js';
import { execution, refreshInputs } from '../story/execution.js';
import { offer } from '../story/inputs.js';
import { initializeLocal } from '../story/context.js';
import { isLocalBinding } from './entry-bindings.js';
import { select } from '../story/selection.js';
/* oxlint-disable max-lines -- keep the exhaustive StoryNode interpreter in one type-checked switch. */
import {
  GnehError,
  cloneState,
  checkSuspensionIds,
  display,
  bindPattern,
  bindParameters,
  bindingNames,
  bindingOwner,
  invariant,
  isEntryEffect,
  lexicalScope,
  safeKey,
  v,
  type EvaluationMode,
  type Json,
  type Expression,
  type EffectNode,
  type FragmentContext,
  type FragmentProps,
  type PassageIR,
  type ResumeCondition,
  type Scope,
  type StoryNode,
  type View,
} from '@gneh/core';
import { createFlowCursor } from './flow-cursor.js';
import { hasEntryEffects } from './entry-effects.js';
import { decisionBoundaries, planFlow } from './segmentation.js';
import { CallableRuntime, childrenSlot, type ChildrenInvocation } from './callable-runtime.js';
import type { Passage } from '../api-types.js';
import { definePassage } from '../definitions/fragment.js';
import { isAuthoredCallable } from '../definitions/callable.js';

const maxIRDepth = 128;

function hasBoundary(views: View[]): boolean {
  return views.some((view) => view.kind === 'suspend' || (view.children && hasBoundary(view.children)));
}

function targetId(value: unknown): string {
  invariant(
    typeof value === 'string' && value.trim(),
    'LINK_TARGET',
    'A navigation target must be a nonempty passage ID.',
  );
  return value;
}

export function defineIRFragment(
  ir: PassageIR,
  options: {
    bindings?: Readonly<Record<string, unknown>>;
    rootScope?: Scope;
  } = {},
): Passage {
  const runtime = new CallableRuntime(ir);
  const plans = new WeakMap<FragmentContext['flow'], StoryNode[]>();
  const components = new WeakMap<FragmentContext['flow'], WeakMap<StoryNode[], StoryNode[]>>();
  function componentBody(body: StoryNode[], ctx: FragmentContext): StoryNode[] {
    // Group decisions within a standalone component without giving it a
    // passage's automatic paragraph cuts or closing its caller's group.
    let cache = components.get(ctx.flow);
    if (!cache) components.set(ctx.flow, (cache = new WeakMap()));
    let plan = cache.get(body);
    if (!plan) cache.set(body, (plan = planFlow(body, ctx.flow, ctx.defaultIntent, true)));
    return plan;
  }
  const cursors = new WeakMap<FragmentContext, ReturnType<typeof createFlowCursor>>();
  const validated = new WeakSet<StoryNode[]>();
  const containsSuspend = (body: StoryNode[]): boolean =>
    !!decisionBoundaries(body) ||
    body.some((node) => {
      // Dynamically bound views can suspend even when the call site has no children.
      if (['suspend', 'select', 'call', 'include', 'children'].includes(node.type)) return true;
      if (node.type === 'if') return containsSuspend(node.yes) || containsSuspend(node.no);
      return 'children' in node && containsSuspend(node.children);
    });
  const evaluateValue = (expression: Expression, ctx: FragmentContext, scope: Scope) =>
    runtime.evaluate(expression, ctx, scope);
  const declarations = new WeakMap<Scope, Map<string, string>>();
  const inheritedNames = new WeakMap<Scope, ReadonlySet<string>>();
  const blockScope = (_body: StoryNode[], parent: Scope, ctx?: FragmentContext, key?: string) =>
    ctx && key ? execution(ctx).scope(`scope:${key}`, () => lexicalScope(parent)) : lexicalScope(parent);
  const withConstants = (ctx: FragmentContext, scope: Scope): Scope => {
    const result = lexicalScope(scope);
    for (const [name, expression] of Object.entries(ir.constants))
      result[name] = evaluateValue(expression, ctx, result);
    return result;
  };
  const resumeCondition = (
    node: Extract<StoryNode, { type: 'suspend' }>,
    ctx: FragmentContext,
    scope: Scope,
  ): ResumeCondition => {
    switch (node.resume.type) {
      case 'manual':
        return { type: 'manual' };
      case 'timer':
        return {
          type: 'timer',
          durationMs: Number(evaluateValue(node.resume.durationMs, ctx, scope)),
          ...(node.resume.clock ? { clock: node.resume.clock } : {}),
        };
      case 'signal':
        return {
          type: 'signal',
          name: node.resume.name,
          ...(node.resume.filter
            ? { filter: evaluateValue(node.resume.filter, ctx, scope) as import('@gneh/core').Json }
            : {}),
        };
      case 'task':
        return {
          type: 'task',
          operation: node.resume.operation,
          args: node.resume.args.map((argument) => evaluateValue(argument, ctx, scope) as import('@gneh/core').Json),
        };
    }
  };
  const restoreBindings = (effects: EffectNode[], ctx: FragmentContext, scope: Scope): void => {
    for (const effect of effects) {
      if (
        effect.type === 'assign-callable' &&
        effect.target.type === 'Identifier' &&
        effect.target.name.startsWith('_')
      ) {
        const name = effect.target.name;
        const owner = bindingOwner(scope, name) ?? scope;
        if (!Object.hasOwn(owner, name) || runtime.resolve(owner[name], ctx))
          owner[name] = runtime.callableValue(effect.callable, scope);
      } else if (effect.type === 'bind' && effect.mutable === false) {
        for (const name of bindingNames(effect.binding))
          if (Object.hasOwn(scope, name)) Object.defineProperty(scope, name, { writable: false });
      }
    }
  };
  let nodeDepth = 0;
  let atomicDepth = 0;
  // A dynamic view or an included fragment can hide stops from the parser.
  function atomic(
    body: StoryNode[],
    ctx: FragmentContext,
    scope: Scope,
    path: string,
    evaluation?: EvaluationMode,
  ): View[] {
    const suspended = ctx.suspended;
    atomicDepth++;
    try {
      const views = walk(body, ctx, scope, path, false, evaluation);
      invariant(
        suspended === ctx.suspended && !hasBoundary(views),
        'FLOW_POSITION',
        'Flow markers are not valid inside labels or one-shot effects.',
      );
      return views;
    } finally {
      atomicDepth--;
    }
  }
  function walk(
    body: StoryNode[],
    ctx: FragmentContext,
    parent: Scope,
    path: string,
    existing = false,
    evaluation?: EvaluationMode,
  ): View[] {
    invariant(nodeDepth < maxIRDepth, 'IR_DEPTH', 'Maximum runtime IR nesting exceeded.');
    if (!validated.has(body)) {
      checkSuspensionIds(body);
      validated.add(body);
    }
    nodeDepth++;
    try {
      return renderNodes(body, ctx, parent, path, existing, evaluation);
    } finally {
      nodeDepth--;
    }
  }
  function renderNodes(
    body: StoryNode[],
    ctx: FragmentContext,
    parent: Scope,
    path: string,
    existing: boolean,
    evaluation?: EvaluationMode,
  ): View[] {
    const nodes = (
      children: StoryNode[],
      context: FragmentContext,
      environment: Scope,
      address: string,
      existing = false,
    ) => walk(children, context, environment, address, existing, evaluation);
    const atomicNodes = (children: StoryNode[], context: FragmentContext, environment: Scope, address: string) =>
      atomic(children, context, environment, address, evaluation);
    const valueAt = (e: Expression, context: FragmentContext, environment: Scope, key: string, once = false) =>
      once || (evaluation ?? ir.evaluation) === 'materialized'
        ? execution(context).memo(`value:${key}`, () => runtime.materialize(e, context, environment, key))
        : evaluateValue(e, context, environment);
    let cursor = cursors.get(ctx);
    if (!cursor) cursors.set(ctx, (cursor = createFlowCursor()));
    const scope = existing ? parent : blockScope(body, parent, ctx, path);
    const firstVisit = !inheritedNames.has(scope);
    if (firstVisit) inheritedNames.set(scope, new Set(Object.keys(scope)));
    const output: View[] = [];
    const boundaries = decisionBoundaries(body);
    for (let index = 0; index <= body.length; index++) {
      const boundary = boundaries?.get(index);
      if (boundary?.close && cursor.shouldGate() && ctx.suspend(`${path}/decision:${index}`, { type: 'decision' }))
        break;
      if (boundary?.open) cursor.startDecisions();
      if (index === body.length) break;
      const node = body[index];
      if (evaluation === 'reactive' && isEntryEffect(node))
        throw new GnehError('REACTIVE_EFFECT', 'An explicit reactive block cannot run entry effects.', node.span);
      if (atomicDepth && (node.type === 'join' || node.type === 'suspend' || node.type === 'select'))
        throw new GnehError(
          'FLOW_POSITION',
          'Flow markers are not valid inside labels or one-shot effects.',
          node.span,
        );
      ctx.step();
      const key = `${path}/${index}`;
      const viewKey = `${ctx.instanceId}${key.slice(ctx.mountKey.length)}`;
      // Once a control block has completed, release its values for reactive
      // updates. Remember the traversal so new keys cannot rewind the reader.
      const resumable =
        node.type === 'if'
          ? containsSuspend(node.yes) || containsSuspend(node.no)
          : node.type === 'each' && containsSuspend(node.children);
      const completed = resumable && execution(ctx).slot<boolean>('flow:completed:' + key, () => false);
      const rendered = cursor.visit(node, completed, (): View[] => {
        switch (node.type) {
          case 'text':
            return [{ kind: 'text', text: node.value, key: viewKey }];
          case 'block':
            return walk(node.children, ctx, scope, key, false, node.evaluation);
          case 'select': {
            const name = node.name && safeKey(node.name);
            const selection = select(
              ctx,
              key,
              () => atomicNodes(node.children, ctx, scope, key + '/offers'),
              name
                ? (_action, value) => {
                    invariant(!Object.hasOwn(scope, name), 'DUPLICATE_BINDING', 'Duplicate result binding: ' + name);
                    Object.defineProperty(scope, name, { value, enumerable: true, configurable: true, writable: true });
                  }
                : undefined,
            );
            return selection.status === 'empty' ? nodes(node.empty, ctx, scope, key + '/empty') : selection.views;
          }
          case 'option': {
            const enabled = !node.enabled || Boolean(valueAt(node.enabled, ctx, scope, key + '/enabled'));
            const value = enabled ? (valueAt(node.value, ctx, scope, key + '/value') as Json) : null;
            return [{ ...v.option(atomicNodes(node.children, ctx, scope, key), value, enabled), key: viewKey }];
          }
          case 'content':
            return [
              {
                kind: node.kind,
                key: viewKey,
                attrs: node.attrs,
                children:
                  node.kind === 'link'
                    ? atomicNodes(node.children, ctx, scope, key)
                    : nodes(node.children, ctx, scope, key),
              },
            ];
          case 'effect': {
            let executed = false;
            const run = (initial: FragmentContext) => {
              executed = true;
              runtime.execute(node.effects, initial, scope);
            };
            if (ctx.restoring && node.effects.every(isLocalBinding)) initializeLocal(ctx, key, run);
            else ctx.effect(key, run);
            // A saved scope can first become visible long after load() returns.
            if (firstVisit && !executed && execution(ctx).effects.has(key)) restoreBindings(node.effects, ctx, scope);
            return [];
          }
          case 'join':
            cursor.join();
            return [];
          case 'suspend': {
            if (!cursor.shouldSuspend(node)) return [];
            const suspensionKey = `${path}/suspend:${node.id === undefined ? index : JSON.stringify(node.id)}`;
            const active = ctx.suspend(
              suspensionKey,
              deferredWait(node.resume, () => resumeCondition(node, ctx, scope)),
              node.bind
                ? (value, actionContext) => bindPattern(node.bind!, value ?? null, actionContext, scope)
                : undefined,
              node.purpose === 'reading' ? (cursor.revisiting ? 'end' : 'boundary') : undefined,
            );
            return [{ kind: 'suspend', key: suspensionKey, attrs: { active } }];
          }
          case 'value':
            return [{ kind: 'text', key: viewKey, text: display(valueAt(node.expression, ctx, scope, key)) }];
          case 'if': {
            const continuationKey = `flow:branch:${key}`;
            const freeze = hasEntryEffects(node, scope, ctx);
            const test = () => Boolean(valueAt(node.test, ctx, scope, key + '/test', freeze));
            const selected = resumable ? execution(ctx).slot(continuationKey, test) : test();
            const branch = nodes(selected ? node.yes : node.no, ctx, scope, key + (selected ? '/yes' : '/no'));
            if (resumable && !ctx.suspended) execution(ctx).deleteSlot(continuationKey);
            return branch;
          }
          case 'each': {
            const freeze = hasEntryEffects(node, scope, ctx);
            const items = resumable
              ? execution(ctx).slot(`flow:items:${key}`, () => {
                  const initialItems = valueAt(node.items, ctx, scope, key + '/items', freeze);
                  invariant(Array.isArray(initialItems), 'E_ITERABLE', 'A structural loop requires an array.');
                  return initialItems as import('@gneh/core').Json[];
                })
              : valueAt(node.items, ctx, scope, key + '/items', freeze);
            invariant(Array.isArray(items), 'E_ITERABLE', 'A structural loop requires an array.');
            const seen = new Set<string>();
            const children: View[] = [];
            for (let i = 0; i < items.length; i++) {
              const item = items[i];
              const keyScope = lexicalScope(scope, { [node.name]: item, _index: i, index: i });
              const identity = node.key
                ? valueAt(node.key, ctx, keyScope, key + `/key:${i}`, freeze)
                : item && typeof item === 'object' && Object.hasOwn(item, 'id')
                  ? item.id
                  : i;
              invariant(
                ['string', 'number'].includes(typeof identity),
                'E_KEY',
                'Loop keys must be strings or numbers.',
              );
              const stable = JSON.stringify(identity);
              invariant(!seen.has(stable), 'DUPLICATE_KEY', `Duplicate loop key: ${stable}`);
              seen.add(stable);
              const childScope = execution(ctx).scope(`scope:${key}/${stable}`, () => lexicalScope(scope));
              // Loop locals shadow even a read-only parent or an exported live binding.
              refreshInputs(childScope, keyScope);
              children.push(...nodes(node.children, ctx, childScope, key + '/' + stable, true));
              if (ctx.suspended) break;
            }
            if (resumable && !ctx.suspended) execution(ctx).deleteSlot(`flow:items:${key}`);
            return children;
          }
          case 'include': {
            const props = node.props ? valueAt(node.props, ctx, scope, key + '/props') : {};
            invariant(
              props && typeof props === 'object' && !Array.isArray(props),
              'E_PROPS',
              'Fragment props must be an object.',
            );
            return ctx.include(node.target, props as FragmentProps, key);
          }
          case 'navigation': {
            const intent = node.intent === 'default' ? ctx.defaultIntent : node.intent;
            const children = atomicNodes(node.children, ctx, scope, key);
            const target = node.target;
            const offered =
              target.kind === 'static'
                ? targetId(target.id)
                : target.at === 'offer'
                  ? targetId(valueAt(target.expression, ctx, scope, key + '/target'))
                  : undefined;
            const props = node.props ? cloneState(valueAt(node.props, ctx, scope, key + '/props')) : {};
            invariant(
              props && typeof props === 'object' && !Array.isArray(props),
              'E_PROPS',
              'Navigation props must be an object.',
            );
            const action = node.action;
            if (!action) {
              invariant(offered, 'LINK_TARGET', 'An after-action target requires an action.');
              return [{ ...ctx.link(children, offered, props as FragmentProps, intent), key: viewKey }];
            }
            invariant(intent === 'decision', 'REFERENCE_ACTION', 'A reference cannot execute an action.');
            return [
              {
                kind: 'choice',
                key: viewKey,
                attrs: offered ? { target: offered } : {},
                children,
                activate: offer(props, () => {
                  ctx.dispatch((actionCtx) => {
                    runtime.invokeEffect(action, actionCtx, scope);
                    const destination =
                      target.kind === 'expression' && target.at === 'after-action'
                        ? targetId(evaluateValue(target.expression, actionCtx, scope))
                        : offered!;
                    actionCtx.navigate(destination, props as FragmentProps);
                  }, 'decision');
                }),
              },
            ];
          }
          case 'button': {
            const invocation = { call: node.action, environment: scope };
            return [
              {
                kind: 'button',
                key: viewKey,
                children: atomicNodes(node.children, ctx, scope, key),
                activate: () =>
                  ctx.dispatch((actionCtx) => {
                    runtime.invokeEffect(invocation.call, actionCtx, invocation.environment);
                  }),
              },
            ];
          }
          case 'interaction': {
            const countKey = `interaction:${key}`;
            const count = execution(ctx).slot(countKey, () => 0);
            const revealed = Array.from({ length: count }, (_, revealIndex) =>
              nodes(node.children, ctx, scope, `${key}/reveal:${revealIndex}`),
            ).flat();
            if (node.behavior === 'reveal' && count) return revealed;
            return [
              {
                kind: 'button',
                key: viewKey + '/trigger',
                children: atomicNodes(node.label, ctx, scope, key + '/label'),
                activate: () =>
                  ctx.dispatch((actionCtx) => {
                    const current = execution(actionCtx).slot(countKey, () => 0);
                    if (node.behavior === 'reveal' && current) return;
                    execution(actionCtx).setSlot(countKey, current + 1);
                    nodes(node.children, actionCtx, scope, `${key}/reveal:${current}`);
                  }),
              },
              ...revealed,
            ];
          }
          case 'region':
            return [ctx.regionView(node.name, () => nodes(node.children, ctx, scope, key))];
          case 'region-change':
            execution(ctx).editRegion(ctx, node.name, key, node.mode, (current) =>
              atomicNodes(node.children, current, scope, key + '/content'),
            );
            return [];
          case 'portal': {
            const content = atomicNodes(node.children, ctx, scope, key + '/content');
            ctx.resource(key, () => {
              const cleanup = ctx.host('portal', [node.name, node.mode, content]);
              if (typeof cleanup === 'function') return cleanup as () => void;
            });
            return [];
          }
          case 'control': {
            const invocation = { call: node.action, environment: scope };
            const options = node.options.map((option, optionIndex) =>
              valueAt(option, ctx, scope, `${key}/option:${optionIndex}`),
            );
            const value = evaluateValue(node.value, ctx, scope);
            return [
              {
                kind: `control:${node.control}`,
                key: viewKey,
                attrs: { options, value },
                children: atomicNodes(node.label, ctx, scope, key + '/label'),
                change: (value) =>
                  ctx.dispatch((actionCtx) =>
                    runtime.invokeEffect(invocation.call, actionCtx, invocation.environment, [value]),
                  ),
              },
            ];
          }
          case 'call': {
            const rawTarget = runtime.callee(node.call, ctx, scope);
            const target = runtime.resolve(rawTarget, ctx);
            if (!target) {
              invariant(
                rawTarget && typeof rawTarget === 'object' && 'kind' in rawTarget && rawTarget.kind === 'gneh.fragment',
                'E_CALLABLE',
                'A view call requires a callable or fragment.',
              );
              const props = node.call.args[0] ? valueAt(node.call.args[0], ctx, scope, `${key}/props`) : {};
              invariant(
                props && typeof props === 'object' && !Array.isArray(props),
                'E_PROPS',
                'Fragment props must be an object.',
              );
              return ctx.include(rawTarget as import('@gneh/core').AnyFragment, props as FragmentProps, key);
            }
            const readArguments = () =>
              node.call.args.map((argument, index) => valueAt(argument, ctx, scope, `${key}/argument:${index}`));
            if (target.phase === 'value') {
              const args = readArguments();
              const evaluate = () => runtime.invokeValue(target, args, ctx);
              const value =
                (evaluation ?? ir.evaluation) === 'materialized'
                  ? execution(ctx).memo(`value:${key}/result`, evaluate)
                  : evaluate();
              return [{ kind: 'text', key: viewKey, text: display(value) }];
            }
            const children = boundary?.open ? componentBody(node.children, ctx) : node.children;
            if (isAuthoredCallable(target))
              return runtime.invokeView(target, readArguments(), ctx, key, (slotKey) =>
                nodes(children, ctx, scope, `${key}/children/${slotKey}`),
              );
            invariant(
              target.declaration.phase === 'view',
              'E_CALLABLE_PHASE',
              `Cannot call a ${target.phase} callable as a view.`,
            );
            const child = execution(ctx).scope(`scope:${key}/callable`, () => lexicalScope(target.environment));
            const { params } = target.declaration;
            const materialized = (evaluation ?? ir.evaluation) === 'materialized';
            const bind = (args: unknown[]) => {
              const inputs = lexicalScope(target.environment);
              bindParameters(params, args, runtime.context(ctx, materialized ? 'materialize' : ctx.phase, key), inputs);
              return inputs;
            };
            // Simple bindings already have one memoized slot per argument. For a pattern, save
            // only the bound values so restoring it never evaluates a default or computed key again.
            const parameters =
              materialized && params.some((param) => param.type !== 'Identifier')
                ? execution(ctx).memoInputs(`view-inputs:${key}`, params.flatMap(bindingNames), () =>
                    bind(node.call.args.map((argument) => runtime.materialize(argument, ctx, scope, key))),
                  )
                : bind(readArguments());
            Object.defineProperty(parameters, childrenSlot, {
              configurable: true,
              value: { body: children, environment: scope } satisfies ChildrenInvocation,
            });
            // Refresh reactive arguments but retain the view's own lexical slots across pauses.
            refreshInputs(child, parameters);
            const body = boundary?.open ? componentBody(target.declaration.body, ctx) : target.declaration.body;
            return nodes(body, ctx, child, `${key}/callable`, true);
          }
          case 'callable':
            if (node.callable.name) {
              let declared = declarations.get(scope);
              if (!declared) declarations.set(scope, (declared = new Map()));
              const previous = declared.get(node.callable.name);
              invariant(
                !previous || previous === node.callable.id,
                'DUPLICATE_CALLABLE',
                `Duplicate callable: ${node.callable.name}`,
              );
              if (!previous || !Object.hasOwn(scope, node.callable.name)) {
                invariant(
                  !Object.hasOwn(scope, node.callable.name),
                  'DUPLICATE_CALLABLE',
                  `Duplicate callable: ${node.callable.name}`,
                );
                Object.defineProperty(scope, safeKey(node.callable.name), {
                  value: runtime.callableValue(node.callable, scope),
                  enumerable: true,
                  configurable: true,
                  writable: true,
                });
                declared.set(node.callable.name, node.callable.id);
              }
              const value = scope[node.callable.name];
              if (node.callable.escape === 'publish') ctx.publish(node.callable.name, value);
            }
            return [];
          case 'publish': {
            const names =
              node.names === '*'
                ? Object.keys(scope).filter(
                    (name) => !inheritedNames.get(scope)?.has(name) && runtime.resolve(scope[name], ctx),
                  )
                : node.names;
            for (const name of names) {
              if (!Object.hasOwn(scope, name) && node.names === '*') continue;
              const value = bindingOwner(scope, name)?.[name];
              invariant(runtime.resolve(value, ctx), 'E_PUBLISH', `Only authored callables can be published: ${name}`);
              ctx.publish(name, value);
            }
            return [];
          }
          case 'children': {
            const renderChildren = Reflect.get(scope, childrenSlot) as ChildrenInvocation | undefined;
            invariant(
              renderChildren && typeof renderChildren === 'object',
              'E_CHILDREN',
              '@children is only available inside a view.',
            );
            const invocation = renderChildren as ChildrenInvocation;
            return nodes(invocation.body, ctx, invocation.environment, `${key}/children`);
          }
          case 'extension':
            return [
              {
                kind: `extension:${node.name}`,
                key: viewKey,
                attrs: {
                  ...node.attrs,
                  ...Object.fromEntries(
                    Object.entries(node.bindings).map(([k, e]) => [k, valueAt(e, ctx, scope, `${key}/binding:${k}`)]),
                  ),
                },
                children: nodes(node.children, ctx, scope, key),
              },
            ];
          case 'invoke': {
            if (node.phase === 'effect') {
              ctx.effect(key, (initial) => {
                const args = node.args.map((argument, argumentIndex) =>
                  valueAt(argument, initial, scope, `${key}/argument:${argumentIndex}`),
                );
                initial.invokeExtension(node.id, 'effect', args, () =>
                  atomicNodes(node.children, initial, scope, key + '/children'),
                );
              });
              return [];
            }
            const args = node.args.map((argument, argumentIndex) =>
              valueAt(argument, ctx, scope, `${key}/argument:${argumentIndex}`),
            );
            const children = () => nodes(node.children, ctx, scope, key + '/children');
            return ctx.invokeExtension(node.id, 'view', args, children);
          }
        }
      });
      if (resumable && !ctx.suspended && !completed) execution(ctx).setSlot('flow:completed:' + key, true);
      cursor.observe(rendered);
      output.push(...rendered);
      if (ctx.suspended) break;
    }
    return output;
  }
  return definePassage({
    id: ir.id,
    name: ir.name,
    metadata: ir.metadata,
    capabilities: ir.capabilities,
    ir,
    bindings: options.bindings,
    render: (ctx: FragmentContext, props: FragmentProps) => {
      const root = options.rootScope
        ? options.rootScope
        : execution(ctx).scope('scope:root', () =>
            blockScope(
              ir.body,
              withConstants(
                ctx,
                lexicalScope(options.bindings, {
                  ...props,
                  props,
                }),
              ),
            ),
          );
      let body = plans.get(ctx.flow);
      if (!body) {
        body = planFlow(ir.body, ctx.flow, ctx.defaultIntent);
        plans.set(ctx.flow, body);
      }
      return walk(body, ctx, root, ctx.mountKey, true);
    },
  });
}
