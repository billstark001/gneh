import type { Diagnostic, Span } from './errors.js';
import type { Json, State } from './json.js';
import type { BindingPattern, ExpressionNode } from 'pure-expr';

export const ABI_VERSION = 2 as const;

export interface Expression {
  ast: ExpressionNode;
  source: string;
  span: Span;
}

export type InvocationPhase = 'view' | 'effect';

export type CallablePhase = InvocationPhase | 'value';

export interface ValueCallableBodyIR {
  effects: EffectNode[];
  result: Expression;
}

interface CallableDeclaration {
  /** Unique within the owning passage, independent of source file and prose offsets. */
  id: string;
  capture: 'lexical' | { kind: 'story'; names: string[] };
  name?: string;
  params: BindingPattern[];
  source: string;
  span: Span;
  /** Unbounded declarations escape only after their source-order declaration runs. */
  escape?: 'publish' | 'export';
}

export type CallableIR = CallableDeclaration &
  (
    | { phase: 'value'; body: ValueCallableBodyIR }
    | { phase: 'view'; body: StoryNode[] }
    | { phase: 'effect'; body: EffectNode[] }
  );

/**
 * Portable instance of a story-captured declaration. The declaration remains in the installed work.
 * Lexically captured closures have no JSON representation.
 */
export type CallableReference = {
  readonly kind: 'gneh.callable-ref';
  readonly passage: string;
  readonly declaration: string;
  readonly captures: State;
};

export type CallableCalleeIR =
  | { type: 'binding'; name: string }
  | { type: 'expression'; expression: Expression }
  | { type: 'inline'; callable: CallableIR };

export interface CallableCallIR {
  callee: CallableCalleeIR;
  args: Expression[];
}

export type EffectNode =
  | { type: 'expression'; expression: ExpressionNode }
  | { type: 'bind'; binding: BindingPattern; value: ExpressionNode; mutable?: boolean }
  | { type: 'if'; test: ExpressionNode; yes: EffectNode[]; no: EffectNode[] }
  | { type: 'each'; binding: BindingPattern; items: ExpressionNode; body: EffectNode[] }
  | {
      type: 'assign-callable';
      target: Extract<ExpressionNode, { type: 'Identifier' | 'MemberExpression' }>;
      callable: CallableIR;
    }
  | { type: 'call'; call: CallableCallIR };

export interface ImportIR {
  source: string;
  imported: string;
  local: string;
  /** Use-site contract inferred by the compiler for explicit callable imports. */
  phase?: InvocationPhase;
}

export type Dialect = 'inkdown' | 'karlowe' | 'sugarcast';

export type Metadata = Record<string, Json>;

export type NavigationIntent = 'reference' | 'decision';

/** Dynamic destinations preserve their navigation intent and evaluation point. */
export type TargetIR =
  | { kind: 'static'; id: string }
  | { kind: 'expression'; expression: Expression; at: 'offer' | 'after-action' };

export type EvaluationMode = 'reactive' | 'materialized';

export type ReadingRole = 'unit' | 'prefix' | 'attached';

export interface ResolvedFlow {
  readonly segmentation: 'explicit' | 'paragraph' | 'narrative';
  readonly reading: 'manual' | 'continuous';
  readonly projection: 'revealed' | 'current';
  readonly decisions: 'inline' | 'grouped';
  readonly roles: Readonly<Record<string, ReadingRole>>;
}

/** Serializable suspension descriptions. Expressions are resolved when reached. */
export type ResumeConditionIR =
  | { type: 'manual' }
  | { type: 'timer'; durationMs: Expression; clock?: 'active' | 'wall' }
  | { type: 'signal'; name: string; filter?: Expression }
  | { type: 'task'; operation: string; args: Expression[] };

export type ContentKind =
  | 'paragraph'
  | 'heading'
  | 'bold'
  | 'italic'
  | 'strong'
  | 'emphasis'
  | 'underline'
  | 'strike'
  | 'superscript'
  | 'subscript'
  | 'quote'
  | 'list'
  | 'item'
  | 'code'
  | 'code-block'
  | 'break'
  | 'rule'
  | 'link'
  | 'image'
  | 'span'
  | 'group';

