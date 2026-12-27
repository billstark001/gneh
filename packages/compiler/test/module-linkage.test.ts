import { test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assert, linkRuntime, emittedStory, click, compiled, compileProject, compileSource, text } from './helpers.js';
import { generateModule, getPassages } from '../dist/index.js';
import { defineAction, definePassages, defineView, Story } from '../../runtime/dist/index.js';

const runtime = new URL('../../runtime/dist/index.js', import.meta.url).href;
const core = new URL('../../core/dist/index.js', import.meta.url).href;

test('declarative imports support default ESM exports without an embedded module body', async () => {
  const output = await emittedStory(
    `---
imports:
  ./greet.mjs: greet
---
:: Start [start]
{{ greet("Ada") }}`,
    {},
    { 'greet.mjs': 'export default name => `Hello ${name}`;' },
  );
  try {
    assert.equal(text(output.story.view), 'Hello Ada');
  } finally {
    await output.dispose();
  }
});

test('generated modules keep native passage bindings lazy across an ESM cycle', async () => {
  const source = `---
imports:
  ./native.mjs:
    default: ModelLab
---
@const heading = "Primer"
:: Primer [start]
# {{ heading }}
[[Open lab -> ModelLab]]`;
  const result = compileSource(source, 'story.inkdown', { dialect: 'inkdown' });
  assert.deepEqual(result.diagnostics, []);
  const output = generateModule(result.story.modules[0], source);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gneh-esm-cycle-'));
  const storyFile = path.join(directory, 'story.mjs');
  const nativeFile = path.join(directory, 'native.mjs');
  try {
    await fs.writeFile(storyFile, linkRuntime(output.code));
    await fs.writeFile(
      nativeFile,
      `import passages from './story.mjs';
import { definePassage } from ${JSON.stringify(runtime)};
import { v } from ${JSON.stringify(core)};
export default definePassage({
  id: 'ModelLab',
  bindings: { get Primer() { return passages.Primer; } },
  render(ctx) {
    return v.choice('Back to primer', passages.Primer.id, () => ctx.navigate(passages.Primer));
  },
});`,
    );

    // Loading the native side first reproduces the browser's failing evaluation
    // order: native -> generated story -> still-uninitialized native binding.
    const native = await import(pathToFileURL(nativeFile).href);
    const generated = await import(pathToFileURL(storyFile).href);
    const story = new Story(definePassages(generated.default, native.default), { entry: 'Primer' }).start();
    story.navigate(native.default);
    assert.equal(text(story.view), 'Back to primer');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('primary-only modules initialize once and default-export an empty PassageSet', async () => {
  const source = `---
imports:
  ./counter.mjs: [next]
exports: [count]
---
@let count = next()`;
  const result = compileSource(source, 'utility.inkdown', { dialect: 'inkdown' });
  assert.deepEqual(result.diagnostics, []);
  const output = generateModule(result.story.modules[0], source);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gneh-primary-'));
  try {
    await fs.writeFile(path.join(directory, 'counter.mjs'), 'let value = 0; export const next = () => ++value;');
    const file = path.join(directory, 'utility.mjs');
    await fs.writeFile(file, linkRuntime(output.code));
    const first = await import(pathToFileURL(file).href);
    const second = await import(pathToFileURL(file).href);
    assert.equal(first, second);
    assert.equal(first.count, 1);
    assert.deepEqual(Object.keys(first.default), []);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('JSON modules and generated ESM give each primary a private lexical parent and preserve setup order', async () => {
  const sources = [
    {
      path: 'a.inkdown',
      source: `---
setup: [First]
---
@const title = "alpha"
:: First
@view Label() {A}
@publish { Label }
:: Home [start]
{{ title }} @Label() [[Next -> Other]]`,
    },
    {
      path: 'b.inkdown',
      source: `---
setup: [Second]
---
@const title = "beta"
:: Second
@view Label() {B}
@publish { Label }
:: Other
{{ title }} @Label()`,
    },
  ];
  const result = compileProject(sources);
  assert.deepEqual(result.diagnostics, []);
  const data = JSON.parse(JSON.stringify(result.story));
  assert.deepEqual(
    data.modules.map((m) => m.id),
    ['a.inkdown', 'b.inkdown'],
  );
  assert.deepEqual(
    getPassages(data).map((p) => p.id),
    ['First', 'Home', 'Second', 'Other'],
  );
  assert.equal('passages' in data || 'setup' in data, false);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gneh-project-'));
  try {
    const sets = [];
    for (const [index, { source }] of sources.entries()) {
      const file = path.join(directory, index + '.mjs');
      await fs.writeFile(file, linkRuntime(generateModule(data.modules[index], source).code));
      sets.push((await import(pathToFileURL(file).href)).default);
    }
    for (const input of [data, definePassages(...sets)]) {
      const story = new Story(input).start();
      assert.equal(text(story.view), 'alpha B Next');
      click(story, 'Next');
      assert.equal(text(story.view), 'beta B');
      const saved = story.save();
      const restored = new Story(input);
      restored.load(saved);
      assert.equal(text(restored.view), 'beta B');
      story.dispose();
      restored.dispose();
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('a declared import consumes an explicit local slot and checks its inferred action phase', async () => {
  const source = `---
imports:
  ./native.mjs:
    increment: add
---
:: Start [start]
[[Add => add(2)]] {{ $count }}`;
  const result = compiled(source, 'inkdown', { state: { count: 0 } });
  const data = JSON.parse(JSON.stringify(result.story));
  assert.deepEqual(data.modules[0].imports, [
    { source: './native.mjs', imported: 'increment', local: 'add', phase: 'effect' },
  ]);
  const add = defineAction((ctx, n) => {
    ctx.state.count += n;
  });
  assert.throws(() => new Story(data, { bindings: { add } }), { code: 'MODULE_IMPORT' });
  assert.throws(() => new Story(data, { imports: { 'test.inkdown': { increment: add } } }), { code: 'MODULE_IMPORT' });
  assert.throws(() => new Story(data, { imports: { 'test.inkdown': { add: defineView(() => []) } } }), {
    code: 'MODULE_PHASE',
  });
  const interpreted = new Story(data, { imports: { 'test.inkdown': { add } } }).start();
  click(interpreted, 'Add');
  assert.equal(text(interpreted.view), 'Add 2');
  const emitted = await emittedStory(
    source,
    { count: 0 },
    {
      'native.mjs': `import { defineAction } from ${JSON.stringify(runtime)};
export const increment = defineAction((ctx, n) => { ctx.state.count += n; });`,
    },
  );
  try {
    click(emitted.story, 'Add');
    assert.equal(text(emitted.story.view), text(interpreted.view));
  } finally {
    await emitted.dispose();
  }
  const conflicting = compileSource(source + '\n@add()');
  assert.ok(conflicting.diagnostics.some((d) => d.code === 'CALLABLE_PHASE'));
});

test('all import slots are checked before any data-mode initializer executes', () => {
  const { story, diagnostics } = compileProject([
    {
      path: 'a.inkdown',
      source: `---
imports:
  ./native.mjs: [tick]
---
@const once = tick()`,
    },
    {
      path: 'b.inkdown',
      source: `---
imports:
  ./native.mjs: [name]
---
:: Start [start]
{{ name }}`,
    },
  ]);
  assert.deepEqual(diagnostics, []);
  let count = 0;
  const imports = { 'a.inkdown': { tick: () => ++count } };
  assert.throws(() => new Story(story, { imports }), { code: 'MODULE_IMPORT' });
  assert.equal(count, 0);
  const instance = new Story(story, { imports: { ...imports, 'b.inkdown': { name: 'B' } } }).start();
  instance.reset();
  assert.equal(text(instance.view), 'B');
  assert.equal(count, 1);
});

test('project linkage rejects repeated module identities and setup references into sibling files', () => {
  const { diagnostics } = compileProject([
    {
      path: 'a.inkdown',
      source: `---
setup: [Second]
---
:: Home [start]
Home`,
    },
    { path: 'a.inkdown', source: ':: Second\nHello' },
  ]);
  assert.deepEqual(
    diagnostics.map((item) => item.code),
    ['SETUP_MISSING', 'DUPLICATE_MODULE'],
  );
});

test('unrelated expression evaluation leaves live import getters untouched', () => {
  const result = compiled(`---
imports:
  ./other.mjs: [later]
---
@const label = "ready"
:: Start [start]
{{ label }}
:: Later
{{ later }}`);
  let reads = 0;
  const story = new Story(result.story, {
    imports: {
      'test.inkdown': {
        get later() {
          reads++;
          return 'now';
        },
      },
    },
  }).start();
  assert.equal(text(story.view), 'ready');
  assert.equal(reads, 0);
  story.navigate('Later');
  assert.equal(text(story.view), 'now');
  assert.ok(reads > 0);
});
