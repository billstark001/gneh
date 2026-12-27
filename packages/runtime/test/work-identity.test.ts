import { test } from 'vitest';
import { Story, type LoadOptions, type SaveData } from '../dist/index.js';
import { assert, compiled, story, text } from './helpers.js';

test('the application supplies stable work identity separately from passage IDs and reading settings', () => {
  const work = { id: 'harbor', saveVersion: 2 };
  const source = story('First edition', 'inkdown', { work, state: { score: 5 } });
  work.id = 'other';
  work.saveVersion = 3;
  assert.deepEqual(source.work, { id: 'harbor', saveVersion: 2 });
  assert.ok(Object.isFrozen(source.work));

  const saved = source.save();
  const data = JSON.parse(saved);
  assert.equal(data.storyId, 'harbor');
  assert.equal(data.saveVersion, 2);
  const revised = story('Second edition', 'inkdown', { work: { id: 'harbor', saveVersion: 2 } });
  revised.load(saved);
  assert.equal(text(revised.view), 'Second edition');
  assert.equal(revised.state.score, 5);

  const other = story('Unrelated story', 'inkdown', { work, state: { lives: 3 } });
  const before = other.save();
  assert.equal(JSON.parse(before).executionKey, data.executionKey);
  assert.throws(() => other.load(saved), { code: 'SAVE_STORY' });
  assert.equal(other.save(), before);
});

test('a failed compatibility check leaves the current reading position and both histories intact', () => {
  const s = story('A~>B~>C', 'inkdown', { work: { id: 'harbor', saveVersion: 2 } });
  s.advance();
  s.advance();
  s.undo();
  assert.ok(s.canUndo && s.canRedo);
  const before = s.save();
  const data = JSON.parse(before);
  for (const [override, code] of [
    [{ abi: data.abi + 1 }, 'SAVE_ABI'],
    [{ storyId: 'Harbor' }, 'SAVE_STORY'],
    [{ storyId: null }, 'SAVE_STORY'],
    [{ saveVersion: 0 }, 'SAVE_VERSION'],
    [{ saveVersion: undefined }, 'SAVE_VERSION'],
    [{ saveVersion: '2' }, 'SAVE_VERSION'],
  ]) {
    const incompatible = JSON.stringify({ ...data, ...override });
    assert.throws(() => s.load(incompatible), { code });
    assert.equal(s.save(), before);
  }
  assert.equal(s.redo(), true);
  assert.equal(text(s.view), 'ABC');
});

test('version defaults apply at construction only, and anonymous saves require an anonymous Story', () => {
  const anonymous = story('Start');
  const identified = story('Start', 'inkdown', { work: { id: 'harbor' } });
  assert.equal(anonymous.work, undefined);
  assert.deepEqual(identified.work, { id: 'harbor', saveVersion: 1 });
  assert.equal(Object.hasOwn(JSON.parse(anonymous.save()), 'storyId'), false);
  assert.throws(() => identified.load(anonymous.save()), { code: 'SAVE_STORY' });
  assert.throws(() => anonymous.load(identified.save()), { code: 'SAVE_STORY' });
  for (const source of [anonymous, identified]) {
    const data = JSON.parse(source.save());
    assert.equal(data.saveVersion, 1);
    source.load(JSON.stringify(data));
    for (const saveVersion of [undefined, null]) {
      assert.throws(() => source.load(JSON.stringify({ ...data, saveVersion })), { code: 'SAVE_VERSION' });
    }
  }
});

