import { test } from 'vitest';
import { v } from '../../core/dist/index.js';
import { defineView, definePassage, definePassages, Story, visualNovel } from '../dist/index.js';
import { assert, click, find, story, text } from './helpers.js';

test('automatic decision grouping reaches semantic choices from authored and JS views before later writes', () => {
  for (const component of ['literal', 'authored', 'js']) {
    const offers =
      component === 'literal'
        ? '[[! Buy -> Shop]]'
        : component === 'authored'
          ? '@view Offers() { [[! Buy -> Shop]] }\n@Offers()'
          : '@Offers()';
    const s = story(
      `:: Start
${offers}

@do $charged += 1
After
:: Shop
Fin`,
      'inkdown',
      {
        state: { charged: 0 },
        flow: { decisions: 'grouped' },
        bindings: component === 'js' ? { Offers: defineView((ctx) => ctx.link('Buy', 'Shop', {}, 'decision')) } : {},
      },
    );
    assert.equal(s.suspension?.resume.type, 'decision', component);
    assert.equal(s.state.charged, 0);
    assert.equal(text(s.view).trim(), 'Buy');
    click(s, 'Buy');
    assert.equal(text(s.view), 'Fin');
  }
});

test('selection traverses conditional, keyed and lazy children and resumes locally with one result', () => {
  const source = `@view Entry(item) { @option(item.id, item.available) {{{ item.label }}} }
@choose result {
  @Frame() {
    @if ($show) {
      @each (item of $items; key item.id) {
        @Entry(item)
      }
    }
    @Other()
  }
} @else {Empty}
@do $picked = result
Picked {{ result }}`;
  const options = {
    flow: { decisions: 'grouped' },
    history: { checkpoints: ['decision'] },
    bindings: {
      Frame: defineView((ctx) => v.group(ctx.children())),
      Other: defineView(() => v.option('Other', 0)),
    },
    state: {
      picked: null,
      show: true,
      items: [
        { id: 1, available: false, label: 'One' },
        { id: 2, available: true, label: 'Two' },
      ],
    },
  };
  const s = story(source, 'inkdown', options);
  assert.equal(find(s.view, 'choice')?.activate, undefined);
  assert.equal(s.suspension?.resume.type, 'decision');
  assert.equal(s.state.picked, null);
  const waiting = s.save();
  click(s, 'Two');
  assert.equal(s.state.picked, 2);
  assert.equal(text(s.view), 'Picked 2');
  const restored = story(source, 'inkdown', options);
  restored.load(s.save());
  assert.equal(text(restored.view), 'Picked 2');
  assert.equal(s.undo(), true);
  click(s, 'Other');
  assert.equal(s.state.picked, 0);
  restored.load(waiting);
  click(restored, 'Two');
  assert.equal(restored.state.picked, 2);
});

test('ordinary buttons and references never complete a decision, and disabling the last offer runs the empty arm once', () => {
  const s = story(
    `:: Start
@action close { @do $open = false; }
@choose result {
  [[Disable => close()]]
  [[? Help]]
  @option(3, $open) {Pick}
} @else {
  @do $empty += 1
  Nothing
}
After {{result === null}}
:: Help
Tip`,
    'inkdown',
    { state: { open: true, empty: 0 } },
  );
  assert.equal(s.suspension?.resume.type, 'decision');
  click(s, 'Help');
  assert.equal(s.back(), true);
  assert.equal(s.suspension?.resume.type, 'decision');
  click(s, 'Disable');
  assert.equal(s.suspension, undefined);
  assert.equal(text(s.view).replaceAll(/\s/g, ''), 'NothingAftertrue');
  s.mutate((state) => {
    state.open = true;
  });
  assert.equal(s.state.empty, 1);
  assert.equal(s.suspension, undefined);
});

test('handwritten select uses the same local result and never evaluates subsequent flow eagerly', () => {
  const passage = definePassage({
    id: 'Start',
    capabilities: ['live'],
    render: () =>
      v.flow(
        v.select(() => v.group(v.option('Choose', { id: 7 })), { bind: 'answer' }),
        v.lazy((ctx) => v.text(ctx.slot('answer', () => ({ id: -1 })).id)),
      ),
  });
  const s = new Story(definePassages(passage), { entry: 'Start' }).start();
  assert.equal(text(s.view), 'Choose');
  assert.equal(s.suspension?.resume.type, 'decision');
  click(s, 'Choose');
  assert.equal(text(s.view), '7');
  assert.throws(() => story('@option(1) {Outside}'), { code: 'OPTION_POSITION' });
});

test('a standalone component cannot evaluate its own continuation through a grouped choice', () => {
  const s = story(
    `:: Start
@view Offer() {
  [[Buy -> Shop]]
  @do $charged += 1
  Hidden
}
@Offer()
:: Shop
Open`,
    'inkdown',
    { state: { charged: 0 }, flow: { decisions: 'grouped' } },
  );
  assert.equal(s.suspension?.resume.type, 'decision');
  assert.equal(s.state.charged, 0);
  assert.equal(text(s.view).trim(), 'Buy');
});

test('a local decision advances straight to the next narrative unit', () => {
  const s = story(
    `Prompt
@choose response {
  @option(42) {Answer}
}
@do $result = response
Received {{response}}`,
    'inkdown',
    { ...visualNovel, state: { result: null } },
  );
  assert.equal(s.suspension?.resume.type, 'decision');
  click(s, 'Answer');
  assert.equal(s.state.result, 42);
  assert.equal(s.suspension, undefined);
  assert.equal(text(s.view), 'Received 42');
});

test('a changed option value revokes the old offer even at the same rendering key', () => {
  const s = story(
    `@choose price { @option($quote) {Buy} }
@do $paid = price`,
    'inkdown',
    { state: { quote: 4, paid: 0 } },
  );
  const old = find(s.view, 'choice')!.activate!;
  s.mutate((state) => {
    state.quote = 9;
  });
  old();
  assert.equal(s.state.paid, 0);
  click(s, 'Buy');
  assert.equal(s.state.paid, 9);
});

test('keyed includes in repeated JS components keep separate mount slots', () => {
  const cell = definePassage({
    id: 'Cell',
    render(ctx, props) {
      const n = ctx.slot('n', () => 0);
      return v.button(String(props.label) + n, () => ctx.dispatch((action) => action.setSlot('n', n + 1)));
    },
  });
  const bindings = { Counter: defineView((ctx, label: string) => ctx.include(cell, { label }, 'cell')) };
  const s = story(
    `@Counter("A")
@Counter("B")`,
    'inkdown',
    { bindings },
  );
  click(s, 'A0');
  assert.equal(text(s.view).trim(), 'A1B0');
  s.load(s.save());
  click(s, 'B0');
  assert.equal(text(s.view).trim(), 'A1B1');
});
