import { describe, test } from 'vitest';
import { Story, assert, compiled, emittedStory, text } from './helpers.js';
import type { SaveData } from '../../runtime/dist/index.js';

describe.each(['StoryIR', 'ESM'])('%s save upgrades', (backend) => {
  test('an upgrade can remove the final offer only at the actual saved decision', async () => {
    const source = `:: Start [start]
@choose result { @option(1, $open) {Train} } @else {Closed}
{{result === null}}
@do $coins += 10
Paid`;
    const state = { open: true, coins: 0 };
    const emitted = backend === 'ESM' ? await emittedStory(source, state) : undefined;
    const input = emitted?.module.default ?? JSON.parse(JSON.stringify(compiled(source).story));
    const first = new Story(input, { entry: 'Start', state, work: { id: 'train' } }).start();
    const next = new Story(input, { entry: 'Start', work: { id: 'train', saveVersion: 2 } });
    const upgrade = (draft: SaveData) => {
      draft.present.state.open = false;
    };
    try {
      const raw = first.save();
      const invalid = JSON.parse(raw);
      invalid.present.continuations.root.pending.key = 'retired';
      assert.throws(() => next.load(JSON.stringify(invalid), { upgrade }), { code: 'SAVE_WAIT' });
      next.load(raw, { upgrade });
      assert.equal(text(next.view).trim(), 'Closedtrue');
      assert.equal(next.state.coins, 0);
      assert.equal(next.advance(), true);
      assert.equal(next.state.coins, 10);
      assert.equal(text(next.view).trim(), 'ClosedtruePaid');
    } finally {
      first.dispose();
      next.dispose();
      await emitted?.dispose();
    }
  });

  test('a pending refund transfers to the other backend through an upgrade and back after the action', async () => {
    const source = `---
exports: [Refund]
---
@view Refund(label) {
  {{label ?? "Closed"}}
  @do $coins += $fare
  Paid {{$coins}}
}
:: Start [start]
@if ($bonus) { @Refund("Bonus") }
@choose result {
  @option("train", $open) {Train}
} @else { @Refund() }
{{result === null}}
:: Note
Timetable`;
    const state = { open: true, bonus: false, coins: 0, price: 10 };
    const emitted = await emittedStory(source, state);
    const data = JSON.parse(JSON.stringify(compiled(source).story));
    const [from, to] = backend === 'StoryIR' ? [data, emitted.module.default] : [emitted.module.default, data];
    const work = { id: 'train' };
    const first = new Story(from, { entry: 'Start', work, state }).start();
    const current = new Story(to, { entry: 'Start', work: { ...work, saveVersion: 2 } });
    try {
      first.reference('Note');
      first.mutate((draft) => {
        draft.open = false;
        draft.bonus = true;
      });
      first.back();
      const raw = first.save();
      assert.equal(text(first.view).trim(), 'Closed');
      current.load(raw, {
        upgrade(draft) {
          for (const snapshot of [draft.present, ...draft.past, ...draft.future]) {
            snapshot.state.fare = snapshot.state.price;
            delete snapshot.state.price;
          }
        },
      });
      assert.equal(current.suspension!.key, first.suspension!.key);
      assert.notEqual(current.suspension!.token, first.suspension!.token);
      assert.equal(text(current.view).trim(), 'Closed');
      assert.equal(current.state.coins, 0);
      assert.equal(current.advance(), true);
      assert.equal(current.state.coins, 10);
      assert.equal(text(current.view).replaceAll(/\s/g, ''), 'ClosedPaid10true');
      first.load(current.save());
      assert.equal(first.state.coins, 10);
      assert.equal(first.suspension, undefined);
      assert.equal(text(first.view), text(current.view));
    } finally {
      first.dispose();
      current.dispose();
      await emitted.dispose();
    }
  });

  test('one upgrade can rename positions and reshape all snapshots before linking the current route', async () => {
    const old = new Story(
      compiled(`:: Old [start]
Old~>End
:: Note
Details`).story,
      { work: { id: 'harbor' }, state: { gold: 2 } },
    ).start();
    old.mutate((state) => {
      state.gold = 3;
    });
    old.mutate((state) => {
      state.gold = 4;
    });
    old.undo();
    old.reference('Note');
    old.back();
    const raw = old.save();
    old.dispose();

    const source = `:: New [start]
New~>Balance {{ $wallet.gold }}
:: Glossary
Details`;
    const emitted = backend === 'ESM' ? await emittedStory(source, { wallet: { gold: 0 } }) : undefined;
    const input = emitted?.module.default ?? JSON.parse(JSON.stringify(compiled(source).story));
    const target = new Story(input, { entry: 'New', work: { id: 'harbor', saveVersion: 4 } });
    try {
      assert.throws(() => target.load(raw), { code: 'PASSAGE_MISSING' });
      const versions: number[][] = [];
      const events: string[] = [];
      target.onCommit(({ kind }) => events.push(kind));
      let retained!: SaveData;
      target.load(raw, {
        upgrade(draft, oldVersion, newVersion) {
          retained = draft;
          versions.push([oldVersion, newVersion]);
          for (const snapshot of [draft.present, ...draft.past, ...draft.future]) {
            snapshot.state.wallet = { gold: snapshot.state.gold };
            delete snapshot.state.gold;
            for (const position of [snapshot, ...snapshot.back, ...snapshot.forward]) {
              position.current = position.current === 'Old' ? 'New' : 'Glossary';
              position.continuations.root.fragment = position.current;
            }
          }
        },
      });
      assert.deepEqual(versions, [[1, 4]]);
      assert.deepEqual(events, ['load']);
      const upgraded = target.save();
      assert.equal(JSON.parse(upgraded).saveVersion, 4);
      retained.present.state.wallet = null;
      retained.past[0].state.wallet = null;
      retained.future[0].state.wallet = null;
      retained.present.forward[0].current = 'changed';
      assert.equal(target.save(), upgraded);
      assert.equal(target.current, 'New');
      assert.equal(text(target.view), 'New');
      assert.equal(target.forward(), true);
      assert.equal(target.current, 'Glossary');
      assert.equal(target.back(), true);
      assert.equal(target.undo(), true);
      assert.deepEqual(target.state.wallet, { gold: 2 });
      assert.equal(target.redo(), true);
      assert.deepEqual(target.state.wallet, { gold: 3 });
      assert.equal(target.redo(), true);
      assert.equal(target.advance(), true);
      assert.equal(text(target.view), 'NewBalance 4');
    } finally {
      target.dispose();
      await emitted?.dispose();
    }
  });
});
