# @gneh/runtime

Renderer-neutral story transactions, instances, history and regions.

Part of gneh 0.1.0. See the workspace README and docs for the supported language profile and verification limitations.

This is a source-workspace package; build with `pnpm build` at the workspace root. Its public entry exports ESM plus TypeScript declarations.

## Story lifecycle and limits

`new Story(input, options)` validates the initial route and state but starts lazily. The first view read, subscription, save or transaction starts the Story. Loading or resetting runs the setup plan again. Undo, redo and reference traversal preserve the running setup. `load()` rebuilds transient registrations and mounted frames from the supplied persistent snapshot. JSON continuation locals, lexical slots, loop snapshots, and crossed suspension keys are restored; region overrides, native closures, and other non-JSON handles are reconstructed or discarded.

Register `beforeRouteEnter` before the first execution to edit the state draft on each fresh narrative entry. Use `onCommit` to observe successful operations and `onDispose` to release application resources. A host effect can stage external writes with `tx.afterCommit`. See [Story lifecycle](../../docs/LIFECYCLE.md).

History defaults to 100 snapshots. Set `history.limit` to `0` to disable undo and redo, or to a non-negative safe integer to choose another bound. `maxSteps` must be a positive safe integer and bounds each evaluation transaction. `seed` must be an unsigned 32-bit integer. Invalid or non-finite limit values are rejected instead of silently disabling their safeguards.

`save()` returns JSON for the current route, props, state, PRNG state, continuations, and bounded history. `load()` validates the JSON shape, story identity, routes, dense JSON arrays, and every snapshot before changing observable state. Validation and reconstruction errors preserve the previous state. A post-commit callback error leaves the load committed. See [Work identity](../../docs/WORK_IDENTITY.md) for version and compatibility checks.

Handwritten passages and views can return `v.flow(...)`. Its `v.lazy`, `v.step`, `v.suspend`, and keyed `v.each` instructions are evaluated only when their frontier is reached. `Story.advance()`, `signal()`, `tick()`, and `completeTask()` resume matching conditions. `flow.projection` selects `revealed` or `current`. Use `flow.reading: 'continuous'` to cross reading boundaries while still waiting for required results.

The frozen `storyFlow`, `visualNovel` and `wiki` presets each supply `flow`, `navigation` and `history`. User actions and decisions participate in the configured checkpoint policy. `story.reference()`, `back()` and `forward()` operate on a separate trail of reading positions. See [Reading and navigation](../../docs/READING.md).

New gneh code is MIT licensed.
