import type {
  ABI_VERSION,
  AnyFragment,
  RouteCause,
  CallablePhase,
  Dialect,
  Fragment,
  FragmentContext,
  FragmentProps,
  Json,
  Metadata,
  NavigationIntent,
  ResolvedFlow,
  PassageIR,
  RenderInput,
  ResumeCondition,
  RuntimeExtension,
  State,
  Scalar,
  View,
} from '@gneh/core';
import type { Story } from './story/story.js';
import type { authoredCallableBrand, passageBrand, passageSetBrand } from './brands.js';

export interface FragmentDefinition<P extends object> {
  id: string;
  metadata?: Metadata;
  capabilities?: string[];
  bindings?: Readonly<Record<string, unknown>>;
  ir?: PassageIR;
  enter?: (ctx: FragmentContext, props: P) => void;
  render: (ctx: FragmentContext, props: P) => RenderInput;
}

export interface PassageDefinition<P extends object> extends FragmentDefinition<P> {
  name?: string;
}

export interface Passage<P extends object = FragmentProps> extends Fragment<P> {
  readonly [passageBrand]: true;
}

export type PassageRecord = Readonly<Record<string, Passage>>;

export type PassageSet = PassageRecord & { readonly [passageSetBrand]: true };

export type PassageInput = Passage | PassageSet | PassageRecord;

export interface PassageSetDefinition {
  passages: PassageInput | readonly PassageInput[];
  setup?: readonly (Passage | string)[];
}

type ReadonlyJson = Scalar | readonly ReadonlyJson[] | { readonly [key: string]: ReadonlyJson };

/** A value always receives read access, even within an action or a materialized block. */
export interface ValueContext {
  readonly phase: 'value';
  readonly state: Readonly<Record<string, ReadonlyJson>>;
}

export type ActionContext = Pick<
  FragmentContext,
  'state' | 'random' | 'navigate' | 'host' | 'afterCommit' | 'slot' | 'setSlot' | 'deleteSlot'
> & { readonly phase: 'effect' };

export interface ViewContext extends Pick<FragmentContext, 'link' | 'include' | 'slot'> {
  readonly phase: 'view';
  readonly state: Readonly<Record<string, ReadonlyJson>>;
  /** Evaluate caller-owned content lazily. Repeated insertions require distinct keys. */
  children(key?: string | number): View[];
  dispatch(action: (ctx: ActionContext) => void): void;
}

export interface AuthoredCallable<P extends CallablePhase = CallablePhase> {
  readonly kind: 'gneh.authored-callable';
  readonly phase: P;
  readonly [authoredCallableBrand]: true;
  readonly invoke: (...args: unknown[]) => unknown;
}

export interface ModuleBindingCell {
  get(): unknown;
  set(value: unknown): void;
}

export type ReferenceChange = 'push' | 'back' | 'forward' | 'replace';

export interface ReadingPosition {
  current: string;
  props: Record<string, Json>;
  reference: boolean;
  continuations: Record<string, ContinuationSnapshot>;
}

export interface Snapshot extends ReadingPosition {
  back: ReadingPosition[];
  forward: ReadingPosition[];
  state: State;
  seed: number;
}

export interface ContinuationSnapshot {
  fragment: string;
  passed: string[];
  /** Informational layout at capture time. Restoration checks the reached instructions. */
  layout?: string;
  effects: string[];
  slots: State;
  internal: State;
  pending?: PendingWait;
  scopes: Record<string, State>;
}

export interface SaveData {
  abi: typeof ABI_VERSION;
  /** Stable application-supplied work ID, absent for anonymous stories. */
  storyId?: string;
  /** Resolved application save schema version. */
  saveVersion: number;
  /** Informational reading settings and setup layout at capture time. */
  executionKey?: string;
  present: Snapshot;
  past: Snapshot[];
  future: Snapshot[];
}

export interface LoadOptions {
  /** Synchronously edit a private save draft once when loading an older version of this work. */
  upgrade?: (draft: SaveData, oldVersion: number, newVersion: number) => void;
}

