import { runtimeClosures } from '../brands.js';
import { isAuthoredCallable } from '../definitions/callable.js';
import {
  GnehError,
  assertJson,
  cloneState,
  invariant,
  safeKey,
  type FragmentContext,
  type Json,
  type Scope,
  type State,
  type View,
} from '@gneh/core';
import type { ContinuationSnapshot } from '../api-types.js';
import { deepReadonly } from '../internal/readonly.js';

const stores = new WeakMap<FragmentContext, ExecutionStore>();
/** Abort an unfinished materialization without caching a partial value or advancing the seed. */
export const deferredDraw = Symbol('deferredDraw');
// Only scopes created for resumable positions participate. Stop before props, imports and module cells.
const positionScopes = new WeakSet<Scope>();
// A view's parameter pattern and a loop's item/index names are fixed by the execution layout.
const inputNames = new WeakMap<Scope, ReadonlySet<string>>();

/** Rebind inputs in place so existing closures see each render's arguments. */
export function refreshInputs(scope: Scope, inputs: Scope): void {
  if (!inputNames.has(scope)) inputNames.set(scope, new Set(Object.keys(inputs)));
  Object.defineProperties(scope, Object.getOwnPropertyDescriptors(inputs));
}

export function bindExecution(ctx: FragmentContext, store: ExecutionStore): void {
  stores.set(ctx, store);
}

export function execution(ctx: FragmentContext): ExecutionStore {
  const store = stores.get(ctx);
  invariant(store, 'EXECUTION_CONTEXT', 'A bound execution context is required.');
  return store;
}

function declaration(value: unknown) {
  return (
    !!value &&
    typeof value === 'object' &&
    (runtimeClosures.has(value) ||
      isAuthoredCallable(value) ||
      ('kind' in value && value.kind === 'gneh.fragment' && 'render' in value && typeof value.render === 'function'))
  );
}

/** Inputs are reconstructed by evaluation. Only cells owned by the continuation must be JSON. */
function* savedCells(scope: Scope) {
  const inputs = inputNames.get(scope);
  for (const [name, value] of Object.entries(scope)) {
    if (!inputs?.has(name) && !declaration(value)) yield [name, value] as const;
  }
}

/** Compiler-owned addresses never share a namespace with author or native storage. */
export class ExecutionStore {
  random: (min: number, max: number, address: string) => number = () => {
    throw new GnehError('E_PURITY', 'Randomness requires a Story effect.');
  };
  slots = new Map<string, Json>();
  private internal = new Map<string, Json>();
  effects = new Set<string>();
  private scopes = new Map<string, Scope>();
  resources = new Set<string>();
  invalidate = () => {};
  private templates = new Map<string, (ctx: FragmentContext) => View[]>();
  private restored = new Map<string, State>();

  /** Persist edit order and template addresses, never rendered nodes or handlers. */
  editRegion(
    ctx: FragmentContext,
    name: string,
    key: string,
    mode: 'replace' | 'append' | 'prepend',
    template: (context: FragmentContext) => View[],
  ): void {
    ctx.region(name);
    const address = 'region:' + name;
    ctx.effect(key, (initial) => {
      template(initial);
      const sequence = this.slot<(string | null)[]>(address, () => [null]);
      this.setSlot(address, mode === 'replace' ? [key] : mode === 'append' ? [...sequence, key] : [key, ...sequence]);
    });
    if (!this.templates.has(key)) this.invalidate();
    this.templates.set(key, template);
  }

  region(ctx: FragmentContext, name: string, fallback: () => View[]): View[] {
    const sequence = this.internal.get('region:' + name) as (string | null)[] | undefined;
    return sequence
      ? sequence.flatMap((key) => (key === null ? fallback() : (this.templates.get(key)?.(ctx) ?? [])))
      : fallback();
  }

