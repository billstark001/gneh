# Reading, decisions and references

## Authoring across the three dialects

Inkdown, Karlowe and Sugarcast share these symbols in ordinary prose. A beat is the content between two reading boundaries. One passage can have many beats.

```inkdown
:: Start [start]
You hear a knock.~>Then another.

~>

The visitor passes a note under the door.

~+

The signature matches the one in [[? the case file -> CaseFile]].

[[! Open the door -> Open]]

[[! Stay silent -> Wait]]

:: CaseFile
The signature belongs to the night porter.

:: Open
The corridor is empty.

:: Wait
The footsteps fade.
```

With the `visualNovel` settings, the first click reveals “Then another.” The second reveals the note, its signature and both options together. Opening the case file and going Back returns to those options. Choosing one opens its destination and creates an undo checkpoint.

| Form | Meaning |
| --- | --- |
| `~>` | End a reading unit here. Works inline or alone on a line. With manual reading, evaluation waits here. |
| `@pause(door)` | Give an Inkdown reading boundary a name unique among its siblings. |
| `~+` | On a line of its own, suppress the next automatic cut between units. It cannot cancel an explicit stop. |
| `[[Label -> Target]]` or `[[Target]]` | Use the passage's default navigation intent. |
| `[[? Label -> Target]]` or `[[? Target]]` | Look up a passage and keep the current reading position. |
| `[[! Label -> Target]]` or `[[! Target]]` | Make a decision, leaving the current passage. |
| `[[! Label -> {{ $next }}]]` | Compute a passage ID when offering the link. A computed link may also use `?` or the default intent. |
| `[[Label => action()]]` | Run an action. Combining an intent prefix with this operator is an error. |

A prefix must immediately follow `[[` and must end in a space or tab. The original separators `|`, `->` and `<-` still follow each dialect's precedence. The label in `[[!Important -> Note]]` includes the exclamation point. Use `[[ ! Important -> Note]]` to preserve a leading exclamation point followed by a space. Escape literal markers with `\~>` or `\~+`. Code, verbatim spans, comments, expressions and strings keep their own grammars.

A marker does not introduce a lexical scope. Branches, loops and rendered views can contain reading stops. Keep markers out of link labels, initializers, setup execution and one-shot effects. A view declared during setup can contain a marker that runs later when called. Existing `(link-goto:)` and Sugarcast link or button transitions keep their decision behavior. A local reveal or an action-only button retains its original behavior.

## Combine behavior settings

The runtime exports three ordinary frozen objects. Each contains `flow`, `navigation` and `history` settings. Omitted settings take the `storyFlow` defaults. The runtime does not infer settings from CSS, tags or file extensions.

| Setting                    | `storyFlow`              | `visualNovel` | `wiki`     |
| -------------------------- | ------------------------ | ------------- | ---------- |
| `flow.segmentation`        | explicit                 | narrative     | explicit   |
| `flow.reading`             | manual                   | manual        | continuous |
| `flow.projection`          | revealed                 | current       | revealed   |
| `flow.decisions`           | inline                   | grouped       | inline     |
| `navigation.defaultIntent` | decision                 | decision      | reference  |
| `history.checkpoints`      | decision, action, resume | decision      | none       |

For a tutorial that reveals paragraphs one at a time and lets readers browse terms, combine the groups directly.

```ts
import { Story, storyFlow, visualNovel, wiki } from '@gneh/runtime';
import passages from './tutorial.inkdown';

const story = new Story(passages, {
  flow: { ...storyFlow.flow, segmentation: 'paragraph' },
  navigation: wiki.navigation,
  history: visualNovel.history,
}).start();
```

Passage header JSON can override any flow field, `navigation.defaultIntent` and `history.checkpoints`. Roles merge by name. The host sets `navigation.referenceProps` and `history.limit` once for the whole Story. Explicit navigation prefixes take precedence over both defaults. A reading marker sets a boundary even when the passage reads continuously.

```inkdown
:: Tutorial {"flow":{"reading":"manual","segmentation":"paragraph"}}
Read this first.

Then try [[! the exercise -> Exercise]].

:: Exercise {"navigation":{"defaultIntent":"decision"},"history":{"checkpoints":["decision"]}}
[[Review -> Tutorial]]
```

### Planning and rendering

- `explicit` uses authored stops only. `paragraph` adds boundaries between semantic paragraphs and other block units. Single line wraps stay together. Blank lines separate paragraphs even in the two dialects that preserve individual line breaks.
- `narrative` also associates headings and prefixes with the next unit. A dialogue, list, code block, standalone image or opaque component is a unit. A paragraph of action controls attaches to the surrounding narration. Inline styles and punctuation create no boundaries.
- Set `flow.roles` by extension, view or content name. A `unit` stands on its own, a `prefix` accompanies the next unit, and `attached` content stays with the preceding unit. The novel preset assigns `dialogue` to `unit`, `chapter` and `background` to `prefix`, and `status` to `attached`. Snapshot also maps its own `Chapter` and `Pulse` views.
- Automatic cuts precede the next unit's entry effects. No automatic pause follows the final unit. A stop mid-paragraph preserves the original container when reading cumulatively. Textbox pagination remains a renderer responsibility.
- With `grouped`, consecutive standalone decisions share the preceding prompt. Put `~>` before the options to show them separately. A nonempty group reports `story.suspension.resume.type === 'decision'`. Activate a choice to leave it. Ordinary `advance()` cannot skip it. Inline links, references and action buttons stay where written.
- `current` renders the latest segment. `revealed` renders everything reached. `continuous` crosses reading boundaries automatically. Required manual waits, results, timers, signals and tasks still block evaluation.