export interface TraceEvent {
  type: 'enter' | 'render' | 'action' | 'navigate' | 'resume' | 'restore';
  fragment: string;
  state?: State;
}

export type CheckpointKind = 'decision' | 'action' | 'resume';

export interface RouteEnterEvent {
  readonly passage: AnyFragment;
  readonly props: Readonly<FragmentProps>;
  readonly cause: RouteCause;
  /** Mutable only during synchronous entry. */
  readonly state: State;
}

export type CommitKind =
  | 'presentation'
  | CheckpointKind
  | 'start'
  | 'reset'
  | 'load'
  | 'undo'
  | 'redo'
  | 'reference'
  | 'back'
  | 'forward';

export interface CommitEvent {
  readonly sequence: number;
  readonly routes: readonly string[];
  readonly input?: string;
  readonly checkpoint: boolean;
  readonly kind: CommitKind;
  readonly current: string;
  readonly reference: boolean;
  readonly state: Readonly<State>;
}

export interface Behavior {
  flow?: Partial<ResolvedFlow>;
  navigation?: {
    defaultIntent?: NavigationIntent;
    /** Only explicitly listed JSON props can be encoded in a reference URL. */
    referenceProps?: Readonly<Record<string, readonly string[]>>;
  };
  history?: {
    checkpoints?: readonly CheckpointKind[];
    limit?: number;
  };
}

/** A synchronous operation's capability to schedule irreversible work. */
export interface Transaction {
  /** Enqueue a callback while this operation is active. A replacement or rollback cancels it. */
  afterCommit(callback: () => void): void;
}

export interface WorkDefinition {
  /** Stable across compatible releases of one work. */
  id: string;
  /** Positive safe integer. Defaults to 1. */
  saveVersion?: number;
}

export interface StoryOptions extends Behavior {
  /** Initialize the world on start and reset, never during reconstruction. */
  initialize?: (state: State) => void;
  /** Application identity shared by every entry point of this work. */
  work?: WorkDefinition;
  /** Initial passage id; required when a PassageSet has no unique `[start]` passage. */
  entry?: string;
  /** JSON state merged over StoryIR defaults, or used as the initial state for a PassageSet. */
  state?: State;
  /** Enable actions and mutable regions; set false for deterministic snapshot rendering. Defaults to true. */
  live?: boolean;
  /** Evaluation steps allowed per transaction or render pass. Defaults to 100,000. */
  maxSteps?: number;
  /** Explicit data-mode imports keyed by module ID, then by the local import name. */
  imports?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** Trusted application values and Fragment bindings exposed to portable expressions. */
  bindings?: Record<string, unknown>;
  /** Phase-declared implementations for `invoke` nodes required by compiled story IR. */
  runtimeExtensions?: Readonly<Record<string, RuntimeExtension>>;
  /** Unsigned 32-bit initial state for deterministic effect-time randomness. */
  seed?: number;
  /** Receives cloned state snapshots for lifecycle tracing. */
  onTrace?: (event: TraceEvent) => void;
  /** Optional trusted compiler bridge used by explicit runtime wikification features. */
  wikify?: (source: string, dialect?: Dialect) => Fragment;
  /** Injectable wall clock used by timer suspensions. Defaults to Date.now. */
  now?: () => number;
  /** Renderer/application-owned effects. The story kernel never reaches for DOM or browser globals. */
  host?: (operation: string, args: readonly unknown[], story: Story, tx?: Transaction) => unknown;
}

export interface PendingWait {
  key: string;
  resume: ResumeCondition;
  deadline?: number;
  remaining?: number;
}

export interface ActiveSuspension {
  /** Unforgeable, specific to the current activation, never persisted. */
  readonly token: symbol;
  readonly key: string;
  readonly fragment: string;
  readonly instanceId: string;
  readonly resume: ResumeCondition;
  readonly startedAt?: number;
  readonly dueAt?: number;
}
