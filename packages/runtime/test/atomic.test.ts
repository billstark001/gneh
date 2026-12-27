import { test } from 'vitest';
import { v, type FragmentContext, type State, type View, type RenderInput } from '../../core/dist/index.js';
import { Story, definePassages, definePassage } from '../dist/index.js';
import { assert, story, text, click } from './helpers.js';

const native = (render: (ctx: FragmentContext) => RenderInput) => definePassages(definePassage({ id: 'A', render }));
const flatten = (views: View[]): View[] => views.flatMap((view) => [view, ...flatten(view.children ?? [])]);

test('failed navigation keeps the live mount, inputs, execution slots, random stream and wait token', () => {
  let releases = 0,
    entries = 0,
    discarded = 0,
    installed = 0;
  const a = definePassage({
    id: 'A',
    enter(ctx) {
      entries++;
      ctx.onDispose(() => releases++);
    },
    render(ctx) {
      ctx.resource('events', () => {
        installed++;
        return () => {
          installed--;
        };
      });
      const count = ctx.slot('count', () => 0);
      return v.flow(
        v.button('Go', () =>
          ctx.dispatch((tx) => {
            tx.setSlot('count', count + 1);
            tx.state.roll = tx.random(1, 1000);
            tx.navigate('Bad');
          }),
        ),
        v.suspend({ type: 'task', operation: 'lookup' }, 'job'),
      );
    },
  });
  const bad = definePassage({
    id: 'Bad',
    enter(ctx) {
      ctx.onDispose(() => discarded++);
      ctx.resource('aborted', () => {
        installed++;
      });
    },
    render() {
      throw Error('declined');
    },
  });
  const s = new Story(definePassages(a, bad), { entry: 'A' }).start();
  let events = 0;
  s.onCommit(() => events++);
  const before = s.save();
  const go = s.view[0].activate!;
  const token = s.suspension!.token;
  for (let i = 0; i < 2; i++) {
    assert.throws(() => go(), /declined/);
    assert.equal(s.save(), before);
    assert.equal(s.suspension!.token, token);
  }
  assert.deepEqual(
    { entries, releases, discarded, installed, events },
    { entries: 1, releases: 0, discarded: 2, installed: 1, events: 0 },
  );
  s.load(before);
  assert.equal(installed, 1);
  assert.equal(releases, 1);
  assert.equal(entries, 1);
  go();
  assert.equal(s.completeTask(token), false);
  s.dispose();
  assert.equal(installed, 0);
});

test('reader callbacks expire on removal and cannot revive after the same offer reappears', () => {
  const s = story(
    `@action buy() { @do $gold -= 10; }
@if ($gold >= 10) { [[Buy => buy()]] }
{{ $gold }}`,
    'inkdown',
    { state: { gold: 10 } },
  );
  const buy = flatten(s.view).find((v) => v.activate)!.activate!;
  let commits = 0;
  s.onCommit(() => commits++);
  buy();
  buy();
  assert.equal(commits, 1);
  assert.equal(s.state.gold, 0);
  s.mutate((d) => {
    d.gold = 10;
  });
  buy();
  assert.equal(s.state.gold, 10);
  click(s, 'Buy');
  assert.equal(s.state.gold, 0);
});

test('first reach freezes request data, delivery is retryable after abort and stale across reconstruction', () => {
  let requests = 0;
  const pages = native((ctx) => {
    const waiting = ctx.suspend(
      'lookup',
      () => {
        requests++;
        return { type: 'task', operation: 'lookup', args: [ctx.state.person] };
      },
      (value, a) => {
        if (value === 'bad') throw Error('invalid result');
        a.setSlot('result', value ?? null);
      },
    );
    return waiting ? 'busy' : String(ctx.slot('result', () => '?'));
  });
  const s = new Story(pages, { entry: 'A', state: { person: 'Alice' } }).start();
  const first = s.suspension!;
  s.mutate((d) => {
    d.person = 'Bob';
  });
  assert.deepEqual(s.suspension, first);
  const save = s.save();
  assert.throws(() => s.completeTask(first.token, 'bad'), /invalid result/);
  assert.equal(s.completeTask(first.token, 'ok'), true);
  assert.equal(text(s.view), 'ok');
  assert.equal(s.completeTask(first.token), false);
  s.load(save);
  assert.equal(requests, 1);
  assert.deepEqual(s.suspension!.resume, first.resume);
  const second = s.suspension!.token;
  assert.equal(s.completeTask(first.token), false);
  s.reset();
  assert.equal(s.completeTask(second), false);
  assert.equal(s.completeTask(s.suspension!.token, 'fresh'), true);
  assert.equal(requests, 2);
});

