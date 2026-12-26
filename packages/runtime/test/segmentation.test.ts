import { test } from 'vitest';
import { assert, click, compiled, story, text } from './helpers.js';
import { Story, storyFlow, visualNovel, wiki } from '../dist/index.js';

function screens(instance: Story) {
  const frames: string[] = [];
  do {
    assert.ok(frames.length < 50, 'Flow did not terminate');
    frames.push(text(instance.view).replace(/\s+/g, ''));
  } while (instance.advance());
  return frames;
}

const paragraphs = { flow: { segmentation: 'paragraph', projection: 'current' } };

for (const dialect of ['inkdown', 'karlowe', 'sugarcast']) {
  test(`${dialect} keeps single line breaks, joins adjacent units, and merges implicit with explicit cuts`, () => {
    const source = `A
B

C

~+

D

E

~>

F`;
    const s = story(source, dialect, paragraphs);
    assert.deepEqual(screens(s), ['AB', 'CD', 'E', 'F']);
    assert.equal(s.suspension, undefined);
    const explicit = story(source, dialect, { flow: { projection: 'current' } });
    assert.deepEqual(screens(explicit), ['ABCDE', 'F']);
    assert.deepEqual(screens(story(source, dialect, wiki)), ['ABCDEF']);
  });

  test(`${dialect} groups contiguous options without moving links from prose or advancing past the decision`, () => {
    const source = `:: Start
See [[? notes -> Notes]].

Choose.

[[! A -> End]]

[[B -> End]]

Never.

:: Notes
Notes

:: End
Done`;
    const s = story(source, dialect, visualNovel);
    assert.deepEqual(screens(s), ['Seenotes.', 'Choose.AB']);
    assert.equal(s.suspension?.resume.type, 'decision');
    assert.equal(s.canUndo, false);
    click(s, 'A');
    assert.equal(s.current, 'End');
    assert.equal(s.undo(), true);
    assert.equal(text(s.view).replace(/\s+/g, ''), 'Choose.AB');
    assert.equal(s.suspension?.resume.type, 'decision');
    const sameLine = source.replace('Choose.\n', 'Choose.');
    const joined = sameLine.replace('[[B', '~+\n[[B');
    assert.deepEqual(screens(story(joined, dialect, visualNovel)), ['Seenotes.', 'Choose.AB']);
    const split = sameLine.replace('Choose.\n', 'Choose.~>');
    assert.deepEqual(screens(story(split, dialect, visualNovel)), ['Seenotes.', 'Choose.', 'AB']);
  });
}

test('narrative units own their leading effects, titles and custom roles, with no extra final click', () => {
  const s = story(
    `:: Start
@view Chapter() { ## Intro }
# Title
@Chapter()

The first
sentence.

@do $x += 1
::: cue
Cue
:::
::: dialogue
Line 1

Line 2
:::
::: status
$x
:::
Final`,
    'inkdown',
    {
      ...visualNovel,
      flow: { ...visualNovel.flow, roles: { ...visualNovel.flow.roles, Chapter: 'prefix', cue: 'prefix' } },
      state: { x: 0 },
    },
  );
  assert.match(text(s.view), /TitleIntroThe first\s+sentence\./);
  assert.equal(s.state.x, 0);
  assert.equal(s.advance(), true);
  assert.equal(text(s.view).replace(/\s+/g, ''), 'CueLine1Line21');
  assert.equal(s.state.x, 1);
  const saved = s.save();
  assert.equal(s.advance(), true);
  assert.equal(s.suspension, undefined);
  assert.equal(text(s.view), 'Final');
  assert.equal(s.advance(), false);
  s.load(saved);
  assert.equal(s.state.x, 1);
  assert.deepEqual(screens(s), ['CueLine1Line21', 'Final']);
});

test('standalone actions stay with narration and explicit boundaries can separate prompt and options', () => {
  const source = `:: Start
@action raise { @do $x += 1; }
Prompt

[[Raise => raise]]
~>
[[! Take it -> End]]

:: End
Taken`;
  const s = story(source, 'inkdown', { ...visualNovel, state: { x: 0 } });
  assert.equal(text(s.view), 'PromptRaise');
  click(s, 'Raise');
  assert.equal(s.state.x, 1);
  assert.deepEqual(screens(s), ['PromptRaise', 'Takeit']);
  assert.equal(s.suspension?.resume.type, 'decision');
});

test('a default reference never becomes a grouped decision, even in narrative presentation', () => {
  const source = `:: Start
[[Glossary]]

Next

[[! Done -> End]]

@if ($unknown.value) { Unreachable }

:: End
End

:: Glossary
Definition`;
  const s = story(source, 'inkdown', { ...visualNovel, navigation: wiki.navigation });
  assert.deepEqual(screens(s), ['Glossary', 'NextDone']);
  assert.equal(s.suspension?.resume.type, 'decision');
});

