import { test } from 'vitest';
import { assert, click, story, text } from './helpers.js';
import { Story, definePassage, definePassages, visualNovel, wiki } from '../dist/index.js';

test('reading history retains the exact interrupted segment and does not undo explicit reader actions', () => {
  const s = story(
    `:: Start
A~>B[[? Inspect -> Note]]~>C
:: Note
@action mark() { @do $read = true; }
[[Mark => mark()]]
[[? Index]]
:: Index
More`,
    'inkdown',
    { ...visualNovel, state: { read: false } },
  );
  assert.equal(s.advance(), true);
  const key = s.suspension?.key;
  click(s, 'Inspect');
  assert.equal(s.referenceHref, '#Note');
  click(s, 'Mark');
  click(s, 'Index');
  assert.equal(s.referenceDepth, 2);
  const saved = s.save();
  assert.equal(s.back(), true);
  assert.equal(s.back(), true);
  assert.equal(s.state.read, true);
  assert.equal(text(s.view), 'BInspect');
  assert.equal(s.suspension?.key, key);
  assert.equal(s.canUndo, false);
  assert.equal(s.forward(), true);
  s.reference('Start');
  assert.equal(s.canForward, false);
  s.load(saved);
  assert.equal(s.current, 'Index');
  s.back();
  s.back();
  assert.equal(s.advance(), true);
  assert.equal(text(s.view), 'C');
  s.reset();
  assert.equal(s.canBack || s.canForward, false);
});

test('reference props are explicitly allowed and can be supplied by reactive state', () => {
  const source = `:: Start
[[Open -> Note({item: $item})]]
:: Note
{{props.item.name}}`;
  const options = { ...wiki, state: { item: { name: 'A&B' } } };
  assert.throws(() => story(source, 'inkdown', options), /undeclared URL property/i);
  const s = story(source, 'inkdown', {
    ...options,
    navigation: { ...wiki.navigation, referenceProps: { Note: ['item'] } },
  });
  assert.equal(s.view[0].children[0].attrs.href, '#Note?item=%7B%22name%22%3A%22A%26B%22%7D');
  click(s, 'Open');
  assert.equal(text(s.view), 'A&B');
  assert.throws(() => s.reference('Start', { secret: true }), /undeclared URL property/i);
  assert.equal(s.current, 'Note');
});

test('a reference cannot accidentally run entry mutations, redirects or RNG in the timeline', () => {
  const source = `:: Start
Look~>[[? Visit -> Target]]
:: Target
@do $x += 1
Changed`;
  const s = story(source, 'inkdown', { ...visualNovel, state: { x: 0 } });
  s.advance();
  assert.throws(() => click(s, 'Visit'), { code: 'REFERENCE_EFFECT' });
  assert.equal(s.current, 'Start');
  assert.equal(text(s.view), 'Visit');
  assert.equal(s.canBack, false);
  assert.equal(s.state.x, 0);
  s.navigate('Target');
  assert.equal(s.state.x, 1);
  for (const enter of [(ctx) => ctx.random(0, 2), (ctx) => ctx.navigate('Home')]) {
    const home = definePassage({ id: 'Home', render: () => 'Home' });
    const target = definePassage({ id: 'Target', enter, render: () => 'Target' });
    const instance = new Story(definePassages(home, target), { entry: 'Home' }).start();
    const saved = instance.save();
    assert.throws(() => instance.reference('Target'), /reference/i);
    assert.equal(instance.save(), saved);
  }
});

test('a decision made while browsing starts a timeline transaction; undo restores the browsing trail', () => {
  const s = story(
    `:: Start
[[? Note]]
:: Note
[[! Go -> End]]
:: End
@do $visits += 1
Done`,
    'inkdown',
    { ...wiki, history: visualNovel.history, state: { visits: 0 } },
  );
  click(s, 'Note');
  click(s, 'Go');
  assert.equal(s.state.visits, 1);
  assert.equal(s.canBack, false);
  assert.equal(s.undo(), true);
  assert.equal(s.state.visits, 0);
  assert.equal(s.current, 'Note');
  assert.equal(s.back(), true);
  assert.equal(s.current, 'Start');
  assert.equal(s.redo(), true);
  assert.equal(s.current, 'End');
  assert.equal(s.state.visits, 1);
});

test('a failed target rolls a compound decision and its inline action back together', () => {
  const s = story(
    `:: Start
<<link "Go" "Bad">><<set $x += 1>><</link>>
:: Bad
<<print $missing.value>>`,
    'sugarcast',
    { state: { x: 0 }, ...visualNovel },
  );
  assert.throws(() => click(s, 'Go'));
  assert.equal(s.state.x, 0);
  assert.equal(s.current, 'Start');
  assert.equal(s.canUndo, false);
});

test('loaded references must follow the URL policy when visited', () => {
  const s = story(`:: Start
[[? Note]]
:: Note
Done`);
  s.reference('Note');
  s.back();
  const saved = s.save();
  const data = JSON.parse(saved);
  data.present.forward[0].props = { secret: true };
  s.load(JSON.stringify(data));
  const before = s.save();
  assert.throws(() => s.forward(), { code: 'REFERENCE_PROPS' });
  assert.equal(s.save(), before);
  Object.assign(data.present, data.present.forward[0]);
  assert.throws(() => s.load(JSON.stringify(data)), { code: 'REFERENCE_PROPS' });
  assert.equal(s.save(), before);
});

test('an unrenderable undo checkpoint leaves the reading position and both stacks intact', () => {
  const s = story(
    `:: Start
{{$obj.name}}
:: End
Done`,
    'inkdown',
    { state: { obj: { name: 'A' } } },
  );
  s.navigate('End');
  const data = JSON.parse(s.save());
  data.past[0].state.obj = null;
  s.load(JSON.stringify(data));
  const saved = s.save();
  assert.throws(() => s.undo());
  assert.equal(text(s.view), 'Done');
  assert.equal(s.save(), saved);
});

test('subscribers can distinguish a new reference from forward traversal to the same URL', () => {
  const s = story(`:: Start
[[? Note]]
:: Note
Note`);
  const events: string[] = [];
  const unbind = s.subscribe((_, change) => {
    if (change) events.push(change);
  });
  click(s, 'Note');
  s.back();
  s.forward();
  s.back();
  click(s, 'Note');
  s.navigate('Start');
  unbind();
  assert.deepEqual(events, ['push', 'back', 'forward', 'back', 'push', 'replace']);
});

test('browsing an uncheckpointed reference beat preserves redo until the reader changes state', () => {
  const s = story(
    `:: Start
[[? Notes]]
[[! End]]
:: Notes
One~>Two
:: End
End`,
    'inkdown',
    { ...visualNovel, state: { x: 0 } },
  );
  click(s, 'End');
  s.undo();
  click(s, 'Notes');
  assert.equal(s.advance(), true);
  assert.equal(text(s.view), 'Two');
  s.back();
  s.load(s.save());
  assert.equal(s.redo(), true);
  assert.equal(s.current, 'End');
  s.undo();
  s.forward();
  assert.equal(text(s.view), 'Two');
  s.mutate((state) => state.x++);
  assert.equal(s.canRedo, false);
});

test('a host undo at the first beat does not turn its own activation into an undo point', () => {
  const s = story('A(link-undo:"Rewind")', 'karlowe', {
    host: (operation, _args, current) => operation === 'undo' && current.undo(),
  });
  const before = s.save();
  click(s, 'Rewind');
  assert.equal(s.save(), before);
});
