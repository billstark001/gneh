import { test } from 'vitest';
import { Story, definePassage, definePassageSet, definePassages, type CommitEvent } from '../dist/index.js';
import { assert, compiled, text } from './helpers.js';

test('route handlers precede enter and render, preserve object identity and observe every redirect', () => {
  const mounts: string[] = [];
  const init = definePassage({
    id: 'init',
    render(ctx) {
      mounts.push(ctx.mount.kind);
      return [];
    },
  });
  const card = definePassage({
    id: 'card',
    enter(ctx) {
      mounts.push(ctx.mount.kind);
    },
    render: () => 'card',
  });
  const home = definePassage({
    id: 'home',
    enter(ctx) {
      assert.equal(ctx.state.visited, 'home');
      assert.ok(Object.isFrozen(ctx.mount));
      if (ctx.mount.kind === 'route') mounts.push(ctx.mount.cause);
    },
    render: (ctx) => ctx.include(card),
  });
  const hop = definePassage({
    id: 'hop',
    enter(ctx) {
      ctx.navigate('end', { message: 'ok' });
    },
    render: () => [],
  });
  const end = definePassage({ id: 'end', render: (ctx) => String(ctx.state.visited) });
  const s = new Story(definePassageSet({ passages: [init, home, hop], setup: [init] }), { entry: 'home' });
  const causes: string[] = [];
  const stop = s.beforeRouteEnter(({ passage, props, state, cause }) => {
    causes.push(cause);
    assert.equal(s.passages.get(passage.id), passage);
    if (passage === end) {
      assert.equal(props.message, 'ok');
      assert.throws(() => Reflect.set(props, 'message', 'changed'), { code: 'READ_ONLY' });
    }
    state.visited = String(state.visited ?? '') + passage.id;
  });
  const commits: string[] = [];
  s.onCommit(({ kind, current }) => commits.push(kind + '/' + current));
  s.start().start();
  s.register(end);
  s.navigate(hop);
  assert.equal(text(s.view), 'homehopend');
  assert.deepEqual(causes, ['start', 'navigate', 'redirect']);
  assert.deepEqual(commits, ['start/home', 'decision/end']);
  s.reset();
  assert.deepEqual(mounts, ['setup', 'start', 'include', 'setup', 'reset', 'include']);
  assert.deepEqual(causes, ['start', 'navigate', 'redirect', 'reset']);
  stop();
  s.navigate(end);
  assert.equal(text(s.view), 'home');
  assert.throws(() => s.beforeRouteEnter(() => {}), { code: 'STORY_STARTED' });
});

test('reference browsing and restoration expose their mount context without fresh narrative entries', () => {
  const page = definePassage({
    id: 'A',
    render({ mount }) {
      return mount.kind === 'route' ? mount.cause : mount.kind;
    },
  });
  const s = new Story(definePassages(page), { entry: 'A' });
  const commits: CommitEvent[] = [];
  let entries = 0;
  s.beforeRouteEnter(() => entries++);
  const stop = s.onCommit((event) => commits.push(event));
  assert.deepEqual(commits, []);
  const saved = s.save();
  s.reference('A');
  assert.equal(text(s.view), 'reference');
  s.back();
  assert.equal(text(s.view), 'restore');
  s.forward();
  s.navigate('A');
  assert.equal(text(s.view), 'navigate');
  s.undo();
  s.redo();
  s.load(saved);
  assert.equal(text(s.view), 'restore');
  stop();
  s.mutate(() => {});
  assert.equal(entries, 2);
  assert.deepEqual(
    commits.map((e) => e.kind),
    ['start', 'reference', 'back', 'forward', 'decision', 'undo', 'redo', 'load'],
  );
  assert.deepEqual(
    commits.map((e) => e.reference),
    [false, true, false, true, false, true, false, false],
  );
});

test('compiled bodies see the draft before their first effect and observer errors leave commits intact', () => {
  const s = new Story(compiled('@do $seen = $visits;\nFirst~>Second').story);
  const events: CommitEvent[] = [];
  s.beforeRouteEnter(({ state }) => {
    state.visits = Number(state.visits ?? 0) + 1;
  });
  s.onCommit((event) => {
    assert.throws(() => Reflect.set(event.state, 'seen', 0), { code: 'READ_ONLY' });
    events.push(event);
  });
  const unsubscribe = s.subscribe(() => {
    if (s.state.fail) throw new Error('late failure');
  });
  assert.equal(s.state.seen, 1);
  s.advance();
  assert.throws(
    () =>
      s.mutate((state) => {
        state.fail = true;
      }),
    /late failure/,
  );
  unsubscribe();
  s.mutate((state) => {
    state.seen = 2;
  });
  assert.deepEqual(
    events.map((e) => e.kind),
    ['start', 'resume', 'action', 'action'],
  );
  assert.equal(events[0].state.seen, 1);
  assert.equal(s.state.fail, true);
});

