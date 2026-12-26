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

## Committing an operation

`story.subscribe` observes views, including the current view immediately. A subsequent delivery during an operation can still fail and cause rollback. `story.onCommit` observes only future successful operations, after rollback is no longer possible. Each event includes the final `current` passage ID, `reference` flag, read-only `state` and `kind`.

- Starting, resetting and loading report `start`, `reset` and `load`.
- Actions and advances report `action` and `resume`. Navigation, including a redirect reached during either operation, reports one `decision`. Disabling undo checkpoints leaves these events enabled.
- Opening and traversing references reports `reference`, `back` or `forward`. Timeline traversal reports `undo` or `redo`.
- A replacement restore owns the event. The abandoned operation, failed attempts, unavailable history moves and presentation-only updates emit no additional commit.

A callback exception after commit leaves the timeline intact. The other callbacks still run. One error propagates directly and multiple errors propagate as an AggregateError. `story.onDispose` runs once after the frame cleanups when disposing the Story. An application that passes its own instance to a renderer also owns its disposal.

## Host work after commit

The optional fourth argument to `host(operation, args, story, tx)` is a `Transaction` during entry effects, setup, and actions. Rendering may repeat, so render-phase host queries do not receive a transaction. Forward the fourth argument when composing host adapters.

```ts
const host: StoryOptions['host'] = (operation, args, story, tx) => {
  if (operation !== 'save' || !tx) throw new Error('Expected a save effect');
  const slot = String(args[0] ?? 'default');
  const snapshot = story.save();
  tx.afterCommit(() => storage.setItem(slot, snapshot));
  return null;
};
```

The example captures the value at the call site. Moving `story.save()` inside the callback captures the settled position and timeline instead. A snapshot taken in the middle of an action still contains the prior undo and redo stacks. It has no instruction pointer for the rest of the action. The generated starter stages its script save at the call site. Its return value does not report future storage success. Toolbar saves between operations can still report a synchronous storage result.

Nested actions and redirects share one transaction. Jobs run in registration order before global commit listeners, once view updates and traces have succeeded. Rollback discards the queue. Undo, redo, load and reset that replace an operation discard its queue and own a fresh one. Handles close before job delivery. Reusing a closed handle throws `TRANSACTION_CLOSED`.

Callbacks run synchronously. The runtime does not await promises. Handle asynchronous errors in application code. A synchronous write error propagates after commit, so retry the write independently of the story action.

When a subscription or trace runs inside an operation, starting another operation from the observer raises `STORY_REENTRY`. Use `onCommit` for follow-up work. Nested action calls inside the action itself still share its transaction. An unavailable undo or redo returns false and leaves the rest of the action intact. Disposal is final. To restart a disposed Story, construct a new instance.
