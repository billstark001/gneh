import { describe, expect, test } from 'vitest';
import type { StoryNode } from '../../core/dist/index.js';
import { generateModule, graph, toInkdown, walkNodes } from '../dist/index.js';
import { compiled, compileSource, story, text } from './helpers.js';

function collect(nodes: StoryNode[]) {
  const result: StoryNode[] = [];
  walkNodes(nodes, (node) => result.push(node));
  return result;
}

for (const dialect of ['inkdown', 'karlowe', 'sugarcast']) {
  describe(dialect, () => {
    test('recognizes standalone and inline reading markers, preserving offsets', () => {
      const source = [':: Start [start]', '$a~>$b', '  ~+   ', 'text', '\t~>', 'next'].join('\r\n');
      const passage = compiled(source, dialect).passages[0];
      const flow = collect(passage.body).filter((node) => node.type === 'suspend' || node.type === 'join');
      expect(flow.map((node) => source.slice(node.span.start, node.span.end))).toEqual(['~>', '~+', '~>']);
      expect(flow[0]).toMatchObject({ type: 'suspend', purpose: 'reading', resume: { type: 'manual' } });
      expect(passage.body).toContain(flow[1]);
      expect(passage.body).toContain(flow[2]);
    });

    test('escaped markers, comments and inline plus signs remain literal or invisible', () => {
      const result = story(
        String.raw`A\~>B~+C<!--
~>
~+
-->
\~>
\~+`,
        dialect,
      );
      expect(result.suspension).toBeUndefined();
      expect(text(result.view)).toBe(
        'A~>B~+C' +
          (dialect === 'inkdown'
            ? `
~>
~+`
            : '~>~+'),
      );
    });

    test('navigation intent is independent of separator, label and props expressions', () => {
      const source = `:: Start [start]
[[? Docs]] [[! Docs <- Choose]] [[Read|Docs]] [[?Label -> Docs]] [[ ? Literal -> Docs]]
[[? Read -> Docs({name: "a=>b", arrow: "->", text: "~>"})]]
:: Docs
Done`;
      const result = compiled(source, dialect);
      const links = collect(result.passages[0].body).filter((node) => node.type === 'navigation');
      expect(links.map((node) => node.intent)).toEqual([
        'reference',
        'decision',
        'default',
        'default',
        'default',
        'reference',
      ]);
      for (const link of links) expect(source.slice(link.targetSpan?.start, link.targetSpan?.end)).toBe('Docs');
      expect(links[3].children[0]).toMatchObject({ value: '?Label' });
      expect(links[4].children[0]).toMatchObject({ value: '? Literal' });
      expect(links[5].props?.ast.type).toBe('ObjectExpression');
      expect(graph(result.passages)).toEqual(
        links.map(({ intent }) => ({ from: 'Start', to: 'Docs', kind: 'navigation', intent })),
      );
      const generated = generateModule(result, source, 'reading.' + dialect, { namespace: 'book' });
      expect(generated.code).toContain('"target":"book#Docs"');
      expect(generated.code).not.toContain('targetSpan');
    });

    test('rejects pauses in labels and explicit navigation prefixes on actions', () => {
      const check = (source: string) => compileSource(source, 'test.' + dialect).diagnostics.map((d) => d.code);
      expect(check('[[? A~>B -> Docs]]')).toContain('FLOW_POSITION');
      expect(check('[[A~>B => act()]]')).toContain('FLOW_POSITION');
      expect(check('[[! A => act()]]')).toContain('LINK_INTENT');
      expect(check('[[? ]]')).toContain('LINK_EMPTY');
      expect(check('[[? Missing]]')).toContain('PASSAGE_MISSING');
    });

    test('shortcut props do not become part of the visible label', () => {
      const result = compiled(
        `:: Start [start]
[[? Docs({name: "~>"})]]
:: Docs
Done`,
        dialect,
      );
      const link = collect(result.passages[0].body).find((n) => n.type === 'navigation');
      expect(link).toMatchObject({
        intent: 'reference',
        target: 'Docs',
        props: { ast: { type: 'ObjectExpression' } },
        children: [{ value: 'Docs' }],
      });
    });

    test('migrates explicit intents, inline boundaries and escaped literal markers', () => {
      const parsed = compiled(
        String.raw`:: Start [start]
A\~>B~>[[? Read -> Docs]][[! Choose -> Docs]]
:: Docs
Done`,
        dialect,
      );
      const migrated = compiled(toInkdown(parsed.passages), 'inkdown');
      const nodes = collect(migrated.passages[0].body);
      expect(nodes.filter((node) => node.type === 'suspend')).toHaveLength(1);
      expect(graph(migrated.passages)).toEqual(graph(parsed.passages));
    });
  });
}

