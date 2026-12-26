/* oxlint-disable max-lines -- keep the exhaustive StoryNode interpreter in one type-checked switch. */
import {
  GnehError,
  display,
  bindPattern,
  bindParameters,
  bindingNames,
  bindingOwner,
  executeEffects,
  evaluateExpression,
  invariant,
  lexicalScope,
  type Expression,
  type EffectNode,
  type Fragment,
  type FragmentContext,
  type FragmentProps,
  type PassageIR,
  type ResumeCondition,
  type Scope,
  type StoryNode,
  type View,
} from '@gneh/core';
import { createFlowCursor, planFlow } from './segmentation.js';
import { CallableRuntime, type ChildrenInvocation } from './callable-runtime.js';
import { definePassage } from '../definitions/fragment.js';
import { isAuthoredCallable } from '../definitions/callable.js';

const maxIRDepth = 128;

function hasBoundary(views: View[]): boolean {
  return views.some((view) => view.kind === 'suspend' || (view.children && hasBoundary(view.children)));
}

export function defineIRFragment(
  ir: PassageIR,
  options: {
    bindings?: Readonly<Record<string, unknown>>;
    rootScope?: Scope;
  } = {},
): Fragment {
  const runtime = new CallableRuntime(ir);
  const plans = new WeakMap<FragmentContext['flow'], StoryNode[]>();
  const cursors = new WeakMap<FragmentContext, ReturnType<typeof createFlowCursor>>();
  const containsSuspend = (body: StoryNode[]): boolean =>
    body.some((node) => {
      // Dynamically bound views can suspend even when the call site has no children.
      if (['suspend', 'decision-gate', 'call', 'include', 'children'].includes(node.type)) return true;
      if (node.type === 'if') return containsSuspend(node.yes) || containsSuspend(node.no);
      return 'children' in node && containsSuspend(node.children);
    });
  const evaluateValue = (expression: Expression, ctx: FragmentContext, scope: Scope) =>
    runtime.evaluate(expression, ctx, scope);
  const declarations = new WeakMap<Scope, Map<string, string>>();
  const inheritedNames = new WeakMap<Scope, ReadonlySet<string>>();
  const blockScope = (_body: StoryNode[], parent: Scope, ctx?: FragmentContext, key?: string) =>
    ctx && key ? ctx.local(`scope:${key}`, () => lexicalScope(parent)) : lexicalScope(parent);
  const withConstants = (ctx: FragmentContext, scope: Scope): Scope => {
    const result = lexicalScope(scope);
    for (const [name, expression] of Object.entries(ir.constants))
      result[name] = evaluateValue(expression, ctx, result);
    return result;
  };
  const valueAt = (e: Expression, ctx: FragmentContext, scope: Scope, key: string) =>
    ir.evaluation === 'materialized'
      ? ctx.local(`value:${key}`, (initial) => evaluateValue(e, initial, scope))
      : evaluateValue(e, ctx, scope);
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
  const publishes = (effects: EffectNode[]): boolean =>
    effects.some(
      (effect) =>
        effect.type === 'publish-callable' ||
        (effect.type === 'if' && (publishes(effect.yes) || publishes(effect.no))) ||
        (effect.type === 'each' && publishes(effect.body)),
    );
  const restoreBindings = (effects: EffectNode[], ctx: FragmentContext, scope: Scope): void => {
    for (const effect of effects) {
      if (effect.type === 'publish-callable') ctx.publish(effect.name, runtime.callableValue(effect.callable, scope));
      else if (
        effect.type === 'assign-callable' &&
        effect.target.type === 'Identifier' &&
        effect.target.name.startsWith('_')
      ) {
        const name = effect.target.name;
        const owner = bindingOwner(scope, name) ?? scope;
        if (!Object.hasOwn(owner, name) || runtime.resolve(owner[name]))
          owner[name] = runtime.callableValue(effect.callable, scope);
      } else if (effect.type === 'bind' && effect.mutable === false) {
        for (const name of bindingNames(effect.binding))
          if (Object.hasOwn(scope, name)) Object.defineProperty(scope, name, { writable: false });
      } else if (effect.type === 'if' && (publishes(effect.yes) || publishes(effect.no)))
        restoreBindings(
          evaluateExpression(effect.test, runtime.context(ctx), scope) ? effect.yes : effect.no,
          ctx,
          lexicalScope(scope),
        );
      else if (effect.type === 'each' && publishes(effect.body)) {
        const items = evaluateExpression(effect.items, runtime.context(ctx), scope);
        invariant(Array.isArray(items), 'E_ITERABLE', 'Loop requires an array.');
        for (const item of items) {
          const child = lexicalScope(scope);
          bindPattern(effect.binding, item, ctx, child);
          restoreBindings(effect.body, ctx, child);
        }
      }
    }
  };
  let nodeDepth = 0;
  let atomicDepth = 0;
  // A dynamic view or an included fragment can hide stops from the parser.
  function atomicNodes(body: StoryNode[], ctx: FragmentContext, scope: Scope, path: string): View[] {
    const suspended = ctx.suspended;
    atomicDepth++;
    try {
      const views = nodes(body, ctx, scope, path);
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
  function nodes(body: StoryNode[], ctx: FragmentContext, parent: Scope, path: string, existing = false): View[] {
    invariant(nodeDepth < maxIRDepth, 'IR_DEPTH', 'Maximum runtime IR nesting exceeded.');
    nodeDepth++;
    try {
      return renderNodes(body, ctx, parent, path, existing);
    } finally {
      nodeDepth--;
    }
  }
  function renderNodes(body: StoryNode[], ctx: FragmentContext, parent: Scope, path: string, existing = false): View[] {
    let cursor = cursors.get(ctx);
    if (!cursor) cursors.set(ctx, (cursor = createFlowCursor()));
    const scope = existing ? parent : blockScope(body, parent, ctx, path);
    const firstVisit = !inheritedNames.has(scope);
    if (firstVisit) inheritedNames.set(scope, new Set(Object.keys(scope)));
    const output: View[] = [];
    for (let index = 0; index < body.length; index++) {
      const node = body[index];
      if (atomicDepth && (node.type === 'join' || node.type === 'suspend' || node.type === 'decision-gate'))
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
      const completed = resumable && ctx.continuation<boolean>('flow:completed:' + key, () => false);
      const rendered = cursor.visit(node, completed, (): View[] => {
        switch (node.type) {
          case 'text':
            return [{ kind: 'text', text: node.value, key: viewKey }];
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
            ctx.effect(key, (initial) => {
              executed = true;
              executeEffects(node.effects, initial, scope, runtime);
            });
            // A saved scope can first become visible long after load() returns.
            if (firstVisit && !executed) restoreBindings(node.effects, ctx, scope);
            return [];
          }
          case 'join':
            cursor.join();
            return [];
          case 'decision-gate':
            if (node.start) cursor.startDecisions();
            else if (cursor.shouldGate()) ctx.suspend(key, { type: 'decision' });
            return [];
          case 'suspend': {
            if (!cursor.shouldSuspend(node)) return [];
            const suspensionKey = `${path}/suspend:${node.id ?? index}`;
            const active = ctx.suspend(
              suspensionKey,
              resumeCondition(node, ctx, scope),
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
            const selected = resumable
              ? ctx.continuation(continuationKey, (initial) =>
                  Boolean(valueAt(node.test, initial, scope, key + '/test')),
                )
              : Boolean(valueAt(node.test, ctx, scope, key + '/test'));
            const branch = nodes(selected ? node.yes : node.no, ctx, scope, key + (selected ? '/yes' : '/no'));
            if (resumable && !ctx.suspended) ctx.deleteContinuation(continuationKey);
            return branch;
          }
          case 'each': {
            const items = resumable
              ? ctx.continuation(`flow:items:${key}`, (initial) => {
                  const initialItems = valueAt(node.items, initial, scope, key + '/items');
                  invariant(Array.isArray(initialItems), 'E_ITERABLE', 'A structural loop requires an array.');
                  return initialItems as import('@gneh/core').Json[];
                })
              : valueAt(node.items, ctx, scope, key + '/items');
            invariant(Array.isArray(items), 'E_ITERABLE', 'A structural loop requires an array.');
            const seen = new Set<string>();
            const children: View[] = [];
            for (let i = 0; i < items.length; i++) {
              const item = items[i];
              const keyScope = lexicalScope(scope, { [node.name]: item, _index: i, index: i });
              const identity = node.key
                ? valueAt(node.key, ctx, keyScope, key + `/key:${i}`)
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
              const childScope = ctx.local(`scope:${key}/${stable}`, () => lexicalScope(scope));
              childScope[node.name] = item;
              childScope._index = i;
              childScope.index = i;
              children.push(...nodes(node.children, ctx, childScope, key + '/' + stable, true));
              if (ctx.suspended) break;
            }
            if (resumable && !ctx.suspended) ctx.deleteContinuation(`flow:items:${key}`);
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
            const props = () => (node.props ? valueAt(node.props, ctx, scope, key + '/props') : {}) as FragmentProps;
            if (intent === 'reference') {
              invariant(!node.action, 'REFERENCE_ACTION', 'A reference cannot execute an action.');
              return [{ ...ctx.link(children, node.target, props(), intent), key: viewKey }];
            }
            const action = node.action;
            return [
              {
                kind: 'choice',
                key: viewKey,
                attrs: { target: node.target },
                children,
                activate: () => {
                  const destination = props();
                  if (!action) return ctx.navigate(node.target, destination);
                  ctx.dispatch((actionCtx) => {
                    runtime.invokeEffect(action, actionCtx, scope);
                    actionCtx.navigate(node.target, destination);
                  });
                },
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
            const count = ctx.local(countKey, () => 0);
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
                    const current = actionCtx.local(countKey, () => 0);
                    if (node.behavior === 'reveal' && current) return;
                    actionCtx.setLocal(countKey, current + 1);
                    nodes(node.children, actionCtx, scope, `${key}/reveal:${current}`);
                  }),
              },
              ...revealed,
            ];
          }
          case 'region':
            return [ctx.regionView(node.name, () => nodes(node.children, ctx, scope, key))];
          case 'region-change':
            ctx.effect(key, (initial) => {
              const content = atomicNodes(node.children, initial, scope, key + '/content');
              const region = initial.region(node.name);
              if (node.mode === 'replace') region.set(content);
              else if (node.mode === 'prepend') region.prepend(content);
              else region.append(content);
            });
            return [];
          case 'portal':
            ctx.effect(key, (initial) => {
              const cleanup = initial.host('portal', [
                node.name,
                node.mode,
                atomicNodes(node.children, initial, scope, key + '/content'),
              ]);
              if (typeof cleanup === 'function') initial.onDispose(cleanup as () => void);
            });
            return [];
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
                attrs: { options, value, checked: Boolean(value) },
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
            const target = runtime.resolve(rawTarget);
            if (!target) {
              const props = node.call.args[0] ? valueAt(node.call.args[0], ctx, scope, `${key}/props`) : {};
              invariant(
                props && typeof props === 'object' && !Array.isArray(props),
                'E_PROPS',
                'Fragment props must be an object.',
              );
              return typeof rawTarget === 'string'
                ? ctx.include(rawTarget, props as FragmentProps, key)
                : ctx.include(rawTarget as import('@gneh/core').AnyFragment, props as FragmentProps, key);
            }
            const args = node.call.args.map((argument, index) =>
              valueAt(argument, ctx, scope, `${key}/argument:${index}`),
            );
            if (isAuthoredCallable(target)) {
              invariant(
                target.phase === 'view',
                'E_CALLABLE_PHASE',
                `Cannot call a ${target.phase} callable as a view.`,
              );
              return ctx.evaluate(target.invoke(...args, ctx) as import('@gneh/core').RenderInput, `${key}/authored`)
                .view;
            }
            if (target.phase === 'value')
              return [{ kind: 'text', key: viewKey, text: display(runtime.invokeValue(target, args, ctx)) }];
            invariant(target.phase === 'view', 'E_CALLABLE_PHASE', `Cannot call a ${target.phase} callable as a view.`);
            const child = ctx.local(`scope:${key}/callable`, () => lexicalScope(target.environment));
            const parameters = lexicalScope(target.environment, {
              __children: {
                body: node.children,
                environment: scope,
                path: `${key}/children`,
              } satisfies ChildrenInvocation,
            });
            bindParameters(target.declaration.params, args, ctx, parameters);
            // Refresh reactive arguments but retain the view's own lexical slots across pauses.
            Object.defineProperties(child, Object.getOwnPropertyDescriptors(parameters));
            return nodes(target.declaration.body as StoryNode[], ctx, child, `${key}/callable`, true);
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
              if (!previous) {
                invariant(
                  !Object.hasOwn(scope, node.callable.name),
                  'DUPLICATE_CALLABLE',
                  `Duplicate callable: ${node.callable.name}`,
                );
                scope[node.callable.name] = runtime.callableValue(node.callable, scope);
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
                    (name) => !inheritedNames.get(scope)?.has(name) && runtime.resolve(scope[name]),
                  )
                : node.names;
            for (const name of names) {
              if (!Object.hasOwn(scope, name) && node.names === '*') continue;
              const value = bindingOwner(scope, name)?.[name];
              invariant(runtime.resolve(value), 'E_PUBLISH', `Only authored callables can be published: ${name}`);
              ctx.publish(name, value);
            }
            return [];
          }
          case 'children': {
            const renderChildren = scope.__children;
            invariant(
              renderChildren && typeof renderChildren === 'object',
              'E_CHILDREN',
              '@children is only available inside a view.',
            );
            const invocation = renderChildren as ChildrenInvocation;
            return nodes(invocation.body, ctx, invocation.environment, invocation.path);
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
      if (resumable && !ctx.suspended && !completed) ctx.setContinuation('flow:completed:' + key, true);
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
        : ctx.local('scope:root', () =>
            blockScope(
              ir.body,
              withConstants(
                ctx,
                lexicalScope(undefined, {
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
      return nodes(body, ctx, root, ctx.mountKey, true);
    },
  });
}
