import { ABI_VERSION, cloneState, invariant, type AnyFragment, type State, type StoryIR } from '@gneh/core';
import { checkImports, instantiateModule } from '../compiler/module-initializer.js';
import { getPassageSetSetup, isPassageSet, definePassages } from '../definitions/passage-set.js';
import type { Passage, PassageSet, StoryOptions } from '../api-types.js';

export interface StoryInitialization {
  setup: readonly Passage[];
  route: string;
  values: State;
}

export function initializeStoryInput(
  input: StoryIR | PassageSet,
  options: StoryOptions,
  register: (passage: AnyFragment) => void,
): StoryInitialization {
  invariant(
    options.history?.limit === undefined ||
      (Number.isSafeInteger(options.history?.limit) && options.history?.limit >= 0),
    'HISTORY_LIMIT',
    'StoryOptions.history.limit must be a non-negative safe integer.',
  );
  invariant(
    options.maxSteps === undefined || (Number.isSafeInteger(options.maxSteps) && options.maxSteps > 0),
    'STEP_LIMIT',
    'StoryOptions.maxSteps must be a positive safe integer.',
  );
  invariant(
    options.seed === undefined || (Number.isInteger(options.seed) && options.seed >= 0 && options.seed <= 4294967295),
    'RANDOM_SEED',
    'StoryOptions.seed must be an unsigned 32-bit integer.',
  );
  let passageSet: PassageSet;
  let entry = options.entry;
  let state = options.state ?? {};
  if (isPassageSet(input)) {
    invariant(
      !options.imports,
      'MODULE_IMPORT',
      'Supply explicit imports when instantiating a module, before composing its PassageSet.',
    );
    passageSet = input;
  } else {
    const story = input as StoryIR;
    invariant(story.abi === ABI_VERSION, 'ABI_VERSION', `Unsupported story ABI: ${story.abi}`);
    invariant(Array.isArray(story.modules), 'MODULE_IR', 'Expected a module table.');
    const ids = new Set<string>();
    const bindings = story.modules.map((module) => {
      invariant(!ids.has(module.id), 'DUPLICATE_MODULE', `Duplicate module id: ${module.id}`);
      ids.add(module.id);
      const imports = options.imports && Object.hasOwn(options.imports, module.id) ? options.imports[module.id] : {};
      checkImports(module, imports);
      return imports;
    });
    passageSet = definePassages(...story.modules.map((module, index) => instantiateModule(module, bindings[index])));
    entry ??= story.entry;
    state = { ...story.state, ...state };
  }
  for (const passage of Object.values(passageSet)) register(passage);
  const starts = Object.values(passageSet).filter(
    (passage) => Array.isArray(passage.metadata.tags) && passage.metadata.tags.includes('start'),
  );
  invariant(
    entry || starts.length === 1,
    'ENTRY_REQUIRED',
    starts.length > 1
      ? 'Multiple passages have the start tag; select StoryOptions.entry.'
      : 'Select StoryOptions.entry or mark exactly one passage with the start tag.',
  );
  return {
    route: entry ?? starts[0].id,
    values: cloneState(state),
    setup: getPassageSetSetup(passageSet),
  };
}
