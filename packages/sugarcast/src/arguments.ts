import type { Span, TargetIR } from '@gneh/core';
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
  let target: TargetIR | undefined;
  let targetSpan = parser.span(at, at + raw.length);
  if (wiki && !/^[$_'"]/.test(raw)) target = { kind: 'static', id: raw };
  else if (raw) {
    const expression = sugarExpression(raw, targetSpan);
    if (expression.ast.type === 'Literal' && typeof expression.ast.value === 'string') {
      target = { kind: 'static', id: expression.ast.value };
      targetSpan = parser.span(at + 1, at + raw.length - 1);
    } else target = { kind: 'expression', expression, at: 'after-action' };
  }
  return { label, target, targetSpan: target?.kind === 'static' ? targetSpan : undefined };
}