A standalone view call in a grouped flow can supply decisions. The interpreter examines the semantic choices the call actually returns before it runs the following unit or its entry effects. An opaque view is still a separate narrative unit unless its role attaches it to the prompt. Use an explicit scope when choices come from multiple components, mix with other content or return local values.

### Explicit decisions

```inkdown
:: Start
Which train will you take?

@choose route {
  @option("express", $hasTicket) {Express}
  @each (stop of $stops; key stop.id) {
    @option(stop.id) {{{ stop.name }}}
  }
  [[? Check the timetable -> Timetable]]
} @else {
  The station has closed.
}

@if (route !== null) { You board the {{ route }} train. }

:: Timetable
The last train leaves at ten.
```

The `select` instruction collects enabled decisions from the reached conditions, keyed iterations, views and lazy child content. `@choose` works with either value of `flow.decisions`. Its body cannot suspend or nest another selection. A navigation decision changes passages. An `option` supplies a JSON value to the optional result binding and resumes in the same passage. Its second argument controls availability and defaults to true. Either decision can create a `decision` checkpoint. Buttons remain ordinary actions, and a reference can be browsed and closed while the selection waits.

Until a choice succeeds, the following statements stay unevaluated. If no option or navigation decision is available, the result is `null` and evaluation follows `@else`, or continues directly when the arm is omitted. For an interaction that needs to wait for a future event before any offer exists, put the wait before the selection. Use `@choose { ... }` when no result binding is needed.

`@option(null) {Skip}` is a valid offer. Selecting it binds `null` and skips `@else`. Only the absence of enabled decisions triggers the empty arm. Use a distinct value such as `"skip"` if later code needs to distinguish those outcomes.

A JavaScript component can return `v.option(label, value, enabled)` or `ctx.link(label, target, props, 'decision')` inside the same scope. A standalone local option outside a selection is an error. Handwritten flows use the same collection rules.

```js
v.flow(
  v.select((ctx) => ctx.state.stops.map((stop) => v.option(stop.name, stop.id)), {
    id: 'train',
    bind: 'route',
    empty: () => 'The station has closed.',
  }),
  v.lazy((ctx) => {
    const route = ctx.slot('route', () => null);
    return route === null ? undefined : v.p('Destination ', route);
  }),
);
```

The `bind` option names a mount-owned JSON slot that receives the selected value or `null` for the empty arm. A saved selection restores the waiting point or the accepted result. An old handle cannot choose again after the group disappears.

### Handwritten views and external waits

```js
import { v } from '@gneh/core';
import { definePassage } from '@gneh/runtime';

export const Report = definePassage({
  id: 'Report',
  render: (ctx) =>
    v.flow(
      v.step(() => 'Preparing the report.'),
      v.suspend({ type: 'task', operation: 'report' }, 'fetch', 'summary'),
      v.lazy((current) => v.p(current.slot('summary', () => ''))),
      ctx.link('Definitions', 'Glossary', {}, 'reference'),
    ),
});
```

Use `v.step` for a lazy segment with a reading stop before the next instruction. A final step completes without an extra click. Use `v.lazy` for deferred construction without a stop and `v.suspend()` for a required manual wait. Ordinary JavaScript executes eagerly, so put work that must be deferred inside callbacks.

The host owns task execution, timers and event delivery. Use `advance(value)` for manual input or `signal(name, value)` to deliver a named event. Capture the current `story.suspension.token` **before** starting asynchronous work. Keep that token with the timer or task. A later wait with the same operation name, including one reconstructed by load, has a fresh token.

```js
const wait = story.suspension;
if (wait?.resume.type === 'task' && wait.resume.operation === 'report') {
  const summary = await fetchReport();
  story.completeTask(wait.token, summary);
}
if (wait?.resume.type === 'timer') story.tick(wait.token, now);
```

A request keeps its first arguments until it completes or leaves the active position. A mismatched token or early tick returns false without a commit. A rejected result leaves the same wait available for retry. Save and load preserve the request data and issue a new token on restoration. The host decides whether to reconnect, retry or ask the reader. For external writes, keep a separate business idempotency key.

A timer with `clock: 'wall'` (the default) saves an absolute deadline. A timer with `clock: 'active'` saves its remaining duration. It pauses while the position is on a reference or history trail. Use `story.setActive(!document.hidden)` on visibility changes to pause it while hidden. Supply `StoryOptions.now` for a custom millisecond clock. The host schedules ticks.

## Navigation and saving

