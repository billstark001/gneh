import { ABI_VERSION, GnehError, assertJson, cloneState, invariant, type Json, type State } from '@gneh/core';
import type { ReadingPosition, ContinuationSnapshot, SaveData, Snapshot, WorkDefinition } from '../api-types.js';
import type { Frame } from './frames.js';

export function serializeContinuation(frame: Frame): ContinuationSnapshot | undefined {
  const locals: Record<string, Json> = Object.create(null) as Record<string, Json>;
  // An inactive branch can retain slots that have not been mounted since load.
  const scopes = Object.fromEntries(frame.restoredScopes);
  for (const [key, value] of frame.locals) {
    if (key.startsWith('scope:') && value && typeof value === 'object' && !Array.isArray(value)) {
      const slots: State = Object.create(null) as State;
      for (const [name, slot] of Object.entries(value)) {
        if (name.startsWith('__') || slot === undefined) continue;
        try {
          assertJson(slot);
          slots[name] = cloneState(slot);
        } catch (error) {
          if (slot && typeof slot === 'object' && 'kind' in slot && slot.kind === 'gneh.callable') continue;
          if (name.startsWith('_')) throw error;
        }
      }
      scopes[key] = slots;
      continue;
    }
    try {
      assertJson(value);
      locals[key] = cloneState(value);
    } catch {
      // Native handles and other transient implementation values are reconstructed.
    }
  }
  if (!frame.passed.size && !Object.keys(locals).length && !Object.keys(scopes).length) return;
  return { fragment: frame.fragment.id, passed: [...frame.passed], locals, scopes };
}

function validatePosition(value: ReadingPosition, resolve: (id: string) => unknown): void {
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
      continuation.locals !== null && typeof continuation.locals === 'object' && !Array.isArray(continuation.locals),
      'SAVE_CONTINUATION',
      'Continuation locals must be an object.',
    );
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
}

export function validateSnapshot(value: Snapshot, resolve: (id: string) => unknown): void {
  validatePosition(value, resolve);
  invariant(Array.isArray(value.back) && Array.isArray(value.forward), 'SAVE_HISTORY', 'Invalid reference history.');
  for (const entry of [...value.back, ...value.forward]) validatePosition(entry, resolve);
  assertJson(value.state);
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

export function readSave(
  source: string,
  identity: string,
  work: Readonly<Required<WorkDefinition>> | undefined,
  resolve: (id: string) => unknown,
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
  const data = parsed as SaveData;
  invariant(data.abi === ABI_VERSION, 'SAVE_ABI', 'The save uses an incompatible runtime ABI.');
  invariant(data.storyId === work?.id, 'SAVE_STORY', 'The save belongs to a different work.');
  if (data.saveVersion === undefined) data.saveVersion = 1;
  invariant(data.saveVersion === (work?.saveVersion ?? 1), 'SAVE_VERSION', 'The save schema version does not match.');
  invariant(data.story === identity, 'SAVE_EXECUTION', 'The saved passage IDs or execution settings differ.');
  invariant(Array.isArray(data.past) && Array.isArray(data.future), 'SAVE_HISTORY', 'Invalid save history.');
  for (const snapshot of [...data.past, ...data.future, data.present]) validateSnapshot(snapshot, resolve);
  return data;
}
