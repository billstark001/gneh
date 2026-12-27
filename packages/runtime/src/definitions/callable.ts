import { invariant, type CallablePhase, type RenderInput } from '@gneh/core';
import type { ActionContext, AuthoredCallable, ValueContext, ViewContext } from '../api-types.js';
import { authoredCallableBrand } from '../brands.js';

function defineCallable<P extends CallablePhase, Args extends unknown[]>(
  phase: P,
  invoke: (...args: Args) => unknown,
): AuthoredCallable<P> {
  invariant(typeof invoke === 'function', 'CALLABLE_DEFINITION', `define${phase} requires a function.`);
  return Object.freeze({
    kind: 'gneh.authored-callable' as const,
    phase,
    [authoredCallableBrand]: true as const,
    invoke: invoke as (...args: unknown[]) => unknown,
  });
}

/** The planner can check a declaration without invoking a view or reading a host getter. */
const entryViews = new WeakSet<object>();

export function hasDeclaredEntryEffects(value: unknown): boolean {
  return !!value && typeof value === 'object' && entryViews.has(value);
}

export const defineView = <Args extends unknown[]>(
  invoke: (ctx: ViewContext, ...args: Args) => RenderInput,
  options: {
    /** Keep enclosing control flow fixed when rendering can trigger a one-shot effect. */
    entryEffects?: boolean;
  } = {},
): AuthoredCallable<'view'> => {
  const view = defineCallable('view', invoke);
  if (options.entryEffects) entryViews.add(view);
  return view;
};
export const defineAction = <Args extends unknown[]>(
  invoke: (ctx: ActionContext, ...args: Args) => void,
): AuthoredCallable<'effect'> => defineCallable('effect', invoke);
export const defineValue = <Args extends unknown[]>(
  invoke: (ctx: ValueContext, ...args: Args) => unknown,
): AuthoredCallable<'value'> => defineCallable('value', invoke);

export function isAuthoredCallable(value: unknown): value is AuthoredCallable {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as AuthoredCallable).kind === 'gneh.authored-callable' &&
    (value as AuthoredCallable)[authoredCallableBrand] === true
  );
}
