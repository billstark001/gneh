import {
  JSEvaluator,
  allowAllCalls,
  createEvaluationEnvironment,
  type BindingStore,
  type ExpressionNode,
} from 'pure-expr';
import { assertSync, invariant } from './errors.js';
import { safeKey } from './json.js';
import { bindingOwner, hasBinding } from './scope.js';
import type { EvaluationContext, Scope } from './view.js';

const maxExpressionSteps = 100_000;
const maxExpressionCallDepth = 128;

const intrinsicValues = Object.freeze({
  Math: Object.freeze(
    Object.fromEntries(
      Object.getOwnPropertyNames(Math)
        .filter((key) => key !== 'random')
        .map((key) => [key, (Math as unknown as Record<string, unknown>)[key]]),
    ),
  ),
  Number,
  String,
  Boolean,
  Object: Object.freeze({ keys: Object.keys, values: Object.values, entries: Object.entries }),
  Array: Object.freeze({ isArray: Array.isArray }),
  contains: (container: unknown, needle: unknown) =>
    typeof container === 'string'
      ? container.includes(String(needle))
      : Array.isArray(container)
        ? container.includes(needle)
        : !!container && typeof container === 'object' && Object.hasOwn(container, safeKey(needle)),
  harloweIndex: (key: unknown) => (typeof key === 'number' ? key - 1 : key),
  array: (...items: unknown[]) => items,
  datamap: (...items: unknown[]) => {
    invariant(items.length % 2 === 0, 'E_ARGS', 'datamap requires key/value pairs.');
    const output: Scope = {};
    for (let index = 0; index < items.length; index += 2) output[safeKey(items[index])] = items[index + 1];
    return output;
  },
});

function variables(ctx: EvaluationContext, scope: Scope): BindingStore {
  const localName = (name: string) => name.slice(1);
  return {
    has(name) {
      return name.startsWith('$') || name.startsWith('_') || hasBinding(scope, name);
    },
    get(name) {
      if (name.startsWith('$')) return ctx.state[safeKey(localName(name))];
      const value = bindingOwner(scope, name)?.[name];
      return ctx.expressionBinding ? ctx.expressionBinding(value) : value;
    },
    set(name, value) {
      if (name.startsWith('$')) {
        ctx.state[safeKey(localName(name))] = value as never;
        return;
      }
      if (name.startsWith('_')) {
        const key = safeKey(name);
        const owner = bindingOwner(scope, key);
        if (owner) owner[key] = value;
        else scope[key] = value;
        return;
      }
      invariant(name !== 'props' && name !== 'state', 'E_ASSIGN', 'Cannot replace a context binding.');
      const owner = bindingOwner(scope, name);
      invariant(owner, 'E_ASSIGN', `Unknown writable binding: ${name}`);
      owner[safeKey(name)] = value;
    },
    delete(name) {
      if (name.startsWith('$')) return delete ctx.state[safeKey(localName(name))];
      if (name.startsWith('_')) {
        const key = safeKey(name);
        const owner = bindingOwner(scope, key);
        return owner ? delete owner[key] : false;
      }
      return false;
    },
  };
}

/** A named story callable occupies a data slot. Linked names remain ordinary bindings. */
export function namedCallable(ctx: EvaluationContext, scope: Scope, name: string): unknown {
  const key = safeKey(name);
  invariant(
    ctx.phase !== 'value' || (name !== 'host' && name !== 'navigate'),
    'E_PURITY',
    'Host effects require an action.',
  );
  if (Object.hasOwn(ctx.state, key)) return ctx.state[key];
  const owner = bindingOwner(scope, key);
  return owner ? owner[key] : ctx.bindings[key];
}

function capabilities(ctx: EvaluationContext, scope: Scope): Record<string, unknown> {
  const random = (min: number, max: number) => {
    invariant(
      ctx.phase === 'enter' || ctx.phase === 'action' || ctx.phase === 'materialize',
      'E_PURITY',
      'Randomness in a reactive render or value callable is forbidden.',
    );
    return ctx.random(min, max);
  };
  const linked: Scope = {
    ...intrinsicValues,
    random,
    either: (...values: unknown[]) => values[random(0, values.length - 1)],
    gnehMacro: (name: string) => {
      invariant(ctx.expressionBinding, 'E_CALLABLE', 'A macro requires a linked callable environment.');
      return ctx.expressionBinding(namedCallable(ctx, scope, name));
    },
  };
  const bindings = ctx.bindings;
  for (const name of Object.keys(bindings)) {
    if (name === 'gnehMacro' || (ctx.phase === 'value' && (name === 'host' || name === 'navigate'))) continue;
    Object.defineProperty(linked, name, {
      enumerable: true,
      get: () => (ctx.expressionBinding ? ctx.expressionBinding(bindings[name]) : bindings[name]),
    });
  }
  return linked;
}

const renderEvaluator = new JSEvaluator(
  {},
  {
    writes: 'deny',
    maxSteps: maxExpressionSteps,
    maxCallDepth: maxExpressionCallDepth,
    isCallableAllowed: allowAllCalls,
  },
);

const effectEvaluator = new JSEvaluator(
  {},
  {
    writes: 'commit',
    allowMemberWrites: true,
    maxSteps: maxExpressionSteps,
    maxCallDepth: maxExpressionCallDepth,
    isCallableAllowed: allowAllCalls,
  },
);

const renderCache = new WeakMap<ExpressionNode, (context?: object) => unknown>();
const effectCache = new WeakMap<ExpressionNode, (context?: object) => unknown>();

/** Evaluate the shared restricted ESTree against one Gneh phase and scope. */
export function evaluateExpression(ast: ExpressionNode, ctx: EvaluationContext, scope: Scope): unknown {
  ctx.step();
  const readonly = ctx.phase === 'render' || ctx.phase === 'materialize';
  const cache = readonly ? renderCache : effectCache;
  const evaluator = readonly ? renderEvaluator : effectEvaluator;
  let execute = cache.get(ast);
  if (!execute) {
    execute = evaluator.compile(ast);
    cache.set(ast, execute);
  }
  // Lexical names are already live in variables(). Copying the scope would force every import.
  const data = { state: ctx.state };
  return assertSync(
    execute(
      createEvaluationEnvironment({
        data,
        variables: variables(ctx, scope),
        capabilities: capabilities(ctx, scope),
      }),
    ),
  );
}