test('invalid work definitions fail at construction', () => {
  for (const work of [null, {}, { id: 1 }, { id: '' }, { id: '   ' }])
    assert.throws(() => story('Start', 'inkdown', { work }), { code: 'WORK_ID' });
  for (const saveVersion of [null, '1', 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => story('Start', 'inkdown', { work: { id: 'harbor', saveVersion } }), { code: 'SAVE_VERSION' });
});

test('versions and layout hints alone never block a compatible save, and upgrades only run forward', () => {
  const target = story('A~>B', 'inkdown', { work: { id: 'harbor', saveVersion: 3 } });
  const data = JSON.parse(target.save());
  delete data.executionKey;
  delete data.present.continuations.root.layout;
  for (const version of [1, 3, 4]) {
    data.saveVersion = version;
    data.present.state.edition = version;
    target.load(JSON.stringify(data));
    assert.equal(target.state.edition, version);
    assert.equal(JSON.parse(target.save()).saveVersion, 3);
    if (version >= 3) target.load(JSON.stringify(data), { upgrade: () => assert.fail('unexpected upgrade') });
  }
  data.executionKey = 'different plan';
  data.present.continuations.root.layout = 'different layout';
  target.load(JSON.stringify(data));
  assert.equal(target.advance(), true);
  assert.equal(text(target.view), 'AB');
});

test('upgrades run inside the load transaction and cannot retarget or corrupt a running Story', () => {
  const target = story('A~>B~>C', 'inkdown', { work: { id: 'harbor', saveVersion: 3 } });
  target.advance();
  target.advance();
  target.undo();
  const before = target.save();
  const token = target.suspension!.token;
  const data = { ...JSON.parse(before), saveVersion: 1 };
  let commits = 0;
  target.onCommit(() => commits++);
  for (const [upgrade, expected] of [
    [
      () => {
        throw Error('upgrade failed');
      },
      /upgrade failed/,
    ],
    [async () => {}, { code: 'ASYNC_RESULT' }],
    [() => target.mutate(() => {}), { code: 'STORY_REENTRY' }],
    [() => target.reset(), { code: 'STORY_REENTRY' }],
    [
      (draft: SaveData) => {
        draft.storyId = 'other';
      },
      { code: 'SAVE_STORY' },
    ],
    [
      (draft: SaveData) => {
        draft.present.current = 'missing';
      },
      { code: 'PASSAGE_MISSING' },
    ],
    [
      (draft: SaveData) => {
        draft.present.state.invalid = NaN;
      },
      { code: 'E_STATE' },
    ],
  ] as const) {
    assert.throws(() => target.load(JSON.stringify(data), { upgrade }), expected);
    assert.equal(target.save(), before);
    assert.equal(target.suspension!.token, token);
    assert.equal(commits, 0);
  }
  assert.equal(target.redo(), true);
});

test('the original work and ABI are checked before the first upgrade on a lazy Story', () => {
  let calls = 0;
  const work = { id: 'harbor' };
  const saved = JSON.parse(story('Title', 'inkdown', { work }).save());
  const target = new Story(compiled('Title').story, { work: { ...work, saveVersion: 4 } });
  const options: LoadOptions = {
    upgrade() {
      calls++;
    },
  };
  for (const [fields, code] of [
    [{ abi: saved.abi + 1 }, 'SAVE_ABI'],
    [{ storyId: 'elsewhere' }, 'SAVE_STORY'],
    [{ saveVersion: -2 }, 'SAVE_VERSION'],
  ])
    assert.throws(() => target.load(JSON.stringify({ ...saved, ...fields }), options), { code });
  assert.equal(calls, 0);
  target.beforeRouteEnter(() => assert.fail('load must not enter'));
  target.load(JSON.stringify(saved), options);
  assert.equal(calls, 1);
});

test('stale undo and redo positions fail only when visited and leave both stacks intact', () => {
  const target = story('A~>B~>C');
  target.advance();
  target.advance();
  target.undo();
  const data = JSON.parse(target.save());
  data.past[0].current = 'retired';
  data.future[0].continuations.root = null;
  target.load(JSON.stringify(data));
  const before = target.save();
  const token = target.suspension!.token;
  assert.throws(() => target.undo(), { code: 'PASSAGE_MISSING' });
  assert.throws(() => target.redo(), { code: 'SAVE_CONTINUATION' });
  assert.equal(target.suspension!.token, token);
  assert.equal(target.save(), before);
  assert.equal(target.advance(), true);
  assert.equal(text(target.view), 'ABC');
});

test('an in-action load carries its upgrade into the replacement operation exactly once', () => {
  const target = story('A~>B', 'inkdown', { work: { id: 'harbor', saveVersion: 2 } });
  const old = JSON.parse(target.save());
  old.saveVersion = 1;
  delete old.executionKey;
  delete old.present.continuations.root.layout;
  const events: string[] = [];
  target.onCommit(({ kind }) => events.push(kind));
  target.mutate((draft) => {
    draft.discarded = true;
    target.load(JSON.stringify(old), {
      upgrade(data) {
        events.push('upgrade');
        data.present.state.replaced = true;
      },
    });
    assert.deepEqual(events, []);
  });
  assert.deepEqual(events, ['upgrade', 'load']);
  assert.deepEqual(target.state, { replaced: true });
  assert.equal(target.canUndo, false);
  const current = JSON.parse(target.save());
  assert.equal(typeof current.executionKey, 'string');
  assert.equal(typeof current.present.continuations.root.layout, 'string');
});
