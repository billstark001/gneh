/** Portable IR pretty-printer used by the explicit migration command. */
import { GnehError, type EffectNode, type PassageIR, type StoryNode } from '@gneh/core';
import { printBinding, printExpression } from './expression-printer.js';

export function printEffects(effects: EffectNode[], indent = '  '): string {
  return effects
    .map((s) => {
      switch (s.type) {
        case 'bind':
          return `${indent}@let ${printBinding(s.binding, (name) => name)} = ${printExpression(s.value)};`;
        case 'expression':
          return `${indent}@do ${printExpression(s.expression)};`;
        case 'if':
          return `${indent}@if (${printExpression(s.test)}) {\n${printEffects(s.yes, indent + '  ')}\n${indent}}${s.no.length ? ` @else {\n${printEffects(s.no, indent + '  ')}\n${indent}}` : ''}`;
        case 'each':
          return `${indent}@each (${printBinding(s.binding, (name) => name)} of ${printExpression(s.items)}) {\n${printEffects(s.body, indent + '  ')}\n${indent}}`;
        case 'call':
          if (s.call.callee.type !== 'binding')
            throw new GnehError('MIGRATION_UNREPRESENTABLE', 'Dynamic callable effects cannot be printed as Inkdown.');
          return `${indent}@call ${s.call.callee.name}(${s.call.args.map((argument) => printExpression(argument.ast)).join(', ')});`;
        case 'assign-callable':
          throw new GnehError(
            'MIGRATION_UNREPRESENTABLE',
            'A callable defined inside an effect has no behavior-preserving Inkdown spelling.',
            s.callable.span,
          );
      }
    })
    .join('\n');
}