test('entry exceptions roll back the draft, and a replaced action reports only the restore', () => {
  const page = definePassage({ id: 'A', render: () => 'A' });
  const s = new Story(definePassages(page), { entry: 'A' });
  const events: string[] = [];
  s.beforeRouteEnter(({ state, props }) => {
    state.visits = Number(state.visits ?? 0) + 1;
    if (props.fail) throw new Error('entry failed');
  });
  s.onCommit(({ kind }) => events.push(kind));
  s.start();
  assert.throws(() => s.navigate('A', { fail: true }), /entry failed/);
  assert.equal(s.state.visits, 1);
  s.navigate('A');
  s.mutate(() => s.undo());
  s.mutate(() => s.reset());
  assert.deepEqual(events, ['start', 'decision', 'undo', 'reset']);
  assert.equal(s.state.visits, 1);
});

test('committed state survives observer errors and Story cleanup runs once after frame cleanup', () => {
  const log: string[] = [];
  const page = definePassage({
    id: 'A',
    enter(ctx) {
      ctx.onDispose(() => log.push('frame'));
    },
    render: () => 'A',
  });
  const s = new Story(definePassages(page), { entry: 'A' }).start();
  s.onCommit(() => {
    throw new Error('observer failed');
  });
  s.onCommit(({ kind }) => log.push(kind));
  s.onDispose(() => log.push('removed'))();
  s.onDispose(() => log.push('story'));
  assert.throws(
    () =>
      s.mutate((state) => {
        state.done = true;
      }),
    /observer failed/,
  );
  assert.equal(s.state.done, true);
  assert.equal(s.canUndo, true);
  s.dispose();
  s.dispose();
  assert.deepEqual(log, ['action', 'frame', 'story']);
  assert.throws(() => s.onDispose(() => {}), { code: 'STORY_DISPOSED' });
});

test('an unavailable traversal leaves other work in the action intact', () => {
  const s = new Story(compiled('{{ $n }}').story, { state: { n: 0 } }).start();
  const log: string[] = [];
  s.onCommit(({ kind }) => log.push(kind));
  s.mutate((state) => {
    state.n = 1;
    assert.equal(s.undo(), false);
  });
  assert.equal(text(s.view), '1');
  assert.deepEqual(log, ['action']);
  assert.equal(s.undo(), true);
  assert.equal(text(s.view), '0');
  s.mutate(() => {
    assert.equal(s.undo(), false);
  });
  assert.equal(s.canUndo, false);
  assert.equal(s.canRedo, true);
});

test('a view observer cannot accidentally attach a failed reentrant action to the committing queue', () => {
  const writes: string[] = [];
  const home = definePassage({ id: 'A', render: () => 'A' });
  const other = definePassage({
    id: 'B',
    enter(ctx) {
      ctx.host('save');
      throw new Error('broken entry');
    },
    render: () => [],
  });
  const s = new Story(definePassages(home, other), {
    entry: 'A',
    host(op, _, current, tx) {
      tx!.afterCommit(() => writes.push(op));
    },
  });
  s.subscribe(() => {
    if (s.state.edited) assert.throws(() => s.navigate(other), { code: 'STORY_REENTRY' });
  });
  s.mutate((state) => {
    state.edited = true;
  });
  assert.deepEqual(writes, []);
  assert.equal(s.current, 'A');
  assert.equal(s.state.edited, true);
});

test('a disposed Story cannot restart or publish new effects', () => {
  const s = new Story(compiled('Hello').story);
  const save = s.save();
  s.dispose();
  for (const operation of [
    () => s.start(),
    () => s.subscribe(() => {}),
    () => s.save(),
    () => s.reset(),
    () => s.load(save),
    () => s.mutate(() => {}),
    () => s.view,
  ]) {
    assert.throws(operation, { code: 'STORY_DISPOSED' });
  }
  s.dispose();
});
