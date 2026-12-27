import { test } from 'vitest';
import { defineFragment, defineView } from '../../runtime/dist/index.js';
import { instantiateModule } from '../../runtime/dist/compiler/index.js';
import { generateModule } from '../dist/index.js';
import { Story, assert, click, compiled, emittedStory, linkRuntime, text } from './helpers.js';

test('a native view can declare an entry effect without executing any code in a hidden branch', async () => {
  const source = `---
imports:
  ./views.mjs: [Award, Status]
---
:: Start [start]
@if ($open) { @Award() }
@if ($open) { @Status() }
Coins {{$coins}}`;
  const state = { open: false, coins: 0 };
  const fragment = defineFragment({
    id: 'Prize',
    enter(ctx) {
      ctx.state.coins = Number(ctx.state.coins) + 1;
    },
    render: () => 'Won',
  });
  const data = new Story(JSON.parse(JSON.stringify(compiled(source).story)), {
    state,
    imports: {
      'test.inkdown': {
        Award: defineView((ctx) => ctx.include(fragment), { entryEffects: true }),
        Status: defineView(() => 'Open'),
      },
    },
  }).start();
  const runtime = new URL('../../runtime/dist/index.js', import.meta.url).href;
  const emitted = await emittedStory(source, state, {
    'views.mjs': `import { defineView, defineFragment } from ${JSON.stringify(runtime)};
const prize = defineFragment({ id: 'Prize', enter(ctx) { ctx.state.coins++ }, render: () => 'Won' });
export const Award = defineView(ctx => ctx.include(prize), { entryEffects: true });
export const Status = defineView(() => 'Open');`,
  });
  try {
    for (const s of [data, emitted.story]) {
      assert.equal(text(s.view).trim(), 'Coins 0');
      s.mutate((draft) => {
        draft.open = true;
      });
      assert.equal(text(s.view).replaceAll(/\s/g, ''), 'OpenCoins0');
      s.load(s.save());
      assert.equal(s.suspension, undefined);
      assert.equal(s.state.coins, 0);
      s.navigate('Start');
      assert.equal(text(s.view).replaceAll(/\s/g, ''), 'WonOpenCoins1');
    }
  } finally {
    data.dispose();
    await emitted.dispose();
  }
});

test('imported views retain entry writes across branches and loops, with live button-only views', async () => {
  const library = `---
exports: [Gift, Buttons]
---
@view Gift(amount) {
  @view Deposit() { @do $coins += amount; }
  @Deposit()
}
@view Buttons() {
  @action add() { @do $coins += 10; }
  [[Add => add()]]
}`;
  const source = `---
imports:
  ./library.mjs:
    Gift: Award
    Buttons: Controls
---
:: Start [start]
@if ($open) { @Award(1) }
@each (n of $items; key n) { @Award(n) }
@if ($open) { @Controls() }
Coins {{ $coins }}`;
  const state = { open: false, coins: 0, items: [2] };
  const module = compiled(library).story.modules[0];
  const emitted = await emittedStory(source, state, {
    'library.mjs': linkRuntime(generateModule(module, library).code),
  });
  const values: Record<string, unknown> = {};
  const cells = Object.fromEntries(
    module.exports.map(({ local }) => [
      local,
      { get: () => values[local], set: (value: unknown) => (values[local] = value) },
    ]),
  );
  instantiateModule(JSON.parse(JSON.stringify(module)), {}, cells);
  const data = new Story(JSON.parse(JSON.stringify(compiled(source).story)), {
    state,
    imports: { 'test.inkdown': { Award: values.Gift, Controls: values.Buttons } },
  }).start();
  try {
    for (const story of [data, emitted.story]) {
      assert.equal(story.state.coins, 2);
      story.mutate((draft) => {
        draft.open = true;
        draft.items = [4];
      });
      assert.equal(story.state.coins, 2);
      assert.match(text(story.view), /Add/);
      click(story, 'Add');
      assert.equal(story.state.coins, 12);
      story.load(story.save());
      assert.equal(story.state.coins, 12);
      assert.match(text(story.view), /Coins 12/);
    }
  } finally {
    data.dispose();
    await emitted.dispose();
  }
});