export type StoryNode =
  | { type: 'text'; value: string; span: Span }
  | { type: 'block'; evaluation: EvaluationMode; children: StoryNode[]; span: Span }
  | { type: 'select'; name?: string; children: StoryNode[]; empty: StoryNode[]; span: Span }
  | { type: 'option'; value: Expression; enabled?: Expression; children: StoryNode[]; span: Span }
  | { type: 'content'; kind: ContentKind; attrs: Metadata; children: StoryNode[]; span: Span }
  | { type: 'effect'; effects: EffectNode[]; span: Span }
  | {
      type: 'suspend';
      id?: string;
      purpose?: 'reading' | 'required';
      automatic?: boolean;
      resume: ResumeConditionIR;
      bind?: BindingPattern;
      span: Span;
    }
  | { type: 'join'; span: Span }
  | { type: 'value'; expression: Expression; span: Span }
  | { type: 'if'; test: Expression; yes: StoryNode[]; no: StoryNode[]; span: Span }
  | {
      type: 'each';
      name: string;
      items: Expression;
      key?: Expression;
      children: StoryNode[];
      span: Span;
    }
  | { type: 'include'; target: string; props?: Expression; span: Span }
  | {
      type: 'navigation';
      intent: NavigationIntent | 'default';
      target: TargetIR;
      targetSpan?: Span;
      props?: Expression;
      action?: CallableCallIR;
      children: StoryNode[];
      span: Span;
    }
  | { type: 'button'; action: CallableCallIR; children: StoryNode[]; span: Span }
  | { type: 'call'; call: CallableCallIR; children: StoryNode[]; span: Span }
  | { type: 'callable'; callable: CallableIR; span: Span }
  | { type: 'publish'; names: string[] | '*'; span: Span }
  | { type: 'children'; span: Span }
  | {
      type: 'interaction';
      behavior: 'reveal' | 'repeat';
      label: StoryNode[];
      children: StoryNode[];
      span: Span;
    }
  | { type: 'region'; name: string; children: StoryNode[]; span: Span }
  | {
      type: 'region-change';
      name: string;
      mode: 'replace' | 'append' | 'prepend';
      children: StoryNode[];
      span: Span;
    }
  | {
      type: 'portal';
      name: string;
      mode: 'replace' | 'append' | 'prepend';
      children: StoryNode[];
      span: Span;
    }
  | {
      type: 'control';
      control: string;
      action: CallableCallIR;
      value: Expression;
      options: Expression[];
      label: StoryNode[];
      span: Span;
    }
  | {
      type: 'extension';
      name: string;
      attrs: Metadata;
      bindings: Record<string, Expression>;
      children: StoryNode[];
      span: Span;
    }
  | {
      /** Renderer-neutral call into an application-provided runtime extension. */
      type: 'invoke';
      id: string;
      phase: InvocationPhase;
      args: Expression[];
      children: StoryNode[];
      span: Span;
    };

export interface PassageIR {
  id: string;
  name: string;
  dialect: Dialect;
  metadata: Metadata;
  source: string;
  span: Span;
  body: StoryNode[];
  /** Default for this passage. A nested block may override it locally. */
  evaluation: EvaluationMode;
  constants: Record<string, Expression>;
  capabilities: string[];
}

export interface StoryIR {
  abi: typeof ABI_VERSION;
  entry: string;
  state: State;
  metadata: Metadata;
  modules: ModuleIR[];
}

export interface ParsedPassage {
  id: string;
  name: string;
  body: string;
  metadata: Metadata;
  span: Span;
  bodyOffset: number;
}

export interface ParseResult {
  module: ModuleIR;
  diagnostics: Diagnostic[];
}

export interface ExportIR {
  local: string;
  exported: string;
}

/** File-level linkage and initialization. The primary initializer is never a route. */
export interface ModuleIR {
  id: string;
  passages: PassageIR[];
  metadata: Metadata;
  imports: ImportIR[];
  exports: ExportIR[];
  setup: string[];
  primary?: PassageIR;
}

export interface CompileResult {
  story: StoryIR;
  diagnostics: Diagnostic[];
}
