import {
  GnehError,
  invariant,
  lexicalScope,
  safeKey,
  type FragmentContext,
  type PassageIR,
  type ModuleIR,
  type ImportIR,
  type Scope,
  type State,
  type View,
} from '@gneh/core';
import { bindModuleLayout } from '../story/layout.js';
import { storyFlow } from '../story/behavior.js';
import { defineIRFragment } from './interpreter.js';
import { bindExport, bindImport } from './module-bindings.js';
import { bindExecution, ExecutionStore } from '../story/execution.js';
import { isRuntimeCallable } from './callable-runtime.js';
import { isAuthoredCallable } from '../definitions/callable.js';
import { definePassageSet } from '../definitions/passage-set.js';
import type { ModuleBindingCell, PassageSet } from '../api-types.js';

const unavailable = (facility: string): never => {
  throw new GnehError('PRIMARY_CONTEXT', `${facility} is unavailable in the primary initializer.`);
};

/** Create the lexical parent shared by all passages in this module instance. */
function initializePrimary(
  initializer: PassageIR | undefined,
  bindings: Scope,
  cells: Readonly<Record<string, ModuleBindingCell>>,
): Scope {
  const scope = lexicalScope(bindings);
  if (!initializer) {
    invariant(!Object.keys(cells).length, 'EXPORT_UNKNOWN', 'Cannot export a binding without a primary initializer.');
    return scope;
  }
  const store = new ExecutionStore();
  const locals = new Map<string, unknown>();
  let steps = 0;
  const state = new Proxy(Object.create(null) as State, {
    get: () => unavailable('Story state'),
    set: () => unavailable('Story state'),
    deleteProperty: () => unavailable('Story state'),
  });
  const context: FragmentContext = {
    state,
    bindings,
    phase: 'enter',
    flow: storyFlow.flow,
    defaultIntent: 'decision',
    link: () => unavailable('Navigation'),
    live: false,
    instanceId: 'primary',
    mountKey: 'primary',
    mount: { kind: 'primary' },
    restoring: false,
    suspended: false,
    step() {
      invariant(++steps <= 100_000, 'STEP_LIMIT', 'Module initialization budget exhausted.');
    },
    random: () => unavailable('Randomness'),
    navigate: () => unavailable('Navigation'),
    mutate: () => unavailable('Story mutation'),
    dispatch: () => unavailable('Actions'),
    include: () => unavailable('Passage inclusion'),
    region: () => unavailable('Regions'),
    regionView: () => unavailable('Regions'),
    host: () => unavailable('Host operations'),
    invokeExtension: () => unavailable('Runtime extensions'),
    local<T>(key: string, initialize: () => T): T {
      if (!locals.has(key)) locals.set(key, initialize());
      return locals.get(key) as T;
    },
    resolvePassage: () => unavailable('Passage lookup'),
    slot: () => unavailable('Persistent slots'),
    setSlot: () => unavailable('Persistent slots'),
    deleteSlot: () => unavailable('Persistent slots'),
    evaluate: () => unavailable('Declarative flows'),
    suspend: () => unavailable('Suspension'),
    effect(key, action) {
      if (store.effects.has(key)) return;
      action(context);
      store.effects.add(key);
    },
    resource: () => unavailable('Mount resources'),
    afterCommit: () => unavailable('Commit'),
    onDispose: () => unavailable('Mount cleanup'),
    publish: () => unavailable('Story-global publication'),
  };
  bindExecution(context, store);
  // Keep imported ESM bindings lazy. Generated source modules expose imports as
  // getters so a native fragment can refer back to the compiled PassageSet
  // without forcing an uninitialized binding during cyclic module evaluation.
  const fragment = defineIRFragment(initializer, { bindings, rootScope: scope });
  const output = fragment.render(context, {});
  const views = Array.isArray(output) ? output : output == null ? [] : [output];
  invariant(
    views.every((view) => typeof view === 'object' && (view as View).kind === 'text' && !(view as View).text),
    'PRIMARY_OUTPUT',
    'Bare render output is not allowed in the primary initializer.',
  );
  for (const [name, cell] of Object.entries(cells)) bindExport(scope, name, cell);
  return scope;
}

type Imports = Readonly<Record<string, unknown>>;

function checkedImport(binding: ImportIR, value: unknown): unknown {
  if (!binding.phase) return value;
  const matches = (isAuthoredCallable(value) || isRuntimeCallable(value)) && value.phase === binding.phase;
  const fragment =
    binding.phase === 'view' &&
    !!value &&
    typeof value === 'object' &&
    'kind' in value &&
    value.kind === 'gneh.fragment' &&
    'render' in value &&
    typeof value.render === 'function';
  invariant(
    matches || fragment,
    'MODULE_PHASE',
    `Expected ${binding.phase} import ${binding.local} from ${binding.source}.`,
  );
  return value;
}

/** Inspect the complete data-mode linkage before executing any module initializer. */
export function checkImports(module: ModuleIR, imports: Imports): void {
  for (const binding of module.imports) {
    const descriptor = Object.getOwnPropertyDescriptor(imports, binding.local);
    invariant(descriptor, 'MODULE_IMPORT', `Missing import ${binding.local} from ${binding.source} in ${module.id}.`);
    // Native ESM cycles require lazy getters. Validate those on first read.
    if ('value' in descriptor) checkedImport(binding, descriptor.value);
  }
}

/** The shared installation path for StoryIR and ESM. The caller supplies only local import slots. */
export function instantiateModule(
  module: ModuleIR,
  imports: Imports = {},
  cells: Readonly<Record<string, ModuleBindingCell>> = {},
  /** Generated modules only. Reads a static ESM name without invoking a host accessor. */
  readESM?: (name: string) => unknown,
): PassageSet {
  checkImports(module, imports);
  const bindings: Scope = Object.create(null);
  for (const binding of module.imports) {
    const name = safeKey(binding.local);
    bindImport(bindings, name, imports, () => checkedImport(binding, imports[name]), readESM);
  }
  const scope = initializePrimary(module.primary, bindings, cells);
  const passages = module.passages.map((ir) => {
    invariant(!Object.hasOwn(bindings, ir.id), 'MODULE_SHADOW', `Passage id shadows an import: ${ir.id}`);
    return defineIRFragment(ir, { bindings: scope });
  });
  bindModuleLayout(passages, module);
  const result = definePassageSet({ passages, setup: module.setup });
  Object.assign(bindings, result);
  return result;
}
