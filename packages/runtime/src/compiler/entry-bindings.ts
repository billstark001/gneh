import { bindingNames, type EffectNode } from '@gneh/core';

// A declaration can still draw randomness, invoke the host, or mutate an object.
// Only expressions without calls or writes can initialize a new scope during restoration.
function passive(node: unknown): boolean {
  if (!node || typeof node !== 'object') return true;
  const { type, operator } = node as { type?: string; operator?: string };
  if (type === 'CallExpression' || type === 'AssignmentExpression' || type === 'UpdateExpression') return false;
  if (type === 'UnaryExpression' && operator === 'delete') return false;
  return Object.values(node).every(passive);
}

export function isLocalBinding(effect: EffectNode): boolean {
  return (
    effect.type === 'bind' &&
    !bindingNames(effect.binding).some((name) => name.startsWith('$')) &&
    passive(effect.binding) &&
    passive(effect.value)
  );
}