  slot<T extends Json>(key: string, initialize: () => T): T {
    if (!this.internal.has(key)) this.setSlot(key, initialize());
    return this.internal.get(key) as T;
  }
  setSlot(key: string, value: Json): void {
    safeKey(key);
    this.internal.set(key, cloneState(value));
  }
  peekSlot(key: string): Json | undefined {
    return this.internal.get(key);
  }
  deleteSlot(key: string): void {
    this.internal.delete(key);
  }
  memo(key: string, evaluate: () => unknown): unknown {
    const box = this.slot<Json[]>(key, () => {
      const value = evaluate();
      if (value === undefined) return [];
      assertJson(value, key);
      return [value];
    });
    return box[0];
  }
  /** Defaults and computed patterns can read the world. Capture their results together on first reach. */
  memoInputs(key: string, names: string[], bind: () => Scope): Scope {
    const boxes = this.slot<Json[][]>(key, () => {
      const inputs = bind();
      return names.map((name) => {
        const value = inputs[name];
        if (value === undefined) return [];
        assertJson(value, key + '.' + name);
        return [value];
      });
    });
    invariant(
      Array.isArray(boxes) &&
        boxes.length === names.length &&
        boxes.every((box) => Array.isArray(box) && box.length < 2),
      'SAVE_CONTINUATION',
      'Invalid materialized view arguments at ' + key,
    );
    return Object.fromEntries(names.map((name, index) => [safeKey(name), boxes[index][0]]));
  }
  read<T extends Json>(key: string, initialize: () => T): T {
    safeKey(key);
    if (!this.slots.has(key)) this.slots.set(key, cloneState(initialize()));
    return deepReadonly(this.slots.get(key) as T);
  }
  scope(key: string, initialize: () => Scope): Scope {
    const current = this.scopes.get(key);
    if (current) return current;
    const scope = initialize();
    const saved = this.restored.get(key);
    if (saved) {
      Object.defineProperties(scope, Object.getOwnPropertyDescriptors(cloneState(saved)));
      this.restored.delete(key);
    }
    positionScopes.add(scope);
    this.scopes.set(key, scope);
    return scope;
  }
  serialize(): Pick<ContinuationSnapshot, 'effects' | 'slots' | 'internal' | 'scopes'> {
    const scopes = Object.fromEntries(this.restored);
    for (const [key, scope] of this.scopes) {
      const entries: State = Object.create(null) as State;
      for (const [name, value] of savedCells(scope)) {
        assertJson(value, key + '.' + name);
        entries[name] = cloneState(value);
      }
      scopes[key] = entries;
    }
    return {
      effects: [...this.effects],
      slots: cloneState(Object.fromEntries(this.slots)),
      internal: cloneState(Object.fromEntries(this.internal)),
      scopes,
    };
  }
  restore(data: ContinuationSnapshot): void {
    this.slots = new Map(Object.entries(data.slots));
    this.internal = new Map(Object.entries(data.internal));
    this.effects = new Set(data.effects);
    this.restored = new Map(Object.entries(data.scopes));
  }

  /** Journal cells in place so retained handlers still see the same environment on abort. */
  stage(journal: ScopeJournal): () => void {
    const { slots, internal, effects, scopes, restored, templates, resources, random } = this;
    for (const scope of scopes.values()) journal.capture(scope);
    this.templates = new Map(templates);
    this.resources = new Set(resources);
    this.slots = new Map(slots);
    this.internal = new Map([...internal].map(([key, value]) => [key, cloneState(value)]));
    this.effects = new Set(effects);
    this.scopes = new Map(scopes);
    this.restored = new Map(restored);
    return () => {
      this.resources = resources;
      this.templates = templates;
      this.random = random;
      this.slots = slots;
      this.internal = internal;
      this.effects = effects;
      this.scopes = scopes;
      this.restored = restored;
    };
  }
}

function* publishedScopes(values: Iterable<unknown>): Iterable<Scope> {
  const seen = new Set<Scope>();
  for (const value of values) {
    if (!value || typeof value !== 'object') continue;
    let scope = runtimeClosures.get(value);
    while (scope && positionScopes.has(scope) && !seen.has(scope)) {
      seen.add(scope);
      yield scope;
      scope = Object.getPrototypeOf(scope);
    }
  }
}

/** Retired mounts no longer pass through serialize(). Keep their captured cells safe to journal. */
export function validatePublishedScopes(values: Iterable<unknown>): void {
  for (const scope of publishedScopes(values)) {
    for (const [name, value] of savedCells(scope)) assertJson(value, 'capture.' + name);
  }
}

/** A published closure can outlive its mount and share cells with several other closures. */
export class ScopeJournal {
  private readonly originals = new Map<Scope, PropertyDescriptorMap>();
  private readonly inputs = new WeakMap<object, object>();

  /** Snapshot mutable input records for rollback without serializing functions or host instances. */
  private copyInput(value: unknown): unknown {
    if (!value || typeof value !== 'object' || declaration(value)) return value;
    const previous = this.inputs.get(value);
    if (previous) return previous;
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;
    const copy: object = Array.isArray(value) ? [] : Object.create(prototype);
    this.inputs.set(value, copy);
    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const cell of Object.values(descriptors)) {
      if ('value' in cell) cell.value = this.copyInput(cell.value);
    }
    return Object.defineProperties(copy, descriptors);
  }

  capture(scope: Scope | undefined): void {
    while (scope && positionScopes.has(scope) && !this.originals.has(scope)) {
      const original = Object.getOwnPropertyDescriptors(scope);
      this.originals.set(scope, original);
      const inputs = inputNames.get(scope);
      for (const [name, cell] of Object.entries(original)) {
        const value = cell.value as unknown;
        if (!value || typeof value !== 'object') continue;
        if (runtimeClosures.has(value)) this.capture(runtimeClosures.get(value));
        else if (inputs?.has(name)) cell.value = this.copyInput(value);
        else if (!declaration(value)) cell.value = cloneState(value);
      }
      scope = Object.getPrototypeOf(scope);
    }
  }

  capturePublished(values: Iterable<unknown>): void {
    for (const scope of publishedScopes(values)) this.capture(scope);
  }

  rollback(): void {
    for (const [scope, original] of this.originals) {
      for (const name of Reflect.ownKeys(scope))
        if (!Object.hasOwn(original, name)) Reflect.deleteProperty(scope, name);
      Object.defineProperties(scope, original);
    }
  }
}
