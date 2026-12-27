import { test } from 'vitest';
import { graph, toInkdown } from '../../compiler/dist/index.js';
import { Story, visualNovel, wiki } from '../dist/index.js';
import { assert, click, compiled, find, story, text } from './helpers.js';

test('static and expression destinations preserve the same decision boundary and static analysis distinguishes them', () => {
  for (const target of ['"End"', '$next']) {
    const { story: ir } = compiled(
      `:: Start
Take it?

<<link "Go" ${target}>><</link>>

After
:: End
Fin`,
      'sugarcast',
      { state: { next: 'End' } },
    );
    const s = new Story(ir, visualNovel).start();
    const edge = graph(ir.modules[0].passages)[0];
    assert.equal(edge.kind, 'navigation');
    assert.equal(edge.to, target === '$next' ? null : 'End');
    if (edge.to === null) assert.equal(edge.dynamic.at, 'offer');
    assert.equal(find(s.view, 'choice')?.attrs?.target, 'End');
    assert.equal(s.suspension?.resume.type, 'decision');
    assert.equal(s.advance(), false);
    assert.doesNotMatch(text(s.view), /After/);
    click(s, 'Go');
    assert.equal(text(s.view), 'Fin');
  }
});

test('Sugarcast computes a late destination after the action and rolls back an invalid destination', () => {
  const source = `:: Start
<<link "Go" $next>><<set $next to $chosen>><</link>>
:: End
Fin`;
  const { story: ir } = compiled(source, 'sugarcast', { state: { next: 'Start', chosen: 'Missing' } });
  const edge = graph(ir.modules[0].passages)[0];
  assert.equal(edge.to, null);
  assert.equal(edge.dynamic.at, 'after-action');
  const s = new Story(ir, visualNovel).start();
  assert.throws(() => click(s, 'Go'));
  assert.equal(s.state.next, 'Start');
  s.mutate((state) => {
    state.chosen = 'End';
  });
  click(s, 'Go');
  assert.equal(text(s.view), 'Fin');
  assert.equal(s.state.next, 'End');
});

test('Inkdown dynamic references carry offered props and migrate as expressions', () => {
  const src = `:: Start
[[? Read -> {{ $next }}({id: $id})]]
:: End
Read {{props.id}}`;
  const options = {
    ...wiki,
    navigation: { ...wiki.navigation, referenceProps: { End: ['id'] } },
    state: { next: 'End', id: 42 },
  };
  const migrated = toInkdown(compiled(src).story.modules[0].passages);
  for (const source of [src, migrated]) {
    const s = story(source, 'inkdown', options);
    assert.equal(find(s.view, 'reference')?.attrs?.target, 'End');
    click(s, 'Read');
    assert.equal(text(s.view), 'Read 42');
    assert.equal(s.back(), true);
  }
});

test('evaluation is local, follows reachability and does not grant write permission', () => {
  const s = story(
    `@view Unused() { @effect { @do $n += 100; } }
@materialized {
  Before {{ $n }}
  @effect { @do $n += 1; }
  After {{ $n }}
  @reactive {Current {{ $n }}}
}
Live {{ $n }}`,
    'inkdown',
    { state: { n: 0 } },
  );
  s.mutate((state) => {
    state.n = 4;
  });
  assert.equal(text(s.view).replaceAll(/\s/g, ''), 'Before0After1Current4Live4');
  s.load(s.save());
  assert.equal(text(s.view).replaceAll(/\s/g, ''), 'Before0After1Current4Live4');
  assert.throws(() => compiled('@reactive { @effect { @do $x = 1; } }'), /REACTIVE_EFFECT/);
});

test('checkbox read semantics compare the checked value, including two truthy strings', () => {
  const s = story('<<checkbox "$flag" "not set" "is set" autocheck>>', 'sugarcast', { state: { flag: 'not set' } });
  const checkbox = () => find(s.view, 'control:checkbox')!;
  assert.equal(checkbox().attrs?.value, false);
  checkbox().change!(true);
  assert.equal(s.state.flag, 'is set');
  assert.equal(checkbox().attrs?.value, true);
  checkbox().change!(false);
  assert.equal(s.state.flag, 'not set');
  assert.equal(checkbox().attrs?.value, false);
});

test('named reading pauses survive prose edits and reject duplicate IDs before the first reach', () => {
  const source = `Opening
@pause(first.beat)
Next
@pause(second)
End`;
  const s = story(source);
  assert.match(s.suspension?.key ?? '', /first\.beat/);
  const revised = story(source.replace('Opening', 'Extended opening'));
  revised.load(s.save());
  assert.equal(revised.advance(), true);
  assert.equal(text(revised.view), 'Extended openingNext');
  assert.match(revised.suspension?.key ?? '', /second/);
  assert.throws(() => compiled(source.replace('second', 'first.beat')), /DUPLICATE_KEY/);
  assert.throws(() => compiled('@pause()'), /SUSPEND_ID/);
  const changed = story(source.replace('second', 'changed'));
  changed.load(s.save());
  assert.equal(changed.advance(), true);
  assert.match(changed.suspension?.key ?? '', /changed/);
  assert.throws(() => changed.load(revised.save()), { code: 'SAVE_WAIT' });
});

test('only the controls around reached entry writes freeze, including writes in lexical view calls', () => {
  const s = story(
    `@view Log() {
  @do $count += 1
  A
}
@if ($show) { @Log() }
@if ($show) { Visible }
@each (item of $items; key item) {
  @do $count += item
  {{item}}
}
@each (item of $items; key item) { {{item}} }`,
    'inkdown',
    { state: { show: true, count: 0, items: [2] } },
  );
  assert.equal(s.state.count, 3);
  s.mutate((state) => {
    state.show = false;
    state.items = [4];
  });
  assert.equal(s.state.count, 3);
  assert.equal(text(s.view).replaceAll(/\s/g, ''), 'A24');
});
