import { metadataFeature } from '../features/metadata.js';
import {
  bindElementFeatures,
  disposeElementFeatures,
  elementRule,
  type ElementFeature,
  updateElementFeatures,
} from '../rules.js';
import type { DOMPlugin, DOMRule } from '../types.js';

function presentationStyleFeature(): ElementFeature {
  return {
    attach(element) {
      return {
        update(view) {
          const property = String(view.attrs?.property ?? '');
          const value = view.attrs?.value;
          const cssValue = Array.isArray(value) ? value.join(' ') : String(value ?? '');

          element.style.color = '';
          element.style.fontFamily = '';
          element.style.fontSize = '';
          element.style.borderStyle = '';
          element.style.borderColor = '';
          element.style.borderRadius = '';
          element.style.fontWeight = '';
          element.style.fontStyle = '';
          element.style.textDecoration = '';
          delete element.dataset.style;

          if (property === 'foreground') element.style.color = String(value ?? '');
          else if (property === 'font-family') element.style.fontFamily = cssValue;
          else if (property === 'scale') {
            const scale = Number(value);
            element.style.fontSize = Number.isFinite(scale) ? `${scale * 100}%` : '';
          } else if (property === 'border-style') element.style.borderStyle = cssValue;
          else if (property === 'border-color') element.style.borderColor = cssValue;
          else if (property === 'corner-radius') element.style.borderRadius = cssValue;
          else if (property === 'text-style') {
            const style = String(value ?? '').toLowerCase();
            element.style.fontWeight = style.includes('bold') ? 'bold' : '';
            element.style.fontStyle = style.includes('italic') ? 'italic' : '';
            element.style.textDecoration = style.includes('underline')
              ? 'underline'
              : style.includes('strike')
                ? 'line-through'
                : '';
            element.dataset.style = style;
          }
        },
      };
    },
  };
}

function sectionRule(names: readonly string[]): DOMRule {
  const kinds = new Set(names.map((name) => 'extension:' + name));
  return elementRule({
    id: 'extension:section',
    match: (view) => kinds.has(view.kind),
    shape: (view) => view.kind,
    tag: 'section',
    features: [
      metadataFeature(),
      {
        attach(element) {
          return {
            update(view) {
              element.dataset.extension = view.kind.slice(10);
            },
          };
        },
      },
    ],
  });
}

/** Render explicitly named story containers as sections with a data-extension attribute. */
export function sectionDOM(...names: string[]): DOMPlugin {
  return { name: 'sections', rules: [sectionRule(names)] };
}

function dialogueRule(): DOMRule {
  return {
    id: 'extension:dialogue',
    match: (view) => view.kind === 'extension:dialogue',
    mount(view, context) {
      const element = context.document.createElement('section');
      const speaker = context.document.createElement('strong');
      const content = context.document.createElement('div');
      const bindings = bindElementFeatures(element, context, [metadataFeature()]);

      speaker.className = 'gneh-speaker';
      element.dataset.extension = 'dialogue';
      element.append(speaker, content);

      return {
        node: element,
        childrenHost: content,
        update(next, previous) {
          updateElementFeatures(bindings, next, previous);
          speaker.textContent = typeof next.attrs?.speaker === 'string' ? next.attrs.speaker : '';
        },
        dispose() {
          disposeElementFeatures(bindings);
        },
      };
    },
  };
}

export function presentationDOM(): DOMPlugin {
  return {
    name: 'presentation',
    rules: [
      sectionRule(['box', 'scene', 'note', 'choice-group', 'status']),
      dialogueRule(),
      elementRule({
        id: 'extension:presentation',
        match: (view) => view.kind === 'extension:presentation',
        tag: 'span',
        features: [metadataFeature(), presentationStyleFeature()],
      }),
    ],
  };
}
