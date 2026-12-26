# @gneh/renderer-dom

Keyed DOM backend for gneh semantic views. DOM reconciliation is separate from DOM presentation policy, so applications can compose or override rendering rules without forking the reconciler.

`mountStory` is an optional minimal adapter that connects one Story to one host. It installs no styles, document-level listeners, router, global registry, or application chrome. React, Vue and other renderers can subscribe to `Story` directly and need not use it.

The default interaction plugin uses buttons for decisions and anchors for references. Modifier clicks preserve native browser behavior. Opt into hash navigation with `const unbind = bindBrowserHistory(story)` and call `unbind()` on teardown. See [Reading and navigation](../../docs/READING.md) for allowed URL props and deep links.

## Modules

- `renderer.ts`: keyed reconciliation, focus preservation, lifecycle, and child reconciliation.
- `registry.ts`: rule resolution. Later plugins have higher priority.
- `rules.ts`: low-level rule and feature composition helpers.
- `features/*`: reusable DOM behavior such as metadata, activation, URLs, and images.
- `plugins/core.ts`: semantic content mapped to default HTML elements.
- `plugins/interaction.ts` handles regions, references, decisions and action buttons.
- `plugins/controls.ts`: exact `control:select` and `control:checkbox` implementations.
- `plugins/presentation.ts`: built-in presentation extensions and named sections.
- `plugins/extensions.ts`: a plugin for widgets with their own DOM lifecycle.

## Default use

```ts
import { DOMRenderer } from '@gneh/renderer-dom';

const renderer = new DOMRenderer();
```

The default renderer is assembled from `coreDOM()`, `interactionDOM()`, `controlsDOM()`, and `presentationDOM()`.

## Override a rule

Later plugins win, so application-specific presentation can replace a default without changing reconciliation.

```ts
import { DOMRenderer, elementRule, metadataFeature, type DOMPlugin } from '@gneh/renderer-dom';

const applicationDOM: DOMPlugin = {
  name: 'application',
  rules: [
    elementRule({
      id: 'application:choice',
      match: (view) => view.kind === 'choice',
      tag: 'button',
      features: [metadataFeature()],
    }),
  ],
};

const renderer = new DOMRenderer({ plugins: [applicationDOM] });
```

## Build a minimal renderer

```ts
import { DOMRenderer, coreDOM } from '@gneh/renderer-dom';

const renderer = new DOMRenderer({
  includeDefaults: false,
  plugins: [coreDOM()],
});
```

## Register project extensions

Use `sectionDOM` to render named story containers as sections with a `data-extension` attribute. Use `extensionRenderersPlugin` for widgets with their own mount, update and disposal logic. See [DOM behaviors](../../docs/DOM_BEHAVIORS.md) for an example.

```ts
import { DOMRenderer, sectionDOM } from '@gneh/renderer-dom';

const renderer = new DOMRenderer({ plugins: [sectionDOM('chapter', 'callout')] });
```

DOM shape is part of reconciliation identity, so changes to heading level and list ordering recreate the correct HTML element. Unregistered view kinds, including unknown extensions, raise `DOM_UNSUPPORTED_VIEW`. Void elements do not accept reconciled children. Event listeners are attached once and disposed explicitly.

Part of gneh 0.1.0. This is a source-workspace package; build with `pnpm build` at the workspace root. Its public entry exports ESM plus TypeScript declarations. New gneh code is MIT licensed.
