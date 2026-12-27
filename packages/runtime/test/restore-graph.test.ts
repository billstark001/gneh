import { test } from 'vitest';
import type { Expression } from '../../core/dist/index.js';
import { Story } from '../dist/index.js';
import { assert, compiled, story, text, click } from './helpers.js';

test('portable region edits restore interactive content in order without replay or retaining host decoration', () => {
  const ir = compiled(
    '|status>[closed](link:"open")[(replace:?status)[open(link:"buy")[(set:$n to $n+1)paid]](prepend:?status)[<](append:?status)[>]]',
    'karlowe',
  ).story;
  const s = new Story(ir, { state: { n: 0 } }).start();
  click(s, 'open');
  assert.equal(text(s.view), '<openbuy>');
  s.region('status').set('decoration');
  assert.equal(text(s.view), 'decoration');
  const t = new Story(ir);
  t.load(s.save());
  assert.equal(text(t.view), '<openbuy>');
  click(t, 'buy');
  assert.equal(t.state.n, 1);
  t.load(t.save());
  assert.equal(text(t.view), '<openpaid>');
  assert.equal(t.state.n, 1);
});

test('a dormant reference is checked on return and a dormant declaration is checked on undo', () => {
  const s = story(`:: Start [start]
A~>B~>C
:: Ref
See`);
  s.advance();
  s.reference('Ref');
  const saved = s.save();
  const bad = story(`:: Start [start]
No longer waiting
:: Ref
See`);
  bad.load(saved);
  const before = bad.save();
  assert.throws(() => bad.back(), { code: 'SAVE_WAIT' });
  assert.equal(bad.save(), before);
  const revised = story(`:: Start [start]
One~>Two~>Three
:: Ref
See
:: Later
New`);
  revised.load(saved);
  revised.back();
  assert.equal(text(revised.view), 'OneTwo');
  revised.navigate('Later');
  const malformed = JSON.parse(revised.save());
  const ref = { kind: 'gneh.callable-ref', passage: 'Start', declaration: 'missing', captures: {} };
  malformed.past.at(-1).state.ref = ref;
  revised.load(JSON.stringify(malformed));
  const intact = revised.save();
  assert.throws(() => revised.undo(), { code: 'E_CALLABLE_REF' });
  malformed.present.state.ref = ref;
  assert.throws(() => revised.load(JSON.stringify(malformed)), { code: 'E_CALLABLE_REF' });
  assert.equal(revised.save(), intact);
});

test('a reference changes the world without entering a new effect arm on return', () => {
  const s = story(
    `:: Start [start]
@if ($unlocked) {
@do $score += 1
New
}
[[? Ref]]
:: Ref
@action unlock() { @do $unlocked = true; }
[[Unlock => unlock()]]`,
    'inkdown',
    { state: { unlocked: false, score: 0 } },
  );
  s.reference('Ref');
  click(s, 'Unlock');
  s.back();
  assert.equal(s.state.unlocked, true);
  assert.equal(s.state.score, 0);
  assert.doesNotMatch(text(s.view), /New/);
  s.mutate((d) => {
    d.extra = 1;
  });
  assert.equal(s.state.score, 0);
});

test('host projection cannot jump past an authored wait or run subsequent writes', () => {
  const s = story('|box>[A~>B](set: $n to 1)C', 'karlowe', { state: { n: 0 } });
  const saved = s.save();
  const wait = s.suspension!;
  s.region('box').set('Decoration');
  assert.equal(text(s.view), 'Decoration');
  assert.equal(s.suspension!.token, wait.token);
  assert.equal(s.state.n, 0);
  assert.equal(s.save(), saved);
  s.load(saved);
  assert.equal(text(s.view), 'A');
  s.advance();
  assert.equal(s.state.n, 1);
});

test('invalid lexical changes never commit or poison the next operation', () => {
  const s = story(`@let _x = 0
@action bad() { @do _x = 0/0; }
[[Bad => bad]]`);
  const saved = s.save();
  assert.throws(() => click(s, 'Bad'), { code: 'E_STATE' });
  assert.equal(s.save(), saved);
  assert.equal(s.canUndo, false);
  s.mutate((d) => {
    d.ok = true;
  });
  assert.equal(s.undo(), true);
});

test('a changed module view can restore an earlier wait and ignore old view layout hints', () => {
  const source = story(`@view Scene() { A~>B~>C }
:: Start [start]
@Scene()
:: End
Fin`);
  source.advance();
  source.navigate('End');
  const changed = story(`@view Scene() { One~>Two~>Three~>Four }
:: Start [start]
@Scene()
:: End
Fin`);
  const saved = JSON.parse(source.save());
  saved.past.at(-1).continuations.root.internal['view-layout:root/0'] = 'old';
  changed.load(JSON.stringify(saved));
  assert.equal(changed.undo(), true);
  assert.equal(text(changed.view).trim(), 'OneTwo');
  assert.equal(changed.advance(), true);
  assert.equal(text(changed.view).trim(), 'OneTwoThree');
});

test('a saved wait must match a reachable location and cannot also be marked passed', () => {
  const s = story('First~>Last');
  const saved = s.save();
  for (const fault of ['passed', 'unreachable', 'kind']) {
    const bad = JSON.parse(saved);
    const frame = bad.present.continuations.root;
    if (fault === 'passed') frame.passed.push(frame.pending.key);
    else if (fault === 'kind') frame.pending.resume = { type: 'task', operation: 'unrelated' };
    else frame.pending.key = 'unknown';
    assert.throws(() => s.load(JSON.stringify(bad)), { code: 'SAVE_WAIT' });
    assert.equal(s.save(), saved);
  }
});

test('compiled waits check the reached instruction without evaluating saved arguments twice', () => {
  const { story: ir } = compiled(`A
@pause(wait)
B`);
  const wait = ir.modules[0].passages[0].body[1];
  assert.equal(wait.type, 'suspend');
  const argument: Expression = {
    ast: {
      type: 'CallExpression',
      callee: { type: 'Identifier', name: 'argument' },
      arguments: [],
      optional: false,
    },
    source: 'argument()',
    span: wait.span,
  };
  let calls = 0;
  const options = { bindings: { argument: () => ++calls } };
  wait.purpose = 'required';
  wait.resume = { type: 'task', operation: 'read', args: [argument] };
  const first = new Story(ir, options).start();
  const saved = first.save();
  const restored = new Story(ir, options);
  restored.load(saved);
  assert.equal(calls, 1);
  assert.deepEqual(restored.suspension?.resume, { type: 'task', operation: 'read', args: [1] });
  assert.equal(restored.completeTask(first.suspension!.token), false);
  assert.equal(restored.completeTask(restored.suspension!.token), true);
  assert.equal(text(restored.view), 'AB');
  const changed = structuredClone(ir);
  const other = changed.modules[0].passages[0].body[1];
  assert.equal(other.type, 'suspend');
  other.resume = { type: 'task', operation: 'write', args: [argument] };
  assert.throws(() => new Story(changed, options).load(saved), { code: 'SAVE_WAIT' });
  assert.equal(calls, 1);
});
