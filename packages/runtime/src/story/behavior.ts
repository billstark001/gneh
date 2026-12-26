import { invariant, type Metadata, type NavigationIntent, type ResolvedFlow } from '@gneh/core';
import type { Behavior, CheckpointKind } from '../api-types.js';

export const storyFlow = {
  flow: { segmentation: 'explicit', reading: 'manual', projection: 'revealed', decisions: 'inline', roles: {} },
  navigation: { defaultIntent: 'decision' },
  history: { checkpoints: ['decision', 'action', 'resume'] },
} as const satisfies Behavior;

export const visualNovel = {
  flow: {
    segmentation: 'narrative',
    reading: 'manual',
    projection: 'current',
    decisions: 'grouped',
    roles: { dialogue: 'unit', chapter: 'prefix', background: 'prefix', status: 'attached' },
  },
  navigation: { defaultIntent: 'decision' },
  history: { checkpoints: ['decision'] },
} as const satisfies Behavior;

export const wiki = {
  flow: { ...storyFlow.flow, reading: 'continuous' },
  navigation: { defaultIntent: 'reference' },
  history: { checkpoints: [] },
} as const satisfies Behavior;

for (const preset of [storyFlow, visualNovel, wiki]) {
  Object.freeze(preset.flow.roles);
  Object.freeze(preset.flow);
  Object.freeze(preset.navigation);
  Object.freeze(preset.history.checkpoints);
  Object.freeze(preset.history);
  Object.freeze(preset);
}

export interface ResolvedBehavior {
  readonly flow: ResolvedFlow;
  readonly defaultIntent: NavigationIntent;
  readonly checkpoints: readonly CheckpointKind[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Resolve once per passage, without retaining mutable caller objects. */
export function resolveBehavior(base: Behavior, metadata: Metadata = {}): ResolvedBehavior {
  for (const value of [base.flow, base.navigation, base.history, metadata.flow, metadata.navigation, metadata.history])
    invariant(value === undefined || record(value), 'BEHAVIOR', 'Expected a behavior options object.');
  const local = metadata as Behavior;
  invariant(
    local.navigation?.referenceProps === undefined && local.history?.limit === undefined,
    'BEHAVIOR_SCOPE',
    'Set navigation.referenceProps and history.limit on the Story, outside passage metadata.',
  );
  for (const roles of [base.flow?.roles, local.flow?.roles])
    invariant(roles === undefined || record(roles), 'FLOW_ROLE', 'Expected a map of reading roles.');
  const flow = Object.freeze({
    ...storyFlow.flow,
    ...base.flow,
    ...local.flow,
    roles: Object.freeze({ ...base.flow?.roles, ...local.flow?.roles }),
  });
  const defaultIntent = local.navigation?.defaultIntent ?? base.navigation?.defaultIntent ?? 'decision';
  const checkpoints = local.history?.checkpoints ?? base.history?.checkpoints ?? storyFlow.history.checkpoints;
  invariant(
    ['explicit', 'paragraph', 'narrative'].includes(flow.segmentation),
    'FLOW_SEGMENTATION',
    'Unknown flow segmentation.',
  );
  invariant(['manual', 'continuous'].includes(flow.reading), 'FLOW_READING', 'Unknown reading mode.');
  invariant(
    ['current', 'revealed'].includes(flow.projection),
    'FLOW_PROJECTION',
    'Expected current or revealed projection.',
  );
  invariant(['inline', 'grouped'].includes(flow.decisions), 'FLOW_DECISIONS', 'Unknown decision grouping.');
  invariant(
    Object.values(flow.roles).every((role) => ['unit', 'prefix', 'attached'].includes(role)),
    'FLOW_ROLE',
    'Unknown reading role.',
  );
  invariant(['reference', 'decision'].includes(defaultIntent), 'NAVIGATION_INTENT', 'Unknown navigation intent.');
  invariant(
    Array.isArray(checkpoints) && checkpoints.every((kind) => storyFlow.history.checkpoints.includes(kind)),
    'HISTORY_CHECKPOINT',
    'Unknown history checkpoint.',
  );
  return Object.freeze({ flow, defaultIntent, checkpoints: Object.freeze([...checkpoints]) });
}

/** Projection can change without moving the execution frontier. */
export function executionKey({ flow, defaultIntent }: ResolvedBehavior): string {
  return JSON.stringify([
    flow.segmentation,
    flow.reading,
    flow.decisions,
    Object.entries(flow.roles).sort(),
    defaultIntent,
  ]);
}
