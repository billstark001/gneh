import { test } from 'vitest';
import { defineView } from '../../runtime/dist/index.js';
import { Story, assert, compiled, emittedStory, text } from './helpers.js';

test('loop locals shadow constants and exported views on each keyed repaint', async () => {
  const source = `---
exports: [item, index, Label]
---
@const item = 7
@const index = 9
@view Label() {Outer}
:: Start [start]
@each (item of $items; key item) {
  @view Label() { {{ item }}-{{ index }}/ }
  @Label()
}
@if ($show) { @Label() }
{{ item }}:{{ index }}`;
  const state = { items: [2, 3], show: false };
  const data = new Story(compiled(source).story, { state }).start();
  const emitted = await emittedStory(source, state);
  try {
    for (const story of [data, emitted.story]) {
      assert.equal(text(story.view).replaceAll(/\s/g, ''), '2-0/3-1/7:9');
      story.mutate((draft) => {
        draft.items = [3, 2];
        draft.show = true;
      });
      assert.equal(text(story.view).replaceAll(/\s/g, ''), '3-0/2-1/Outer7:9');
    }
    assert.equal(emitted.module.item, 7);
    assert.equal(emitted.module.index, 9);
  } finally {
    data.dispose();
    await emitted.dispose();
  }
});

test('checking a hidden branch for entry effects leaves imported view getters idle', () => {
  const result = compiled(`---
imports:
  ./other.mjs: [Later]
---
:: Start [start]
@if ($show) { @Later() }`);
  let reads = 0;
  const later = defineView(() => 'ready');
  const story = new Story(result.story, {
    state: { show: false },
    imports: {
      'test.inkdown': {
        get Later() {
          reads++;
          return later;
        },
      },
    },
  }).start();
  try {
    assert.equal(reads, 0);
    story.mutate((draft) => {
      draft.show = true;
    });
    assert.equal(text(story.view).trim(), 'ready');
    assert.ok(reads > 0);
  } finally {
    story.dispose();
  }
});

test('effect loops destructure into their own locals even when outer names are exported', async () => {
  const source = `---
exports: [amount, rate]
---
@let amount = 8
@const rate = 9
:: Start [start]
@effect {
  @each ({amount, rate} of [{amount: 2, rate: 3}]) {
    @do $total = amount * rate;
  }
}
{{ amount }}:{{ rate }}:{{ $total }}`;
  const emitted = await emittedStory(source);
  const data = new Story(compiled(source).story).start();
  try {
    for (const story of [data, emitted.story]) assert.equal(text(story.view).trim(), '8:9:6');
    assert.equal(emitted.module.amount, 8);
    assert.equal(emitted.module.rate, 9);
  } finally {
    data.dispose();
    await emitted.dispose();
  }
});

test('suspension results can update a local and shadow a parent in the same pattern', () => {
  const result = compiled(`---
exports: [outer]
---
@const outer = 7
:: Start [start]
@let local = 1
@pause(answer)
{{ outer }}:{{ local }}`);
  const wait = result.story.modules[0].passages[0].body.find((node) => node.type === 'suspend');
  assert.ok(wait);
  wait.purpose = 'required';
  wait.bind = {
    type: 'ArrayPattern',
    elements: [
      { type: 'Identifier', name: 'outer' },
      { type: 'Identifier', name: 'local' },
    ],
  };
  const story = new Story(result.story).start();
  try {
    assert.equal(story.advance([2, 3]), true);
    assert.equal(text(story.view).trim(), '2:3');
  } finally {
    story.dispose();
  }
});
