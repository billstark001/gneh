import { test } from 'vitest';
import { v } from '../../core/dist/index.js';
import { Story, defineFragment, definePassage, definePassages, wiki } from '../dist/index.js';
import { assert, click, text } from './helpers.js';

test('continuous reading crosses steps and never bypasses required waits, including manual results', () => {
  const passage = definePassage({
    id: 'Read',
    render: () =>
      v.flow(
        v.step(() => 'A'),
        v.lazy(() => 'B'),
        v.suspend({ type: 'manual' }, 'answer', 'x'),
        v.lazy((ctx) => String(ctx.slot('x', () => '?'))),
        v.suspend({ type: 'signal', name: 'ready' }),
        v.suspend({ type: 'timer', durationMs: 10 }),
        v.suspend({ type: 'task', operation: 'download' }, 'download', 'data'),
        v.lazy((ctx) => String(ctx.slot('data', () => '?'))),
      ),
  });
  const s = new Story(definePassages(passage), { ...wiki, entry: 'Read', now: () => 10 }).start();
  assert.equal(text(s.view), 'AB');
  assert.equal(s.advance('C'), true);
  assert.equal(s.advance(), false);
  assert.equal(text(s.view), 'ABC');
  assert.equal(s.signal('ready'), true);
  assert.equal(s.tick(s.suspension!.token, 19), false);
  assert.equal(s.tick(s.suspension!.token, 20), true);
  const save = s.save();
  assert.equal(s.completeTask(s.suspension!.token, 'D'), true);
  assert.equal(text(s.view), 'ABCD');
  s.load(save);
  assert.equal(s.suspension?.resume.type, 'task');
  assert.equal(s.canUndo, false);
});

test('an included non-route fragment keeps its beat across references, saves and both undo stacks', () => {
  const inline = defineFragment({
    id: 'Inline',
    render: () =>
      v.flow(
        v.step(() => 'A'),
        v.step(() => 'B'),
        'C',
      ),
  });
  const home = definePassage({ id: 'Home', render: (ctx) => ctx.include(inline) });
  const note = definePassage({ id: 'Note', render: () => 'Read' });
  const passages = definePassages(home, note);
  const create = () => new Story(passages, { entry: 'Home', flow: { projection: 'current' } }).start();
  const s = create();
  s.advance();
  s.reference('Note');
  const t = create();
  t.load(s.save());
  assert.equal(t.back(), true);
  assert.equal(text(t.view), 'B');
  assert.equal(t.undo(), true);
  assert.equal(text(t.view), 'A');
  t.load(t.save());
  assert.equal(t.redo(), true);
  assert.equal(text(t.view), 'B');
  assert.equal(t.forward(), true);
  assert.equal(t.current, 'Note');
  t.back();
  assert.equal(t.advance(), true);
  assert.equal(text(t.view), 'C');
});

test('links resolve a local module binding to its registered canonical passage ID', () => {
  const note = definePassage({ id: 'guide#Note', render: () => 'Read' });
  const home = definePassage({
    id: 'Home',
    bindings: { Topic: note },
    render: (ctx) => ctx.link('Open', 'Topic'),
  });
  const s = new Story(definePassages(home, note), { entry: 'Home', ...wiki }).start();
  assert.equal(s.view[0].attrs.href, '#guide%23Note');
  click(s, 'Open');
  assert.equal(s.current, 'guide#Note');
  assert.equal(s.referenceHref, '#guide%23Note');
});

test('reference entry cannot invoke a host operation, but a deliberate reader action can', () => {
  const home = definePassage({ id: 'Home', render: () => 'Home' });
  const automatic = definePassage({ id: 'Auto', enter: (ctx) => ctx.host('save'), render: () => 'Auto' });
  const note = definePassage({
    id: 'Note',
    render: (ctx) => ({ kind: 'button', text: 'Save', activate: () => ctx.dispatch((action) => action.host('save')) }),
  });
  const calls: string[] = [];
  const s = new Story(definePassages(home, automatic, note), {
    entry: 'Home',
    host: (operation) => calls.push(operation),
  }).start();
  assert.throws(() => s.reference('Auto'), { code: 'REFERENCE_EFFECT' });
  assert.deepEqual(calls, []);
  s.reference('Note');
  click(s, 'Save');
  assert.deepEqual(calls, ['save']);
});

