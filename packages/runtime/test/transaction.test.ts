import { test } from 'vitest';
import { Story, definePassage, definePassages, definePassageSet, type Transaction } from '../dist/index.js';
import { assert, click, compiled } from './helpers.js';

test('entry, nested dispatch and redirect share one queue per operation with closed handles after commit', () => {
  const log: string[] = [];
  const handles: Transaction[] = [];
  const start = definePassage({
    id: 'Start',
    enter: (ctx) => {
      ctx.host('entry');
    },
    render(ctx) {
      return {
        kind: 'button',
        text: 'go',
        activate: () =>
          ctx.dispatch((a) => {
            a.host('outer');
            a.dispatch((nested) => nested.host('inner'));
            a.navigate('Hop');
          }),
      };
    },
  });
  const hop = definePassage({
    id: 'Hop',
    enter(ctx) {
      ctx.host('hop');
      ctx.navigate('End');
    },
    render: () => [],
  });
  const end = definePassage({
    id: 'End',
    enter(ctx) {
      ctx.host('end');
      ctx.state.done = true;
    },
    render: () => 'end',
  });
  const s = new Story(definePassages(start, hop, end), {
    entry: 'Start',
    host(operation, _, current, tx) {
      assert.ok(tx);
      handles.push(tx);
      tx.afterCommit(() => {
        assert.throws(() => tx.afterCommit(() => {}), { code: 'TRANSACTION_CLOSED' });
        log.push([operation, current.current, current.canUndo].join('/'));
      });
    },
  });
  s.onCommit(({ kind }) => log.push(kind));
  s.start();
  click(s, 'go');
  assert.deepEqual(log, [
    'entry/Start/false',
    'start',
    'outer/End/true',
    'inner/End/true',
    'hop/End/true',
    'end/End/true',
    'decision',
  ]);
  assert.equal(handles.length, 5);
  assert.notEqual(handles[0], handles[1]);
  assert.equal(new Set(handles.slice(1)).size, 1);
});

test('script save captures a value at the call and publishes only after listeners and traces', () => {
  const source = `
    @action take {
      @do $count += 1;
      @do host("save");
      @do $count += 1;
    }
    [[Take => take]]
  `;
  const ir = compiled(source).story;
  let fail = 'listener';
  const results: number[] = [];
  let last: Transaction | undefined;
  const s = new Story(ir, {
    state: { count: 0 },
    host(_, args, current, tx) {
      assert.ok(tx);
      last = tx;
      const snapshot = current.save();
      tx.afterCommit(() => results.push(JSON.parse(snapshot).present.state.count));
    },
    onTrace(event) {
      if (fail === 'trace' && event.type === 'action') throw new Error('trace failed');
    },
  });
  s.subscribe(() => {
    if (fail === 'listener' && s.state.count) throw new Error('listener failed');
  });
  for (fail of ['listener', 'trace']) {
    assert.throws(() => click(s, 'Take'), new RegExp(fail + ' failed'));
    assert.deepEqual(results, []);
    assert.equal(s.state.count, 0);
    assert.throws(() => last!.afterCommit(() => {}), { code: 'TRANSACTION_CLOSED' });
  }
  fail = '';
  click(s, 'Take');
  assert.deepEqual(results, [1]);
  assert.equal(s.state.count, 2);
});

test('an undo, load or reset initiated in an action owns the commit and cancels the old queue', () => {
  for (const replacement of ['undo', 'reset', 'load'] as const) {
    const log: string[] = [];
    let old: Transaction | undefined;
    let saved = '';
    const page = definePassage({
      id: 'A',
      enter: (ctx) => {
        ctx.host('entry');
      },
      render: (ctx) => ({
        kind: 'button',
        text: 'go',
        activate: () => ctx.dispatch((action) => action.host('replace')),
      }),
    });
    const s = new Story(definePassages(page), {
      entry: 'A',
      host(operation, _, current, tx) {
        assert.ok(tx);
        tx.afterCommit(() => log.push(operation));
        if (operation === 'replace') {
          old = tx;
          if (replacement === 'load') current.load(saved);
          else current[replacement]();
        }
      },
    });
    saved = s.save();
    s.navigate('A');
    log.length = 0;
    s.onCommit(({ kind }) => log.push(kind));
    click(s, 'go');
    assert.deepEqual(log, replacement === 'reset' ? ['entry', 'reset'] : [replacement]);
    assert.throws(() => old!.afterCommit(() => {}), { code: 'TRANSACTION_CLOSED' });
  }
});

test('a destination reset drops the initiating queue, including on an outer failure', () => {
  let fail = true;
  const log: string[] = [];
  const start = definePassage({
    id: 'A',
    enter: (ctx) => {
      ctx.host('entry');
    },
    render: () => 'A',
  });
  const relay = definePassage({
    id: 'B',
    enter: (ctx) => {
      ctx.host('reset');
    },
    render: () => [],
  });
  const s = new Story(definePassages(start, relay), {
    entry: 'A',
    host(operation, _, current, tx) {
      tx!.afterCommit(() => log.push(operation));
      if (operation === 'reset') current.reset();
    },
    onTrace(event) {
      if (fail && event.type === 'navigate') throw new Error('outer failed');
    },
  }).start();
  log.length = 0;
  assert.throws(() => s.navigate('B'), /outer failed/);
  assert.deepEqual(log, []);
  fail = false;
  s.navigate('B');
  assert.deepEqual(log, ['entry']);
});

test('commit job errors cannot undo the replacement or suppress other jobs and listeners', () => {
  const log: string[] = [];
  const page = definePassage({ id: 'A', render: () => 'A' });
  const relay = definePassage({
    id: 'B',
    enter: (ctx) => {
      ctx.host('reset');
    },
    render: () => [],
  });
  const setup = definePassage({
    id: 'init',
    render(ctx) {
      ctx.host('setup');
      return [];
    },
  });
  let fail = false;
  const s = new Story(definePassageSet({ passages: [page, relay, setup], setup: [setup] }), {
    entry: 'A',
    host(operation, _, current, tx) {
      assert.ok(tx);
      if (operation === 'reset') return current.reset();
      if (fail) {
        tx.afterCommit(() => {
          throw new Error('quota');
        });
        tx.afterCommit(() => log.push('later'));
      }
    },
  }).start();
  s.mutate((state) => {
    state.value = 42;
  });
  s.onCommit(({ kind }) => log.push(kind));
  fail = true;
  assert.throws(() => s.navigate('B'), /quota/);
  assert.deepEqual(s.state, {});
  assert.equal(s.canUndo, false);
  assert.deepEqual(log, ['later', 'reset']);
});

test('repeatable render calls cannot enqueue work, while resumed effects can', () => {
  const writes: string[] = [];
  const page = definePassage({
    id: 'A',
    render(ctx) {
      ctx.host('render');
      if (!ctx.suspend('wait')) ctx.effect('saved', (effect) => effect.host('save'));
      return [];
    },
  });
  const s = new Story(definePassages(page), {
    entry: 'A',
    host(op, _, current, tx) {
      if (op === 'render') assert.equal(tx, undefined);
      else tx!.afterCommit(() => writes.push(op));
    },
  }).start();
  s.advance();
  s.load(s.save());
  s.undo();
  s.redo();
  assert.deepEqual(writes, ['save']);
});