test('local view declarations follow source order, lexical shadowing and lazy children', async () => {
  const source = `:: Start [start]
@view Gift() { @do $coins += 20; }
@view Inner() {plain}
@view Skip() {skip}
@view Insert() { @children }
@view Conditional() { @if ($open) { @children } }
@Conditional() { @Gift() }
@if ($open) { @Insert() { @Insert() { @Gift() } } }
@if ($open) {
  @view Wrapper() { @Inner() }
  @Wrapper()
  @view Inner() { @Gift() }
  @Wrapper()
}
@if ($open) {
  @view Gift() {free}
  @view Unused() { @do $coins += 100; }
  @Gift()
  @Skip() { @do $coins += 200; }
}
@if ($open) {
  @view A() { @B() }
  @view B() { @A() @Gift() }
  @A()
}`;
  const state = { open: false, coins: 0 };
  const data = new Story(compiled(source).story, { state }).start();
  const emitted = await emittedStory(source, state);
  try {
    for (const story of [data, emitted.story]) {
      story.mutate((draft) => {
        draft.open = true;
      });
      assert.equal(story.state.coins, 0);
      assert.equal(text(story.view).replaceAll(/\s/g, ''), 'freeskip');
    }
  } finally {
    data.dispose();
    await emitted.dispose();
  }
});

test('an unselected branch can inspect a shared view graph without expanding every call path', () => {
  const views = Array.from({ length: 30 }, (_, i) => `@view V${i + 1}() { @V${i}() @V${i}() }`);
  const source = `:: Start [start]
@view V0() {end}
${views.join('\n')}
@if (false) { @V30() }
Ready`;
  const story = new Story(compiled(source).story).start();
  try {
    assert.equal(text(story.view).trim(), 'Ready');
  } finally {
    story.dispose();
  }
});

test('published views outrank host accessors and unrelated host getters stay lazy', async () => {
  const source = `---
setup: [Install]
---
:: Install
@view Gift() { @do $coins += 1; }
@publish { Gift }
:: Start [start]
@if ($open) { @Gift() }
@if ($open) { {{ label }} }`;
  const state = { open: false, coins: 0 };
  const emitted = await emittedStory(source, state);
  try {
    for (const input of [compiled(source).story, emitted.module.default]) {
      let reads = 0;
      const bindings = {
        value: 'ready',
        get label() {
          reads++;
          return this.value;
        },
        get Gift() {
          throw new Error('This getter is shadowed.');
        },
      };
      const story = new Story(input, { state, bindings }).start();
      try {
        assert.equal(reads, 0);
        story.mutate((draft) => {
          draft.open = true;
        });
        assert.equal(story.state.coins, 0);
        assert.equal(text(story.view).trim(), 'ready');
        assert.ok(reads > 0);
      } finally {
        story.dispose();
      }
    }
  } finally {
    await emitted.dispose();
  }
});

test('materializing a control protects an opaque import until the first actual call', async () => {
  const library = `---
exports: [Gift]
---
@view Gift() { @do $coins += 1; }`;
  const source = `---
imports:
  ./library.mjs: [Gift]
---
:: Start [start]
@materialized { @if ($open) { @Gift() } }
:: Next
@Gift()`;
  const state = { open: false, coins: 0 };
  const module = compiled(library).story.modules[0];
  const emitted = await emittedStory(source, state, {
    'library.mjs': linkRuntime(generateModule(module, library).code),
  });
  let gift: unknown;
  instantiateModule(module, {}, { Gift: { get: () => gift, set: (value) => (gift = value) } });
  let reads = 0;
  const data = new Story(compiled(source).story, {
    state,
    imports: {
      'test.inkdown': {
        get Gift() {
          reads++;
          return gift;
        },
      },
    },
  }).start();
  try {
    for (const story of [emitted.story, data]) {
      story.mutate((draft) => {
        draft.open = true;
      });
      assert.equal(reads, 0);
      assert.equal(story.state.coins, 0);
      story.navigate('Next');
      assert.equal(story.state.coins, 1);
    }
    assert.ok(reads > 0);
  } finally {
    data.dispose();
    await emitted.dispose();
  }
});
