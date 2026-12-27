import { test } from 'vitest';
import assert from 'node:assert/strict';

let Service;

try {
  ({ GnehLanguageService: Service } = await import('../dist/index.js'));
} catch (error) {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

const options = {
  skip: !Service ? 'Workspace TypeScript language-service dependency is not installed.' : false,
};

test('TypeScript diagnostics flow back to all three source dialects', options, () => {
  const service = new Service({ state: { hp: 3 } });
  try {
    service.setDocument('/test/a.inkdown', ':: Ink\n{{ $hpp }}');
    service.setDocument('/test/b.karlowe', ':: Karl\n(print: $hpp)');
    service.setDocument('/test/c.sugarcast', ':: Sugar\n<<print $hpp>>');
    const diagnostics = service.diagnostics().filter((d) => d.code.startsWith('TS'));
    assert.equal(new Set(diagnostics.map((d) => d.span.file)).size, 3);
    assert.ok(diagnostics.every((d) => /hpp/.test(d.message)));
  } finally {
    service.dispose();
  }
});

test('state completion and hover use concrete project types', options, () => {
  const service = new Service({ state: { hp: 3, player: { name: 'Ada', level: 1 } } });
  try {
    const source = `:: Start
$hp
{{ $player.name }}`;
    service.setDocument('/test/source.inkdown', source);
    assert.match(service.hover('/test/source.inkdown', source.indexOf('$hp') + 1).contents, /number/);
    service.setDocument('/test/edit.inkdown', ':: Edit\n{{ $player.');
    const result = service.completions('/test/edit.inkdown', ':: Edit\n{{ $player.'.length);
    assert.deepEqual(result.map((x) => x.label).sort(), ['level', 'name']);
  } finally {
    service.dispose();
  }
});

test('loop locals participate in semantic diagnostics without passage-metadata parameter injection', options, () => {
  const service = new Service({ state: { items: [{ name: 'Ada' }] } });
  try {
    service.setDocument(
      '/test/source.inkdown',
      `:: Start
@each (item of $items; key item.name) {
{{ item.missing }}
}
:: Card
plain route`,
    );
    const d = service.diagnostics().filter((d) => d.code.startsWith('TS'));
    assert.equal(d.length, 1);
    assert.ok(d.some((d) => d.message.includes('missing')));
  } finally {
    service.dispose();
  }
});

test('cross-file definition, references and conservative rename are AST-based', options, () => {
  const service = new Service();
  try {
    const a = `:: Start
[[Go -> End]]

The prose mentions End.`;
    const b = ':: End\nFinish';
    service.setDocument('/test/a.inkdown', a);
    service.setDocument('/test/b.karlowe', b);
    const offset = a.indexOf('-> End') + 4;
    const definition = service.definition('/test/a.inkdown', offset);
    assert.equal(definition.file, '/test/b.karlowe');
    const edits = service.rename('/test/a.inkdown', offset, 'Final');
    assert.equal(edits.length, 2);
    assert.equal(service.references('/test/a.inkdown', offset).length, 1);
    assert.ok(!edits.some((e) => e.span.start === a.lastIndexOf('End.')));
  } finally {
    service.dispose();
  }
});

test('virtual files are inspectable and invalidate on edit', options, () => {
  const service = new Service({ state: { hp: 1 } });
  try {
    service.setDocument('/test/edit.inkdown', ':: Start [start]\n$bad');
    assert.ok(service.diagnostics().some((d) => d.code.startsWith('TS')));
    service.setDocument('/test/edit.inkdown', ':: Start [start]\n$hp');
    assert.deepEqual(service.diagnostics(), []);
    assert.match(service.virtualDocument('/test/edit.inkdown'), /state\["hp"\]/);
  } finally {
    service.dispose();
  }
});

test('document symbols include actions and reusable views', options, () => {
  const service = new Service();
  try {
    const file = '/test/symbols.inkdown';
    service.setDocument(
      file,
      `:: Start
@action save { @do $saved = true; }
@view Badge(label) { {{ label }} }`,
    );
    assert.deepEqual(
      service.symbols(file).map(({ name, kind }) => ({ name, kind })),
      [
        { name: 'Start', kind: 'fragment' },
        { name: 'save', kind: 'action' },
        { name: 'Badge', kind: 'view' },
      ],
    );
  } finally {
    service.dispose();
  }
});

test('nested callable bodies participate in semantic diagnostics', options, () => {
  const service = new Service({ state: { hp: 1 } });
  try {
    service.setDocument(
      '/test/nested.inkdown',
      ':: Start [start]\n@if (true) { @view Local() { {{ $hpp }} } @Local() }',
    );
    const diagnostics = service.diagnostics().filter((diagnostic) => diagnostic.code.startsWith('TS'));
    assert.ok(diagnostics.some((diagnostic) => /hpp/.test(diagnostic.message)));
  } finally {
    service.dispose();
  }
});

test('navigation renames preserve intent prefixes, label text, and matching prop strings', options, () => {
  const service = new Service();
  try {
    const file = '/test/reading.inkdown';
    const source = `:: Start [start]
[[? End -> End({label: "End"})]]
[[! End <- End]]
:: End
Done`;
    service.setDocument(file, source);
    const offset = source.indexOf('End({');
    const edits = service.rename(file, offset, 'Next');
    assert.deepEqual(
      edits.map((edit) => edit.span.start).sort((a, b) => a - b),
      [offset, source.indexOf('End <-'), source.indexOf(':: End') + 3],
    );
    assert.equal(service.references(file, offset).length, 2);
  } finally {
    service.dispose();
  }
});

test('rename targets the legacy decision header, leaving labels and action strings untouched', options, () => {
  const service = new Service({ state: { x: '' } });
  try {
    const file = '/test/decisions.sugarcast';
    const source = `:: Start [start]
<<link "End" "End">><<set $x = "End">><</link>>
<<button [[End <- End]]>><<set $x = "End">><</button>>
:: End
Done`;
    service.setDocument(file, source);
    const offset = source.indexOf('End">>');
    const edits = service.rename(file, offset, 'Next');
    assert.deepEqual(
      edits.map((edit) => edit.span.start).sort((a, b) => a - b),
      [offset, source.indexOf('End <-'), source.indexOf(':: End') + 3],
    );
  } finally {
    service.dispose();
  }
});

test('temporary custom macros and views carry reference spans across a reading pause', options, () => {
  const service = new Service();
  try {
    const file = '/test/custom.karlowe';
    const source = `:: Start [start]
(set: _multiply to (macro: num-type _value, [(output-data: _value * 2)]))A~>(print: (_multiply: 4))
(set: $Go to (macro: [(output:)[A~>[[? Read -> Docs]]]]))($Go:)
:: Docs
Done`;
    service.setDocument(file, source);
    assert.deepEqual(service.diagnostics(), []);
    const offset = source.indexOf('Docs');
    assert.deepEqual(service.references(file, offset), [{ file, start: offset, end: offset + 4 }]);
  } finally {
    service.dispose();
  }
});

test('module primary declarations are typed in their own passages only', options, () => {
  const service = new Service();
  try {
    service.setDocument(
      'local.inkdown',
      `@const heading = "home"
:: Home [start]
{{ heading.toUpperCase() }}`,
    );
    service.setDocument(
      'other.inkdown',
      `:: Other
{{ heading.toUpperCase() }}`,
    );
    assert.deepEqual(service.diagnostics('local.inkdown'), []);
    assert.ok(service.diagnostics('other.inkdown').some((diagnostic) => diagnostic.code === 'TS2304'));
  } finally {
    service.dispose();
  }
});

test('primary views are symbols and their links participate in renaming', options, () => {
  const service = new Service();
  try {
    const source = `@view Menu() {[[Next -> End]]}
:: Start [start]
@Menu()
:: End
Done`;
    service.setDocument('main.inkdown', source);
    assert.deepEqual(
      service.symbols('main.inkdown').map((s) => s.name),
      ['Menu', 'Start', 'End'],
    );
    const changes = service.rename('main.inkdown', source.lastIndexOf('End'), 'Exit');
    assert.equal(changes.length, 2);
    assert.ok(changes.every((change) => source.slice(change.span.start, change.span.end) === 'End'));
  } finally {
    service.dispose();
  }
});

test('typed decisions project computed destinations, availability and result scope', options, () => {
  const service = new Service({ state: { next: 'End', available: true } });
  try {
    const source = `:: Start [start]
@choose result {
  @option($next, $available) {Go}
} @else {Closed}
[[! Go -> {{ result }}]]
[[? Read -> {{ $next }}]]
:: End
End`;
    const file = '/test/decision.inkdown';
    service.setDocument(file, source);
    assert.deepEqual(service.diagnostics(), []);
    assert.equal(service.references(file, source.indexOf(':: End') + 4).length, 0);
    service.setDocument(
      file,
      source.replace('$available', '$missingFlag').replace('{{ $next }}', '{{ $missingTarget }}'),
    );
    const diagnostics = service.diagnostics().filter((d) => d.code.startsWith('TS'));
    assert.ok(diagnostics.some((d) => d.message.includes('missingFlag')));
    assert.ok(diagnostics.some((d) => d.message.includes('missingTarget')));
  } finally {
    service.dispose();
  }
});
