import { splitPassages, diag } from '@gneh/source';
import { MarkupParser, assembleModule, basePassage } from '@gneh/syntax';
import type { ParseResult, PassageIR } from '@gneh/core';
import { parseExpression } from '@gneh/expression';
import { createInkdownDirectiveReader, createInkdownLowerings, type InkdownLowerings } from './directives.js';
import { inkdownMarkup } from './markup.js';

export { createInkdownDirectiveReader, createInkdownLowerings } from './directives.js';

export type { InkdownLowerings, InkdownMacroToken } from './directives.js';

export { inkdownMarkup } from './markup.js';

export interface InkdownParseOptions {
  lowerings?: InkdownLowerings;
}

export function parseInkdown(source: string, file = 'story.inkdown', options: InkdownParseOptions = {}): ParseResult {
  const lowerings = options.lowerings ?? createInkdownLowerings();
  const split = splitPassages(source, file);
  const passages: PassageIR[] = [];
  const diagnostics = [...split.diagnostics];
  const parse = (passage: (typeof split.passages)[number], initializer = false) => {
    try {
      const value = basePassage(
        passage,
        'inkdown',
        new MarkupParser({
          file,
          expression: parseExpression,
          markup: inkdownMarkup,
          special: createInkdownDirectiveReader(lowerings),
          isBlockStart: (line) => {
            const match = /^\s*@([A-Za-z_][\w-]*)\b/.exec(line);
            if (!match) return false;
            return lowerings.has(match[1]) || /^[ \t]*(?:\(.*\))?[ \t]*\r?\n?$/.test(line.slice(match[0].length));
          },
          contextName: passage.name,
          initializer,
        }),
      );
      if (initializer) {
        const bare = value.body.find((node) => node.type !== 'callable' && node.type !== 'effect');
        if (bare) throw new Error('Bare render output is not allowed in the primary initializer.');
      } else passages.push(value);
      return value;
    } catch (error) {
      diagnostics.push(diag(error, passage.span));
    }
  };
  const primary = split.primary ? parse(split.primary, true) : undefined;
  for (const passage of split.passages) parse(passage);
  return { module: assembleModule(file, split, passages, primary), diagnostics };
}

/** Explicit compiler/Vite registration; no authoring dialect is enabled implicitly. */
export function inkdown(lowerings?: InkdownLowerings) {
  return {
    dialect: 'inkdown' as const,
    extensions: ['inkdown'],
    parse: (source: string, file: string) => parseInkdown(source, file, { lowerings }),
  };
}