test('active timers pause when hidden, while browsing a reference and offline. Wall timers keep their deadline', () => {
  for (const clock of ['active', 'wall'] as const) {
    let now = 1000;
    const pages = definePassages(
      definePassage({
        id: 'A',
        render: () => v.flow(v.suspend({ type: 'timer', durationMs: 500, clock }, 'timer'), 'done'),
      }),
      definePassage({ id: 'Ref', render: () => 'ref' }),
    );
    const make = () => new Story(pages, { entry: 'A', now: () => now });
    const s = make().start();
    const first = s.suspension!.token;
    now += 100;
    s.setActive(false);
    now += 300;
    s.setActive(true);
    s.reference('Ref');
    now += 250;
    s.back();
    const t = make();
    const save = s.save();
    now += 2000;
    t.load(save);
    const token = t.suspension!.token;
    assert.equal(t.tick(first), false);
    assert.equal(t.tick(token), clock === 'wall');
    if (clock === 'active') {
      now += 399;
      assert.equal(t.tick(token), false);
      now++;
      assert.equal(t.tick(token), true);
    }
    assert.equal(text(t.view), 'done');
    assert.equal(t.tick(token), false);
  }
});

test('the world is a JSON value tree on commit, including retained drafts and incoming objects', async () => {
  const s = story('{{ $a.n }}/{{ $b.n }}', 'inkdown', { state: { a: { n: 1 }, b: { n: 1 } } });
  let retained!: State;
  const external = { n: 3 };
  s.mutate((d) => {
    retained = d;
    d.b = d.a = external;
  });
  retained.a = 0;
  external.n = 4;
  const save = s.save();
  for (let i = 0; i < 2; i++) {
    s.mutate((d) => {
      (d.a as State).n = 7;
    });
    assert.equal(text(s.view), '7/3');
    s.load(save);
  }
  assert.throws(
    () =>
      s.mutate(async (d) => {
        d.a = null;
        await Promise.resolve();
        d.b = null;
      }),
    { code: 'ASYNC_RESULT' },
  );
  await Promise.resolve();
  assert.equal(s.save(), save);
});

test('persistent slots and transient JS resources have disjoint names and lifetimes', () => {
  let calls = 0;
  const s = new Story(
    native((ctx) => {
      const local = ctx.local('continuation:x', () => ({ id: ++calls, handle: new Map() }));
      const value = ctx.slot('x', () => ({ id: ++calls }));
      assert.throws(
        () => {
          value.id = 5;
        },
        { code: 'READ_ONLY' },
      );
      return local.id + '/' + value.id;
    }),
    { entry: 'A' },
  ).start();
  assert.equal(text(s.view), '1/2');
  const saved = s.save();
  assert.deepEqual(JSON.parse(saved).present.continuations.root.slots, { x: { id: 2 } });
  s.load(saved);
  assert.equal(text(s.view), '3/2');
});

test('commit delivery is ordered. Direct reentry fails and queued work follows the complete batch', () => {
  const s = story('A', 'inkdown', { state: { n: 0 } });
  const seen: unknown[] = [];
  s.onCommit((e) => {
    if (e.state.n !== 1) return;
    assert.throws(
      () =>
        s.mutate((d) => {
          d.n = 9;
        }),
      { code: 'STORY_REENTRY' },
    );
    s.post(() =>
      s.mutate((d) => {
        d.n = 2;
      }),
    );
  });
  s.onCommit((e) => seen.push([e.sequence, e.state.n, s.state.n, e.checkpoint]));
  s.mutate((d) => {
    d.n = 1;
  });
  assert.deepEqual(seen, [
    [2, 1, 1, true],
    [3, 2, 2, true],
  ]);
});

test('a retained context cannot rewrite the execution graph outside an operation', () => {
  let held!: FragmentContext;
  const s = new Story(
    native((ctx) => {
      held = ctx;
      return 'A';
    }),
    { entry: 'A' },
  ).start();
  const save = s.save();
  for (const change of [
    () => held.slot('late', () => 99),
    () => held.suspend('stale', { type: 'task', operation: 'sleep' }),
    () => held.include('A'),
    () => held.effect('late', () => {}),
  ])
    assert.throws(change, { code: 'TRANSACTION_CLOSED' });
  assert.equal(s.save(), save);
  assert.equal(s.suspension, undefined);
});
