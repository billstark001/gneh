import { ABI_VERSION, GnehError, assertJson, assertSync, cloneState, invariant, type AnyFragment } from '@gneh/core';
import type {
  ReadingPosition,
  ContinuationSnapshot,
  LoadOptions,
  SaveData,
  Snapshot,
  WorkDefinition,
} from '../api-types.js';
import type { Frame } from './frames.js';

import { validateCallableReference } from '../compiler/callable-reference.js';
import { validateWait, type ReadingClock } from './wait.js';

function validateReferences(value: unknown, resolve: (id: string) => AnyFragment): void {
  if (!value || typeof value !== 'object') return;
  validateCallableReference(value, resolve);
  for (const child of Object.values(value)) validateReferences(child, resolve);
}

export function serializeContinuation(frame: Frame, layout: string, clock: ReadingClock): ContinuationSnapshot {
  return {
    fragment: frame.fragment.id,
    layout,
    passed: [...frame.passed],
    ...frame.execution.serialize(),
    ...(frame.pending ? { pending: clock.save(frame.pending) } : {}),
  };
}

/** A position is checked when visited. A dormant trail may still name routes from an earlier release. */
export function validatePosition(value: ReadingPosition, resolve: (id: string) => AnyFragment): void {
  invariant(value && typeof value === 'object', 'SAVE_SHAPE', 'Invalid save snapshot.');
  invariant(typeof value.current === 'string', 'SAVE_ROUTE', 'Saved route must be a string.');
  resolve(value.current);
  invariant(typeof value.reference === 'boolean', 'SAVE_ROUTE', 'Invalid reading context.');
  assertJson(value.props);
  invariant(
    value.props !== null && typeof value.props === 'object' && !Array.isArray(value.props),
    'SAVE_PROPS',
    'Saved props must be an object.',
  );
  invariant(
    value.continuations !== null && typeof value.continuations === 'object' && !Array.isArray(value.continuations),
    'SAVE_CONTINUATION',
    'Saved continuations must be an object.',
  );
  for (const [frameKey, continuation] of Object.entries(value.continuations)) {
    invariant(frameKey === 'root' || frameKey.startsWith('root/'), 'SAVE_CONTINUATION', 'Invalid mount path.');
    invariant(
      continuation && typeof continuation === 'object' && !Array.isArray(continuation),
      'SAVE_CONTINUATION',
      'Invalid continuation frame.',
    );
    // Only the root is a route. An included Fragment may be a private JS
    // definition. Story.frame checks its ID when the mount is reconstructed.
    invariant(
      typeof continuation.fragment === 'string' &&
        continuation.fragment.length > 0 &&
        (frameKey !== 'root' || continuation.fragment === value.current),
      'SAVE_CONTINUATION',
      'Invalid continuation fragment.',
    );
    invariant(
      Array.isArray(continuation.passed) && continuation.passed.every((key) => typeof key === 'string'),
      'SAVE_CONTINUATION',
      'Invalid continuation frontier.',
    );
    invariant(
      Array.isArray(continuation.effects) && continuation.effects.every((k) => typeof k === 'string'),
      'SAVE_CONTINUATION',
      'Invalid completed effects.',
    );
    for (const data of [continuation.slots, continuation.internal])
      invariant(
        data && typeof data === 'object' && !Array.isArray(data),
        'SAVE_CONTINUATION',
        'Expected named JSON slots.',
      );
    if (continuation.pending !== undefined) {
      validateWait(continuation.pending);
      invariant(!continuation.passed.includes(continuation.pending.key), 'SAVE_WAIT', 'The wait was already passed.');
    }
    invariant(
      continuation.scopes !== null && typeof continuation.scopes === 'object' && !Array.isArray(continuation.scopes),
      'SAVE_CONTINUATION',
      'Continuation scopes must be an object.',
    );
    for (const scope of Object.values(continuation.scopes))
      invariant(
        scope && typeof scope === 'object' && !Array.isArray(scope),
        'SAVE_CONTINUATION',
        'Invalid lexical scope.',
      );
  }
  assertJson(value.continuations);
  validateReferences(value.props, resolve);
  validateReferences(value.continuations, resolve);
  invariant(value.continuations.root, 'SAVE_CONTINUATION', 'Missing root execution frame.');
  invariant(
    Object.values(value.continuations).filter((frame) => frame.pending).length <= 1,
    'SAVE_WAIT',
    'Only one foreground wait may be active.',
  );
}

