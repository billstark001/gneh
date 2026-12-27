/** Static include/navigation graph extraction. Intent defaults are resolved at application startup. */
import type { PassageIR, StoryNode, TargetIR } from '@gneh/core';
import { walkNodes } from './project.js';

export type GraphEdge = { from: string } & (
  | { kind: 'include'; to: string }
  | ({ kind: 'navigation'; intent: Extract<StoryNode, { type: 'navigation' }>['intent'] } & (
      | { to: string }
      | { to: null; dynamic: Extract<TargetIR, { kind: 'expression' }> }
    ))
);

export function graph(passages: PassageIR[]): GraphEdge[] {
  const edges: GraphEdge[] = [];
  for (const p of passages)
    walkNodes(p.body, (n) => {
      if (n.type === 'include') edges.push({ from: p.id, to: n.target, kind: n.type });
      if (n.type === 'navigation')
        edges.push({
          from: p.id,
          kind: n.type,
          intent: n.intent,
          ...(n.target.kind === 'static' ? { to: n.target.id } : { to: null, dynamic: n.target }),
        });
    });
  return edges;
}
