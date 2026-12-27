/* oxlint-disable max-lines -- lifecycle, continuation, and transaction invariants stay in one kernel. */
/** Renderer-neutral story kernel, lifecycle, history and regions. */
import {
  ABI_VERSION,
  GnehError,
  assertJson,
  assertSync,
  cloneState,
  invariant,
  safeKey,
  type AnyFragment,
  type FragmentContext,
  type FragmentProps,
  type Json,
  type ResumeCondition,
  type RouteCause,
  type RegionHandle,
  type State,
  type StoryIR,
  type View,
  type EvaluationPhase,
} from '@gneh/core';
import { StoryLifecycle, type Operation } from './lifecycle.js';
import { resolveBehavior, executionKey, type ResolvedBehavior } from './behavior.js';
import { referenceURL, ReferenceHistory } from './references.js';
import { deepReadonly } from '../internal/readonly.js';
import { evaluateRenderInput } from './render.js';
import { layoutKey } from './layout.js';
import { FrameBatch } from './transaction.js';
import { validatePublishedScopes } from './execution.js';
import { Inputs } from './inputs.js';
import { becameEmpty } from './selection.js';
import { checkWaitRequest, ReadingClock } from './wait.js';
import { isPassage } from '../definitions/fragment.js';
import { initializeStoryInput } from './catalog.js';
import { createFrame, disposeFrame } from './frames.js';
import {
  boundedHistory,
  readSave,
  resolveWork,
  serializeContinuation,
  validatePosition,
  validateSnapshot,
} from './persistence.js';
import type {
  ActiveSuspension,
  ContinuationSnapshot,
  LoadOptions,
  SaveData,
  Snapshot,
  StoryOptions,
  TraceEvent,
  CommitEvent,
  CommitKind,
  RouteEnterEvent,
  Passage,
  PassageSet,
  ReadingPosition,
  ReferenceChange,
  WorkDefinition,
} from '../api-types.js';
import type { Frame } from './frames.js';
import { createFragmentContext, type ContextRuntimeHooks } from './context.js';

class Replacement {
  constructor(readonly restore: () => void) {}
}

const maxFragmentDepth = 128;
const maxSteps = 100000;

/** Renderer-neutral story kernel. Re-evaluation is batched per transaction (not signal-level). */
export class Story {
  readonly live: boolean;
  private readonly options: Readonly<StoryOptions & { work?: Required<WorkDefinition> }>;
  private readonly executionKey: string;
  private readonly policies = new WeakMap<AnyFragment, ResolvedBehavior>();
  private readonly browsing = new ReferenceHistory();
  readonly #contextHooks: ContextRuntimeHooks;
  private readonly clock: ReadingClock;
  private readonly inputs = new Inputs();
  private readonly layouts = new WeakMap<AnyFragment, string>();
  private batch?: FrameBatch;
  private notifications: (() => void)[] = [];
  private referenceChange?: ReferenceChange;
  private readonly lifecycle = new StoryLifecycle((operation, sequence) => ({
    ...operation,
    routes: Object.freeze(operation.routes),
    sequence,
    current: this.route,
    reference: this.browsing.active,
    state: this.state,
  }));

  private passageRegistry = new Map<string, AnyFragment>();
  private readonly setup: readonly Passage[];
  private readonly initialState: State;
  private readonly initialRoute: string;

  private values: State;
  private seed: number;

  private route: string;
  private props: Record<string, Json> = {};
  private frames = new Map<string, Frame>();
  private setupFrames = new Map<string, Frame>();
  private registry = new Map<string, unknown>();
  private visited = new Set<string>();
  private listeners = new Set<(view: View[], referenceChange?: ReferenceChange) => void>();
  private projection: View[] = [];
  private currentView: View[] = [];
  private steps = 0;
  private frameSerial = 0;
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  private activeAction?: { missedTraversal: boolean };
  private rendering = false;
  private started = false;
  private skipEnter = false;
  private needsRender = false;
  private pendingRestore?: () => void;
  private pendingRoute:
    | {
        id: string;
        props: Record<string, Json>;
      }
    | undefined;
  private renderDepth = 0;
  private settingUp = false;
  private restoredContinuations = new Map<string, ContinuationSnapshot>();
  private activeFlow:
    | {
        descriptor: ActiveSuspension;
        reading: boolean;
        frame: Frame;
        accept?: (value: Json | undefined, ctx: FragmentContext) => void;
      }
    | undefined;