test('conditional and repeated choices share one gate and empty groups never block', () => {
  const source = `:: Start
Prompt

@if ($flag) { [[Yes -> End]] }
@each (item of $items; key item.id) { [[{{ item.name }} -> End]] }
Later

:: End
Done`;
  const items = [
    { id: 1, name: 'A' },
    { id: 2, name: 'B' },
  ];
  for (const flag of [true, false]) {
    const options = { ...visualNovel, state: { flag, items } };
    const active = story(source, 'inkdown', options);
    assert.deepEqual(screens(active), [flag ? 'PromptYesAB' : 'PromptAB']);
    assert.equal(active.suspension?.resume.type, 'decision');
    const mixed = story(source.replace('@each', '@else { More }\n@each'), 'inkdown', options);
    assert.deepEqual(screens(mixed), flag ? ['PromptYesAB'] : ['Prompt', 'MoreAB']);
  }
  const empty = story(source, 'inkdown', { ...visualNovel, state: { flag: false, items: [] } });
  assert.deepEqual(screens(empty), ['Prompt', 'Later']);
  const withInline = story(source.replace('Prompt', 'Prompt [[! Skip -> End]]'), 'inkdown', {
    ...visualNovel,
    state: { flag: false, items: [] },
  });
  assert.deepEqual(screens(withInline), ['PromptSkip', 'Later']);
});

test('only executed branches and loop iterations produce automatic reading boundaries', () => {
  const source = `First

@if ($flag) {
  Branch

  @do $x += 1
  Value $x
}

@each (item of $items; key item.id) { {{ item.name }} }
Last`;
  const items = [
    { id: 1, name: 'A' },
    { id: 2, name: 'B' },
  ];
  const active = story(source, 'inkdown', { ...visualNovel, state: { flag: true, x: 0, items } });
  assert.equal(active.state.x, 0);
  assert.deepEqual(screens(active), ['First', 'Branch', 'Value1', 'A', 'B', 'Last']);
  const empty = story(source, 'inkdown', { ...visualNovel, state: { flag: false, x: 0, items: [] } });
  assert.deepEqual(screens(empty), ['First', 'Last']);
  assert.equal(empty.state.x, 0);
});

test('shared IR is unchanged when two stories choose different segmentation and navigation defaults', () => {
  const { story: ir } = compiled(`:: Start
First

Second

[[Continue -> End]]

:: End
Done`);
  const before = structuredClone(ir);
  const a = new Story(ir, visualNovel).start();
  const b = new Story(ir, storyFlow).start();
  const c = new Story(ir, wiki).start();
  assert.deepEqual(screens(a), ['First', 'SecondContinue']);
  assert.deepEqual(screens(b), ['FirstSecondContinue']);
  assert.deepEqual(screens(c), ['FirstSecondContinue']);
  assert.deepEqual(ir, before);
});

test('source effects preserve inline flow but belong to the following unit across paragraph breaks', () => {
  for (const [dialect, effect, conditional] of [
    ['karlowe', '(set:$x to 1)', '(if:false)[X]'],
    ['sugarcast', '<<set $x = 1>>', '<<for item of []>>X<</for>>'],
  ]) {
    const options = { ...paragraphs, state: { x: 0 } };
    const inline = story(`A${effect}B`, dialect, options);
    assert.deepEqual(screens(inline), ['AB']);
    const empty = `A
${conditional}

B`;
    assert.deepEqual(screens(story(empty, dialect, options)), ['A', 'B']);
    const separate = story(
      `A

${effect}
B`,
      dialect,
      options,
    );
    assert.equal(separate.state.x, 0);
    assert.deepEqual(screens(separate), ['A', 'B']);
    assert.equal(separate.state.x, 1);
  }
  const conditional = story(
    `A

@if ($flag) {
  @do $x += 1
}
B`,
    'inkdown',
    { ...visualNovel, state: { x: 0, flag: true } },
  );
  assert.equal(conditional.state.x, 0);
  assert.deepEqual(screens(conditional), ['A', 'B']);
  assert.equal(conditional.state.x, 1);
});

test('reactive updates to traversed loops and branches do not reopen reading waits after load', () => {
  const source = `Prologue

@each (item of $items; key item.id) { {{ item.id }} }
@if ($flag) { Branch }

Epilogue`;
  const options = { ...visualNovel, state: { flag: false, items: [{ id: 'A' }, { id: 'B' }] } };
  const s = story(source, 'inkdown', options);
  s.advance();
  s.mutate((state) => state.items.push({ id: 'C' }));
  assert.deepEqual(screens(s), ['A', 'B', 'Epilogue']);
  const t = story(source, 'inkdown', { ...options, flow: { ...visualNovel.flow, projection: 'revealed' } });
  t.load(s.save());
  t.mutate((state) => {
    state.flag = true;
  });
  assert.deepEqual(screens(t), ['PrologueABCBranchEpilogue']);
});
