import {
  assertSync,
  bindParameters,
  bindingOwner,
  evaluateExpression,
  executeEffects,
  flattenScope,
  invariant,
  lexicalScope,
  namedCallable,
  type AnyFragment,
  type CallableCallIR,
  type CallableIR,
  type CallableReference,
  type EffectNode,
  type EvaluationContext,
  type EvaluationPhase,
  type Expression,
  type FragmentContext,
  type PassageIR,
  type RenderInput,
  type Scope,
  type StoryNode,
  type View,
} from '@gneh/core';
import { runtimeClosures } from '../brands.js';
import { deepReadonly } from '../internal/readonly.js';
import { isAuthoredCallable } from '../definitions/callable.js';
import { execution } from '../story/execution.js';
import type { ActionContext, AuthoredCallable, ViewContext } from '../api-types.js';
import {
  captureReference,
  indexCallables,
  isCallableReference,
  validateCallableReference,
} from './callable-reference.js';

const maxCallDepth = 128;

interface RuntimeCallable {
  readonly kind: 'gneh.callable';
  readonly phase: CallableIR['phase'];
  readonly declaration: CallableIR;
  readonly environment: Scope;
}

export const childrenSlot = Symbol('children');

export interface ChildrenInvocation {
  readonly body: StoryNode[];
  readonly environment: Scope;
}

export const isRuntimeCallable = (value: unknown): value is RuntimeCallable =>
  !!value && typeof value === 'object' && runtimeClosures.has(value);

function instantiate(declaration: CallableIR, environment: Scope): RuntimeCallable {
  const closure = Object.freeze({ kind: 'gneh.callable' as const, phase: declaration.phase, declaration, environment });
  runtimeClosures.set(closure, environment);
  return closure;
}

function actionContext(ctx: FragmentContext): ActionContext {
  return Object.freeze({
    phase: 'effect',
    state: ctx.state,
    navigate: ctx.navigate.bind(ctx),
    random: ctx.random.bind(ctx),
    host: ctx.host.bind(ctx),
    afterCommit: ctx.afterCommit.bind(ctx),
    slot: ctx.slot.bind(ctx),
    setSlot: ctx.setSlot.bind(ctx),
    deleteSlot: ctx.deleteSlot.bind(ctx),
  });
}

/** Values have local scratch bindings. Their caller's lexical cells are never writable. */
function readonlyEnvironment(environment: Scope): Scope {
  return Object.freeze(
    flattenScope(environment, (value) =>
      isRuntimeCallable(value) || isAuthoredCallable(value) ? value : deepReadonly(value),
    ),
  );
}

export class CallableRuntime {
  private callDepth = 0;

  constructor(ir: PassageIR) {
    indexCallables(ir);
  }

  callableValue(declaration: CallableIR, environment: Scope): RuntimeCallable | CallableReference {
    return declaration.capture === 'lexical'
      ? instantiate(declaration, environment)
      : captureReference(declaration, environment);
  }

  resolve(value: unknown, ctx: FragmentContext): RuntimeCallable | AuthoredCallable | undefined {
    if (isAuthoredCallable(value) || isRuntimeCallable(value)) return value;
    if (!isCallableReference(value)) return;
    const linked = validateCallableReference(value, ctx.resolvePassage.bind(ctx))!;
    const environment = lexicalScope(linked.bindings, deepReadonly(value.captures));
    return instantiate(linked.declaration, environment);
  }

  context(ctx: FragmentContext, phase: EvaluationPhase = ctx.phase, address = ctx.mountKey): EvaluationContext {
    const helpers = new WeakMap<object, unknown>();
    return {
      phase,
      get bindings() {
        return ctx.bindings;
      },
      state: phase === 'value' || phase === 'materialize' ? deepReadonly(ctx.state) : ctx.state,
      step: () => ctx.step(),
      random: (min, max) => (phase === 'materialize' ? execution(ctx).random(min, max, address) : ctx.random(min, max)),
      expressionBinding: (value) => {
        // Check each helper call before a surrounding operator can swallow its result.
        if (typeof value === 'function') {
          if (!helpers.has(value))
            helpers.set(
              value,
              new Proxy(value, {
                apply: (fn, receiver, args) => this.boundedCall(ctx, () => Reflect.apply(fn, receiver, args)),
              }),
            );
          return helpers.get(value);
        }
        if (!isAuthoredCallable(value) && !isRuntimeCallable(value) && !isCallableReference(value)) return value;
        if (!helpers.has(value)) helpers.set(value, (...args: unknown[]) => this.invokeValue(value, args, ctx));
        return helpers.get(value);
      },
    };
  }

  execute(effects: EffectNode[], ctx: FragmentContext, scope: Scope, context = this.context(ctx)): void {
    executeEffects(effects, context, scope, {
      callableValue: (declaration, environment) => this.callableValue(declaration, environment),
      invokeEffect: (call, caller) => this.invokeEffect(call, ctx, caller),
    });
  }

  evaluate(expression: Expression, ctx: FragmentContext, scope: Scope): unknown {
    return evaluateExpression(expression.ast, this.context(ctx), scope);
  }

