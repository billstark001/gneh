import { test } from 'vitest';
import { assert, click, compiled, story, text } from './helpers.js';
import { Story, storyFlow, visualNovel, wiki } from '../dist/index.js';

test('projection preserves paragraphs, formatting, and text across nested inline boundaries', () => {
  const source = 'Before **a~>b** after';
  const s = story(source);
  assert.equal(text(s.view), 'Before a');
  assert.equal(s.advance(), true);
  for (const instance of [s, story(source, 'inkdown', wiki)]) {
    assert.equal(instance.view.length, 1);
    assert.equal(instance.view[0].kind, 'paragraph');
    assert.equal(instance.view[0].children[1].kind, 'strong');
    assert.equal(text(instance.view), 'Before ab after');
    assert.doesNotMatch(JSON.stringify(instance.view), /suspend/);
  }
  const current = story(source, 'inkdown', visualNovel);
  current.advance();
  assert.equal(text(current.view), 'b after');
});

test('changed reading settings are accepted if the active wait can still be reached', () => {
  const source = `A
~>
@do $x += 1
B $x`;
  const initial = { state: { x: 0 } };
  const a = story(source, 'inkdown', initial);
  const saved = a.save();
  const continuous = story(source, 'inkdown', { ...initial, flow: { reading: 'continuous' } });
  const before = continuous.save();
  assert.throws(() => continuous.load(saved), { code: 'SAVE_WAIT' });
  assert.equal(continuous.save(), before);
  for (const options of [{ flow: { segmentation: 'paragraph' } }, { navigation: wiki.navigation }]) {
    const s = story(source, 'inkdown', { ...options, ...initial });
    s.load(saved);
    assert.equal(text(s.view), 'A');
    assert.equal(s.advance(), true);
    assert.equal(s.state.x, 1);
  }
  const b = story(source, 'inkdown', { ...initial, flow: { projection: 'current' } });
  b.load(saved);
  assert.equal(text(b.view), 'A');
  assert.equal(b.advance(), true);
  assert.equal(text(b.view), 'B 1');
  assert.equal(b.state.x, 1);
});

test('per-passage settings override the project, and changes to the original options have no effect', () => {
  const options = {
    ...storyFlow,
    flow: { ...storyFlow.flow },
    navigation: { ...storyFlow.navigation },
    history: { checkpoints: ['action'] },
  };
  const s = story(
    `:: Start {"navigation":{"defaultIntent":"reference"},"flow":{"projection":"current"},"history":{"checkpoints":["resume"]}}
A~>B[[Next]]
:: Next
One~>Two`,
    'inkdown',
    options,
  );
  options.flow.reading = 'continuous';
  options.history.checkpoints.length = 0;
  s.advance();
  assert.equal(s.canUndo, true);
  assert.equal(text(s.view), 'BNext');
  click(s, 'Next');
  assert.equal(s.referenceHref, '#Next');
  s.advance();
  assert.equal(text(s.view), 'OneTwo');
  assert.equal(s.undo(), true);
  assert.equal(text(s.view), 'A');
  assert.equal(s.canUndo, false);
});

test('per-passage planning does not change shared compiled definitions and rejects invalid strategies', () => {
  const ir = compiled('Hello').story;
  for (const options of [
    { flow: { projection: 'all' } },
    { flow: { segmentation: 'other' } },
    { flow: { reading: 'eager' } },
    { flow: { decisions: 'other' } },
    { flow: { roles: { cue: 'other' } } },
    { navigation: { defaultIntent: 'url' } },
    { history: { checkpoints: ['all'] } },
  ])
    assert.throws(() => new Story(ir, options));
});

test('view locals and the enclosing keyed iteration survive a nested suspension', () => {
  const s = story(
    `@view Row(id) {
  @let _captured = id
A~>B{{_captured}}
}
@each (item of $items; key item.id) {
  @Row(item.id)
}`,
    'inkdown',
    { state: { items: [{ id: 'first' }, { id: 'second' }] } },
  );
  assert.equal(text(s.view), 'A');
  const saved = s.save();
  s.load(saved);
  s.mutate((state) => state.items.reverse());
  assert.equal(s.advance(), true);
  assert.equal(text(s.view), 'ABfirstA');
  assert.equal(s.advance(), true);
  assert.equal(text(s.view), 'ABfirstABsecond');
});

test('layout-only source offsets do not change the identity of a nested pause', () => {
  const first = story('A~>B~>C', 'inkdown', visualNovel);
  first.advance();
  const second = story('Longer text~>B~>C', 'inkdown', visualNovel);
  second.load(first.save());
  assert.equal(text(second.view), 'B');
  assert.equal(second.advance(), true);
  assert.equal(text(second.view), 'C');
});

test('a view cannot introduce a hidden stop inside a link label', () => {
  for (const options of [storyFlow, wiki]) {
    const source = `:: Start
@view Prompt() {A~>B}
[[? @Prompt() -> Next]]
:: Next
Done`;
    assert.throws(() => story(source, 'inkdown', options), { code: 'FLOW_POSITION' });
  }
});

test('passages cannot expand public URL props or override the story-wide history bound', () => {
  for (const local of [{ navigation: { referenceProps: { Note: ['secret'] } } }, { history: { limit: 1000 } }]) {
    assert.throws(() => story(':: Start ' + JSON.stringify(local) + '\nHello'), { code: 'BEHAVIOR_SCOPE' });
  }
  assert.throws(() => story('Hello', 'inkdown', { navigation: { referenceProps: [] } }), { code: 'REFERENCE_PROPS' });
});

test('a dynamic view used during setup cannot silently cross a reading stop in continuous reading', () => {
  const source = `---
setup: [Definitions]
---
:: Definitions
@view Prompt() {A~>B}
@Prompt()
:: Start [start]
Done`;
  assert.throws(() => story(source, 'inkdown', wiki), { code: 'SETUP_SUSPEND' });
});

test('branches with entry effects preserve their decision across restores and repaints', () => {
  const { story: ir } = compiled(
    `@if ($flag) {
  @do $a += 1
  A
} @else {
  @do $b += 1
  B
}`,
    'inkdown',
    { state: { flag: true, a: 0, b: 0 } },
  );
  const s = new Story(ir).start();
  s.load(s.save());
  s.mutate((state) => (state.flag = false));
  assert.equal(s.state.b, 0);
  assert.equal(text(s.view).trim(), 'A');
  s.mutate((state) => (state.flag = true));
  assert.equal(s.state.a, 1);
});
