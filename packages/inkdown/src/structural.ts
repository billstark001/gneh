import type { StoryNode, EvaluationMode } from '@gneh/core';
import { parseIterationClause } from '@gneh/expression';
import { balanced, splitTopLevel, type MarkupParser, type ReadResult, type SpecialReader } from '@gneh/syntax';
import { balancedMarkup } from './delimiters.js';
import { spaces } from './directive-utils.js';

export function readBlock(
  parser: MarkupParser,
  source: string,
  index: number,
  base: number,
  inline: boolean,
  cursor: number,
  evaluation: EvaluationMode,
): ReadResult {
  if (source[cursor] !== '{') parser.error('BLOCK_BODY', `@${evaluation} requires a body.`, base + cursor);
  const body = balancedMarkup(source, cursor);
  const children = parser.children(body.content, base + body.start, inline);
  const span = parser.span(base + index, base + body.end);
  return { nodes: [{ type: 'block', evaluation, children, span }], end: body.end, block: !inline };
}

export function readChoice(
  parser: MarkupParser,
  source: string,
  index: number,
  base: number,
  inline: boolean,
  cursor: number,
  name?: string,
): ReadResult {
  if (source[cursor] !== '{')
    parser.error('CHOOSE_BODY', '@choose requires an optional result name and a body.', base + cursor);
  const body = balancedMarkup(source, cursor);
  const children = parser.children(body.content, base + body.start, inline);
  let end = body.end;
  let empty: StoryNode[] = [];
  const tail = /^\s*@else\b\s*/.exec(source.slice(end));
  if (tail) {
    const next = end + tail[0].length;
    if (source[next] !== '{') parser.error('ELSE_BODY', '@else requires a body.', base + next);
    const fallback = balancedMarkup(source, next);
    empty = parser.children(fallback.content, base + fallback.start, inline);
    end = fallback.end;
  }
  const span = parser.span(base + index, base + end);
  return { nodes: [{ type: 'select', name, children, empty, span }], end, block: !inline };
}

export function readOption(
  parser: MarkupParser,
  source: string,
  index: number,
  base: number,
  cursor: number,
): ReadResult {
  if (source[cursor] !== '(') parser.error('OPTION_ARGS', '@option requires a value expression.', base + cursor);
  const args = balanced(source, cursor);
  const parts = splitTopLevel(args.content);
  if (!parts[0] || parts.length > 2 || parts[1] === '')
    parser.error('OPTION_ARGS', 'Use @option(value) or @option(value, enabled).', base + cursor);
  const value = parser.expr(parts[0], base + args.start + args.content.indexOf(parts[0]));
  const enabled = parts[1] ? parser.expr(parts[1], base + args.start + args.content.lastIndexOf(parts[1])) : undefined;
  const start = spaces(source, args.end);
  if (source[start] !== '{') parser.error('OPTION_LABEL', '@option requires a label.', base + start);
  const body = balancedMarkup(source, start);
  const children = parser.linkLabel(body.content, base + body.start);
  const span = parser.span(base + index, base + body.end);
  return { nodes: [{ type: 'option', value, enabled, children, span }], end: body.end, block: true };
}

export function readConditional(
  parser: MarkupParser,
  source: string,
  index: number,
  base: number,
  inline: boolean,
  cursor: number,
  readDirective: SpecialReader,
): ReadResult {
  if (source[cursor] !== '(') parser.error('IF_TEST', '@if requires a parenthesized expression', base + cursor);
  const test = balanced(source, cursor);
  let end = spaces(source, test.end);
  if (source[end] !== '{') parser.error('IF_BODY', '@if requires a body', base + end);
  const yes = balancedMarkup(source, end);
  end = yes.end;
  let no: StoryNode[] = [];
  const tail = /^\s*@else\s*/.exec(source.slice(end));
  if (tail) {
    const next = end + tail[0].length;
    if (source.startsWith('if', next)) {
      const result = readDirective('@' + source.slice(next), 0, base + next - 1, parser, inline)!;
      no = result.nodes;
      end = next - 1 + result.end;
    } else {
      if (source[next] !== '{') parser.error('ELSE_BODY', '@else requires a body', base + next);
      const body = balancedMarkup(source, next);
      no = parser.children(body.content, base + body.start, inline);
      end = body.end;
    }
  }
  return {
    nodes: [
      {
        type: 'if',
        test: parser.expr(test.content, base + test.start),
        yes: parser.children(yes.content, base + yes.start, inline),
        no,
        span: parser.span(base + index, base + end),
      },
    ],
    end,
    block: true,
  };
}

export function readLoop(
  parser: MarkupParser,
  source: string,
  index: number,
  base: number,
  inline: boolean,
  cursor: number,
): ReadResult {
  if (source[cursor] !== '(') parser.error('FOR_TEST', '@each requires (binding of expression)', base + cursor);
  const argument = balanced(source, cursor);
  const pieces = splitTopLevel(argument.content, ';');
  const clause = parseIterationClause(pieces[0], parser.span(base + argument.start, base + argument.end));
  const start = spaces(source, argument.end);
  if (source[start] !== '{') parser.error('FOR_BODY', '@each requires a body', base + start);
  const body = balancedMarkup(source, start);
  const identifier = clause.binding.type === 'Identifier' ? clause.binding.name.replace(/^_/, '') : undefined;
  if (!identifier)
    parser.error('VIEW_BINDING', 'View loops currently require an identifier binding.', base + argument.start);
  const keySource = pieces[1]?.replace(/^key\s+/, '');
  return {
    nodes: [
      {
        type: 'each',
        name: identifier,
        items: {
          ast: clause.iterable,
          source: pieces[0],
          span: parser.span(base + argument.start, base + argument.end),
        },
        key: keySource
          ? parser.expr(keySource, base + argument.start + argument.content.lastIndexOf(keySource))
          : undefined,
        children: parser.children(body.content, base + body.start, inline),
        span: parser.span(base + index, base + body.end),
      },
    ],
    end: body.end,
    block: true,
  };
}

export function readRegion(
  parser: MarkupParser,
  source: string,
  index: number,
  base: number,
  inline: boolean,
  cursor: number,
): ReadResult {
  const region = /^[A-Za-z_][\w-]*/.exec(source.slice(cursor));
  if (!region) parser.error('REGION_NAME', 'Expected a region name', base + cursor);
  const start = spaces(source, cursor + region[0].length);
  if (source[start] !== '{') parser.error('REGION_BODY', 'A region requires a body', base + start);
  const body = balancedMarkup(source, start);
  return {
    nodes: [
      {
        type: 'region',
        name: region[0],
        children: parser.children(body.content, base + body.start, inline),
        span: parser.span(base + index, base + body.end),
      },
    ],
    end: body.end,
    block: true,
  };
}
