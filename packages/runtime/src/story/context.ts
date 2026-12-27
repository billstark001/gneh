import { offer } from './inputs.js';
import { bindExecution, deferredDraw } from './execution.js';
/* oxlint-disable max-lines -- the complete FragmentContext contract stays in one implementation. */
import {
  assertSync,
  cloneState,
  flattenScope,
  invariant,
  normalizeView,
  safeKey,
  type AnyFragment,
  type NavigationIntent,
  type FragmentContext,
  type FragmentProps,
  type Fragment,
  type Json,
  type RegionHandle,
  type RenderInput,
  type ResumeCondition,
  type RuntimeExtension,
  type State,
  type View,
  type ViewInput,
  type Dialect,
  type InvocationPhase,
  type EvaluationPhase,
} from '@gneh/core';
import type { ResolvedBehavior } from './behavior.js';
import type { Frame } from './frames.js';
import { evaluateRenderInput } from './render.js';

export interface ContextRuntimeHooks {
  readonly live: boolean;
  behavior(frame: Frame): ResolvedBehavior;
  referenceId(target: string, frame: Frame): string;
  href(target: string, props: FragmentProps): string;
  reference(target: string, props: FragmentProps): void;
  readonly wikify: ((source: string, dialect?: Dialect) => Fragment) | undefined;
  state(phase: EvaluationPhase): State;
  restoring(): boolean;
  deferEntry(frame: Frame, key: string): boolean;
  suspended(): boolean;
  bindings(): { host?: Record<string, unknown>; published: ReadonlyMap<string, unknown> };
  resolvePassage(id: string): AnyFragment;
  transaction(): import('../api-types.js').Transaction | undefined;
  step(): void;
  random(min: number, max: number): number;
  navigate(target: string | AnyFragment, props: FragmentProps, frame: Frame, phase: EvaluationPhase): void;
  mutate(fn: (state: State) => void): void;
  installSuspension(
    frame: Frame,
    key: string,
    resume: ResumeCondition | (() => ResumeCondition),
    accept?: (value: Json | undefined, context: FragmentContext) => void,
    reading?: 'boundary' | 'end',
  ): boolean;
  dispatch(action: () => void, kind: 'action' | 'decision'): void;
  include(target: string | AnyFragment, props: object, frame: Frame, key: string): View[];
  updateRegion(frame: Frame, name: string, update: () => void): void;
  publish(name: string, value: unknown): void;
  host: ((operation: string, args: readonly unknown[], phase: EvaluationPhase) => unknown) | undefined;
  runtimeExtension(id: string): RuntimeExtension | undefined;
}

const initialize = Symbol('initialize');

class FragmentContextImpl implements FragmentContext {
  readonly #hooks: ContextRuntimeHooks;
  readonly #frame: Frame;
  readonly #phase: EvaluationPhase;
  readonly #state: State;
  readonly #restoring: boolean;
  readonly #tx: import('../api-types.js').Transaction | undefined;
  #includes = 0;

  constructor(hooks: ContextRuntimeHooks, frame: Frame, phase: EvaluationPhase) {
    bindExecution(this, frame.execution);
    if (phase === 'render') {
      frame.execution.random = (min, max, address) => {
        if (hooks.deferEntry(frame, 'draw:' + address)) throw deferredDraw;
        return this.#derive('enter').random(min, max);
      };
    }
    this.#hooks = hooks;
    this.#frame = frame;
    this.#tx = hooks.transaction();
    this.#phase = phase;
    this.#state = hooks.state(phase);
    this.#restoring = hooks.restoring();
  }

  get flow() {
    return this.#hooks.behavior(this.#frame).flow;
  }
  get defaultIntent() {
    return this.#hooks.behavior(this.#frame).defaultIntent;
  }

  link(
    label: ViewInput,
    target: string,
    props: FragmentProps = {},
    intent: NavigationIntent | 'default' = 'default',
  ): View {
    const children = normalizeView(label);
    const offered = cloneState(props);
    if ((intent === 'default' ? this.defaultIntent : intent) === 'reference') {
      const id = this.#hooks.referenceId(target, this.#frame);
      const href = this.#hooks.href(id, offered);
      return {
        kind: 'reference',
        attrs: { target: id, href },
        children,
        activate: offer(offered, () => {
          this.#alive();
          this.#hooks.reference(id, offered);
        }),
      };
    }
    return {
      kind: 'choice',
      attrs: { target },
      children,
      activate: offer(offered, () => this.navigate(target, offered)),
    };
  }

  get live(): boolean {
    return this.#hooks.live;
  }

  get instanceId(): string {
    return this.#frame.id;
  }

  get mount() {
    return this.#frame.mount;
  }

  get mountKey(): string {
    return this.#frame.key;
  }

  get restoring(): boolean {
    return this.#restoring;
  }

