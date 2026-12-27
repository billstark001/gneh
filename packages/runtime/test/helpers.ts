import assert from 'node:assert/strict';
import type { View } from '../../core/dist/index.js';
import { compileSource } from '../../compiler/dist/index.js';
import { karlowe } from '../../karlowe/dist/index.js';
import { sugarcast } from '../../sugarcast/dist/index.js';
import { inkdown } from '../../inkdown/dist/index.js';
import { Story } from '../dist/index.js';

export { assert };

export function compiled(source: string, dialect = 'inkdown', options: Record<string, unknown> = {}) {
  const normalized = /^\s*(?:---[\s\S]*?---\s*)?::/m.test(source) ? source : `:: Start [start]\n${source}`;
  const result = compileSource(normalized, `test.${dialect}`, {
    entry: 'Start',
    ...options,
    dialect,
    dialects: [inkdown(), karlowe(), sugarcast()],
  });
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'),
    [],
  );
  return result;
}

export function story(source: string, dialect = 'inkdown', options: Record<string, unknown> = {}) {
  return new Story(compiled(source, dialect, options).story, options).start();
}

export function text(nodes: Array<{ text?: string; children?: any[] }>): string {
  return nodes.map((node) => (node.text ?? '') + text(node.children ?? [])).join('');
}

function all(nodes: View[]): View[] {
  return nodes.flatMap((node) => [node, ...all(node.children ?? [])]);
}

export function click(instance: Story, label: string): void {
  const node = all(instance.view).find(
    (candidate) =>
      ['button', 'choice', 'reference'].includes(candidate.kind) &&
      (candidate.text ?? text(candidate.children ?? [])) === label,
  );
  assert.ok(node?.activate, `Missing interactive node: ${label}`);
  node.activate();
}

export function find(nodes: View[], kind: View['kind']): View | undefined {
  return all(nodes).find((node) => node.kind === kind);
}