`story.navigate(id, props)` makes a decision. Enter effects and any attached action commit in one transaction. A failed destination restores the original state and reading position. The initiating passage's `history.checkpoints` controls which transactions enter `undo()` and `redo()`. Set `history.limit` to bound them (default 100) or zero to disable them. The independent `live` capability controls actions and mutable regions.

If advancing a beat reaches an authored redirect, the runtime stops the old passage and treats the whole advance as one decision. Undo returns to the pause before the redirect. A host undo or load triggered by a story control replaces the current operation without adding a checkpoint for the control itself.

`story.reference(id, props)` opens a reading context. Entry cannot write story state, redirect the timeline, consume randomness, call host operations or publish story bindings. Use explicit reader actions for changes such as marking an article complete. `back()` and `forward()` restore the route, props and continuation while keeping the latest state. They maintain a separate trail of up to 100 positions in each direction. A decision clears that trail. Check `canBack`, `canForward`, `canUndo` and `canRedo` separately.

After undo, browsing a reference and advancing its reading beats keeps redo available when `resume` is excluded from checkpoints. Taking an action or making another decision starts a new timeline branch. A passage that records `resume` checkpoints also starts a new branch on advance. A saved timeline includes the browsing trail at each checkpoint.

The DOM adapter renders references as real anchors and decisions as buttons. Use the optional browser binding for hash URLs, browser Back/Forward and deep links. An ordinary content anchor, such as an external Markdown link, remains a normal URL.

```js
import { bindBrowserHistory, mountStory } from '@gneh/renderer-dom';
import { wiki } from '@gneh/runtime';

const app = mountStory(host, passages, {
  ...wiki,
  navigation: { ...wiki.navigation, referenceProps: { ModelLab: ['label'] } },
});
const unbind = bindBrowserHistory(app.story);
const url = app.story.href('ModelLab', { label: 'Confidence' });
// On teardown, call unbind() and app.dispose().
```

Register each reference destination in the application's passage set so that a fresh tab can resolve it. A reference uses the destination's canonical ID, including any module namespace. A host implementing its own router can subscribe with `story.subscribe((view, change) => …)`. The optional second argument is `push` for a new visit, `back` or `forward` for traversal, and `replace` for a decision or restored timeline. A new visit discards the old forward branch even if its URL matches the next entry.

Use `story.referenceHrefAt(offset)` to inspect a relative position without visiting it. Negative offsets look back, positive offsets look forward, and zero selects the current position. An empty string represents the story route, while `undefined` means the position is outside the trail. The browser adapter reconciles existing entries with the live trail when a save or undo restores another branch. Old entries cannot replay a decision.

URL props are public. Declare their names per destination. The URL encodes the canonical passage ID and each allowed value as JSON. Opening the URL in a new tab starts from application state and opens the addressed reference. It carries no private save data. Invalid reference navigation through the hash emits a `gneh:reference-error` event on the window.

The first `save()` starts a lazy Story so that it captures the actual first beat. Loading reruns setup to rebuild registrations against the restored read-only state. Use `StoryOptions.initialize` for world initialization that runs on start and reset. Back, Forward, Undo and Redo restore existing positions without running setup. Previously reached passage effects stay completed.

### First reach during restoration

Suppose a reader opens the timetable while choosing a train. An action there cancels the last train. Back keeps the new timetable and returns to the unanswered question. With no enabled decision left, the selection binds `null` and enters its empty arm. The reader can now see the cancellation message.

```inkdown
@choose train {
  @option("express", $open) {Express}
  [[? Check times -> Timetable]]
} @else {
  @let refund = 10
  Train cancelled.
  @do $balance += refund
  Refunded {{ refund }}.
}
```

The local binding and message are reached in order. A new entry effect such as the refund creates a required manual wait **before** the effect. The refund and the following text wait for `story.advance()`, even with continuous reading. Repainting, saving and loading at that wait preserve it. An advance follows the ordinary checkpoint policy. Returning after the refund never repeats it. An ordinary action disabling the last offer while the reader is still on the question continues immediately.

Local declarations with no calls or writes can be initialized on restoration. Initializers with calls are treated conservatively as effects. A single effect block advances as one instruction. Materialized prose waits before an actual new random draw. Skipped expressions and previously saved results consume no randomness.

An empty `v.select` also binds its result immediately. A newly reached `ctx.effect` or a new included fragment with an `enter` callback waits for an advance. Use `v.lazy` for subsequent JS work or check `ctx.suspended` before computing later output in a handwritten render function.

### Save compatibility

Saves include the reading trail, JSON execution slots, persistent lexical cells, authored region edits, loop snapshots, crossed suspensions and bounded timeline history. Loading tries to reconstruct the current position. Changes to reading settings or layout alone do not reject a save. A missing current passage or incompatible pending wait fails the load atomically. Other history positions are checked when visited. Use the optional synchronous `story.load(raw, { upgrade })` callback to migrate older data before restoring the current position.

See [Work identity and save compatibility](WORK_IDENTITY.md) for work IDs, versions and execution keys.

See [Story lifecycle](LIFECYCLE.md) for route entry, commit observation and cleanup.
