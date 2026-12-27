import {
  bindingOwner,
  cloneState,
  invariant,
  safeKey,
  type AnyFragment,
  type CallableIR,
  type CallableReference,
  type EffectNode,
  type PassageIR,
  type Scope,
  type State,
  type StoryNode,
} from '@gneh/core';

const maxIRDepth = 128;
const indexes = new WeakMap<PassageIR, Map<string, CallableIR>>();
const owners = new WeakMap<CallableIR, string>();

export const isCallableReference = (value: unknown): value is CallableReference =>
  !!value && typeof value === 'object' && 'kind' in value && value.kind === 'gneh.callable-ref';

/** Index callable declarations once, independently from invocation state. */
export function indexCallables(ir: PassageIR): Map<string, CallableIR> {
  const cached = indexes.get(ir);
  if (cached) return cached;
  const declarations = new Map<string, CallableIR>();
  const collectCallable = (callable: CallableIR, depth: number): void => {
    invariant(depth < maxIRDepth, 'IR_DEPTH', 'Maximum runtime IR nesting exceeded.');
    invariant(!declarations.has(callable.id), 'DUPLICATE_CALLABLE', `Duplicate declaration id: ${callable.id}`);
    declarations.set(callable.id, callable);
    owners.set(callable, ir.id);
    if (callable.phase === 'view') collectNodes(callable.body, depth);
    else if (callable.phase === 'effect') collectEffects(callable.body, depth);
    else collectEffects(callable.body.effects, depth);
  };
  const collectEffects = (effects: EffectNode[], depth: number): void => {
    invariant(depth < maxIRDepth, 'IR_DEPTH', 'Maximum runtime IR nesting exceeded.');
    for (const effect of effects) {
      if (effect.type === 'assign-callable') collectCallable(effect.callable, depth + 1);
      else if (effect.type === 'call' && effect.call.callee.type === 'inline')
        collectCallable(effect.call.callee.callable, depth + 1);
      else if (effect.type === 'if') {
        collectEffects(effect.yes, depth + 1);
        collectEffects(effect.no, depth + 1);
      } else if (effect.type === 'each') collectEffects(effect.body, depth + 1);
    }
  };
  const collectNodes = (nodes: StoryNode[], depth: number): void => {
    invariant(depth < maxIRDepth, 'IR_DEPTH', 'Maximum runtime IR nesting exceeded.');
    for (const node of nodes) {
      if (node.type === 'callable') collectCallable(node.callable, depth + 1);
      if (node.type === 'if') {
        collectNodes(node.yes, depth + 1);
        collectNodes(node.no, depth + 1);
      } else if ('children' in node) collectNodes(node.children, depth + 1);
      if (node.type === 'select') collectNodes(node.empty, depth + 1);
      if ('label' in node) collectNodes(node.label, depth + 1);
      if (node.type === 'effect') collectEffects(node.effects, depth + 1);
      if (
        (node.type === 'button' || node.type === 'control' || node.type === 'navigation') &&
        node.action?.callee.type === 'inline'
      )
        collectCallable(node.action.callee.callable, depth + 1);
      if (node.type === 'call' && node.call.callee.type === 'inline')
        collectCallable(node.call.callee.callable, depth + 1);
    }
  };
  collectNodes(ir.body, 0);
  indexes.set(ir, declarations);
  return declarations;
}

export function captureReference(declaration: CallableIR, environment: Scope): CallableReference {
  const passage = owners.get(declaration);
  invariant(
    passage && declaration.capture !== 'lexical',
    'E_CALLABLE_REF',
    'A persistent declaration requires a passage.',
  );
  const captures: Scope = Object.create(null);
  for (const name of declaration.capture.names) {
    const owner = bindingOwner(environment, name);
    if (owner) captures[safeKey(name)] = owner[name];
  }
  return { kind: 'gneh.callable-ref', passage, declaration: declaration.id, captures: cloneState(captures) as State };
}

/** Link the symbol against the installed work, never against the caller's passage. */
export function validateCallableReference(value: unknown, resolve: (id: string) => AnyFragment) {
  if (!isCallableReference(value)) return;
  invariant(
    typeof value.passage === 'string' && typeof value.declaration === 'string',
    'E_CALLABLE_REF',
    'Invalid callable reference.',
  );
  const passage = resolve(value.passage);
  const declaration = passage.ir && indexCallables(passage.ir).get(value.declaration);
  invariant(
    declaration && declaration.capture !== 'lexical',
    'E_CALLABLE_REF',
    `Unknown persistent declaration: ${value.passage}/${value.declaration}`,
  );
  const names = declaration.capture.names;
  invariant(
    value.captures &&
      typeof value.captures === 'object' &&
      !Array.isArray(value.captures) &&
      Object.keys(value.captures).every((name) => names.includes(name)),
    'E_CALLABLE_REF',
    'Invalid callable captures.',
  );
  return { declaration, bindings: passage.bindings };
}
