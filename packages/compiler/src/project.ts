/** Source parsing and whole-project semantic validation. */
import {
  ABI_VERSION,
  GnehError,
  assertJson,
  bindingNames,
  type CallableIR,
  type CompileResult,
  type Diagnostic,
  type Dialect,
  type EffectNode,
  type ImportIR,
  type CallablePhase,
  type InvocationPhase,
  type ModuleIR,
  type StoryIR,
  type Metadata,
  type ParseResult,
  type PassageIR,
  type Span,
  type State,
  type StoryNode,
} from '@gneh/core';
import { mergeMetadata } from '@gneh/source';
import { validateModuleLinkage } from './module-linkage.js';

export interface SourceInput {
  path: string;
  source: string;
  dialect?: Dialect;
}

export interface DialectFrontend {
  dialect: Dialect;
  /** Unambiguous native file extensions owned by this frontend, without a leading dot. */
  extensions: readonly string[];
  parse(source: string, file: string): ParseResult;
}

export interface CompileOptions {
  entry?: string;
  state?: State;
  live?: boolean;
  metadata?: Metadata;
  /** Explicitly registered authoring frontends. */
  dialects?: readonly DialectFrontend[];
  /** Runtime extension IDs that the application promises to install. */
  runtimeExtensionIds?: readonly string[];
}

export function detectDialect(file: string): Dialect | undefined {
  return /\.inkdown$/i.test(file)
    ? 'inkdown'
    : /\.karlowe$/i.test(file)
      ? 'karlowe'
      : /\.sugarcast$/i.test(file)
        ? 'sugarcast'
        : undefined;
}

export function parseSource(
  source: string,
  file = 'story.inkdown',
  dialect?: Dialect,
  options: { dialects?: readonly DialectFrontend[] } = {},
): ParseResult {
  const parsed = parseModule(source, file, dialect, options.dialects);
  validateModuleBodies(parsed.module, parsed.diagnostics, new Set(parsed.module.passages.map((p) => p.id)));
  return parsed;
}

function parseModule(
  source: string,
  file: string,
  dialect: Dialect | undefined,
  dialects?: readonly DialectFrontend[],
): ParseResult {
  const selected = dialect ?? detectDialect(file);
  if (!selected)
    throw new GnehError(
      'SOURCE_EXTENSION',
      `No native GNEH dialect owns ${JSON.stringify(file)}; select a dialect explicitly or use a native extension.`,
    );
  const frontend = dialects?.find((candidate) => candidate.dialect === selected);
  if (!frontend)
    throw new GnehError(
      'DIALECT_NOT_CONFIGURED',
      `Dialect ${JSON.stringify(selected)} is not configured. Install and register its frontend explicitly.`,
    );
  const parsed = frontend.parse(source, file);
  validateModuleLinkage(parsed, source, file);
  return parsed;
}

/** Walk markup wherever it is declared, including views created by custom macro effects. */
export function walkNodes(nodes: StoryNode[], fn: (node: StoryNode) => void): void {
  function callable(value: CallableIR): void {
    if (value.phase === 'view') visit(value.body);
    else if (value.phase === 'effect') effects(value.body);
    else effects(value.body.effects);
  }
  function effects(list: EffectNode[]): void {
    for (const effect of list) {
      if (effect.type === 'assign-callable') callable(effect.callable);
      else if (effect.type === 'call' && effect.call.callee.type === 'inline') callable(effect.call.callee.callable);
      else if (effect.type === 'each') effects(effect.body);
      else if (effect.type === 'if') {
        effects(effect.yes);
        effects(effect.no);
      }
    }
  }
  function visit(body: StoryNode[]): void {
    for (const node of body) {
      fn(node);
      if (node.type === 'if') {
        visit(node.yes);
        visit(node.no);
      } else if (node.type === 'callable') callable(node.callable);
      else if (node.type === 'effect') effects(node.effects);
      else {
        if ('action' in node && node.action?.callee.type === 'inline') callable(node.action.callee.callable);
        if (node.type === 'call' && node.call.callee.type === 'inline') callable(node.call.callee.callable);
        if (node.type === 'interaction' || node.type === 'control') visit(node.label);
        if ('children' in node) visit(node.children);
        if (node.type === 'select') visit(node.empty);
      }
    }
  }
  visit(nodes);
}

/** A derived route index. Initializers are never routable. */
export function getPassages(story: Pick<StoryIR, 'modules'>): PassageIR[] {
  return story.modules.flatMap((module) => module.passages);
}

