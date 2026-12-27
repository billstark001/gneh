import type { ParseResult, PassageIR } from '@gneh/core';
import { diag, splitPassages } from '@gneh/source';
import { assembleModule, basePassage, MarkupParser } from '@gneh/syntax';
import { parseKarloweExpression } from './expression.js';
import { karloweMarkup } from './markup.js';
import {
  createKarloweLowerings,
  createKarloweMacroReader,
  extendKarloweParagraph,
  type KarloweLowerings,
} from './parser.js';

export interface KarloweParseOptions {
  lowerings?: KarloweLowerings;
}

export function parseKarlowe(source: string, file = 'story.karlowe', options: KarloweParseOptions = {}): ParseResult {
  const lowerings = options.lowerings ?? createKarloweLowerings();
  const split = splitPassages(source, file);
  const passages: PassageIR[] = [];
  const diagnostics = [...split.diagnostics];
  const parse = (passage: (typeof split.passages)[number], initializer = false) => {
    try {
      const parsed = basePassage(
        passage,
        'karlowe',
        new MarkupParser({
          file,
          expression: parseKarloweExpression,
          markup: karloweMarkup,
          special: createKarloweMacroReader(lowerings),
          isBlockStart: (line) => /^\s*\([\w-]+\s*:/.test(line),
          extendParagraph: extendKarloweParagraph,
          contextName: passage.name,
          initializer,
        }),
      );
      if (initializer && parsed.body.some((node) => node.type !== 'callable' && node.type !== 'effect'))
        throw new Error('Bare render output is not allowed in the primary initializer.');
      parsed.evaluation = 'materialized';
      if (!initializer) passages.push(parsed);
      return parsed;
    } catch (error) {
      diagnostics.push(diag(error, passage.span));
    }
  };
  const primary = split.primary ? parse(split.primary, true) : undefined;
  for (const passage of split.passages) parse(passage);
  return { module: assembleModule(file, split, passages, primary), diagnostics };
}
