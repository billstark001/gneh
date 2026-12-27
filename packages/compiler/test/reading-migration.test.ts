import { expect, test } from 'vitest';
import { graph, toInkdown } from '../dist/index.js';
import { collect, compiled, story, text } from './helpers.js';

test('migration preserves line boundaries and literal intent punctuation', () => {
  for (const dialect of ['inkdown', 'karlowe', 'sugarcast']) {
    const result = compiled(
      `:: Start [start]
A
~+
B
~>
C

[[ ? A -> End]] [[ ! B -> End]]
:: End
Done`,
      dialect,
    );
    const migrated = compiled(toInkdown(result.story.modules[0].passages));
    const { body } = migrated.story.modules[0].passages[0];
    const nodes = body.length === 1 && body[0].type === 'block' ? body[0].children : body;
    expect(nodes.map((node) => node.type)).toEqual(['content', 'join', 'content', 'suspend', 'content', 'content']);
    expect(graph(migrated.story.modules[0].passages)).toEqual(graph(result.story.modules[0].passages));
  }
  const source = `:: Start [start]
@action run() { @do $x = 1; }
[[ ! Run => run()]]`;
  const migrated = compiled(toInkdown(compiled(source).story.modules[0].passages));
  expect(collect(migrated.story.modules[0].passages[0].body).some((node) => node.type === 'button')).toBe(true);
});

test('verbatim labels, rich text and casts retain their ordinary markup', () => {
  for (const [dialect, source] of [
    ['inkdown', '[[? `~>` -> Docs]] **one~>two**'],
    ['karlowe', '(if: true)[[[? `~>` -> Docs]]] **one~>two**'],
    ['sugarcast', '[[? <nowiki>~></nowiki> -> Docs]] //one~>two//'],
  ]) {
    const result = compiled(
      `:: Start [start]
${source}
:: Docs
Done`,
      dialect,
    );
    const nodes = collect(result.story.modules[0].passages[0].body);
    expect(nodes.filter((node) => node.type === 'suspend')).toHaveLength(1);
    expect(nodes.find((node) => node.type === 'navigation')).toMatchObject({
      intent: 'reference',
      target: { kind: 'static', id: 'Docs' },
    });
  }
});

test('literal separators and closing brackets in labels survive parsing and migration', () => {
  for (const [dialect, source] of [
    ['inkdown', '[[? `=> ~> ]]` -> Docs]]'],
    ['karlowe', '(if: true)[[[? `=> ~> ]]` -> Docs]]]'],
    ['sugarcast', '[[? <nowiki>=> ~> ]]</nowiki> -> Docs]]'],
    ['sugarcast', '[[? """=> ~> ]]""" -> Docs]]'],
    ['sugarcast', '[[? {{{=> ~> ]]}}} -> Docs]]'],
  ]) {
    const parsed = compiled(
      `:: Start [start]
${source}
:: Docs
Done`,
      dialect,
    );
    const migrated = toInkdown(parsed.story.modules[0].passages);
    expect(graph(compiled(migrated).story.modules[0].passages)).toEqual([
      { from: 'Start', to: 'Docs', kind: 'navigation', intent: 'reference' },
    ]);
    expect(text(story(migrated).view)).toBe('=> ~> ]]');
  }
});

test('migration keeps pauses in formatted text and rejects unsupported formatting', () => {
  const migrated = toInkdown(compiled("A''B~>C''D//E~>F//", 'karlowe').story.modules[0].passages);
  expect(text(story(migrated).view)).toBe('AB');
  expect(
    collect(compiled(migrated).story.modules[0].passages[0].body).filter((n) => n.type === 'suspend'),
  ).toHaveLength(2);
  expect(() => toInkdown(compiled('A~~B~>C~~D', 'sugarcast').story.modules[0].passages)).toThrow(/subscript/);
});