  get phase(): EvaluationPhase {
    return this.#phase;
  }

  get wikify() {
    return this.#hooks.wikify;
  }

  #derive(phase: EvaluationPhase): FragmentContextImpl {
    return new FragmentContextImpl(this.#hooks, this.#frame, phase);
  }

  #alive(): void {
    invariant(this.#frame.alive, 'INSTANCE_DISPOSED', 'This fragment instance has been disposed.');
  }

  get state(): State {
    // Render is pure by contract. Enter/actions receive the transaction's
    // private mutable copy, which is validated before it becomes observable.
    return this.#state;
  }

  get bindings() {
    const bindings = this.#frame.fragment.bindings;
    const linked = bindings ? flattenScope(bindings) : (Object.create(null) as Record<string, unknown>);
    const { host, published } = this.#hooks.bindings();
    // Forward getters to their original receiver, without reading unrelated host capabilities.
    if (host) {
      for (const name of Object.keys(host)) {
        const descriptor = Object.getOwnPropertyDescriptor(host, name)!;
        Object.defineProperty(linked, name, {
          enumerable: true,
          configurable: true,
          ...('value' in descriptor ? { value: descriptor.value, writable: true } : { get: () => host[name] }),
        });
      }
    }
    const overrides = {
      ...Object.fromEntries(published),
      navigate: (id: string, props?: FragmentProps) => this.navigate(id, props),
      host: (operation: string, ...args: unknown[]) => this.host(operation, args),
    };
    return Object.defineProperties(linked, Object.getOwnPropertyDescriptors(overrides));
  }

  get suspended(): boolean {
    return this.#hooks.suspended();
  }

  step(): void {
    this.#hooks.step();
  }

  random(min: number, max: number): number {
    this.#writing();
    invariant(
      Number.isSafeInteger(min) && Number.isSafeInteger(max) && max >= min && Number.isSafeInteger(max - min + 1),
      'E_RANDOM',
      'Invalid random range.',
    );
    return this.#hooks.random(min, max);
  }

