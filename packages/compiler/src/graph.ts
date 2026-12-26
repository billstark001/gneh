/** Static include/navigation graph extraction. Intent defaults are resolved at application startup. */
import type { PassageIR, StoryNode } from '@gneh/core';
import { walkNodes } from './project.js';

export type GraphEdge = { from: string; to: string } & (
  | { kind: 'include' }
  | { kind: 'navigation'; intent: Extract<StoryNode, { type: 'navigation' }>['intent'] }
);

export function graph(passages: PassageIR[]): GraphEdge[] {
  const edges: GraphEdge[] = [];
  for (const p of passages)
    walkNodes(p.body, (n) => {
      if (n.type === 'include') edges.push({ from: p.id, to: n.target, kind: n.type });
      if (n.type === 'navigation') edges.push({ from: p.id, to: n.target, kind: n.type, intent: n.intent });
    });
  return edges;
}
