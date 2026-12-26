import type { Span } from '@gneh/core';
import { parseSugarExpression } from '@gneh/expression';
import { splitWikiLink, type MarkupParser } from '@gneh/syntax';

export function sugarExpression(source: string, span: Span) {
  return parseSugarExpression(source, span);
}

export function firstString(
  source: string,
  parser: MarkupParser,
  start: number,
): {
  value: string;
  rest: string;
} {
  const match = /^("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*/.exec(source);
  if (!match) parser.error('SUGARCAST_LITERAL', 'Expected a literal string argument.', start);
  const ast = parseSugarExpression(match[1]).ast;
  if (ast.type !== 'Literal' || typeof ast.value !== 'string')
    parser.error('SUGARCAST_LITERAL', 'Expected string', start);
  return { value: ast.value as string, rest: source.slice(match[0].length) };
}

/** Only a target in the opening macro is a passage reference. The body can repeat its spelling. */
export function linkArguments(source: string, parser: MarkupParser, start: number) {
  const match = /^\[\[([\s\S]*?)\]\]\s*/.exec(source);
  const wiki = match && splitWikiLink(match[1], 'source-order');
  const quoted = wiki ? undefined : firstString(source, parser, start);
  const label = wiki?.label ?? quoted!.value;
  const raw = wiki?.target ?? quoted!.rest.trim();
  const at = start + (wiki ? 2 + wiki.targetAt : source.lastIndexOf(raw));
  let target: string | undefined;
  let targetExpression: ReturnType<typeof sugarExpression>['ast'] | undefined;
  let targetSpan = parser.span(at, at + raw.length);
  if (wiki && !/^[$_'"]/.test(raw)) target = raw;
  else if (raw) {
    try {
      const parsed = sugarExpression(raw, targetSpan);
      if (parsed.ast.type === 'Literal' && typeof parsed.ast.value === 'string') {
        target = parsed.ast.value;
        targetSpan = parser.span(at + 1, at + raw.length - 1);
      } else targetExpression = parsed.ast;
    } catch {
      target = raw;
    }
  }
  return { label, target, targetExpression, targetSpan };
}