  navigate(target: string | AnyFragment, props: FragmentProps = {}): void {
    if (this.#phase === 'render') this.#alive();
    else this.#writing();
    this.#hooks.navigate(target, props, this.#frame, this.#phase);
  }

  mutate(fn: (state: State) => void): void {
    if (this.#phase === 'render') this.#alive();
    else this.#writing();
    this.#hooks.mutate(fn);
  }

  #evaluating(): void {
    this.#alive();
    invariant(this.#tx && this.#tx === this.#hooks.transaction(), 'TRANSACTION_CLOSED', 'This transaction has closed.');
  }

  #writing(): void {
    this.#evaluating();
    invariant(this.#phase === 'enter' || this.#phase === 'action', 'E_PURITY', 'Writes require an effect or action.');
  }

  afterCommit(job: () => void): void {
    this.#writing();
    this.#tx!.afterCommit(job);
  }

  resolvePassage(id: string): AnyFragment {
    return this.#hooks.resolvePassage(id);
  }

  local<T>(key: string, initialize: () => T): T {
    this.#alive();
    if (!this.#frame.locals.has(key)) this.#frame.locals.set(key, initialize());
    return this.#frame.locals.get(key) as T;
  }

  slot<T extends Json>(key: string, initialize: () => T): T {
    this.#evaluating();
    return this.#frame.execution.read(key, initialize);
  }

  setSlot(key: string, value: Json): void {
    this.#writing();
    safeKey(key);
    this.#frame.execution.slots.set(key, cloneState(value));
  }

  deleteSlot(key: string): void {
    this.#writing();
    this.#frame.execution.slots.delete(key);
  }

  evaluate(input: RenderInput, key = 'nested') {
    this.#evaluating();
    return evaluateRenderInput(this, input, `${this.#frame.key}/${key}`);
  }

  suspend(
    key: string,
    resume: ResumeCondition | (() => ResumeCondition) = { type: 'manual' },
    accept?: (value: Json | undefined, context: FragmentContext) => void,
    reading?: 'boundary' | 'end',
  ): boolean {
    this.#evaluating();
    return this.#hooks.installSuspension(this.#frame, key, resume, accept, reading);
  }

  resource(key: string, install: () => void | (() => void)): void {
    this.#evaluating();
    const frame = this.#frame;
    const { resources } = frame.execution;
    if (resources.has(key)) return;
    resources.add(key);
    this.#tx!.afterCommit(() => {
      if (!frame.alive) return;
      try {
        const cleanup = assertSync(install());
        if (cleanup) frame.cleanups.add(cleanup);
      } catch (error) {
        resources.delete(key);
        throw error;
      }
    });
  }

  effect(key: string, action: (context: FragmentContext) => void): void {
    this[initialize](key, action, false);
  }

  [initialize](key: string, action: (context: FragmentContext) => void, local: boolean): void {
    this.#evaluating();
    const { effects } = this.#frame.execution;
    if (effects.has(key)) return;
    // Restoring a position can expose a previously unreachable instruction. A
    // required wait keeps repaint, continuous reading and reloading from running it.
    if (!local && this.#hooks.deferEntry(this.#frame, 'effect:' + key)) return;
    const ctx = this.#derive('enter');
    ctx.#writing();
    assertSync(action(ctx));
    effects.add(key);
    // A newly reached effect can change reads and offers earlier in this same pass.
    // Mark it complete before asking the Story to settle the projection again.
    this.#frame.execution.invalidate();
  }

  host(operation: string, args: unknown[] = []): unknown {
    this.#alive();
    invariant(this.#hooks.host, 'HOST_CAPABILITY', `Host operation is unavailable: ${operation}`);
    return assertSync(this.#hooks.host(operation, args, this.#phase));
  }

  invokeExtension(
    id: string,
    extensionPhase: InvocationPhase,
    args: readonly unknown[],
    children: () => View[],
  ): View[] {
    this.#alive();
    invariant(
      (extensionPhase === 'view' && this.#phase === 'render') ||
        (extensionPhase === 'effect' && this.#phase === 'enter'),
      'RUNTIME_EXTENSION_PHASE',
      `Runtime extension ${id} cannot run during ${this.#phase}.`,
    );
    const extension = this.#hooks.runtimeExtension(id);
    invariant(extension, 'RUNTIME_EXTENSION_MISSING', `Runtime extension is unavailable: ${id}`);
    invariant(
      extension.phases.includes(extensionPhase),
      'RUNTIME_EXTENSION_PHASE',
      `Runtime extension ${id} does not support ${extensionPhase}.`,
    );
    return normalizeView(
      assertSync(extension.invoke({ id, phase: extensionPhase, args, context: this, children })) ?? undefined,
    );
  }

  dispatch(action: (context: FragmentContext) => void, kind: 'action' | 'decision' = 'action'): void {
    this.#alive();
    invariant(this.#hooks.live, 'CAPABILITY_LIVE', 'This context does not allow live actions.');
    this.#hooks.dispatch(() => assertSync(action(this.#derive('action'))), kind);
  }

  include(target: string | AnyFragment, props: object = {}, key?: string): View[] {
    this.#evaluating();
    key ??= `call${this.#includes++}`;
    return this.#hooks.include(target, props, this.#frame, key);
  }

  region(name: string): RegionHandle {
    this.#alive();
    invariant(this.#hooks.live, 'CAPABILITY_LIVE', 'This context has no mutable regions.');
    invariant(
      this.#frame.declaredRegions.has(name),
      'REGION_MISSING',
      `No mounted region named ${name} in ${this.#frame.fragment.id}.`,
    );
    const update = (change: () => void) => this.#hooks.updateRegion(this.#frame, name, change);
    return {
      set: (content) => update(() => this.#frame.regions.set(name, { replace: true, before: [], after: [content] })),
      append: (content) =>
        update(() => {
          const existing = this.#frame.regions.get(name) ?? { replace: false, before: [], after: [] };
          existing.after.push(content);
          this.#frame.regions.set(name, existing);
        }),
      prepend: (content) =>
        update(() => {
          const existing = this.#frame.regions.get(name) ?? { replace: false, before: [], after: [] };
          existing.before.unshift(content);
          this.#frame.regions.set(name, existing);
        }),
      clear: () => update(() => this.#frame.regions.set(name, { replace: true, before: [], after: [] })),
      reset: () => update(() => this.#frame.regions.delete(name)),
    } satisfies RegionHandle;
  }

  regionView(name: string, fallback: () => View[]): View {
    this.#evaluating();
    safeKey(name);
    this.#frame.declaredRegions.add(name);
    const children = this.#frame.execution.region(this, name, fallback);
    return { kind: 'region', key: `${this.#frame.id}/region:${name}`, attrs: { name }, children };
  }

  publish(name: string, value: unknown): void {
    this.#evaluating();
    this.#hooks.publish(name, value);
  }

  onDispose(cleanup: () => void): void {
    invariant(this.#phase === 'enter', 'LIFECYCLE_PHASE', 'Register disposal during enter(), not during render().');
    this.#writing();
    this.#frame.cleanups.add(cleanup);
  }
}

/** Only interpreter-owned local bindings may be established while reconstructing a position. */
export function initializeLocal(ctx: FragmentContext, key: string, bind: (context: FragmentContext) => void): void {
  if (ctx instanceof FragmentContextImpl) ctx[initialize](key, bind, true);
  else ctx.effect(key, bind);
}

export function createFragmentContext(
  hooks: ContextRuntimeHooks,
  frame: Frame,
  phase: EvaluationPhase,
): FragmentContext {
  return new FragmentContextImpl(hooks, frame, phase);
}
