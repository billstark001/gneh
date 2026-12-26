# Changelog

## Unreleased

### Story lifecycle and development API changes

- Install [route, commit and disposal listeners](docs/LIFECYCLE.md) on each Story. Host effects receive a transaction handle for writes that must wait until commit. Disposing a Story is final.
- Give the application a [work ID](docs/WORK_IDENTITY.md) with `work.id`. The optional `work.saveVersion` defaults to 1 at construction. Saves require `saveVersion` and `executionKey`. Recreate or explicitly migrate saves from earlier development builds.
- `StoryTitle` and `StoryData` are ordinary native passages. Supply initial state through compiler or Story options. Use the named `gneh` import from `@gneh/vite` and the dialect reader factories.
- Construct `new DOMRenderer()` and register custom extensions through `plugins`. Use `sectionDOM(...names)` for containers and `extensionRenderersPlugin(renderers)` for widgets. Missing rules raise `DOM_UNSUPPORTED_VIEW`.

### Reading and navigation

- Inkdown, Karlowe and Sugarcast share reading boundaries (`~>`), joins (`~+`), references (`[[? Target]]`) and decisions (`[[! Target]]`).
- Compose `flow`, `navigation` and `history` on each Story. The editable starter and examples use these settings directly. See [Reading and navigation](docs/READING.md) for the presets and passage overrides.
- Reference links render as anchors. Browser history and reading positions are separate from undo checkpoints. The optional `bindBrowserHistory` adapter handles deep links and native traversal.
- **Breaking changes** include the new `navigation` IR and graph edge with an explicit intent, `history.limit` in place of `historyLimit`, and `flow.reading: 'continuous'` with `flow.projection: 'revealed'` in place of projection `all`. Recompile serialized IR and generated modules from source and start with a new save.

### Language frontends

Karlowe now uses a new lossless lexer and materialized source-order evaluation. The portable profile adds semantic named-hook mutation, reveal/repeat interactions, presentation changers, host portals, and bound controls without importing Harlowe's DOM runtime. Sugarcast uses the same source-order effect model and supports its basic checkbox form. All three frontends now dispatch built-ins and trusted build-time extensions through caller-owned CST-to-IR lowering registries in `@gneh/syntax`; Karlowe macro lookup is case-insensitive and internal-hyphen-optional. Expressions now use a closed, origin-preserving AST with explicit state, temporary, lexical, props, intrinsic, and host-binding references. Unknown Karlowe and Sugarcast macros lower to generic `invoke` IR and require an explicitly declared `RuntimeExtension`. Source-defined widgets and custom macros remain deferred. The superseded registry API names were removed without aliases, and the pre-production serialized story ABI remains version 1.

## 0.1.0

First runnable reference distribution of gneh.

Shared Twee/front-matter source layer; inkdown, karlowe and sugarcast portable frontends; semantic IR and typed Fragment ABI; interpreted data and generated ESM; state transactions, history, saves, regions; DOM renderer with wiki/story-flow/visual-novel environments; vendor bundles; Vite plugin; CLI; TypeScript-backed language service and LSP; mixed-language demos and executable tests.

The upstream parser extraction is pinned and licensed. No old Harlowe interpreter or Twine adapter is included. Production-toolchain and offline-verification distinctions are documented rather than hidden.