  materialize(expression: Expression, ctx: FragmentContext, scope: Scope, address: string): unknown {
    return evaluateExpression(expression.ast, this.context(ctx, 'materialize', address), scope);
  }

  callee(call: CallableCallIR, ctx: FragmentContext, scope: Scope): unknown {
    if (call.callee.type === 'inline') return this.callableValue(call.callee.callable, scope);
    if (call.callee.type === 'expression') return this.evaluate(call.callee.expression, ctx, scope);
    const name = call.callee.name;
    if (name.startsWith('$')) return namedCallable(ctx, scope, name.slice(1));
    const owner = bindingOwner(scope, name);
    return owner ? owner[name] : ctx.bindings[name];
  }

  private boundedCall<T>(ctx: FragmentContext, invoke: () => T): T {
    ctx.step();
    invariant(this.callDepth < maxCallDepth, 'CALL_DEPTH', 'Maximum authored callable recursion exceeded.');
    this.callDepth++;
    try {
      return assertSync(invoke());
    } finally {
      this.callDepth--;
    }
  }

  invokeEffect(call: CallableCallIR, ctx: FragmentContext, caller: Scope, values?: readonly unknown[]): void {
    this.boundedCall(ctx, () => {
      invariant(
        ctx.phase === 'enter' || ctx.phase === 'action',
        'E_PURITY',
        'An effect requires an enter or action context.',
      );
      const target = this.resolve(this.callee(call, ctx, caller), ctx);
      invariant(target, 'E_CALLABLE', 'An effect call requires an authored callable.');
      invariant(target.phase === 'effect', 'E_CALLABLE_PHASE', `Cannot call a ${target.phase} callable as an effect.`);
      const args = values ?? call.args.map((argument) => this.evaluate(argument, ctx, caller));
      if (isAuthoredCallable(target)) return target.invoke(actionContext(ctx), ...args);
      const declaration = target.declaration;
      invariant(declaration.phase === 'effect', 'E_CALLABLE_PHASE', 'Expected an effect declaration.');
      const child = lexicalScope(target.environment);
      const context = this.context(ctx);
      bindParameters(declaration.params, args, context, child);
      this.execute(declaration.body, ctx, child, context);
    });
  }

  invokeValue(value: unknown, args: readonly unknown[], ctx: FragmentContext): unknown {
    return this.boundedCall(ctx, () => {
      const target = this.resolve(value, ctx);
      invariant(target, 'E_CALLABLE', 'A value call requires an authored callable.');
      invariant(target.phase === 'value', 'E_CALLABLE_PHASE', `Cannot call a ${target.phase} callable as a value.`);
      const cache = new WeakMap<object, unknown>();
      const inputs = deepReadonly(args, cache);
      if (isAuthoredCallable(target))
        return target.invoke(Object.freeze({ phase: 'value', state: deepReadonly(ctx.state, cache) }), ...inputs);
      const declaration = target.declaration;
      invariant(declaration.phase === 'value', 'E_CALLABLE_PHASE', 'Expected a value declaration.');
      const child = lexicalScope(readonlyEnvironment(target.environment));
      const context = this.context(ctx, 'value');
      bindParameters(declaration.params, inputs, context, child);
      this.execute(declaration.body.effects, ctx, child, context);
      return evaluateExpression(declaration.body.result.ast, context, child);
    });
  }

  invokeView(
    target: AuthoredCallable,
    args: readonly unknown[],
    ctx: FragmentContext,
    path: string,
    children: (key: string) => View[],
  ): View[] {
    invariant(target.phase === 'view', 'E_CALLABLE_PHASE', `Cannot call a ${target.phase} callable as a view.`);
    const keys = new Set<string>();
    let rendering = true;
    let includes = 0;
    const context: ViewContext = Object.freeze<ViewContext>({
      phase: 'view',
      state: deepReadonly(ctx.state),
      link: ctx.link.bind(ctx),
      include: (target: string | AnyFragment, props: object = {}, key?: string) => {
        const address = path + '/include:' + (key === undefined ? includes++ : JSON.stringify(key));
        return typeof target === 'string'
          ? ctx.include(target, props as Record<string, unknown>, address)
          : ctx.include(target, props, address);
      },
      slot: ctx.slot.bind(ctx),
      dispatch: (action) => ctx.dispatch((current) => assertSync(action(actionContext(current)))),
      children: (key = 'default') => {
        invariant(rendering, 'E_CHILDREN', 'Children can only be inserted while rendering their view.');
        invariant(
          typeof key === 'string' || Number.isFinite(key),
          'E_KEY',
          'Children require a string or numeric key.',
        );
        const id = JSON.stringify(key);
        invariant(!keys.has(id), 'DUPLICATE_KEY', `Duplicate children key: ${id}`);
        keys.add(id);
        return ctx.suspended ? [] : children(id);
      },
    });
    try {
      return this.boundedCall(ctx, () => {
        const input = assertSync(target.invoke(context, ...deepReadonly(args))) as RenderInput;
        return ctx.evaluate(input, `${path}/authored`).view;
      });
    } finally {
      rendering = false;
    }
  }
}
