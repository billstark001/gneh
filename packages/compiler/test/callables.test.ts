import { test } from 'vitest';
import { defineAction, defineValue, defineView } from '../../runtime/dist/index.js';
import { Story, assert, click, compiled, compileProject, story, text } from './helpers.js';

test('Inkdown callables are lexical closures with per-iteration environments', () => {
  const source = `@each (item of [{id: "a", label: "A"}, {id: "b", label: "B"}]; key item.id) {
  @view Cell() { {{ item.label }} }
  @action choose() { @do $picked = item.id; }
  @Cell()
  [[Choose {{ item.label }} => choose()]]
}`;
  const instance = story(source, 'inkdown', { state: { picked: '' } });
  assert.match(text(instance.view).replaceAll(/\s/g, ''), /AChooseABChooseB/);
  click(instance, 'Choose B');
  assert.equal(instance.state.picked, 'b');
});

test('Karlowe custom macros retain their results after load', () => {
  const source = `(set: $double to (macro: num-type _n, [(output-data: _n * 2)]))
(set: $badge to (macro: str-type _label, [(output:)[Badge: (print: _label)]]))
(print: ($double: 3)) ($badge: "ready")`;
  const instance = story(source, 'karlowe');
  assert.match(text(instance.view).replaceAll(/\s/g, ''), /6Badge:ready/);
  const saved = instance.save();
  const restored = story(source, 'karlowe');
  restored.load(saved);
  assert.match(text(restored.view).replaceAll(/\s/g, ''), /6Badge:ready/);
});

test('value callables keep local computation but cannot mutate story state or consume randomness', () => {
  const local = `(set: $twice to (macro: num-type _n, [(set: _result to _n * 2)(output-data: _result)]))
(print: ($twice: 4))`;
  assert.match(text(story(local, 'karlowe').view), /8/);

  const mutation = `(set: $bad to (macro: [(set: $value to 2)(output-data: $value)]))(print: ($bad:))`;
  assert.throws(() => story(mutation, 'karlowe', { state: { value: 1 } }));
  const randomness = `(set: $roll to (macro: [(output-data: (random: 1, 6))]))(print: ($roll:))`;
  assert.throws(() => story(randomness, 'karlowe'));
});

test('Inkdown publish-star snapshots direct callables without publishing parameters', () => {
  const instance = story(`@view Box(value) {
  @view Inner() { {{ value }} }
  @publish *
}
@Box("captured")`);
  assert.deepEqual([...instance.registrations.keys()], ['Inner']);
});

test('story references link to the owning passage after a fresh load and capture only lexical data', () => {
  const source = `:: Start [start]
(set: _factor to 2, _unused to 88, $delta to 0)
(set: $double to (macro: num-type _n, [(output-data: _n * _factor + $delta)]))
(set: $badge to (macro: str-type _label, [(output:)[Badge: (print: _label)]]))
(set: _factor to 10)
[[Next]]
:: Next
(set: $delta to $delta + 1)
before~>(set: $answer to ($double: 5))(print: $answer) ($badge: "ok")`;
  const program = compiled(source, 'karlowe').story;
  const continuous = new Story(program).start();
  click(continuous, 'Next');
  const reference = continuous.state.double;
  assert.deepEqual(reference, {
    kind: 'gneh.callable-ref',
    passage: 'Start',
    declaration: 'value:$double:0',
    captures: { _factor: 2 },
  });
  const restored = new Story(program);
  restored.load(continuous.save());
  for (const instance of [continuous, restored]) {
    assert.equal(instance.state.delta, 1);
    assert.equal(instance.advance(), true);
    assert.equal(instance.state.answer, 11);
    assert.match(text(instance.view).replaceAll(/\s/g, ''), /11Badge:ok/);
  }
});

test('moving prose keeps the declaration identity, and local macros stay lexical', () => {
  const source = '(set: $double to (macro: num-type _n, [(output-data: _n * 2)]))';
  const first = story(source, 'karlowe').state.double;
  assert.deepEqual(story('longer preamble ' + source, 'karlowe').state.double, first);
  const local = story(
    `(set: _double to (macro: num-type _n, [(output-data: _n * 2)]))
(set: $answer to (_double: 4))(print: $answer)(_double: 5)`,
    'karlowe',
  );
  assert.match(text(local.view).replaceAll(/\s/g, ''), /810/);
  assert.deepEqual(local.state, { answer: 8 });
});

test('linked JS values have one read-only context from normal expressions, assignments and materialized output', () => {
  const price = defineValue((ctx, n) => {
    assert.deepEqual(Object.keys(ctx).sort(), ['phase', 'state']);
    assert.equal(ctx.phase, 'value');
    return n * ctx.state.rate;
  });
  const options = { bindings: { price }, state: { rate: 2 } };
  const ink = story('@do $answer = price(4)\n{{ price(5) }}', 'inkdown', options);
  assert.equal(ink.state.answer, 8);
  assert.equal(text(ink.view).trim(), '10');
  const macro = story('(set: $answer to ($price: 4))(print: ($price: 5))($price: 6)', 'karlowe', options);
  assert.equal(macro.state.answer, 8);
  assert.equal(text(macro.view).trim(), '1012');
  for (const [source, dialect] of [
    ['(print: ($bad: $item))', 'karlowe'],
    ['@do $answer = bad($item)', 'inkdown'],
  ]) {
    for (const bad of [defineValue((ctx) => ++ctx.state.item.n), defineValue((_, item) => ++item.n)]) {
      assert.throws(() => story(source, dialect, { bindings: { bad }, state: { item: { n: 0 } } }), {
        code: 'READ_ONLY',
      });
    }
  }
});