test('markers in verbatim spans, code and string expressions never interrupt execution', () => {
  for (const [dialect, source] of [
    ['inkdown', '`~>` {{"~>"}}'],
    [
      'inkdown',
      `~~~
~>
~+
~~~`,
    ],
    ['karlowe', '`~>` (print: "~>")'],
    ['sugarcast', '"""~>"""<nowiki>~></nowiki>{{{~>}}}<<print "~>">>'],
    [
      'sugarcast',
      `{{{
~>
~+
}}}`,
    ],
  ]) {
    const result = story(source, dialect);
    expect(result.suspension).toBeUndefined();
    expect(text(result.view)).toContain('~>');
  }
});

test('view calls do not consume subsequent lines of prose or alter inline spacing', () => {
  const source = `:: Start [start]
@view Chapter() {Title}
@Chapter()

A wrapped
paragraph.

@Chapter() / prose`;
  const passage = compiled(source).passages[0];
  expect(passage.body[1]).toMatchObject({ type: 'call' });
  expect(passage.body[2]).toMatchObject({ kind: 'paragraph', children: [{ value: 'A wrapped\nparagraph.' }] });
  expect(text(story(source).view)).toBe('TitleA wrapped\nparagraph.Title / prose');
});

test('rejects pauses in setup execution but allows them inside a declared view', () => {
  const source = `---
setup: [Definitions]
---
:: Definitions
@view Greeting() {Hello~>there}
@publish { Greeting }
:: Start [start]
@Greeting()`;
  expect(compiled(source).diagnostics).toEqual([]);
  expect(compileSource(source.replace(':: Definitions', ':: Definitions\n~>')).diagnostics).toMatchObject([
    { code: 'FLOW_SETUP' },
  ]);
});

test('dialect-specific links with static targets have decision semantics', () => {
  for (const [dialect, source] of [
    ['karlowe', '(link-goto: "Go", "End")'],
    ['sugarcast', '<<link [[Go|End]]>><</link>>'],
    ['sugarcast', '<<button "Go" "End">><<set $x = 2>><</button>>'],
  ]) {
    const result = compiled(
      `:: Start [start]
${source}
:: End
Done`,
      dialect,
    );
    expect(graph(result.passages)).toEqual([{ from: 'Start', to: 'End', kind: 'navigation', intent: 'decision' }]);
  }
});

test('a standalone view after a marker stays separate from its following paragraph', () => {
  const passage = compiled(`:: Start [start]
A
~>
@Chapter("Title")
B
C`).passages[0];
  expect(passage.body.map((node) => node.type)).toEqual(['content', 'suspend', 'call', 'content']);
  expect(passage.body[3]).toMatchObject({ children: [{ value: 'B\nC' }] });
});

test('a marker on its own line inside a nested hook remains structural', () => {
  for (const [dialect, source] of [
    [
      'karlowe',
      `Before (if: true)[X
~+
Y]`,
    ],
    [
      'sugarcast',
      `Before <<if true>>X
~+
Y<</if>>`,
    ],
  ]) {
    const nodes = collect(compiled(source, dialect).passages[0].body);
    expect(nodes.filter((node) => node.type === 'join')).toHaveLength(1);
  }
});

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
    const migrated = compiled(toInkdown(result.passages));
    expect(migrated.passages[0].body.map((node) => node.type)).toEqual([
      'content',
      'join',
      'content',
      'suspend',
      'content',
      'content',
    ]);
    expect(graph(migrated.passages)).toEqual(graph(result.passages));
  }
  const source = `:: Start [start]
@action run() { @do $x = 1; }
[[ ! Run => run()]]`;
  const migrated = compiled(toInkdown(compiled(source).passages));
  expect(collect(migrated.passages[0].body).some((node) => node.type === 'button')).toBe(true);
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
    const nodes = collect(result.passages[0].body);
    expect(nodes.filter((node) => node.type === 'suspend')).toHaveLength(1);
    expect(nodes.find((node) => node.type === 'navigation')).toMatchObject({ intent: 'reference', target: 'Docs' });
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
    const migrated = toInkdown(parsed.passages);
    expect(graph(compiled(migrated).passages)).toEqual([
      { from: 'Start', to: 'Docs', kind: 'navigation', intent: 'reference' },
    ]);
    expect(text(story(migrated).view)).toBe('=> ~> ]]');
  }
});

test('migration keeps pauses in formatted text and rejects unsupported formatting', () => {
  const migrated = toInkdown(compiled("A''B~>C''D//E~>F//", 'karlowe').passages);
  expect(text(story(migrated).view)).toBe('AB');
  expect(collect(compiled(migrated).passages[0].body).filter((n) => n.type === 'suspend')).toHaveLength(2);
  expect(() => toInkdown(compiled('A~~B~>C~~D', 'sugarcast').passages)).toThrow(/subscript/);
});
