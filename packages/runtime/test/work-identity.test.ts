import { test } from 'vitest';
import { Story, definePassage, definePassages } from '../dist/index.js';
import { assert, story, text } from './helpers.js';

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
  const start = definePassage({ id: 'Start', render: (ctx) => String(ctx.state.score) });
  const revised = new Story(definePassages(start), { entry: 'Start', work: { id: 'harbor', saveVersion: 2 } });
  revised.load(saved);
  assert.equal(text(revised.view), '5');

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
    [{ saveVersion: 1 }, 'SAVE_VERSION'],
    [{ saveVersion: undefined }, 'SAVE_VERSION'],
    [{ saveVersion: '2' }, 'SAVE_VERSION'],
    [{ executionKey: 'different execution plan' }, 'SAVE_EXECUTION'],
    [{ executionKey: undefined, story: data.executionKey }, 'SAVE_EXECUTION'],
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