export function validateSnapshot(value: Snapshot, resolve: (id: string) => AnyFragment): void {
  validatePosition(value, resolve);
  invariant(Array.isArray(value.back) && Array.isArray(value.forward), 'SAVE_HISTORY', 'Invalid reference history.');
  assertJson(value.state);
  validateReferences(value.state, resolve);
  invariant(
    !Array.isArray(value.state) && typeof value.state === 'object' && value.state !== null,
    'SAVE_STATE',
    'Invalid saved state.',
  );
  invariant(
    Number.isInteger(value.seed) && value.seed >= 0 && value.seed <= 4294967295,
    'SAVE_SEED',
    'Invalid saved random state.',
  );
}

/** Apply the configured history bound without `slice(-0)` accidentally retaining every entry. */
export function boundedHistory(snapshots: Snapshot[], limit = 100): Snapshot[] {
  return limit === 0 ? [] : snapshots.slice(-limit);
}

export function resolveWork(work?: WorkDefinition): Readonly<Required<WorkDefinition>> | undefined {
  if (work === undefined) return;
  invariant(
    work !== null && typeof work === 'object' && !Array.isArray(work),
    'WORK_ID',
    'StoryOptions.work must supply a stable ID.',
  );
  const { id, saveVersion = 1 } = work;
  invariant(
    typeof id === 'string' && id.trim().length > 0,
    'WORK_ID',
    'StoryOptions.work.id must be a nonblank string.',
  );
  invariant(
    Number.isSafeInteger(saveVersion) && saveVersion > 0,
    'SAVE_VERSION',
    'StoryOptions.work.saveVersion must be a positive safe integer.',
  );
  return Object.freeze({ id, saveVersion });
}

function checkIdentity(data: SaveData, work?: WorkDefinition): void {
  invariant(data.abi === ABI_VERSION, 'SAVE_ABI', 'The save uses an incompatible runtime ABI.');
  invariant(data.storyId === work?.id, 'SAVE_STORY', 'The save belongs to a different work.');
}

/** Decode the envelope before linking any routes, so an upgrade can repair renamed positions. */
export function readSave(
  source: string,
  work: Readonly<Required<WorkDefinition>> | undefined,
  options: LoadOptions,
): SaveData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new GnehError('SAVE_JSON', `Invalid save JSON: ${(error as Error).message}`);
  }
  invariant(
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed),
    'SAVE_SHAPE',
    'Invalid save data.',
  );
  let data = parsed as SaveData;
  checkIdentity(data, work);
  const oldVersion = data.saveVersion;
  const newVersion = work?.saveVersion ?? 1;
  invariant(Number.isSafeInteger(oldVersion) && oldVersion > 0, 'SAVE_VERSION', 'Invalid save version.');
  const { upgrade } = options;
  invariant(upgrade === undefined || typeof upgrade === 'function', 'SAVE_UPGRADE', 'Expected an upgrade callback.');
  if (upgrade && oldVersion < newVersion) {
    assertSync(upgrade(data, oldVersion, newVersion));
    // The callback may keep its draft or assign external objects into any of the histories.
    data = cloneState(data);
    checkIdentity(data, work);
  }
  invariant(Array.isArray(data.past) && Array.isArray(data.future), 'SAVE_HISTORY', 'Invalid save history.');
  return data;
}
