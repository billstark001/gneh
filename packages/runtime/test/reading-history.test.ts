import { test } from 'vitest';
import { Story, visualNovel } from '../dist/index.js';
import { assert, click, compiled, story, text } from './helpers.js';

for (const [dialect, jump, extra] of [
  ['karlowe', '(go-to: "End")', '(set:$wrong to 1)'],
  ['sugarcast', '<<goto "End">>', '<<set $wrong = 1>>'],
]) {
  test(dialect + ' redirects after a pause record a single decision and clear stale reference history', () => {
    const s = story(
      `:: Start
[[? Note]]~>${jump}${extra}
:: Note
Note
:: End
Done`,
      dialect,
      { ...visualNovel, state: { wrong: 0 } },
    );
    click(s, 'Note');
    s.back();
    const key = s.suspension?.key;
    assert.ok(key);
    const changes: string[] = [];
    s.subscribe((_, change) => {
      if (change) changes.push(change);
    });
    assert.equal(s.advance(), true);
    assert.equal(s.current, 'End');
    assert.equal(s.state.wrong, 0);
    assert.equal(s.canForward, false);
    assert.deepEqual(changes, ['replace']);
    assert.equal(s.undo(), true);
    assert.equal(s.current, 'Start');
    assert.equal(s.suspension?.key, key);
    assert.equal(s.canForward, true);
    assert.equal(s.canUndo, false);
    s.load(s.save());
    assert.equal(s.redo(), true);
    assert.equal(s.current, 'End');
    assert.equal(s.canForward, false);
    assert.equal(s.canRedo, false);
  });
}

test('a render-time redirect follows the initiating decision policy even when only resumes create checkpoints', () => {
  const s = story(
    `:: Start
A~><<goto "End">>
:: End
End`,
    'sugarcast',
    { history: { checkpoints: ['resume'] } },
  );
  s.advance();
  assert.equal(s.current, 'End');
  assert.equal(s.canUndo, false);
});

test('host undo invoked by a Karlowe link does not record the undo as an action', () => {
  const s = story(
    `:: Start
One~>Two[[! End]]
:: End
(link-undo:"Rewind")`,
    'karlowe',
    {
      host: (operation, _args, current) => operation === 'undo' && current.undo(),
    },
  );
  s.advance();
  click(s, 'End');
  click(s, 'Rewind');
  assert.equal(s.current, 'Start');
  assert.equal(s.canRedo, true);
  assert.equal(s.redo(), true);
  assert.equal(s.current, 'End');
  s.undo();
  s.undo();
  assert.equal(text(s.view), 'One');
});

test('a lazy initial save captures the actual first beat and entry effects exactly once', () => {
  const ir = compiled(`@do $visits += 1
Before~>After`).story;
  const create = () => new Story(ir, { state: { visits: 0 } });
  const s = create();
  const saved = s.save();
  const t = create();
  t.load(saved);
  assert.equal(t.state.visits, 1);
  assert.equal(text(t.view), 'Before');
  t.advance();
  t.undo();
  assert.equal(text(t.view), 'Before');
  assert.equal(t.state.visits, 1);
  const events: string[] = [];
  create().subscribe((view) => events.push(text(view)));
  assert.deepEqual(events, ['Before']);
});

test('invalid decision props cannot create an unloadable current position', () => {
  const s = story(`:: Start
[[! End]]
:: End
End`);
  const before = s.save();
  assert.throws(() => s.navigate('End', []), { code: 'E_PROPS' });
  assert.equal(s.save(), before);
});

test('a load requested by an entry effect replaces the transaction before notifying subscribers', () => {
  let saved = '';
  const s = story(
    `:: Start
A~>B[[! Restore]]
:: Restore
(load-game:"slot")(set:$wrong to 1)Never`,
    'karlowe',
    {
      state: { wrong: 0 },
      host(operation, _, current) {
        if (operation === 'load') current.load(saved);
      },
    },
  );
  saved = s.save();
  s.advance();
  const visible: string[] = [];
  s.subscribe((view) => visible.push(text(view)));
  click(s, 'Restore');
  assert.deepEqual(visible, ['ABRestore', 'A']);
  assert.equal(s.save(), saved);
  assert.equal(s.advance(), true);
  assert.equal(s.state.wrong, 0);
});

test('a failed destination after a reading stop rolls back the reference trail and redo stack', () => {
  const s = story(
    `:: Start
A~><<goto "Bad">>
:: Note
Note
:: Bad
<<set $visits += 1>><<print $missing.value>>`,
    'sugarcast',
    { state: { visits: 0 } },
  );
  s.mutate((state) => state.visits++);
  s.undo();
  s.reference('Note');
  s.back();
  const saved = s.save();
  assert.throws(() => s.advance());
  assert.equal(s.save(), saved);
  assert.equal(s.referenceHrefAt(1), '#Note');
  assert.equal(s.canRedo, true);
  s.redo();
  assert.equal(s.state.visits, 1);
});

test('relative reference URLs distinguish a timeline position from an absent neighbor', () => {
  const s = story(`:: Start
A~>B
:: Note
Note
:: More
More`);
  s.reference('Note');
  s.reference('More');
  s.back();
  s.load(s.save());
  assert.deepEqual(
    [-2, -1, 0, 1, 2].map((n) => s.referenceHrefAt(n)),
    [undefined, '', '#Note', '#More', undefined],
  );
  assert.equal(s.referenceHrefAt(0.5), undefined);
});

test('lexical views and macros are reconstructed without serializing their environments', () => {
  for (const [dialect, source] of [
    ['inkdown', '@view _Word() {B}\nA~>@_Word()'],
    ['karlowe', '(view: _Word)[B]A~>(_Word:)'],
    ['karlowe', '(set: _name to "B")(set: _my_Word to (macro: [(output-data: _name)]))A~>(print: (_my_Word:))'],
  ]) {
    const s = story(source, dialect);
    const saved = s.save();
    assert.doesNotMatch(saved, /gneh.callable/);
    assert.equal(s.advance(), true);
    assert.equal(text(s.view), 'AB');
    s.undo();
    s.load(saved);
    s.advance();
    assert.equal(text(s.view), 'AB');
  }
});

test('rebuilding a continuation preserves constant bindings and skips effect-time random tests', () => {
  const s = story(
    `@const count = 1
@effect { @if (random(1, 3)) { @do $x += 1; } }
A~>
@do count += 1
B{{count}}`,
    'inkdown',
    { state: { x: 0 } },
  );
  const saved = s.save();
  assert.throws(() => s.advance(), /read only/i);
  s.load(saved);
  assert.equal(s.state.x, 1);
  assert.throws(() => s.advance(), /read only/i);
  assert.equal(s.save(), saved);
});

test('a dormant scope survives several saves before its branch reopens', () => {
  const s = story(
    `@if ($flag) {
  @const _x = $value
  @action change() { @do _x = "Changed"; }
  {{_x}}[[Change => change()]]
}
End`,
    'inkdown',
    { state: { flag: true, value: 'Original' } },
  );
  assert.equal(text(s.view).trim(), 'OriginalChangeEnd');
  s.mutate((state) => {
    state.flag = false;
    state.value = 'Updated';
  });
  s.load(s.save());
  s.load(s.save());
  s.mutate((state) => {
    state.flag = true;
  });
  assert.equal(text(s.view).trim(), 'OriginalChangeEnd');
  assert.throws(() => click(s, 'Change'), /read only/i);
});
