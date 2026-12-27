import type { StoryNode } from '@gneh/core';
import { balanced } from './delimiters.js';
import type { MarkupDialect, MarkupParser, ReadResult } from './parser.js';

export type LinkSeparatorPolicy = 'source-order' | 'rightmost-arrow';

interface Separator {
  value: '|' | '->' | '<-' | '=>';
  index: number;
}

/** Verbatim spans and prop expressions can contain arrows, pipes or closing bracket pairs. */
export function scanWikiLink(source: string, start: number, markup: MarkupDialect, delimited = true) {
  const policy = markup.linkSeparators ?? 'rightmost-arrow';
  let delimiter: Separator | undefined;
  let setter = false;
  for (let index = start; index < source.length; index++) {
    if (delimited && source.startsWith(']]', index)) return { end: index, delimiter, setter };
    if (source.startsWith('][', index)) setter = true;
    if (source[index] === '\\') {
      index++;
      continue;
    }
    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4);
      if (end >= 0) {
        index = end + 2;
        continue;
      }
    }
    const literal = markup.skipLinkLiteral?.(source, index);
    if (literal !== undefined) {
      index = literal - 1;
      continue;
    }
    if (source[index] === '(' || source.startsWith('{{', index)) {
      try {
        index = balanced(source, index).end - 1;
        continue;
      } catch {
        // A label can contain an unmatched parenthesis as ordinary prose.
      }
    }
    const pair = source.slice(index, index + 2);
    const value = source[index] === '|' ? '|' : pair;
    if (value === '=>' && delimited) delimiter = { value, index };
    else if (value === '|' || value === '->' || value === '<-') {
      if (!delimiter || (policy === 'rightmost-arrow' && value !== '|' && delimiter.value !== '=>'))
        delimiter = { value, index };
    }
  }
  return { end: source.length, delimiter, setter };
}

function parts(source: string, start: number, end: number, delimiter?: Separator) {
  const left = source.slice(start, delimiter?.index ?? end);
  const rightStart = delimiter ? delimiter.index + delimiter.value.length : start;
  const right = source.slice(rightStart, end);
  const reverse = delimiter?.value === '<-';
  const label = reverse ? right : left;
  const target = reverse ? left : right;
  return {
    label: label.trim(),
    labelAt: (reverse ? rightStart : start) + label.length - label.trimStart().length,
    target: target.trim(),
    targetAt: (reverse ? start : rightStart) + target.length - target.trimStart().length,
  };
}

/** The dialect selects the first separator or the rightmost arrow with a first-pipe fallback. */
export function splitWikiLink(source: string, policy: LinkSeparatorPolicy = 'rightmost-arrow') {
  const { delimiter } = scanWikiLink(source, 0, { linkSeparators: policy }, false);
  return parts(source, 0, source.length, delimiter);
}

/** Called only after the dialect has had a chance to claim a longer token such as an enclosing hook. */
export function readWikiLink(source: string, index: number, base: number, parser: MarkupParser): ReadResult {
  const prefix = /^([?!])[ \t]+/.exec(source.slice(index + 2));
  const intent = prefix ? (prefix[1] === '?' ? 'reference' : 'decision') : 'default';
  const start = index + 2 + (prefix?.[0].length ?? 0);
  const { end, delimiter, setter } = scanWikiLink(source, start, parser.options.markup);
  if (end === source.length) parser.error('LINK_CLOSE', 'Unclosed [[link]]', base + index);
  const span = parser.span(base + index, base + end + 2);
  if (setter)
    parser.error('LINK_SETTER', 'Legacy link setters are unsupported. Use a named action.', span.start, span.end);
  const { label, labelAt, target, targetAt } = parts(source, start, end, delimiter);
  if (!label || !target) parser.error('LINK_EMPTY', 'A link requires a label and a target.', span.start, span.end);
  const at = base + targetAt;
  let node: StoryNode;
  if (delimiter?.value === '=>') {
    if (prefix)
      parser.error('LINK_INTENT', 'An action button cannot specify a navigation intent.', span.start, span.end);
    const children = parser.linkLabel(label, base + labelAt);
    node = { type: 'button', action: parser.effectCall(target, at), children, span };
  } else {
    const computed = target.startsWith('{{') ? balanced(target, 0) : undefined;
    const route = computed ? undefined : /^([^()]+)\(([\s\S]*)\)$/.exec(target);
    if (computed) {
      const rest = target.slice(computed.end).trim();
      if (!delimiter || (rest && !(rest.startsWith('(') && rest.endsWith(')'))))
        parser.error('LINK_TARGET', 'A dynamic target requires a label and an optional props expression.', at);
      node = {
        type: 'navigation',
        intent,
        target: {
          kind: 'expression',
          at: 'offer',
          expression: parser.expr(target.slice(2, computed.end - 2), at + 2),
        },
        props: rest ? parser.expr(rest.slice(1, -1), at + target.length - rest.length + 1) : undefined,
        children: parser.linkLabel(label, base + labelAt),
        span,
      };
      return { nodes: [node], end: end + 2 };
    }
    const props = route?.[2].trim() ? parser.expr(route[2], at + route[1].length + 1) : undefined;
    const id = route ? route[1].trim() : target;
    const children = parser.linkLabel(delimiter ? label : id, base + labelAt);
    const targetSpan = parser.span(at, at + id.length);
    node = { type: 'navigation', intent, target: { kind: 'static', id }, targetSpan, props, children, span };
  }
  return { nodes: [node], end: end + 2 };
}
