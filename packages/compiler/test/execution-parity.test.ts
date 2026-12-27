import { describe, test } from 'vitest';
import { Story, all, assert, click, compiled, emittedStory, text } from './helpers.js';
import type { State } from '../../core/dist/index.js';

// Assert each result independently so a defect shared by both backends cannot pass by agreement.
describe.each(['StoryIR', 'ESM'])('%s execution', (backend) => {
  async function run(source: string, state: State, check: (story: Story) => void) {
    const emitted = backend === 'ESM' ? await emittedStory(source, state) : undefined;
    const story =
      emitted?.story ?? new Story(JSON.parse(JSON.stringify(compiled(source, 'inkdown', { state }).story))).start();
    try {
      check(story);
    } finally {
      if (emitted) await emitted.dispose();
      else story.dispose();
    }
  }

  test('a resumed effect settles earlier reactive content and revokes its input before publication', () =>
    run(
      `:: Start [start]
@action buy() { @do $gold -= 10; }
@if ($gold >= 10) { [[Buy => buy()]] }
~>
@effect { @do $gold = 0; }
Balance {{$gold}}`,
      { gold: 10 },
      (story) => {
        const buy = all(story.view).find((node) => node.kind === 'button')?.activate;
        assert.ok(buy);
        const delivered: string[] = [];
        story.subscribe((view) => delivered.push(text(view).trim()));
        assert.equal(story.advance(), true);
        assert.deepEqual(delivered, ['Buy', 'Balance 0']);
        const saved = story.save();
        buy();
        assert.equal(story.state.gold, 0);
        assert.equal(story.save(), saved);
        story.load(saved);
        assert.equal(text(story.view).trim(), 'Balance 0');
      },
    ));

  test('loop variables shadow live exports without writing to the module', () =>
    run(
      `---
exports: [x]
---
@let x = 1
:: Start [start]
@each (x of [2]; key x) { {{ x }} }
Out {{ x }}`,
      {},
      (story) => assert.equal(text(story.view).trim(), '2 Out 1'),
    ));

  test('a null option resolves a selection and the following effect settles only reactive reads', () =>
    run(
      `:: Start [start]
@materialized {Paid {{ $price }}}
Due {{ $price }}
@choose result {
  @option(null) {Free}
} @else {Sold out}
@effect { @do $price -= 1; }
@pause(report)
{{ result === null }}`,
      { price: 5 },
      (story) => {
        assert.equal(story.suspension?.resume.type, 'decision');
        click(story, 'Free');
        assert.equal(text(story.view), 'Paid 5Due 4');
        assert.equal(story.suspension?.resume.type, 'manual');
        story.load(story.save());
        assert.equal(story.advance(), true);
        assert.equal(text(story.view), 'Paid 5Due 4true');
        assert.equal(story.state.price, 4);
      },
    ));

  test('exporting a view preserves its entry effects when deciding whether to freeze a branch', () =>
    run(
      `---
exports: [Gift]
---
@view Gift() { @do $coins += 1; }
:: Start [start]
@if ($open) { @Gift() }
Coins {{ $coins }}`,
      { open: false, coins: 0 },
      (story) => {
        story.mutate((state) => {
          state.open = true;
        });
        assert.equal(story.state.coins, 0);
        assert.equal(text(story.view).trim(), 'Coins 0');
      },
    ));

  test('failed actions roll back published lexical cells after their original mount is gone', () =>
    run(
      `:: Start [start]
@let _n = 0
@action bad() { @do _n += 1; @do $bad = 0/0; }
@view Count() { {{_n}} }
@publish {bad, Count}
:: Next
@Count()
[[Try => bad()]]`,
      { bad: 0 },
      (story) => {
        story.navigate('Next');
        const before = story.save();
        assert.throws(() => click(story, 'Try'), { code: 'E_STATE' });
        assert.equal(story.save(), before);
        story.mutate(() => {});
        assert.equal(text(story.view).trim(), '0 Try');
      },
    ));

  test('shared captures roll back through parent scopes and leave module state outside the transaction', () =>
    run(
      `@let attempts = 0
:: Start [start]
@let _outer = {n: 1}
@if (true) {
  @let _inner = {n: 3}
  @action bump() {
    @do _inner.n += 1;
    @do _outer.n += 3;
    @do attempts += 1;
    @if ($fail) { @do _outer.n = 0/0; }
  }
  @view Count() { {{_inner.n}}/{{_outer.n}}/{{ attempts }} }
  @publish {bump, Count}
}
:: Next
@Count()
[[Go => bump()]]`,
      { fail: true },
      (story) => {
        story.navigate('Next');
        assert.equal(text(story.view).trim(), '3/1/0 Go');
        assert.throws(() => click(story, 'Go'), { code: 'E_STATE' });
        story.mutate((state) => {
          state.fail = false;
        });
        assert.equal(text(story.view).trim(), '3/1/1 Go');
        click(story, 'Go');
        assert.equal(text(story.view).trim(), '4/4/2 Go');
      },
    ));

  test('a newly empty selection binds null and initializes newly reached locals on Back', () =>
    run(
      `:: Start [start]
@choose result {
  @option("train", $open) {Train}
  [[? Check -> Timetable]]
} @else {
  @const _reason = result === null ? "Closed" : "Unexpected"
  {{_reason}}
}
@let _answer = result === null
Result {{_answer}}
:: Timetable
@action stop() { @do $open = false; }
[[Close => stop()]]`,
      { open: true },
      (story) => {
        click(story, 'Check');
        click(story, 'Close');
        assert.equal(story.back(), true);
        assert.equal(text(story.view).trim(), 'ClosedResult true');
        assert.equal(story.suspension, undefined);
        story.load(story.save());
        assert.equal(text(story.view).trim(), 'ClosedResult true');
        assert.equal(story.forward(), true);
        assert.equal(story.back(), true);
        assert.equal(text(story.view).trim(), 'ClosedResult true');
      },
    ));

  test('Back stops before the first new write and retains source order across refresh, load and undo', () =>
    run(
      `:: Start [start]
@do $coins -= 10
@choose result {
  @option("train", $open) {Train}
  [[? Check -> Timetable]]
} @else {
  @let _refund = result === null ? 10 : 0
  Closed
  @do $coins += _refund
  Refunded
}
@do $visits += 1
Balance {{$coins}}
@pause(receipt)
End
:: Timetable
@action stop() { @do $open = false; }
[[Close => stop()]]`,
      { open: true, coins: 10, visits: 0 },
      (story) => {
        click(story, 'Check');
        click(story, 'Close');
        story.back();
        const checkPending = () => {
          assert.equal(text(story.view).trim(), 'Closed');
          assert.equal(story.state.coins, 0);
          assert.equal(story.state.visits, 0);
          assert.equal(story.suspension?.resume.type, 'manual');
        };
        checkPending();
        story.mutate(() => {});
        checkPending();
        story.load(story.save());
        checkPending();
        const refund = () => {
          assert.equal(story.advance(), true);
          assert.equal(story.state.coins, 10);
          assert.equal(story.state.visits, 1);
          assert.equal(text(story.view).replaceAll(/\s/g, ''), 'ClosedRefundedBalance10');
          assert.match(story.suspension!.key, /receipt/);
        };
        refund();
        assert.equal(story.undo(), true);
        checkPending();
        refund();
        story.load(story.save());
        assert.equal(story.advance(), true);
        assert.equal(text(story.view).replaceAll(/\s/g, ''), 'ClosedRefundedBalance10End');
        assert.equal(story.state.coins, 10);
        assert.equal(story.state.visits, 1);
      },
    ));

  test('Back stops at the first actual random draw without sampling skipped expressions or consuming the seed', () =>
    run(
      `:: Start [start]
@choose result { @option(1, $open) {Train} }
@materialized {
{{result === null ? "Closed" : random(1, 100)}}
{{random(1, 100)}}
}
@do $done = true
:: Note
Hours`,
      { open: true, done: false },
      (story) => {
        story.reference('Note');
        story.mutate((state) => {
          state.open = false;
        });
        const seed = () => JSON.parse(story.save()).present.seed;
        const before = seed();
        story.back();
        assert.equal(text(story.view).trim(), 'Closed');
        assert.equal(seed(), before);
        assert.equal(story.state.done, false);
        assert.equal(story.suspension?.resume.type, 'manual');
        story.mutate(() => {});
        story.load(story.save());
        assert.equal(seed(), before);
        assert.equal(story.advance(), true);
        assert.equal(story.state.done, true);
        assert.match(text(story.view).trim(), /^Closed\s*\d+$/);
        const after = seed();
        assert.notEqual(after, before);
        story.load(story.save());
        assert.equal(seed(), after);
      },
    ));
});
