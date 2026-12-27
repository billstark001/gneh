# Story lifecycle

Install application modules on a Story instance before its first execution. Reading `view`, subscribing, or saving can start a lazy Story. Loading a save and resetting can also be the first operation. An existing instance can be passed to `mountStory`.

```js
const story = new Story(book, { state: { visits: [] } });
const stopTracking = story.beforeRouteEnter(({ passage, state }) => {
  state.visits.push(passage.id);
});
const stopLogging = story.onCommit(({ kind, current }) => console.log(kind, current));
story.onDispose(() => releaseResources());
story.start();
```

Every registration returns an unsubscribe function. Handlers run synchronously in registration order. Registration alone never starts the Story.

## Entering a route

`beforeRouteEnter` receives the original passage object, read-only `props`, the entry `cause` and the mutable story `state`. Write JSON data to this draft only during the call. The engine invokes handlers before the passage's own `enter` and first render, even if the passage has no enter method. A failed entry rolls back these writes. Register before the first execution. The same handlers cover later registrations, passing the original objects through without rebuilding the passage set or its setup plan.

A fresh root reports `start`, `reset`, `navigate` or `redirect`. Navigating to the current ID counts again. Entering a passage that redirects can produce several entries within a single decision. References, includes, setup, ordinary re-evaluation and position restoration produce no narrative entry.

Local passage code can read `ctx.mount.kind` in enter, render and actions. A `route` has a stable `cause` for that mount, including `restore` for a reconstructed root. Other kinds are `reference`, `include`, `setup` and the source module's `primary` initializer. Use `ctx.restoring` for the temporary reconstruction phase. Keep per-mount resource cleanup in `ctx.onDispose`.

## World, position and mount

`StoryOptions.initialize(state)` runs on start and reset, after applying state defaults. Ordered setup passages run on start, reset and load to install transient registrations. They see a read-only world. Loading directly into a new Story skips new-game initialization. Use a setup passage for bindings needed by every route after reopening a save.

| Owner | API | Lifetime |
| --- | --- | --- |
| Story | `ctx.state` | World and random stream follow undo, redo and load. Reference browsing keeps the current world. |
| Reading position | `ctx.slot(key, init)`, `setSlot`, `deleteSlot` | Per mounted path, restored with the position, including on Back and Forward. Reads return read-only JSON. Write in an effect or dispatched action. |
| Mount | `ctx.local(key, init)` | Arbitrary JS cache. Recreated when a position is rebuilt. External objects and mutations inside caches are outside rollback. |
| Mount | `ctx.resource(key, install)` | Install once after a successful commit, including reconstruction. Return a cleanup function for release on replacement or disposal. |

Use pure initializers for slots and caches. The compiler keeps its own execution facts and lexical bindings separate from both namespaces. JSON data has value semantics. Shared objects become separate branches at persistence boundaries. Use IDs for shared entities. Keep cycles, promises, functions and native handles outside saved data.

```js
render(ctx) {
  const count = ctx.slot('inspections', () => 0);
  return v.button('Inspect (' + count + ')', () =>
    ctx.dispatch(action => action.setSlot('inspections', count + 1)));
}
```

## Committing an operation

A synchronous action, its nested dispatches and its redirects share a candidate state, execution graph and queue. The runtime validates the candidate and publishes one view, input set and active wait. A failure preserves the previous mount, input handles, history and random stream. Only resources acquired by the failed candidate are released. Undo, redo, load or reset requested inside an operation abandon that candidate and its queue. An unavailable history move returns false and leaves the enclosing action intact.

`story.subscribe` immediately delivers the current view. Subsequent deliveries and traces observe committed operations. Release of retired frames precedes traces and view delivery, followed by after-commit jobs in registration order and then `story.onCommit` listeners. A callback exception leaves the commit intact and the remaining callbacks run. One failure propagates directly and several propagate as an AggregateError.

A commit carries a per-Story increasing `sequence`, the final `current`, `reference`, read-only `state`, ordered narrative entry IDs in `routes`, an optional input address `input` and the boolean `checkpoint`. The address is diagnostic. It grants no authority to replay an input.

- `start`, `reset` and `load` create or replace a game.
- `action`, `resume` and `decision` participate in checkpoint policy. Local choices also produce a decision. Navigation through redirects emits a single decision.
- `reference`, `back` and `forward` change the browsing trail. `undo` and `redo` traverse the timeline.
- `presentation` updates a host region outside a story action. This creates no undo checkpoint.
- Rejected inputs, failed candidates and unavailable traversal produce no additional commit.

A view callback resolves against the committed input set. Removing, disabling or replacing an offer invalidates the old callback. Disabled controls expose no active callback. Use a stable `View.key` for an interaction that must survive projection updates and assign a new key when changing its meaning. Unkeyed callbacks expire when replaced. Native controls must read the current callback on each render.

During delivery, direct reentry raises `STORY_REENTRY`. Use `story.post(() => story.navigate('Next'))` to queue a follow-up after the whole batch. Outside delivery, post runs immediately. Disposal is final. `story.onDispose` runs after frame cleanups. The owner of an externally supplied Story must dispose it.

## Host work after commit

The optional fourth argument to `host(operation, args, story, tx)` is a `Transaction` during entry effects, setup and actions. Repeatable render queries receive no transaction. Forward the fourth argument when composing host adapters.

```ts
const host: StoryOptions['host'] = (operation, args, story, tx) => {
  if (operation !== 'save' || !tx) throw new Error('Expected a save effect');
  const slot = String(args[0] ?? 'default');
  tx.afterCommit(() => storage.setItem(slot, story.save()));
  return null;
};
```

A playable save requires a settled position. Calling `story.save()` inside an operation raises `SAVE_PHASE`. The starter queues script saves as shown above. Toolbar saves between operations read the committed position directly. `ctx.afterCommit` exposes the same queue to effect and action code. Handles close before delivery. Reusing a closed handle raises `TRANSACTION_CLOSED`.

Draft mutations, initializers, render functions and authored callables must finish synchronously. A thenable at these boundaries raises `ASYNC_RESULT`. Start asynchronous work after commit and deliver its result using the wait token described in [Reading](READING.md). Handle asynchronous failures in the application. Retry failed I/O independently of a committed story action.