function escapeText(text: string): string {
  return text.replace(/[\\$*_[\]`~{}@|]|[=-](?=>)|<(?=-)/g, '\\$&');
}

export function toInkdown(passages: PassageIR[]): string {
  const renderLabel = (children: StoryNode[]) => render(children).replace(/^([!?])(?=[ \t]|$)/, '\\$1');
  const render = (nodes: StoryNode[]): string => {
    const block = nodes.some((node) => node.type === 'content' && node.kind === 'paragraph');
    return nodes
      .map((n, index) => {
        switch (n.type) {
          case 'text':
            return escapeText(n.value);
          case 'value':
            return `{{ ${printExpression(n.expression.ast)} }}`;
          case 'block':
            return `\n@${n.evaluation} {\n${render(n.children)}\n}\n`;
          case 'select':
            return `\n@choose${n.name ? ' ' + n.name : ''} {\n${render(n.children)}\n}${n.empty.length ? ` @else {\n${render(n.empty)}\n}` : ''}\n`;
          case 'option':
            return `\n@option(${printExpression(n.value.ast)}${n.enabled ? ', ' + printExpression(n.enabled.ast) : ''}) {${render(n.children)}}\n`;
          case 'if':
            return `\n@if (${printExpression(n.test.ast)}) {\n${render(n.yes)}\n}${n.no.length ? ` @else {\n${render(n.no)}\n}` : ''}\n`;
          case 'each':
            return `\n@each (${n.name} of ${printExpression(n.items.ast)}${n.key ? `; key ${printExpression(n.key.ast)}` : ''}) {\n${render(n.children)}\n}\n`;
          case 'include':
            return `@${n.target}(${n.props ? printExpression(n.props.ast) : ''})`;
          case 'navigation': {
            if (n.action || (n.target.kind === 'expression' && n.target.at === 'after-action'))
              throw new GnehError(
                'MIGRATION_UNREPRESENTABLE',
                'A decision with an inline action needs a rewrite.',
                n.span,
              );
            const prefix = n.intent === 'reference' ? '? ' : n.intent === 'decision' ? '! ' : '';
            const label = renderLabel(n.children);
            const target =
              n.target.kind === 'static' ? n.target.id : `{{ ${printExpression(n.target.expression.ast)} }}`;
            return `[[${prefix}${label} -> ${target}${n.props ? '(' + printExpression(n.props.ast) + ')' : ''}]]`;
          }
          case 'button':
            if (n.action.callee.type !== 'binding')
              throw new GnehError(
                'MIGRATION_UNREPRESENTABLE',
                'Inline callable actions cannot be printed as link actions.',
                n.span,
              );
            return `[[${renderLabel(n.children)} => ${n.action.callee.name}(${n.action.args.map((argument) => printExpression(argument.ast)).join(', ')})]]`;
          case 'region':
            return `\n@region ${n.name} {\n${render(n.children)}\n}\n`;
          case 'extension':
            return `\n::: ${n.name} {${Object.entries(n.attrs)
              .map(([k, v]) =>
                k === 'tokens' && Array.isArray(v) ? v.map((t) => '.' + t).join(' ') : `${k}=${JSON.stringify(v)}`,
              )
              .join(' ')} ${Object.entries(n.bindings)
              .map(([k, e]) => `${k}={{ ${printExpression(e.ast)} }}`)
              .join(' ')}}\n${render(n.children)}\n:::\n`;
          case 'effect':
            return `\n@effect {\n${printEffects(n.effects)}\n}\n`;
          case 'join':
            return '\n~+\n';
          case 'suspend': {
            if (
              n.purpose === 'reading' &&
              n.resume.type === 'manual' &&
              !n.bind &&
              n.id &&
              /^[A-Za-z_][\w.-]*$/.test(n.id)
            )
              return block ? `\n@pause(${n.id})\n` : `@pause(${n.id})`;
            if (n.purpose === 'reading' && n.resume.type === 'manual' && !n.bind && !n.id) {
              const prior = nodes[index - 1];
              const ownLine = block || (prior?.type === 'content' && prior.kind === 'break');
              return ownLine ? '\n~>\n' : '~>';
            }
            throw new GnehError(
              'MIGRATION_UNREPRESENTABLE',
              'This suspension has no source-language spelling. Keep the IR or rewrite it explicitly.',
              n.span,
            );
          }
          case 'interaction':
          case 'region-change':
          case 'portal':
          case 'control':
          case 'invoke':
            throw new GnehError(
              'MIGRATION_UNREPRESENTABLE',
              `${n.type} has no behavior-preserving Inkdown spelling. Keep the source dialect or rewrite it explicitly.`,
              n.span,
            );
          case 'call':
            if (n.call.callee.type !== 'binding')
              throw new GnehError(
                'MIGRATION_UNREPRESENTABLE',
                'Dynamic view callables cannot be printed as Inkdown.',
                n.span,
              );
            return `@${n.call.callee.name}(${n.call.args.map((argument) => printExpression(argument.ast)).join(', ')})${n.children.length ? `{${render(n.children)}}` : ''}`;
          case 'callable':
            if (!n.callable.name || n.callable.phase === 'value')
              throw new GnehError(
                'MIGRATION_UNREPRESENTABLE',
                'Anonymous and value callables have no declaration spelling.',
                n.span,
              );
            return n.callable.phase === 'effect'
              ? `\n@action ${n.callable.name}(${n.callable.params.map((param) => printBinding(param, (name) => name)).join(', ')}) {\n${printEffects(n.callable.body as EffectNode[])}\n}\n`
              : `\n@view ${n.callable.name}(${n.callable.params.map((param) => printBinding(param, (name) => name)).join(', ')}) {\n${render(n.callable.body as StoryNode[]).trim()}\n}\n`;
          case 'children':
            return '@children';
          case 'content': {
            const c = render(n.children);
            switch (n.kind) {
              case 'paragraph':
                return c + '\n\n';
              case 'heading':
                return '#'.repeat(Number(n.attrs.level) || 1) + ' ' + c + '\n\n';
              case 'bold':
              case 'strong':
                return '**' + c + '**';
              case 'italic':
              case 'emphasis':
                return '*' + c + '*';
              case 'strike':
                return '~~' + c + '~~';
              case 'code':
                return '`' + n.children.map((x) => (x.type === 'text' ? x.value : '')).join('') + '`';
              case 'code-block':
                return (
                  '```' +
                  (n.attrs.language ?? '') +
                  '\n' +
                  n.children.map((x) => (x.type === 'text' ? x.value : '')).join('') +
                  '\n```\n\n'
                );
              case 'quote':
                return '> ' + c + '\n';
              case 'list':
                return (
                  n.children.map((x, i) => (n.attrs.ordered ? `${i + 1}. ` : '- ') + render([x]) + '\n').join('') + '\n'
                );
              case 'item':
                return c;
              case 'link':
                return `[${c}](${n.attrs.href})`;
              case 'image':
                return `![${n.attrs.alt ?? ''}](${n.attrs.src})`;
              case 'rule':
                return '\n---\n';
              case 'break':
                return '\n';
              case 'span':
                return `[${c}]{${Array.isArray(n.attrs.tokens) ? n.attrs.tokens.map((t) => '.' + t).join(' ') : ''}}`;
              case 'group':
              case 'underline':
              case 'superscript':
              case 'subscript':
                throw new GnehError('MIGRATION_UNREPRESENTABLE', `${n.kind} has no equivalent Inkdown markup.`, n.span);
            }
          }
        }
      })
      .join('');
  };
  return passages
    .map((p) => {
      const metadata = { ...p.metadata };
      delete metadata.name;
      delete metadata.dialect;
      const body = render(p.body).trim();
      return `:: ${p.name} ${JSON.stringify(metadata)}\n${Object.entries(p.constants)
        .map(([name, value]) => `@const ${name} = ${printExpression(value.ast)}\n`)
        .join('')}\n${p.evaluation === 'materialized' ? `@materialized {\n${body}\n}` : body}\n`;
    })
    .join('\n');
}
