import { describe, expect, test } from 'vitest';
import { defaultDOMPlugins, DOMRuleRegistry, extensionRenderersPlugin, safeURL, sectionDOM } from '../dist/index.js';

describe('@gneh/renderer-dom', () => {
  test('unregistered views never silently become generic elements', () => {
    const registry = new DOMRuleRegistry(defaultDOMPlugins());
    expect(registry.resolve({ kind: 'extension:note' }).id).toBe('extension:section');
    for (const kind of ['extension:ntoe', 'control:unknown', 'suspend'] as const) {
      expect(() => registry.resolve({ kind })).toThrow(expect.objectContaining({ code: 'DOM_UNSUPPORTED_VIEW' }));
    }
  });

  test('project sections and widgets are explicit, with later rules taking priority', () => {
    const registry = new DOMRuleRegistry([
      ...defaultDOMPlugins(),
      sectionDOM('chapter', 'map'),
      extensionRenderersPlugin({ map: (_, document) => ({ element: document.createElement('div') }) }),
    ]);
    expect(registry.resolve({ kind: 'extension:chapter' }).id).toBe('extension:section');
    expect(registry.resolve({ kind: 'extension:map' }).id).toBe('extension-renderers');
    expect(() => registry.resolve({ kind: 'extension:toString' })).toThrow(/extension:toString/);
  });

  test('allows portable navigation targets and safe network URLs', () => {
    expect(safeURL('#passage')).toBe('#passage');
    expect(safeURL('https://example.com/story')).toBe('https://example.com/story');
    expect(safeURL('/assets/image.png', true)).toBe('/assets/image.png');
  });

  test('rejects executable and non-image data URLs', () => {
    expect(safeURL('javascript:alert(1)')).toBe('');
    expect(safeURL('data:text/html,<script>alert(1)</script>', true)).toBe('');
  });
});