  constructor(input: StoryIR | PassageSet, options: StoryOptions = {}) {
    resolveBehavior(options);
    const referenceProps = options.navigation?.referenceProps ?? {};
    invariant(
      typeof referenceProps === 'object' &&
        !Array.isArray(referenceProps) &&
        Object.values(referenceProps).every(
          (keys) => Array.isArray(keys) && keys.every((key) => typeof key === 'string'),
        ),
      'REFERENCE_PROPS',
      'Expected a map of allowed reference property names.',
    );
    this.options = {
      ...options,
      work: resolveWork(options.work),
      flow: { ...options.flow, roles: { ...options.flow?.roles } },
      navigation: { ...options.navigation, referenceProps: structuredClone(referenceProps) },
      history: { ...options.history, checkpoints: options.history?.checkpoints?.slice() },
    };
    this.live = this.options.live ?? true;
    const initialized = initializeStoryInput(input, this.options, (passage) => this.register(passage));
    this.route = initialized.route;
    this.values = initialized.values;
    this.setup = initialized.setup;
    this.clock = new ReadingClock(options.now ?? Date.now);
    this.executionKey = JSON.stringify([
      executionKey(resolveBehavior(this.options)),
      this.setup.map((p) => [p.id, this.layout(p)]),
    ]);
    this.seed = (options.seed ?? 123456789) >>> 0;
    const host = this.options.host;
    this.#contextHooks = {
      live: this.live,
      transaction: () => this.lifecycle.transaction,
      resolvePassage: (id) => this.resolve(id),
      behavior: (frame) => this.policy(frame.fragment),
      referenceId: (target, frame) => this.resolve(target, frame).id,
      href: (target, props) => this.href(target, props),
      reference: (target, props) => this.reference(target, props),
      wikify: this.options.wikify,
      state: (phase) =>
        phase === 'render' || phase === 'value' || this.settingUp || (phase === 'enter' && this.browsing.active)
          ? deepReadonly(this.values)
          : this.values,
      restoring: () => this.skipEnter,
      deferEntry: (frame, key) => this.#deferEntry(frame, key),
      suspended: () => !!(this.activeFlow || this.pendingRoute || this.pendingRestore),
      bindings: () => ({ host: this.options.bindings, published: this.registry }),
      step: () => this.#step(),
      random: (min, max) => this.#random(min, max),
      navigate: (target, props, frame, phase) => this.#performNavigation(target, props, frame, phase),
      mutate: (fn) => this.mutate(fn),
      installSuspension: (...args) => this.#installSuspension(...args),
      dispatch: (action, kind) => this.transact(kind, action),
      include: (target, props, frame, key) => this.#include(target, props, frame, key),
      updateRegion: (frame, name, update) => this.#updateRegion(frame, name, update),
      publish: (name, value) => this.#publish(name, value),
      host: host
        ? (operation, args, phase) => {
            invariant(
              !this.browsing.active || !this.rendering,
              'REFERENCE_EFFECT',
              'Reference entry cannot run host operations. Use a reader action.',
            );
            // Rendering may repeat. Only a one-shot entry effect or a reader action can stage work.
            const tx = phase === 'render' || this.skipEnter ? undefined : this.lifecycle.transaction;
            return host(operation, args, this, tx);
          }
        : undefined,
      runtimeExtension: (id) => this.options.runtimeExtensions?.[id],
    };
    this.resolve(this.route);
    this.initialState = cloneState(this.values);
    this.initialRoute = this.route;
  }

  private policy(fragment: AnyFragment): ResolvedBehavior {
    let value = this.policies.get(fragment);
    if (!value) {
      value = resolveBehavior(this.options, fragment.metadata);
      this.policies.set(fragment, value);
    }
    return value;
  }

  private layout(fragment: AnyFragment): string {
    let layout = this.layouts.get(fragment);
    if (!layout) {
      layout = layoutKey(fragment, this.policy(fragment));
      this.layouts.set(fragment, layout);
    }
    return layout;
  }

  get work(): Readonly<Required<WorkDefinition>> | undefined {
    return this.options.work;
  }
  get state(): Readonly<State> {
    return deepReadonly(this.values);
  }
  get current(): string {
    return this.route;
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get view(): View[] {
    if (!this.started) this.start();
    return this.currentView;
  }
  get suspension(): ActiveSuspension | undefined {
    const descriptor = this.activeFlow?.descriptor;
    return descriptor ? { ...descriptor, resume: cloneState(descriptor.resume) } : undefined;
  }
  get passages(): ReadonlyMap<string, AnyFragment> {
    return new Map(this.passageRegistry);
  }

  register(fragment: AnyFragment): void {
    this.lifecycle.assertOpen();
    invariant(isPassage(fragment), 'FRAGMENT_ABI', 'Expected a branded gneh Passage.');
    const existing = this.passageRegistry.get(fragment.id);
    if (existing === fragment) return;
    invariant(!existing, 'DUPLICATE_ID', `Duplicate passage id: ${fragment.id}`);
    invariant(
      this.live || !fragment.capabilities.includes('live'),
      'CAPABILITY_LIVE',
      `${fragment.id} requires the live context.`,
    );
    this.passageRegistry.set(fragment.id, fragment);
  }
  private resolve(target: string | AnyFragment, frame?: Frame): AnyFragment {
    if (typeof target !== 'string') return target;
    const binding = frame?.fragment.bindings?.[target] ?? this.options.bindings?.[target];
    if (binding && typeof binding === 'object' && (binding as AnyFragment).kind === 'gneh.fragment')
      return binding as AnyFragment;
    const fragment = this.passageRegistry.get(target);
    invariant(fragment, 'PASSAGE_MISSING', `Unknown passage: ${target}`);
    return fragment;
  }
  /** Install before the first execution so history includes the initial passage. */
  beforeRouteEnter(listener: (event: RouteEnterEvent) => void): () => void {
    invariant(!this.started, 'STORY_STARTED', 'Register route handlers before starting the story.');
    return this.lifecycle.beforeRouteEnter(listener);
  }
  /** Observe future successful operations after rollback is no longer possible. */
  onCommit(listener: (event: CommitEvent) => void): () => void {
    return this.lifecycle.onCommit(listener);
  }
  /** Release application resources at Story disposal, independently of frame cleanup. */
  onDispose(cleanup: () => void): () => void {
    return this.lifecycle.onDispose(cleanup);
  }

  /** Queue an action from a commit observer without interleaving notifications. */
  post(job: () => void): void {
    this.lifecycle.post(job);
  }

  start(): this {
    this.lifecycle.assertOpen();
    if (!this.started) this.newGame('start');
    return this;
  }

  private newGame(cause: 'start' | 'reset'): void {
    this.perform(cause, () => {
      this.started = true;
      this.browsing.clear();
      this.route = this.initialRoute;
      this.props = {};
      this.values = cloneState(this.initialState);
      this.seed = (this.options.seed ?? 123456789) >>> 0;
      this.past = [];
      this.future = [];
      this.resetFrames();
      this.registry.clear();
      assertSync(this.options.initialize?.(this.values));
      this.runSetup();
      this.refresh(cause === 'reset' ? 'replace' : undefined, undefined, cause);
    });
  }

  subscribe(listener: (view: View[], referenceChange?: ReferenceChange) => void): () => void {
    this.start();
    this.listeners.add(listener);
    listener(this.currentView);
    return () => this.listeners.delete(listener);
  }
  private position(): ReadingPosition {
    return {
      current: this.route,
      props: cloneState(this.props),
      reference: this.browsing.active,
      continuations: Object.fromEntries(
        [...this.frames].map(([key, frame]) => [
          key,
          serializeContinuation(frame, this.layout(frame.fragment), this.clock),
        ]),
      ),
    };
  }
  private snapshot(): Snapshot {
    return {
      ...this.position(),
      state: cloneState(this.values),
      seed: this.seed,
      back: [...this.browsing.back],
      forward: [...this.browsing.forward],
    };
  }
  private trace(type: TraceEvent['type']): void {
    const callback = this.options.onTrace;
    if (!callback) return;
    const event = { type, fragment: this.route, state: cloneState(this.values) };
    this.notifications.push(() => callback(event));
  }

  /** Keep the last committed graph reachable until the entire candidate validates. */
  private perform(kind: CommitKind, execute: (operation: Operation) => void): void {
    try {
      this.lifecycle.run(kind, (operation) => {
        const before = {
          values: this.values,
          seed: this.seed,
          route: this.route,
          props: this.props,
          frames: this.frames,
          setupFrames: this.setupFrames,
          registry: this.registry,
          passageRegistry: this.passageRegistry,
          projection: this.projection,
          activeFlow: this.activeFlow,
          past: this.past.slice(),
          future: this.future.slice(),
          started: this.started,
        };
        const trail = { ...this.browsing, back: this.browsing.back.slice(), forward: this.browsing.forward.slice() };
        const old = [...this.frames.values(), ...this.setupFrames.values()];
        const batch = (this.batch = new FrameBatch(old, this.registry.values()));
        this.notifications = [];
        this.referenceChange = undefined;
        this.frames = new Map(this.frames);
        this.setupFrames = new Map(this.setupFrames);
        this.registry = new Map(this.registry);
        this.passageRegistry = new Map(this.passageRegistry);
        this.values = cloneState(this.values);
        this.steps = 0;
        operation.input = this.inputs.current ?? (kind === 'resume' ? this.activeFlow?.descriptor.key : undefined);
        try {
          execute(operation);
          if (this.pendingRestore) throw new Replacement(this.pendingRestore);
          // Detach every committed leaf from retained JS drafts, including newly assigned objects.
          this.values = cloneState(this.values);
          validateSnapshot(this.snapshot(), (id) => this.resolve(id));
          validatePublishedScopes(this.registry.values());
          const bound = this.inputs.prepare(this.projection, this.frames);
          const live = new Set([...this.frames.values(), ...this.setupFrames.values()]);
          const retired = batch.retired(old, live);
          const change = this.referenceChange;
          const notifications = [
            ...retired.map((frame) => () => disposeFrame(frame)),
            ...this.notifications,
            ...[...this.listeners].map((listener) => () => listener(bound.view, change)),
          ];
          bound.publish();
          this.currentView = bound.view;
          return notifications;
        } catch (error) {
          Object.assign(this, before);
          Object.assign(this.browsing, trail);
          batch.abort();
          throw error;
        } finally {
          this.notifications = [];
          this.batch = undefined;
          this.pendingRestore = undefined;
          this.activeAction = undefined;
          this.pendingRoute = undefined;
          this.skipEnter = false;
          this.restoredContinuations.clear();
        }
      });
    } catch (error) {
      if (!(error instanceof Replacement)) throw error;
      error.restore();
    }
  }

  private restorePosition(position: ReadingPosition): void {
    if (position.reference) this.href(position.current, position.props);
    this.resetFrames();
    this.route = position.current;
    this.props = cloneState(position.props);
    this.restoredContinuations = new Map(Object.entries(cloneState(position.continuations)));
  }
  private restoreTimeline(snapshot: Snapshot): void {
    validateSnapshot(snapshot, (id) => this.resolve(id));
    this.restorePosition(snapshot);
    this.browsing.restore(snapshot);
    this.values = cloneState(snapshot.state);
    this.seed = snapshot.seed;
  }
  private frame(target: AnyFragment, props: FragmentProps, key: string, cause?: RouteCause): Frame {
    // Structural mount keys let repeated Fragment includes keep regions and cleanups isolated.
    let frame = this.frames.get(key);
    if (frame && frame.fragment !== target) {
      this.frames.delete(key);
      frame = undefined;
    }
    if (!frame) {
      invariant(
        this.live || !target.capabilities.includes('live'),
        'CAPABILITY_LIVE',
        `${target.id} requires live rendering.`,
      );
      frame = createFrame(
        `i${this.frameSerial++}:${key}`,
        target,
        props,
        !cause
          ? { kind: 'include' }
          : this.browsing.active
            ? { kind: 'reference' }
            : { kind: 'route', cause: this.skipEnter ? 'restore' : cause },
        key,
      );
      this.batch!.created(frame);
      frame.execution.invalidate = () => {
        this.needsRender = true;
      };
      const restored = this.restoredContinuations.get(key);
      if (restored) {
        invariant(restored.fragment === target.id, 'SAVE_CONTINUATION', `Continuation target changed at ${key}.`);
        frame.passed = new Set(restored.passed);
        frame.execution.restore(restored);
        if (restored.pending)
          frame.pending = this.clock.activate(frame, restored.pending.key, restored.pending.resume, restored.pending);
      }
      this.frames.set(key, frame);
      this.needsRender = true;
    }
    frame.props = props;
    this.visited.add(key);
    if (!frame.entered) {
      frame.entered = true;
      if (frame.mount.kind === 'route' && frame.mount.cause !== 'restore') {
        this.lifecycle.enter(
          Object.freeze({
            passage: target,
            cause: frame.mount.cause,
            props: deepReadonly(props),
            state: this.values,
          }),
        );
      }
      if (!this.skipEnter && target.enter) {
        assertSync(target.enter(this.context(frame, 'enter'), deepReadonly(props)));
        this.trace('enter');
      }
    }
    return frame;
  }
  private renderFrame(frame: Frame): View[] {
    if (this.pendingRoute || this.pendingRestore) return [];
    invariant(this.renderDepth < maxFragmentDepth, 'FRAGMENT_DEPTH', 'Maximum fragment recursion exceeded.');
    this.renderDepth++;
    try {
      frame.declaredRegions.clear();
      const context = this.context(frame, 'render');
      return evaluateRenderInput(
        context,
        assertSync(frame.fragment.render(context, deepReadonly(frame.props))),
        `${frame.key}/flow`,
        this.renderDepth === 1 ? this.policy(frame.fragment).flow.projection : undefined,
      ).view;
    } finally {
      this.renderDepth--;
    }
  }
  #installSuspension(
    frame: Frame,
    key: string,
    request: ResumeCondition | (() => ResumeCondition),
    accept?: (value: Json | undefined, ctx: FragmentContext) => void,
    reading?: 'boundary' | 'end',
  ): boolean {
    safeKey(key);
    if (frame.passed.has(key)) return false;
    const pending = frame.pending?.key === key ? frame.pending : undefined;
    if (pending) checkWaitRequest(pending, request, this.skipEnter);
    const resume = pending?.resume ?? (typeof request === 'function' ? request() : request);
    invariant(!this.settingUp, 'SETUP_SUSPEND', 'Setup passages cannot suspend.');
    if (reading && !accept && resume.type === 'manual') {
      // A keyed list may reorder after completion. Its former last item was already seen.
      if (reading === 'end') {
        frame.passed.add(key);
        return false;
      }
      if (this.policy(frame.fragment).flow.reading === 'continuous') return false;
    }
    if (this.activeFlow === undefined) {
      const descriptor = pending ?? this.clock.activate(frame, key, resume);
      frame.pending = descriptor;
      this.activeFlow = { descriptor, reading: reading === 'boundary', frame, accept };
    }
    return true;
  }
  private context(frame: Frame, phase: EvaluationPhase): FragmentContext {
    return createFragmentContext(this.#contextHooks, frame, phase);
  }

  #updateRegion(frame: Frame, name: string, update: () => void): void {
    invariant(frame.alive, 'INSTANCE_DISPOSED', 'Region owner is no longer mounted.');
    invariant(frame.declaredRegions.has(name), 'REGION_MISSING', 'Region is no longer visible.');
    if (!this.rendering && !this.activeAction) {
      this.perform('presentation', update);
      return;
    }
    update();
  }

  /** Root-scoped lookup. Nested fragment regions stay private to their own context. */
  region(name: string): RegionHandle {
    const root = this.frames.get('root');
    invariant(root, 'NOT_STARTED', 'Start the story first.');
    return this.context(root, 'action').region(name);
  }
  mutate(fn: (state: State) => void): void {
    invariant(this.live, 'CAPABILITY_LIVE', 'Snapshot context does not allow in-place actions.');
    this.transact('action', () => assertSync(fn(this.values)));
  }
  private resumeActive(value?: Json): boolean {
    const active = this.activeFlow;
    if (!active) return false;
    if (value !== undefined) assertJson(value);
    this.transact('resume', () => {
      active.frame.pending = undefined;
      active.frame.passed.add(active.descriptor.key);
      assertSync(
        active.accept?.(value === undefined ? undefined : cloneState(value), this.context(active.frame, 'action')),
      );
      this.activeFlow = undefined;
    });
    return true;
  }

  /** Generate a random number within the specified range, then advance the seed. */
  #random(min: number, max: number): number {
    invariant(
      !this.browsing.active || !this.rendering,
      'REFERENCE_EFFECT',
      'Reference entry cannot consume story randomness.',
    );
    invariant(!this.settingUp, 'SETUP_RANDOM', 'Setup cannot consume story randomness.');
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    return min + Math.floor((this.seed / 4294967296) * (max - min + 1));
  }

  /** Advance the execution step. */
  #step(): void {
    if (++this.steps > (this.options.maxSteps ?? maxSteps))
      throw new GnehError('STEP_LIMIT', 'Execution budget exhausted.');
  }

  /** Resume a manual suspension. */
  advance(value?: Json): boolean {
    if (this.activeFlow?.descriptor.resume.type !== 'manual') return false;
    return this.resumeActive(value);
  }

  /** Deliver a named signal to the active suspension. */
  signal(name: string, value?: Json): boolean {
    const condition = this.activeFlow?.descriptor.resume;
    if (!condition || condition.type !== 'signal' || condition.name !== name) return false;
    if (condition.filter !== undefined && JSON.stringify(condition.filter) !== JSON.stringify(value)) return false;
    return this.resumeActive(value);
  }

  /** Hosts pause active-time waits while their reader is inactive. */
  setActive(active: boolean): void {
    this.lifecycle.assertOpen();
    this.clock.setActive(active);
  }

  tick(token: symbol, now?: number): boolean {
    const active = this.activeFlow?.descriptor;
    if (!active || active.token !== token || active.resume.type !== 'timer') return false;
    const time = this.clock.time(active.resume, now);
    if (!Number.isFinite(time) || time < active.dueAt!) return false;
    return this.resumeActive(time);
  }

  completeTask(token: symbol, value?: Json): boolean {
    const active = this.activeFlow?.descriptor;
    if (!active || active.token !== token || active.resume.type !== 'task') return false;
    return this.resumeActive(value);
  }

  /** A stable internal link. Only declared properties may be exposed in a URL. */
  href(target: string, props: FragmentProps = {}): string {
    const id = this.resolve(target).id;
    invariant(
      this.passageRegistry.has(id),
      'PASSAGE_MISSING',
      'Register the linked passage before creating a reference: ' + id,
    );
    const allowed = this.options.navigation?.referenceProps;
    return referenceURL(id, props, allowed && Object.hasOwn(allowed, id) ? allowed[id] : []);
  }

  get referenceDepth(): number {
    return this.browsing.back.length;
  }
  get referenceHref(): string | undefined {
    return this.browsing.active ? this.href(this.route, this.props) : undefined;
  }
  /** A relative URL on the browsing trail. The story itself has an empty hash. */
  referenceHrefAt(offset: number): string | undefined {
    if (!Number.isSafeInteger(offset)) return;
    if (!offset) return this.referenceHref ?? '';
    const position = (offset < 0 ? this.browsing.back : this.browsing.forward).at(-Math.abs(offset));
    if (!position) return;
    return position.reference ? this.href(position.current, position.props) : '';
  }
  get canBack(): boolean {
    return this.browsing.back.length > 0;
  }
  get canForward(): boolean {
    return this.browsing.forward.length > 0;
  }
  reference(target: string, props: FragmentProps = {}): void {
    const id = this.resolve(target).id;
    this.href(id, props);
    this.browse('push', {
      current: id,
      props: cloneState(props as State),
      continuations: {},
      reference: true,
    });
  }
  back(): boolean {
    if (!this.canBack) return false;
    this.browse('back');
    return true;
  }
  forward(): boolean {
    if (!this.canForward) return false;
    this.browse('forward');
    return true;
  }
  private browse(direction: 'push' | 'back' | 'forward', next?: ReadingPosition): void {
    invariant(
      !this.rendering && !this.activeAction && !this.settingUp,
      'REFERENCE_PHASE',
      'References must be opened outside a render or action.',
    );
    this.start();
    this.perform(direction === 'push' ? 'reference' : direction, () => {
      const location = this.browsing.move(this.position(), direction, next);
      if (direction !== 'push') validatePosition(location, (id) => this.resolve(id));
      this.restorePosition(location);
      this.skipEnter = direction !== 'push';
      this.refresh(direction);
      if (direction !== 'push') this.checkRestoredWait(location, true);
    });
  }

  navigate(target: string | AnyFragment, props: FragmentProps = {}): void {
    const fragment = this.resolve(target);
    this.transact('navigate', () => this.queueRoute(fragment, props));
  }

  private queueRoute(fragment: AnyFragment, props: FragmentProps): void {
    invariant(
      props && typeof props === 'object' && !Array.isArray(props),
      'E_PROPS',
      'Passage props must be an object.',
    );
    const destination = { id: fragment.id, props: cloneState(props as State) };
    this.register(fragment);
    this.pendingRoute = destination;
  }

  private followRoute(): boolean {
    const next = this.pendingRoute;
    if (!next) return false;
    this.pendingRoute = undefined;
    this.browsing.clear();
    this.route = next.id;
    this.props = next.props;
    this.resetFrames();
    return true;
  }

  #performNavigation(
    target: string | AnyFragment,
    props: FragmentProps = {},
    frame: Frame | undefined,
    phase: EvaluationPhase,
  ): void {
    invariant(!this.settingUp, 'SETUP_NAVIGATION', 'Setup passages cannot navigate.');
    const fragment = this.resolve(target, frame);
    if (this.rendering && phase === 'enter') {
      invariant(!this.browsing.active, 'REFERENCE_EFFECT', 'Reference entry cannot redirect the story.');
      this.queueRoute(fragment, props);
      return;
    }
    this.navigate(fragment, props as FragmentProps);
  }

  #deferEntry(frame: Frame, key: string): boolean {
    const boundary = 'entry:' + key;
    if (!this.skipEnter && frame.pending?.key !== boundary) return false;
    return this.#installSuspension(frame, boundary, { type: 'manual' });
  }

  #include(target: string | AnyFragment, props: object, frame: Frame, key: string): View[] {
    const fragment = this.resolve(target, frame);
    const path = `${frame.key}/${key}`;
    // A new child must not be marked entered before its actual enter callback runs.
    if (fragment.enter && !this.restoredContinuations.has(path) && this.#deferEntry(frame, 'include:' + path))
      return [];
    const child = this.frame(fragment, props as FragmentProps, path);
    return this.renderFrame(child);
  }

  #publish(name: string, value: unknown): void {
    safeKey(name);
    invariant(
      !this.browsing.active || this.settingUp,
      'REFERENCE_EFFECT',
      'A reference cannot publish story bindings.',
    );
    this.registry.set(name, value);
  }

  private transact(type: 'action' | 'navigate' | 'resume' | 'decision', action: () => void): void {
    invariant(
      !this.rendering && !this.settingUp,
      'RENDER_EFFECT',
      'Navigation and mutations cannot occur while rendering.',
    );
    if (this.activeAction) {
      assertSync(action());
      return;
    }
    this.start();
    this.perform(type === 'navigate' ? 'decision' : type, (operation) => {
      const before = this.snapshot();
      const { checkpoints } = this.policy(this.resolve(this.route));
      const readingReference = type === 'resume' && before.reference && this.activeFlow?.reading;
      const draft = { missedTraversal: false };
      this.activeAction = draft;
      assertSync(action());
      this.values = cloneState(this.values);
      this.activeAction = undefined;
      if (this.pendingRestore) return;
      const decision = this.followRoute();
      this.refresh(decision ? 'replace' : undefined, (navigated) => {
        const kind = navigated || type === 'navigate' ? 'decision' : type;
        operation.kind = kind;
        if (kind === 'action' && draft.missedTraversal && JSON.stringify(before) === JSON.stringify(this.snapshot()))
          return;
        const limit = this.options.history?.limit ?? 100;
        if (checkpoints.includes(kind) && limit > 0) {
          operation.checkpoint = true;
          this.past.push(before);
          if (this.past.length > limit) this.past.shift();
        } else if (readingReference && kind === 'resume') return;
        this.future = [];
      });
      this.trace(type === 'decision' ? 'action' : type);
    });
  }
  private refresh(
    referenceChange?: ReferenceChange,
    commit?: (navigated: boolean) => void,
    cause: RouteCause = 'navigate',
  ): void {
    if (this.rendering) return;
    this.rendering = true;
    this.activeFlow = undefined;
    try {
      // Settle new mounts, effects and region changes before publishing any inputs.
      let iteration = 0;
      do {
        // A settling pass supersedes the previous pass's frontier descriptor.
        // Passed keys live on the frame; the active descriptor is render-derived.
        this.activeFlow = undefined;
        this.needsRender = false;
        this.visited.clear();
        const root = this.frame(this.resolve(this.route), this.props, 'root', cause);
        this.projection = this.renderFrame(root);
        if (this.pendingRestore) break;
        if (this.followRoute()) {
          referenceChange = 'replace';
          cause = 'redirect';
          this.needsRender = true;
        }
        invariant(++iteration <= 16, 'MOUNT_LOOP', 'Fragment initialization did not settle.');
      } while (this.needsRender);
      for (const [key, frame] of this.frames) {
        if (!this.visited.has(key)) this.frames.delete(key);
        else if (frame !== this.pendingFrame()) frame.pending = undefined;
      }
      this.restoredContinuations.clear();
      assertJson(this.values);
    } catch (error) {
      if (this.browsing.active && error instanceof GnehError && error.code === 'READ_ONLY')
        throw new GnehError(
          'REFERENCE_EFFECT',
          'Reference entry cannot change story state. Use a decision or a reader action.',
          error.span,
        );
      throw error;
    } finally {
      this.rendering = false;
      this.skipEnter = false;
    }
    if (this.pendingRestore) return;
    commit?.(referenceChange === 'replace');
    this.trace('render');
    this.referenceChange = referenceChange;
  }
  private pendingFrame(): Frame | undefined {
    return this.activeFlow?.frame;
  }

  private resetFrames(): void {
    this.frames.clear();
    this.activeFlow = undefined;
    this.restoredContinuations.clear();
  }

  /** Repeatable installation runs against a read-only world, including after loading. */
  private runSetup(): void {
    this.setupFrames.clear();
    this.settingUp = true;
    try {
      for (const passage of this.setup) {
        const frame = createFrame('setup:' + passage.id, passage, {}, { kind: 'setup' });
        this.batch!.created(frame);
        this.setupFrames.set(passage.id, frame);
        const ctx = this.context(frame, 'enter');
        assertSync(passage.enter?.(ctx, {}));
        assertSync(passage.render(ctx, {}));
      }
    } finally {
      this.settingUp = false;
    }
  }
  private restoreSnapshot(snapshot: Snapshot): void {
    this.restoreTimeline(snapshot);
    this.rebuild(snapshot);
  }
  private rebuild(snapshot: Snapshot): void {
    this.skipEnter = true;
    this.refresh('replace');
    this.checkRestoredWait(snapshot, false);
    this.trace('restore');
  }
  private checkRestoredWait(position: ReadingPosition, browsing: boolean): void {
    for (const [path, saved] of Object.entries(position.continuations)) {
      if (!saved.pending) continue;
      const frame = this.frames.get(path);
      if (becameEmpty(saved, frame?.execution)) continue;
      // Browsing also allows an implicit group of navigation choices to disappear.
      if (browsing && saved.pending.resume.type === 'decision') continue;
      invariant(frame?.pending?.key === saved.pending.key, 'SAVE_WAIT', 'Saved wait is no longer reachable at ' + path);
    }
  }
  // Host operations such as (link-undo:) and (load-game:) can be invoked
  // inside an action or entry effect. Finish that walk before replacing its
  // frames. The restore itself owns the history stacks and the notification.
  private deferRestore(operation: () => void): boolean {
    invariant(!this.settingUp && !this.skipEnter, 'RESTORE_PHASE', 'Cannot restore while rebuilding a story.');
    if (!this.rendering && !this.activeAction) return false;
    this.pendingRestore = operation;
    return true;
  }
  private traverse(direction: 'undo' | 'redo'): boolean {
    const undo = direction === 'undo';
    if (!(undo ? this.canUndo : this.canRedo)) {
      if (this.activeAction) this.activeAction.missedTraversal = true;
      return false;
    }
    if (this.deferRestore(() => this.traverse(direction))) return true;
    this.perform(direction, () => {
      const from = undo ? this.past : this.future;
      const to = undo ? this.future : this.past;
      to.push(this.snapshot());
      if (to.length > (this.options.history?.limit ?? 100)) to.shift();
      this.restoreSnapshot(from.pop()!);
    });
    return true;
  }
  undo(): boolean {
    return this.traverse('undo');
  }
  redo(): boolean {
    return this.traverse('redo');
  }
  save(): string {
    invariant(!this.lifecycle.transaction, 'SAVE_PHASE', 'Save a committed position using afterCommit.');
    this.start();
    const data: SaveData = {
      abi: ABI_VERSION,
      storyId: this.work?.id,
      saveVersion: this.work?.saveVersion ?? 1,
      executionKey: this.executionKey,
      present: this.snapshot(),
      past: this.past,
      future: this.future,
    };
    return JSON.stringify(data);
  }
  load(source: string, options: LoadOptions = {}): void {
    if (this.deferRestore(() => this.load(source, options))) return;
    this.perform('load', () => {
      const data = readSave(source, this.work, options);
      this.past = boundedHistory(data.past, this.options.history?.limit);
      this.future = boundedHistory(data.future, this.options.history?.limit);
      this.restoreTimeline(data.present);
      this.started = true;
      this.registry.clear();
      this.runSetup();
      this.rebuild(data.present);
    });
  }
  reset(): void {
    if (!this.deferRestore(() => this.reset())) this.newGame('reset');
  }
  get registrations(): ReadonlyMap<string, unknown> {
    return new Map(this.registry);
  }
  dispose(): void {
    this.lifecycle.dispose(() => {
      this.started = false;
      this.inputs.clear();
      for (const frame of [...this.frames.values(), ...this.setupFrames.values()]) disposeFrame(frame);
      this.resetFrames();
      this.setupFrames.clear();
      this.registry.clear();
      this.restoredContinuations.clear();
      this.activeFlow = undefined;
      this.listeners.clear();
      this.projection = [];
      this.currentView = [];
    });
  }
}
