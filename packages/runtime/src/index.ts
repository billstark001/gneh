/** Stable package entry point. */
export { bindFragment } from './binding.js';
export { defineAction, defineValue, defineView } from './definitions/callable.js';
export { defineFragment, definePassage } from './definitions/fragment.js';
export { definePassageSet, definePassages } from './definitions/passage-set.js';
export { Story } from './story/story.js';

export { storyFlow, visualNovel, wiki } from './story/behavior.js';

export type {
  Behavior,
  CheckpointKind,
  CommitEvent,
  CommitKind,
  RouteEnterEvent,
  ReadingPosition,
  ReferenceChange,
  ActiveSuspension,
  AuthoredCallable,
  ContinuationSnapshot,
  FragmentDefinition,
  Passage,
  PassageDefinition,
  PassageInput,
  PassageRecord,
  PassageSet,
  PassageSetDefinition,
  SaveData,
  Snapshot,
  StoryOptions,
  TraceEvent,
  Transaction,
  WorkDefinition,
} from './api-types.js';