test('a pending flow fixes the result slot at first reach, including across a fresh load', () => {
  const page = definePassage({
    id: 'A',
    render: (ctx) =>
      v.flow(
        v.suspend({ type: 'task', operation: 'lookup', args: [ctx.state.key] }, 'quote', String(ctx.state.key)),
        v.lazy((current) => String(current.slot('alice', () => '?'))),
      ),
  });
  const create = () => new Story(definePassages(page), { entry: 'A', state: { key: 'alice' } });
  const s = create().start();
  s.mutate((d) => {
    d.key = 'bob';
  });
  const loaded = create();
  loaded.load(s.save());
  assert.deepEqual(loaded.suspension!.resume, { type: 'task', operation: 'lookup', args: ['alice'] });
  loaded.completeTask(loaded.suspension!.token, 42);
  assert.equal(text(loaded.view), '42');
});

test('a duplicate native anchor fails before accepting the first wait', () => {
  const page = definePassage({
    id: 'A',
    render: () => v.flow(v.suspend(undefined, 'same'), v.suspend(undefined, 'same')),
  });
  assert.throws(() => new Story(definePassages(page), { entry: 'A' }).start(), { code: 'DUPLICATE_KEY' });
});

test('settling a resumed effect refreshes earlier reads without issuing the next task or commit job twice', () => {
  let jobs = 0;
  let requests = 0;
  const page = definePassage({
    id: 'A',
    render(ctx) {
      const earlier = String(ctx.state.count);
      if (ctx.suspend('before')) return earlier;
      ctx.effect('increment', (tx) => {
        tx.state.count = Number(tx.state.count) + 1;
        tx.afterCommit(() => jobs++);
      });
      ctx.suspend('work', () => {
        requests++;
        return { type: 'task', operation: 'work', args: [ctx.state.count] };
      });
      return earlier;
    },
  });
  const s = new Story(definePassages(page), { entry: 'A', state: { count: 0 } }).start();
  assert.equal(text(s.view), '0');
  assert.equal(s.advance(), true);
  assert.equal(text(s.view), '1');
  const wait = s.suspension!;
  assert.deepEqual(wait.resume, { type: 'task', operation: 'work', args: [1] });
  assert.equal(s.completeTask(wait.token), true);
  assert.equal(text(s.view), '1');
  assert.deepEqual({ jobs, requests }, { jobs: 1, requests: 1 });
  s.dispose();
});

test('restoring an empty JS selection binds null before the first new include enters', () => {
  const refund = defineFragment({
    id: 'Refund',
    enter(ctx) {
      ctx.state.coins = Number(ctx.state.coins) + 10;
    },
    render: (ctx) => String(ctx.state.coins),
  });
  const home = definePassage({
    id: 'Home',
    render: () =>
      v.flow(
        v.select((ctx) => v.option('Buy', 1, !!ctx.state.open), {
          bind: 'answer',
          empty: (ctx) => (ctx.slot('answer', () => 'missing') === null ? 'Closed' : 'Missing'),
        }),
        v.lazy((ctx) => ctx.include(refund)),
        'Done',
      ),
  });
  const ref = definePassage({ id: 'Note', render: () => 'Hours' });
  const create = () =>
    new Story(definePassages(home, ref), { ...wiki, entry: 'Home', state: { open: true, coins: 0 } });
  const s = create().start();
  s.reference('Note');
  s.mutate((draft) => {
    draft.open = false;
  });
  s.back();
  assert.equal(text(s.view), 'Closed');
  assert.equal(s.suspension?.resume.type, 'manual');
  const copy = create();
  copy.load(s.save());
  assert.equal(copy.state.coins, 0);
  assert.equal(copy.advance(), true);
  assert.equal(text(copy.view), 'Closed10Done');
  copy.load(copy.save());
  assert.equal(text(copy.view), 'Closed10Done');
  assert.equal(copy.suspension, undefined);
  s.dispose();
  copy.dispose();
});
