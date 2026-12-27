import { afterAll, describe, test } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compileSource, generateModule } from '../../compiler/dist/index.js';
import type { View } from '../../core/dist/index.js';
import { inkdown } from '../../inkdown/dist/index.js';
import { karlowe } from '../../karlowe/dist/index.js';
import { XMLRenderer, renderText } from '../../renderer-xml/dist/index.js';
import { Story } from '../../runtime/dist/index.js';
import { sugarcast } from '../../sugarcast/dist/index.js';
import { parseConformance, type ConformanceCase } from './spec.js';

const casesDirectory = fileURLToPath(new URL('../cases', import.meta.url));
const dialects = [inkdown(), karlowe(), sugarcast()];
const output = await fs.mkdtemp(path.join(os.tmpdir(), 'gneh-conformance-'));
let caseIndex = 0;
afterAll(() => fs.rm(output, { recursive: true, force: true }));

function descendants(nodes: readonly View[]): View[] {
  return nodes.flatMap((node) => [node, ...descendants(node.children ?? [])]);
}

async function runCase(item: ConformanceCase): Promise<string> {
  const result = compileSource(item.input, `${path.basename(item.file, '.md')}.${item.dialect}`, {
    dialect: item.dialect,
    dialects,
    entry: item.options.entry,
    state: item.options.state,
  });
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  if (errors.length) {
    assert.equal(item.options.expect?.error, true, 'Unexpected compiler diagnostics');
    assert.equal(item.projection, 'text', 'Expected failures use a text output fence');
    return errors.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`).join('\n');
  }
  const { story } = result;
  const interpreted = await execute(item, () => new Story(JSON.parse(JSON.stringify(story)), { seed: 72 }));
  const emitted = await execute(item, async () => {
    const runtime = new URL('../../runtime/dist/compiler/index.js', import.meta.url);
    const { code } = generateModule(story.modules[0], item.input);
    const linked = code.replace('"@gneh/runtime/compiler"', JSON.stringify(runtime.href));
    const file = path.join(output, `case-${++caseIndex}.mjs`);
    await fs.writeFile(file, linked);
    const esm = await import(pathToFileURL(file).href);
    return new Story(esm.default, { seed: 72, entry: story.entry, state: story.state });
  });
  assert.deepEqual(emitted, interpreted);
  return interpreted.output;
}

function observe(story: Story) {
  return {
    xml: new XMLRenderer().render(story.view),
    state: JSON.parse(JSON.stringify(story.state)),
    current: story.current,
    registrations: [...story.registrations.keys()].sort(),
    undo: story.canUndo,
    redo: story.canRedo,
    back: story.canBack,
    forward: story.canForward,
    resume: story.suspension?.resume,
  };
}

async function execute(item: ConformanceCase, create: () => Story | Promise<Story>) {
  const trace: ReturnType<typeof observe>[] = [];
  let story: Story | undefined;
  try {
    story = await create();
    story.start();
    trace.push(observe(story));
    const saves = new Map<string, string>();
    for (const step of item.options.steps ?? []) {
      if ('activate' in step) {
        const target = descendants(story.view).find(
          (node) =>
            ['button', 'choice', 'reference'].includes(node.kind) && renderText([node]).trim() === step.activate,
        );
        assert.ok(target?.activate, `Missing interactive node ${JSON.stringify(step.activate)}`);
        target.activate();
      } else if ('change' in step) {
        const target = descendants(story.view).find(
          (node) => node.change && renderText([node]).trim() === step.change.target,
        );
        assert.ok(target?.change, `Missing input node ${JSON.stringify(step.change.target)}`);
        target.change(step.change.value);
      } else if ('navigate' in step) story.navigate(step.navigate.target, step.navigate.props);
      else if ('save' in step) saves.set(step.save, story.save());
      else if ('load' in step) {
        const save = saves.get(step.load);
        assert.ok(save, `Missing save ${JSON.stringify(step.load)}`);
        story.load(save);
      } else if ('reset' in step) story.reset();
      else if ('advance' in step) assert.equal(story.advance(), true, 'No active manual pause');
      else if ('back' in step) assert.equal(story.back(), true, 'No previous reading location');
      else if ('forward' in step) assert.equal(story.forward(), true, 'No next reading location');
      else if ('undo' in step) assert.equal(story.undo(), true, 'Nothing to undo');
      else assert.equal(story.redo(), true, 'Nothing to redo');
      trace.push(observe(story));
    }
    assert.notEqual(item.options.expect?.error, true, 'Expected the case to fail');
    if (item.options.expect?.state) assert.deepEqual({ ...story.state }, item.options.expect.state);
    if (item.options.expect?.current) assert.equal(story.current, item.options.expect.current);
    if (item.options.expect?.registrations)
      assert.deepEqual([...story.registrations.keys()].sort(), [...item.options.expect.registrations].sort());
    if (item.options.expect?.canUndo !== undefined) assert.equal(story.canUndo, item.options.expect.canUndo);
    if (item.options.expect?.canRedo !== undefined) assert.equal(story.canRedo, item.options.expect.canRedo);
    return { trace, output: item.projection === 'xml' ? new XMLRenderer().render(story.view) : renderText(story.view) };
  } catch (error) {
    if (item.options.expect?.error !== true) throw error;
    assert.equal(item.projection, 'text', 'Expected failures use a text output fence');
    return { trace, output: error instanceof Error ? error.message : String(error) };
  } finally {
    story?.dispose();
  }
}

const files = (await fs.readdir(casesDirectory)).filter((file) => file.endsWith('.md')).sort();
for (const file of files) {
  const source = await fs.readFile(path.join(casesDirectory, file), 'utf8');
  const cases = parseConformance(source, file);
  describe(file, () => {
    for (const item of cases)
      test(`${item.group} > ${item.name}`, async () => {
        assert.equal(await runCase(item), item.output);
      });
  });
}
