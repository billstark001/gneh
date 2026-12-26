/* oxlint-disable max-lines -- lifecycle, continuation, and transaction invariants stay in one kernel. */
/** Renderer-neutral story kernel, lifecycle, history and regions. */
import {
  ABI_VERSION,
  GnehError,
  assertJson,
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
import { StoryLifecycle } from './lifecycle.js';
import { resolveBehavior, executionKey, type ResolvedBehavior } from './behavior.js';
import { referenceURL, ReferenceHistory } from './references.js';
import { deepReadonly } from '../internal/readonly.js';
import { evaluateRenderInput } from './render.js';
import { createCheckpoint, type RuntimeCheckpoint } from './transaction.js';
import { isPassage } from '../definitions/fragment.js';
import { initializeStoryInput } from './catalog.js';
import { createFrame, disposeFrame } from './frames.js';
import { boundedHistory, readSave, resolveWork, serializeContinuation, validateSnapshot } from './persistence.js';
import type {
  ActiveSuspension,
  ContinuationSnapshot,
  SaveData,
  Snapshot,
  StoryOptions,
  TraceEvent,
  CommitEvent,
  RouteEnterEvent,
  Passage,
  PassageSet,
  ReadingPosition,
  ReferenceChange,
  WorkDefinition,
} from '../api-types.js';
import type { Frame } from './frames.js';
import { createFragmentContext, type ContextRuntimeHooks } from './context.js';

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
  private readonly lifecycle = new StoryLifecycle((kind) => ({
    kind,
    current: this.route,
    reference: this.browsing.active,
    state: this.state,
  }));

  private readonly passageRegistry = new Map<string, AnyFragment>();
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
  private currentView: View[] = [];
  private steps = 0;
  private frameSerial = 0;
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  private activeAction?: { missedTraversal: boolean };
  private rendering = false;
  private started = false;
  private skipEnter = false;
  private newFrames = false;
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
    const plans = new Map<string, string[]>();
    for (const id of [...this.passageRegistry.keys()].sort()) {
      const key = executionKey(this.policy(this.resolve(id)));
      if (!plans.has(key)) plans.set(key, []);
      plans.get(key)!.push(id);
    }
    this.executionKey = JSON.stringify([...plans]);
    this.seed = (options.seed ?? 123456789) >>> 0;
    const host = this.options.host;
    this.#contextHooks = {
      live: this.live,
      behavior: (frame) => this.policy(frame.fragment),
      referenceId: (target, frame) => this.resolve(target, frame).id,
      href: (target, props) => this.href(target, props),
      reference: (target, props) => this.reference(target, props),
      wikify: this.options.wikify,
      state: (phase) =>
        phase === 'render' || (phase === 'enter' && this.browsing.active && !this.settingUp)
          ? deepReadonly(this.values)
          : this.values,
      restoring: () => this.skipEnter,
      suspended: () => !!(this.activeFlow || this.pendingRoute || this.pendingRestore),
      bindings: () => ({ ...this.options.bindings, ...Object.fromEntries(this.registry) }),
      step: () => this.#step(),
      random: (min, max) => this.#random(min, max),
      navigate: (target, props, frame, phase) => this.#performNavigation(target, props, frame, phase),
      mutate: (fn) => this.mutate(fn),
      installSuspension: (...args) => this.#installSuspension(...args),
      dispatch: (action) => this.transact('action', action),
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

  start(): this {
    this.lifecycle.assertOpen();
    if (!this.started) {
      this.lifecycle.run('start', () => {
        const before = this.snapshot();
        let previousSetupFrames: Map<string, Frame> | undefined;
        this.started = true;
        try {
          this.registry.clear();
          previousSetupFrames = this.runSetup();
          this.refresh(undefined, undefined, 'start');
          this.commitSetupFrames(previousSetupFrames);
        } catch (error) {
          this.rollbackSetupFrames(previousSetupFrames);
          this.resetFrames();
          this.route = before.current;
          this.props = cloneState(before.props);
          this.values = before.state;
          this.seed = before.seed;
          this.pendingRoute = undefined;
          this.pendingRestore = undefined;
          this.renderDepth = 0;
          this.started = false;
          this.registry.clear();
          this.resetSetupFrames();
          throw error;
        }
      });
    }
    return this;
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
        [...this.frames.entries()]
          .map(([key, frame]) => [key, serializeContinuation(frame)] as const)
          .filter((entry): entry is readonly [string, ContinuationSnapshot] => entry[1] !== undefined),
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
    this.options.onTrace?.({ type, fragment: this.route, state: cloneState(this.values) });
  }
  private checkpoint(snapshot = this.snapshot()): RuntimeCheckpoint {
    return createCheckpoint(snapshot, this.past, this.future, this.registry, this.started);
  }
  private restorePosition(position: ReadingPosition): void {
    this.resetFrames();
    this.route = position.current;
    this.props = cloneState(position.props);
    this.restoredContinuations = new Map(Object.entries(cloneState(position.continuations)));
  }
  private restoreTimeline(snapshot: Snapshot): void {
    this.restorePosition(snapshot);
    this.browsing.restore(snapshot);
    this.values = cloneState(snapshot.state);
    this.seed = snapshot.seed;
  }
  private rollback(checkpoint: RuntimeCheckpoint, traceRestore = false): void {
    this.pendingRoute = undefined;
    this.pendingRestore = undefined;
    this.restoreTimeline(checkpoint.snapshot);
    this.past = checkpoint.past;
    this.future = checkpoint.future;
    this.registry = checkpoint.registry;
    this.started = checkpoint.started;
    if (checkpoint.started) {
      this.skipEnter = true;
      this.refresh();
      if (traceRestore) this.trace('restore');
    } else {
      this.skipEnter = false;
      this.currentView = [];
    }
  }
  private frame(target: AnyFragment, props: FragmentProps, key: string, cause?: RouteCause): Frame {
    // Structural mount keys let repeated Fragment includes keep regions and cleanups isolated.
    let frame = this.frames.get(key);
    if (frame && frame.fragment !== target) {
      disposeFrame(frame);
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
      const restored = this.restoredContinuations.get(key);
      if (restored) {
        invariant(restored.fragment === target.id, 'SAVE_CONTINUATION', `Continuation target changed at ${key}.`);
        frame.passed = new Set(restored.passed);
        for (const [localKey, value] of Object.entries(restored.locals)) frame.locals.set(localKey, cloneState(value));
        frame.restoredScopes = new Map(
          Object.entries(restored.scopes).map(([scopeKey, value]) => [scopeKey, cloneState(value)]),
        );
      }
      this.frames.set(key, frame);
      this.newFrames = true;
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
        target.enter(this.context(frame, 'enter'), props);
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
        frame.fragment.render(context, deepReadonly(frame.props)),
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
    resume: ResumeCondition,
    accept?: (value: Json | undefined, ctx: FragmentContext) => void,
    reading?: 'boundary' | 'end',
  ): boolean {
    safeKey(key);
    assertJson(resume);
    if (resume.type === 'timer')
      invariant(
        Number.isFinite(resume.durationMs) && resume.durationMs >= 0,
        'SUSPEND_TIMER',
        'Timer duration must be a finite non-negative number.',
      );
    invariant(!this.settingUp, 'SETUP_SUSPEND', 'Setup passages cannot suspend.');
    if (reading && !accept && resume.type === 'manual') {
      // A keyed list may reorder after completion. Its former last item was already seen.
      if (reading === 'end') frame.passed.add(key);
      if (this.policy(frame.fragment).flow.reading === 'continuous') return false;
    }
    if (frame.passed.has(key)) return false;
    if (!this.activeFlow) {
      const timer =
        resume.type === 'timer'
          ? (() => {
              const timerKey = `suspension:timer:${key}`;
              const startedAt = frame.locals.has(timerKey)
                ? (frame.locals.get(timerKey) as number)
                : (this.options.now?.() ?? Date.now());
              frame.locals.set(timerKey, startedAt);
              return { startedAt, dueAt: startedAt + resume.durationMs };
            })()
          : {};
      const descriptor: ActiveSuspension = {
        key,
        fragment: frame.fragment.id,
        instanceId: frame.id,
        resume: cloneState(resume),
        ...timer,
      };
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
    update();
    if (this.rendering) this.newFrames = true;
    else if (!this.activeAction) this.refresh();
  }

  /** Root-scoped lookup. Nested fragment regions stay private to their own context. */
  region(name: string): RegionHandle {
    const root = this.frames.get('root');
    invariant(root, 'NOT_STARTED', 'Start the story first.');
    return this.context(root, 'action').region(name);
  }
  mutate(fn: (state: State) => void): void {
    invariant(this.live, 'CAPABILITY_LIVE', 'Snapshot context does not allow in-place actions.');
    this.transact('action', () => fn(this.values));
  }
  private resumeActive(value?: Json): boolean {
    const active = this.activeFlow;
    if (!active) return false;
    if (value !== undefined) assertJson(value);
    this.transact('resume', () => {
      active.frame.passed.add(active.descriptor.key);
      active.accept?.(value === undefined ? undefined : cloneState(value), this.context(active.frame, 'action'));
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

  /** Resume a timer suspension once the injected clock reaches its deadline. */
  tick(now = this.options.now?.() ?? Date.now()): boolean {
    const active = this.activeFlow?.descriptor;
    if (!active || active.resume.type !== 'timer' || active.dueAt === undefined || now < active.dueAt) return false;
    return this.resumeActive(now);
  }

  /** Complete an application-owned task suspension with a JSON result. */
  completeTask(operation: string, value?: Json): boolean {
    const condition = this.activeFlow?.descriptor.resume;
    if (!condition || condition.type !== 'task' || condition.operation !== operation) return false;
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
    this.lifecycle.run(direction === 'push' ? 'reference' : direction, () => {
      const rollback = this.checkpoint();
      try {
        const { current, props, reference, continuations } = rollback.snapshot;
        const location = this.browsing.move({ current, props, reference, continuations }, direction, next);
        this.restorePosition(location);
        this.skipEnter = direction !== 'push';
        this.refresh(direction);
      } catch (error) {
        this.rollback(rollback);
        throw error;
      }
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

  #include(target: string | AnyFragment, props: object, frame: Frame, key: string): View[] {
    const fragment = this.resolve(target, frame);
    const child = this.frame(fragment, props as FragmentProps, `${frame.key}/${key}`);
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

  private transact(type: 'action' | 'navigate' | 'resume', action: () => void): void {
    invariant(
      !this.rendering && !this.settingUp,
      'RENDER_EFFECT',
      'Navigation and mutations cannot occur while rendering.',
    );
    if (this.activeAction) {
      action();
      return;
    }
    this.start();
    this.lifecycle.run(type === 'navigate' ? 'decision' : type, (operation) => {
      // Copy-on-transaction isolates changes; failure restores state, RNG, and both histories.
      const before = this.snapshot();
      const rollback = this.checkpoint(before);
      const { checkpoints } = this.policy(this.resolve(this.route));
      const readingReference = type === 'resume' && before.reference && this.activeFlow?.reading;
      this.values = cloneState(this.values);
      this.steps = 0;
      const draft = { missedTraversal: false };
      this.activeAction = draft;
      try {
        action();
        assertJson(this.values);
        this.activeAction = undefined;
        if (this.flushRestore()) return;
        const decision = this.followRoute();
        // A resume or action may reach an authored redirect during evaluation.
        // Classify the entire transaction only once the destination has settled.
        this.refresh(decision ? 'replace' : undefined, (navigated) => {
          const kind = navigated || type === 'navigate' ? 'decision' : type;
          operation.kind = kind;
          // An unavailable Undo button alone must not create its own undo point.
          // Other edits in the same action still settle and branch normally.
          if (kind === 'action' && draft.missedTraversal && JSON.stringify(before) === JSON.stringify(this.snapshot()))
            return;
          if (checkpoints.includes(kind)) {
            this.past.push(before);
            if (this.past.length > (this.options.history?.limit ?? 100)) this.past.shift();
          } else if (readingReference && kind === 'resume') return;
          this.future = [];
        });
        this.trace(type);
      } catch (error) {
        this.activeAction = undefined;
        this.rollback(rollback, true);
        throw error;
      }
    });
  }
  private refresh(
    referenceChange?: ReferenceChange,
    commit?: (navigated: boolean) => void,
    cause: RouteCause = 'navigate',
  ): void {
    if (this.rendering) return;
    const oldRegistry = new Map(this.registry);
    this.rendering = true;
    this.activeFlow = undefined;
    this.steps = 0;
    try {
      // A render can discover a new child or apply a source-order region change.
      // Re-render until those one-shot effects settle, then sweep dead frames.
      let iteration = 0;
      do {
        // A settling pass supersedes the previous pass's frontier descriptor.
        // Passed keys live on the frame; the active descriptor is render-derived.
        this.activeFlow = undefined;
        this.newFrames = false;
        this.visited.clear();
        const root = this.frame(this.resolve(this.route), this.props, 'root', cause);
        this.currentView = this.renderFrame(root);
        if (this.pendingRestore) break;
        if (this.followRoute()) {
          referenceChange = 'replace';
          cause = 'redirect';
          this.newFrames = true;
        }
        invariant(++iteration <= 16, 'MOUNT_LOOP', 'Fragment initialization did not settle.');
      } while (this.newFrames);
      for (const [key, frame] of this.frames)
        if (!this.visited.has(key)) {
          disposeFrame(frame);
          this.frames.delete(key);
        }
      this.restoredContinuations.clear();
      assertJson(this.values);
    } catch (error) {
      this.registry = oldRegistry;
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
    if (this.flushRestore()) return;
    commit?.(referenceChange === 'replace');
    this.trace('render');
    for (const listener of this.listeners) listener(this.currentView, referenceChange);
  }
  private resetFrames(): void {
    for (const frame of this.frames.values()) disposeFrame(frame);
    this.frames.clear();
    this.activeFlow = undefined;
  }
  private resetSetupFrames(): void {
    for (const frame of this.setupFrames.values()) disposeFrame(frame);
    this.setupFrames.clear();
  }
  private commitSetupFrames(previous: Map<string, Frame> | undefined): void {
    if (previous) for (const frame of previous.values()) disposeFrame(frame);
  }
  private rollbackSetupFrames(previous: Map<string, Frame> | undefined): void {
    if (!previous) return;
    this.resetSetupFrames();
    this.setupFrames = previous;
  }
  private runSetup(): Map<string, Frame> | undefined {
    if (!this.setup.length) return undefined;
    const beforeState = cloneState(this.values);
    const beforeRegistry = new Map(this.registry);
    const previousFrames = this.setupFrames;
    const nextFrames = new Map<string, Frame>();
    this.values = cloneState(this.values);
    this.setupFrames = nextFrames;
    this.settingUp = true;
    try {
      for (const passage of this.setup) {
        const frame = createFrame(`setup:${passage.id}`, passage, {}, { kind: 'setup' });
        this.setupFrames.set(passage.id, frame);
        passage.enter?.(this.context(frame, 'enter'), {});
        passage.render(this.context(frame, 'enter'), {});
      }
      assertJson(this.values);
      return previousFrames;
    } catch (error) {
      this.values = beforeState;
      this.registry = beforeRegistry;
      for (const frame of nextFrames.values()) disposeFrame(frame);
      this.setupFrames = previousFrames;
      throw error;
    } finally {
      this.settingUp = false;
    }
  }
  private restoreSnapshot(snapshot: Snapshot): void {
    validateSnapshot(snapshot, (id) => this.resolve(id));
    this.restoreTimeline(snapshot);
    // Restoration recreates view-local frames, but must not replay semantic entry
    // effects that are already represented by the restored persistent state.
    this.skipEnter = true;
    this.refresh('replace');
    this.trace('restore');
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
  private flushRestore(): boolean {
    const restore = this.pendingRestore;
    if (!restore) return false;
    this.pendingRestore = undefined;
    this.pendingRoute = undefined;
    this.lifecycle.supersede();
    restore();
    return true;
  }
  private traverse(from: Snapshot[], to: Snapshot[]): boolean {
    if (!from.length) {
      if (this.activeAction) this.activeAction.missedTraversal = true;
      return false;
    }
    if (this.deferRestore(() => this.traverse(from, to))) return true;
    return this.lifecycle.run(from === this.past ? 'undo' : 'redo', () => {
      const rollback = this.checkpoint();
      try {
        const target = from.pop()!;
        to.push(rollback.snapshot);
        if (to.length > (this.options.history?.limit ?? 100)) to.shift();
        this.restoreSnapshot(target);
        return true;
      } catch (error) {
        this.rollback(rollback);
        throw error;
      }
    });
  }
  undo(): boolean {
    return this.traverse(this.past, this.future);
  }
  redo(): boolean {
    return this.traverse(this.future, this.past);
  }
  save(): string {
    if (!this.settingUp) this.start();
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
  load(source: string): void {
    if (this.deferRestore(() => this.load(source))) return;
    const data = readSave(source, this.executionKey, this.work, (id) => this.resolve(id));
    for (const snapshot of [...data.past, data.present, ...data.future])
      for (const position of [snapshot, ...snapshot.back, ...snapshot.forward])
        if (position.reference) this.href(position.current, position.props);
    this.lifecycle.run('load', () => {
      const rollback = this.checkpoint();
      let previousSetupFrames: Map<string, Frame> | undefined;
      try {
        this.past = boundedHistory(data.past, this.options.history?.limit);
        this.future = boundedHistory(data.future, this.options.history?.limit);
        this.restoreTimeline(data.present);
        this.started = true;
        this.registry.clear();
        previousSetupFrames = this.runSetup();
        this.skipEnter = true;
        this.refresh('replace');
        this.trace('restore');
        this.commitSetupFrames(previousSetupFrames);
      } catch (error) {
        this.rollbackSetupFrames(previousSetupFrames);
        this.rollback(rollback);
        throw error;
      }
    });
  }
  reset(): void {
    if (this.deferRestore(() => this.reset())) return;
    this.lifecycle.run('reset', () => {
      const rollback = this.checkpoint();
      let previousSetupFrames: Map<string, Frame> | undefined;
      try {
        this.started = true;
        this.browsing.clear();
        this.route = this.initialRoute;
        this.props = {};
        this.values = cloneState(this.initialState);
        this.seed = (this.options.seed ?? 123456789) >>> 0;
        this.past = [];
        this.future = [];
        this.registry.clear();
        this.resetFrames();
        this.restoredContinuations.clear();
        previousSetupFrames = this.runSetup();
        this.refresh('replace', undefined, 'reset');
        this.commitSetupFrames(previousSetupFrames);
      } catch (error) {
        this.rollbackSetupFrames(previousSetupFrames);
        this.rollback(rollback);
        throw error;
      }
    });
  }
  get registrations(): ReadonlyMap<string, unknown> {
    return new Map(this.registry);
  }
  dispose(): void {
    this.lifecycle.dispose(() => {
      this.started = false;
      this.resetFrames();
      this.resetSetupFrames();
      this.registry.clear();
      this.restoredContinuations.clear();
      this.activeFlow = undefined;
      this.listeners.clear();
      this.currentView = [];
    });
  }
}
