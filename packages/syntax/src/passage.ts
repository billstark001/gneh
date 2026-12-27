import { GnehError, isEntryEffect, checkSuspensionIds } from '@gneh/core';
import type {
  CallableIR,
  Dialect,
  EffectNode,
  ModuleIR,
  ParsedPassage,
  PassageIR,
  StoryNode,
  ValueCallableBodyIR,
} from '@gneh/core';
import type { MarkupParser } from './parser.js';

/** Derive the host/runtime capabilities reachable from a passage and its nested callables. */
export function storyCapabilities(body: StoryNode[], extra: readonly CallableIR[] = []): string[] {
  const capabilities = new Set<string>();
  function visitCallable(callable: CallableIR) {
    if (callable.phase === 'view') visit(callable.body as StoryNode[]);
    else if (callable.phase === 'effect') visitEffects(callable.body as EffectNode[]);
    else visitEffects((callable.body as ValueCallableBodyIR).effects);
  }
  function visitEffects(effects: EffectNode[]) {
    for (const effect of effects) {
      if (effect.type === 'assign-callable') visitCallable(effect.callable);
      else if (effect.type === 'call' && effect.call.callee.type === 'inline')
        visitCallable(effect.call.callee.callable);
      else if (effect.type === 'if') {
        visitEffects(effect.yes);
        visitEffects(effect.no);
      } else if (effect.type === 'each') visitEffects(effect.body);
    }
  }
  function visit(nodes: StoryNode[]) {
    for (const n of nodes) {
      if (n.type === 'button' || n.type === 'region' || (n.type === 'navigation' && n.action)) capabilities.add('live');
      if (n.type === 'interaction' || n.type === 'region-change' || n.type === 'control') capabilities.add('live');
      if (n.type === 'option' || n.type === 'select') capabilities.add('live');
      if (n.type === 'extension') capabilities.add('presentation:' + n.name);
      if (n.type === 'invoke') capabilities.add('runtime-extension:' + n.id);
      if (n.type === 'portal') capabilities.add('shell:' + n.name);
      if (n.type === 'callable') visitCallable(n.callable);
      if (n.type === 'effect') visitEffects(n.effects);
      if ('action' in n && n.action?.callee.type === 'inline') visitCallable(n.action.callee.callable);
      if (n.type === 'if') {
        visit(n.yes);
        visit(n.no);
      } else {
        if ('children' in n) visit(n.children);
        if (n.type === 'select') visit(n.empty);
        if (n.type === 'interaction') visit(n.label);
        if (n.type === 'control') visit(n.label);
      }
    }
  }
  visit(body);
  for (const callable of extra) visitCallable(callable);
  return [...capabilities];
}

/** Pauses must be reached by the normal render walk, never inside a label or a one-shot effect. */
function checkFlow(nodes: StoryNode[], blocked = false, reactive = false): void {
  checkSuspensionIds(nodes);
  for (const node of nodes) {
    if (reactive && isEntryEffect(node))
      throw new GnehError(
        'REACTIVE_EFFECT',
        'An explicit reactive block cannot run entry effects. Move writes into an action.',
        node.span,
      );
    if ((node.type === 'suspend' || node.type === 'join' || node.type === 'select') && blocked)
      throw new GnehError(
        'FLOW_POSITION',
        'Flow markers are not valid inside labels, initializers or one-shot effects.',
        node.span,
      );
    if (node.type === 'if') {
      checkFlow(node.yes, blocked, reactive);
      checkFlow(node.no, blocked, reactive);
    } else if (node.type === 'callable' && node.callable.phase === 'view') {
      checkFlow(node.callable.body as StoryNode[]);
    } else if ('children' in node) {
      if (node.type === 'select') checkFlow(node.empty, blocked, reactive);
      checkFlow(
        node.children,
        blocked ||
          node.type === 'select' ||
          node.type === 'option' ||
          node.type === 'button' ||
          node.type === 'navigation' ||
          node.type === 'region-change' ||
          node.type === 'portal' ||
          (node.type === 'content' && node.kind === 'link'),
        node.type === 'block' ? node.evaluation === 'reactive' : reactive && node.type !== 'interaction',
      );
    }
    if (node.type === 'interaction' || node.type === 'control') checkFlow(node.label, true, reactive);
  }
}

/** Lower a container passage through a configured markup parser into the shared PassageIR shape. */
export function basePassage(parsed: ParsedPassage, dialect: Dialect, parser: MarkupParser): PassageIR {
  const body = parser.blocks(parsed.body, parsed.bodyOffset);
  checkFlow(body, parser.initializer);
  return {
    id: parsed.id,
    name: parsed.name,
    dialect,
    metadata: parsed.metadata,
    source: parsed.body,
    span: parsed.span,
    body,
    evaluation: 'reactive',
    constants: parser.constants,
    capabilities: storyCapabilities(body),
  };
}

/** All source frontends preserve their file as a single module, even without routes. */
export function assembleModule(
  id: string,
  file: { metadata: ModuleIR['metadata']; linkage: Pick<ModuleIR, 'imports' | 'exports' | 'setup'> },
  passages: PassageIR[],
  primary?: PassageIR,
): ModuleIR {
  const automatic =
    primary?.body.flatMap((node) =>
      node.type === 'callable' && node.callable.escape === 'export' && node.callable.name
        ? [{ local: node.callable.name, exported: node.callable.name }]
        : [],
    ) ?? [];
  return {
    id,
    passages,
    primary,
    metadata: file.metadata,
    imports: file.linkage.imports,
    exports: [...file.linkage.exports, ...automatic],
    setup: file.linkage.setup,
  };
}