function validateModuleBodies(
  module: ModuleIR,
  diagnostics: Diagnostic[],
  ids: Pick<ReadonlySet<string>, 'has'>,
): void {
  type Names = ReadonlyMap<string, CallablePhase | ImportIR | null>;
  const error = (code: string, message: string, span: Span) =>
    diagnostics.push({ code, severity: 'error', message, span });
  function checkPhase(name: string, required: InvocationPhase, names: Names, span: Span): void {
    const binding = names.get(name);
    if (binding === null) return; // a parameter or local value with a dynamic phase
    if (binding === undefined) {
      if (required === 'view' && ids.has(name))
        error('PASSAGE_AS_VIEW', `${name} is a passage. Declare an explicit view with @view.`, span);
      return;
    }
    // A JS import has an unknown phase until its first use in a typed position.
    const phase = typeof binding === 'string' ? binding : (binding.phase ??= required);
    if (phase !== required) error('CALLABLE_PHASE', `Cannot call ${name} (${phase}) as ${required}.`, span);
  }
  function validate(p: PassageIR, parent: Names): Names {
    const setup = module.setup.includes(p.id);
    function validateCallable(callable: CallableIR, span: Span, names: Names): void {
      const scope = new Map(names);
      for (const param of callable.params) for (const name of bindingNames(param)) scope.set(name, null);
      if (callable.phase === 'view') validateBlock(callable.body, scope, true);
      else if (callable.phase === 'effect') validateEffects(callable.body, span, scope);
      else validateEffects(callable.body.effects, span, scope);
    }
    function validateEffects(effects: EffectNode[], span: Span, inherited: Names) {
      const names = new Map(inherited);
      for (const effect of effects) {
        if (effect.type === 'bind') {
          for (const name of bindingNames(effect.binding)) names.set(name, null);
        } else if (effect.type === 'call') {
          if (effect.call.callee.type === 'inline') {
            if (effect.call.callee.callable.phase !== 'effect')
              error('CALLABLE_PHASE', 'An effect position requires an effect callable.', span);
            validateCallable(effect.call.callee.callable, span, names);
          }

          if (effect.call.callee.type === 'binding') checkPhase(effect.call.callee.name, 'effect', names, span);
        } else if (effect.type === 'assign-callable') {
          validateCallable(effect.callable, span, names);
        } else if (effect.type === 'if') {
          validateEffects(effect.yes, span, names);
          validateEffects(effect.no, span, names);
        } else if (effect.type === 'each') {
          const scope = new Map(names);
          for (const name of bindingNames(effect.binding)) scope.set(name, null);
          validateEffects(effect.body, span, scope);
        }
      }
      return names;
    }
    function validateBlock(nodes: StoryNode[], inherited: Names, inView = false): Names {
      let names = new Map(inherited);
      const own = new Set<string>();
      for (const node of nodes) {
        if (node.type === 'callable' && node.callable.name) {
          if (own.has(node.callable.name))
            error('DUPLICATE_CALLABLE', `Duplicate callable: ${node.callable.name}`, node.span);
          own.add(node.callable.name);
          names.set(node.callable.name, node.callable.phase);
        }
        if (node.type === 'children' && !inView)
          error('CHILDREN_POSITION', '@children is only valid inside a view callable.', node.span);
        if ((node.type === 'suspend' || node.type === 'join' || node.type === 'select') && !inView && setup)
          error('FLOW_SETUP', 'Setup cannot contain a reading boundary.', node.span);

        if ('action' in node && node.action?.callee.type === 'binding')
          checkPhase(node.action.callee.name, 'effect', names, node.span);
        if ('action' in node && node.action?.callee.type === 'inline')
          validateCallable(node.action.callee.callable, node.span, names);
        if (node.type === 'call' && node.call.callee.type === 'binding')
          checkPhase(node.call.callee.name, 'view', names, node.span);
        if (node.type === 'call' && node.call.callee.type === 'inline')
          validateCallable(node.call.callee.callable, node.span, names);
        if (node.type === 'effect') names = validateEffects(node.effects, node.span, names);
        if (node.type === 'if') {
          validateBlock(node.yes, names, inView);
          validateBlock(node.no, names, inView);
        } else if (node.type === 'callable') validateCallable(node.callable, node.span, names);
        else if (node.type === 'each') validateBlock(node.children, new Map(names).set(node.name, null), inView);
        else if ('children' in node) validateBlock(node.children, names, inView);
        if ('label' in node) validateBlock(node.label, names, inView);
        if (node.type === 'select') {
          if (node.name) names.set(node.name, null);
          validateBlock(node.empty, names, inView);
        }
        if (node.type === 'suspend' && node.bind) for (const name of bindingNames(node.bind)) names.set(name, null);
      }
      return names;
    }

    return validateBlock(p.body, parent);
  }
  const imports: Names = new Map(module.imports.map((item) => [item.local, item]));
  const scope = module.primary ? validate(module.primary, imports) : imports;
  for (const passage of module.passages) validate(passage, scope);
}

