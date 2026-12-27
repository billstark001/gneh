import type { PassageIR } from '@gneh/core';
import { walkNodes } from './project.js';

/** Namespace static passage references, including those in nested views and effect bodies. */
export function namespacePassage(input: PassageIR, passageIds: ReadonlyMap<string, string>): PassageIR {
  const passage = structuredClone(input);
  const rewriteExpression = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (
      node.type === 'CallExpression' &&
      (node.callee as { type?: string; name?: string } | undefined)?.type === 'Identifier' &&
      (node.callee as { name?: string }).name === 'navigate'
    ) {
      const target = (node.arguments as { type?: string; value?: unknown }[] | undefined)?.[0];
      if (target?.type === 'Literal' && typeof target.value === 'string')
        target.value = passageIds.get(target.value) ?? target.value;
    }
    for (const child of Object.values(node))
      if (Array.isArray(child)) child.forEach(rewriteExpression);
      else rewriteExpression(child);
  };
  walkNodes(passage.body, (node) => {
    if (node.type === 'include') node.target = passageIds.get(node.target) ?? node.target;
    if (node.type === 'navigation' && node.target.kind === 'static')
      node.target.id = passageIds.get(node.target.id) ?? node.target.id;
  });
  rewriteExpression(passage.body);
  return passage;
}
