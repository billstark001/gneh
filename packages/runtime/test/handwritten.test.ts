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
        v.lazy((ctx) => String(ctx.continuation('x', () => '?'))),
        v.suspend({ type: 'signal', name: 'ready' }),
        v.suspend({ type: 'timer', durationMs: 10 }),
        v.suspend({ type: 'task', operation: 'download' }, 'download', 'data'),
        v.lazy((ctx) => String(ctx.continuation('data', () => '?'))),
      ),
  });
  const s = new Story(definePassages(passage), { ...wiki, entry: 'Read', now: () => 10 }).start();
  assert.equal(text(s.view), 'AB');
  assert.equal(s.advance('C'), true);
  assert.equal(s.advance(), false);
  assert.equal(text(s.view), 'ABC');
  assert.equal(s.signal('ready'), true);
  assert.equal(s.tick(19), false);
  assert.equal(s.tick(20), true);
  const save = s.save();
  assert.equal(s.completeTask('download', 'D'), true);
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
