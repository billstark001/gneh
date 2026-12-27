import type { StoryNode } from './ir.js';
import { GnehError } from './errors.js';

/** Effects reached by structural evaluation, excluding handlers that require an input. */
export function isEntryEffect(node: StoryNode): boolean {
  return (
    node.type === 'effect' ||
    node.type === 'region-change' ||
    node.type === 'portal' ||
    (node.type === 'invoke' && node.phase === 'effect')
  );
}

/** Named waits must identify exactly one sibling, including before the first pause. */
export function checkSuspensionIds(body: StoryNode[]): void {
  const seen = new Set<string>();
  for (const node of body) {
    if (node.type !== 'suspend' || node.id === undefined) continue;
    if (typeof node.id !== 'string' || !node.id.trim())
      throw new GnehError('SUSPEND_ID', 'A suspension ID must be a nonempty string.', node.span);
    if (seen.has(node.id)) throw new GnehError('DUPLICATE_KEY', 'Duplicate suspension ID: ' + node.id, node.span);
    seen.add(node.id);
  }
}
