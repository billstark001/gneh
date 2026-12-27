import { test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Story } from '../../runtime/dist/index.js';
import { generateModule, graph } from '../dist/index.js';
import { assert, linkRuntime, compiled, text } from './helpers.js';

test('custom view macros preserve navigation intent and namespaced targets after a pause', () => {
  for (const macro of ['_Go', '$Go']) {
    const source = `:: Start [start]
(set: ${macro} to (macro: [(output:)[A~>[[? Read -> Docs]]]]))(${macro}:)
:: Docs
Done`;
    const result = compiled(source, 'karlowe');
    const output = generateModule(result.story.modules[0], source, { namespace: 'chapter' });
    assert.deepEqual(graph(result.story.modules[0].passages), [
      { from: 'Start', to: 'Docs', kind: 'navigation', intent: 'reference' },
    ]);
    assert.ok(output.code.includes('"target":{"kind":"static","id":"chapter#Docs"}'));
    assert.ok(!output.code.includes('targetSpan'));
  }
});

test('namespace rewriting preserves primary module bindings that shadow passage ids', async () => {
  const source = `@view Card() { module card }
:: Start [start]
@Card()
:: Card
passage card`;
  const output = generateModule(compiled(source).story.modules[0], source, { namespace: 'chapter' });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gneh-namespace-module-scope-'));
  try {
    const file = path.join(directory, 'story.mjs');
    await fs.writeFile(file, linkRuntime(output.code));
    const module = await import(pathToFileURL(file).href);
    assert.equal(text(new Story(module.default).view).trim(), 'module card');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