export function compileProject(sources: SourceInput[], options: CompileOptions = {}): CompileResult {
  const modules: ModuleIR[] = [];
  const diagnostics: Diagnostic[] = [];
  const moduleIds = new Set<string>();
  let metadata = options.metadata ?? {};
  const error = (code: string, message: string, span: Span, hint?: string) =>
    diagnostics.push({ code, severity: 'error', message, span, hint });
  for (const input of sources) {
    const parsed = parseModule(input.source, input.path, input.dialect, options.dialects);
    const { module } = parsed;
    diagnostics.push(...parsed.diagnostics);
    if (moduleIds.has(module.id))
      error('DUPLICATE_MODULE', `Duplicate module id: ${module.id}`, { file: input.path, start: 0, end: 0 });
    moduleIds.add(module.id);
    metadata = mergeMetadata(metadata, module.metadata);
    modules.push(module);
  }
  const passages = getPassages({ modules });
  const ids = new Map<string, PassageIR>();
  for (const p of passages) {
    if (
      ids.has(p.id) &&
      !diagnostics.some(
        (diagnostic) =>
          diagnostic.code === 'DUPLICATE_ID' &&
          diagnostic.span.file === p.span.file &&
          diagnostic.span.start === p.span.start &&
          diagnostic.span.end === p.span.end,
      )
    )
      error('DUPLICATE_ID', `Duplicate passage id: ${p.id}`, p.span);
    ids.set(p.id, p);
  }
  for (const module of modules) {
    validateModuleBodies(module, diagnostics, ids);
    const { imports, primary, passages: routes } = module;
    for (const p of primary ? [primary, ...routes] : routes) {
      if (options.live === false && p.capabilities.includes('live'))
        error(
          'CAPABILITY_LIVE',
          `${p.id} uses buttons or mutable regions but the snapshot context was selected.`,
          p.span,
        );
      const validateNode = (n: StoryNode) => {
        const target =
          n.type === 'include'
            ? n.target
            : n.type === 'navigation' && n.target.kind === 'static'
              ? n.target.id
              : undefined;
        if (target !== undefined) {
          if (!ids.has(target) && !imports.some((binding) => binding.local === target))
            error(
              'PASSAGE_MISSING',
              `Unknown or ambiguous fragment ${JSON.stringify(target)} referenced by ${p.id}.`,
              n.span,
              'Import a JS/ESM fragment or declare a passage with this id.',
            );
        }
        if (n.type === 'invoke' && !(options.runtimeExtensionIds ?? []).includes(n.id))
          error(
            'RUNTIME_EXTENSION_UNDECLARED',
            `Runtime extension ${JSON.stringify(n.id)} is not declared by the build configuration.`,
            n.span,
            'Add the extension ID to compileOptions.runtimeExtensionIds and install the same implementation in StoryOptions.runtimeExtensions.',
          );
        if (n.type === 'each' && !n.key)
          diagnostics.push({
            code: 'LOOP_KEY',
            severity: 'warning',
            message:
              'Loop identity uses item.id when present, otherwise its index. Supply ; key ... when order can change.',
            span: n.span,
          });
      };
      walkNodes(p.body, validateNode);
    }
  }
  const starts = passages.filter((p) => Array.isArray(p.metadata.tags) && p.metadata.tags.includes('start'));
  const entry = options.entry ?? (starts.length === 1 ? starts[0].id : '');
  if (passages.length && !entry)
    error(
      'ENTRY_REQUIRED',
      starts.length > 1
        ? 'Multiple passages have the start tag; select an explicit entry.'
        : 'Select an explicit entry or mark exactly one passage with the start tag.',
      passages[0].span,
    );
  else if (!ids.has(entry) && passages.length)
    error('ENTRY_MISSING', `Entry passage does not exist: ${entry}`, passages[0].span);
  const state = options.state ?? {};
  assertJson(state);
  return {
    diagnostics,
    story: { abi: ABI_VERSION, entry, state, metadata, modules },
  };
}

export function compileSource(
  source: string,
  file = 'story.inkdown',
  options: CompileOptions & {
    dialect?: Dialect;
  } = {},
): CompileResult {
  return compileProject([{ path: file, source, dialect: options.dialect }], options);
}

export function assertValid(result: Pick<ParseResult, 'diagnostics'>): void {
  const errors = result.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length)
    throw new GnehError(
      'COMPILE_ERRORS',
      errors.map((d) => `${d.span.file}:${d.span.start} ${d.code}: ${d.message}`).join('\n'),
    );
}
