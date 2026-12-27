import { describe, test } from 'vitest';
import { Story, assert, click, compiled, emittedStory, text } from './helpers.js';

describe.each(['StoryIR', 'ESM'])('%s view inputs', (backend) => {
  async function run(source: string, check: (story: Story) => void) {
    const state = { n: 2 };
    const emitted = backend === 'ESM' ? await emittedStory(source, state) : undefined;
    const story =
      emitted?.story ?? new Story(JSON.parse(JSON.stringify(compiled(source, 'inkdown', { state }).story))).start();
    try {
      check(story);
    } finally {
      if (emitted) await emitted.dispose();
      else story.dispose();
    }
  }

  test('omitted arguments stay distinct from null, including through destructuring and reload', () =>
    run(
      `:: Start [start]
@view Card(x) { {{ x === null ? "null" : (x ?? "none") }} }
@view Label({ name }, format) { {{ format(name ?? "empty") }} }
@Card()
@Card(null)
@Label({}, value => value.toUpperCase())`,
      (story) => {
        assert.equal(text(story.view).replaceAll(/\s/g, ''), 'nonenullEMPTY');
        const save = story.save();
        story.load(save);
        assert.equal(text(story.view).replaceAll(/\s/g, ''), 'nonenullEMPTY');
      },
    ));

  test.each(['reactive', 'materialized'])('%s arguments and one-shot locals survive a nested pause', (mode) =>
    run(
      `:: Start [start]
@view Card(x) {
@let captured = x
{{x}}/{{captured}}~>:{{x}}/{{captured}}
}
${mode === 'reactive' ? '@Card($n)' : '@materialized { @Card($n) }'}`,
      (story) => {
        assert.equal(text(story.view), '2/2');
        story.mutate((draft) => {
          draft.n = 5;
        });
        const save = story.save();
        const scopes = Object.values(JSON.parse(save).present.continuations.root.scopes);
        assert.deepEqual(Object.assign({}, ...scopes), { captured: 2 });
        story.load(save);
        const expected = mode === 'reactive' ? '5/2' : '2/2';
        assert.equal(text(story.view), expected);
        assert.equal(story.advance(), true);
        assert.equal(text(story.view), expected + ':' + expected);
      },
    ),
  );

  test('destructured defaults run at first reach for each materialized iteration', () =>
    run(
      `:: Start [start]
@view Card({ value = $n }, copy = value) {
{{copy}}~>:{{value}}
}
@materialized {
  @each (row of [{id: 1}, {id: 2}]; key row.id) {
    @Card(row)
  }
}`,
      (story) => {
        assert.equal(text(story.view).trim(), '2');
        story.mutate((draft) => {
          draft.n = 5;
        });
        story.load(story.save());
        assert.equal(story.advance(), true);
        assert.equal(text(story.view).replaceAll(/\s/g, ''), '2:25');
        story.mutate((draft) => {
          draft.n = 8;
        });
        story.load(story.save());
        assert.equal(story.advance(), true);
        assert.equal(text(story.view).replaceAll(/\s/g, ''), '2:25:5');
      },
    ));

  test('a cached default is never invoked again and missing bindings still shadow outer names', () =>
    run(
      `:: Start [start]
@let optional = "outer"
@view Card(optional, x = $n === 2 ? 2 : null.invalid) {
Ready~>{{optional === null ? "null" : (optional ?? "absent")}}/{{x}}
}
@materialized { @Card() }`,
      (story) => {
        story.mutate((draft) => {
          draft.n = 9;
        });
        story.load(story.save());
        assert.equal(story.advance(), true);
        assert.equal(text(story.view).trim(), 'Readyabsent/2');
      },
    ));

  test('a reactive callback is rebuilt after loading at a nested pause', () =>
    run(
      `:: Start [start]
@view Card(read) { {{read()}}~>{{read()}} }
@Card(() => $n)`,
      (story) => {
        assert.equal(text(story.view).trim(), '2');
        story.mutate((draft) => {
          draft.n = 4;
        });
        story.load(story.save());
        assert.equal(story.advance(), true);
        assert.equal(text(story.view).trim(), '44');
      },
    ));

  test('invalid saved bindings cannot replace a committed parameter scope', () =>
    run(
      `:: Start [start]
@view Card(x = $n) { {{x}}~>{{x}} }
@materialized { @Card() }`,
      (story) => {
        const before = story.save();
        const saved = JSON.parse(before);
        const slots = saved.present.continuations.root.internal;
        const id = Object.keys(slots).find((key) => key.startsWith('view-inputs:'));
        assert.ok(id);
        slots[id] = [[1, 2]];
        assert.throws(() => story.load(JSON.stringify(saved)), { code: 'SAVE_CONTINUATION' });
        assert.equal(story.save(), before);
        assert.equal(story.advance(), true);
        assert.equal(text(story.view).trim(), '22');
      },
    ));

  test('published handlers roll back mutable transient inputs even after leaving the view', () =>
    run(
      `:: Start [start]
@view Card(data, missing) {
  @action Fail() { @do data.n += 1; @do $bad = 0 / 0; }
  @action Read() { @do $observed = data.f(data.n); }
  @publish {Fail, Read}
}
@Card({ f: n => n * 2, n: 3 })
:: Next
[[Fail => Fail()]] [[Read => Read()]]`,
      (story) => {
        story.navigate('Next');
        const before = story.save();
        assert.throws(() => click(story, 'Fail'), { code: 'E_STATE' });
        assert.equal(story.save(), before);
        click(story, 'Read');
        assert.equal(story.state.observed, 6);
      },
    ));

  test('a reactive loop can rebuild function-valued items', () =>
    run(
      `:: Start [start]
@each (row of [() => 1]; key index) { {{ row() }} }`,
      (story) => {
        assert.equal(text(story.view).trim(), '1');
        story.load(story.save());
        assert.equal(text(story.view).trim(), '1');
      },
    ));

  test.each([
    [
      'one-shot locals',
      `@view Card(x) { @let captured = x }
@Card()`,
    ],
    [
      'materialized arguments',
      `@view Call(fn) { {{fn()}} }
@materialized { @Call(() => 42) }`,
    ],
    [
      'materialized defaults',
      `@view Call(fn = () => 42) { {{fn()}} }
@materialized { @Call() }`,
    ],
    ['suspended iterations', '@each (row of [() => 1]; key index) { {{ row() }}~>Done }'],
  ])('%s still require JSON', async (_, body) => {
    await assert.rejects(
      run(
        `:: Start [start]
${body}`,
        () => assert.fail('Expected an invalid continuation'),
      ),
      { code: 'E_STATE' },
    );
  });
});