test('JS view children are lazy caller-owned slots with independent insertion keys', () => {
  const Twice = defineView((ctx) => {
    assert.equal(ctx.phase, 'view');
    return [...ctx.children('left'), ...ctx.children('right')];
  });
  const Skip = defineView(() => 'skip');
  const result = story(
    `@let label = "caller"
@Twice() {
  @do $count += 1
  {{ label }}
}
@Skip() {
  @do $count += 100
}`,
    'inkdown',
    { state: { count: 0 }, bindings: { Twice, Skip } },
  );
  assert.equal(result.state.count, 2);
  assert.match(text(result.view).replaceAll(/\s/g, ''), /callercallerskip/);
  assert.throws(
    () =>
      story('@Bad() { text }', 'inkdown', {
        bindings: { Bad: defineView((ctx) => [...ctx.children(), ...ctx.children()]) },
      }),
    { code: 'DUPLICATE_KEY' },
  );
});

test('JS actions receive the current transaction, including when dispatched by a view', () => {
  const add = defineAction((ctx, n) => {
    assert.equal(ctx.phase, 'effect');
    ctx.setSlot('clicks', ctx.slot('clicks', () => 0) + n);
  });
  const Counter = defineView((ctx) => ({
    kind: 'button',
    children: [{ kind: 'text', text: String(ctx.slot('clicks', () => 0)) }],
    activate: () =>
      ctx.dispatch((action) => {
        action.state.seen = action.slot('clicks', () => 0);
      }),
  }));
  const result = story('[[Add => add(2)]]\n@Counter()', 'inkdown', { bindings: { add, Counter } });
  click(result, 'Add');
  click(result, '2');
  assert.equal(result.state.seen, 2);
});

test('synchronous call sites reject asynchronous results and mismatched phases', () => {
  const reject = async () => {
    throw new Error('late rejection');
  };
  for (const [source, bad] of [
    ['{{ bad() }}', defineValue(reject)],
    ['{{ bad() ? 1 : 0 }}', reject],
    ['@bad()', defineView(reject)],
  ]) {
    assert.throws(() => story(source, 'inkdown', { bindings: { bad } }), { code: 'ASYNC_RESULT' });
  }
  const instance = story('[[Run => bad()]]', 'inkdown', { bindings: { bad: defineAction(reject) } });
  assert.throws(() => click(instance, 'Run'), { code: 'ASYNC_RESULT' });
  assert.throws(() => story('{{ bad() }}', 'inkdown', { bindings: { bad: defineAction(() => {}) } }), {
    code: 'E_CALLABLE_PHASE',
  });
});

test('materialized random expressions consume once and value macros retain pure semantics', () => {
  const instance = story('(print: (random: 1, 1000))-(print: (either: "A", "B"))', 'karlowe', { seed: 42 });
  const before = text(instance.view);
  assert.match(before, /^\d+-[AB]$/);
  instance.mutate((state) => {
    state.changed = true;
  });
  assert.equal(text(instance.view), before);
  assert.throws(() => story('{{ random(1, 5) }}'), { code: 'E_PURITY' });
});

test('a missing declaration or forged capture fails load before a deferred invocation', () => {
  const source = '(set: $times to (macro: num-type _n, [(output-data: _n * 2)]))before~>(print: ($times: 3))';
  const program = compiled(source, 'karlowe').story;
  const original = new Story(program).start().save();
  for (const patch of [{ declaration: 'missing' }, { captures: { _undeclared: 42 } }]) {
    const saved = JSON.parse(original);
    Object.assign(saved.present.state.times, patch);
    assert.throws(() => new Story(program).load(JSON.stringify(saved)), { code: 'E_CALLABLE_REF' });
  }
});

test('a view with two children positions gives each body an independent continuation', () => {
  const source = `@view Twice() {
  @children
  @children
}
@Twice() {
  @do $count += 1
  before~>after
}`;
  const program = compiled(source).story;
  const open = new Story(program, { state: { count: 0 } }).start();
  assert.equal(open.state.count, 1);
  const restored = new Story(program, { state: { count: 0 } });
  restored.load(open.save());
  assert.equal(restored.advance(), true);
  assert.equal(restored.state.count, 2);
  assert.equal(restored.advance(), true);
  assert.equal(restored.state.count, 2);
  assert.equal(text(restored.view).replaceAll(/\s/g, ''), 'beforeafterbeforeafter');
});

test('a value cannot run a host effect through a dynamic macro name', () => {
  let calls = 0;
  const source = '(set: $bad to (macro: [(output-data: ($host: "op"))]))(set: $answer to ($bad:))';
  assert.throws(() => story(source, 'karlowe', { host: () => ++calls }), { code: 'E_PURITY' });
  assert.equal(calls, 0);
});

test('a restored macro resolves imported JS helpers against the defining module', () => {
  const imports = `---
imports:
  ./native.mjs:
    helper: price
---
`;
  const result = compileProject([
    {
      path: 'a.karlowe',
      source:
        imports +
        `:: Start [start]
(set: $total to (macro: num-type _n, [(output-data: ($price: _n))]))
[[Next]]`,
    },
    { path: 'b.karlowe', source: imports + ':: Next\nbefore~>(print: ($total: 3))' },
  ]);
  assert.deepEqual(result.diagnostics, []);
  const options = {
    imports: {
      'a.karlowe': { price: defineValue((_, n) => n * 2) },
      'b.karlowe': { price: defineValue(() => 99) },
    },
  };
  const first = new Story(result.story, options).start();
  click(first, 'Next');
  const second = new Story(result.story, options);
  second.load(first.save());
  second.advance();
  assert.equal(text(second.view).trim(), 'before6');
});
