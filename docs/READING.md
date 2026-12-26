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
| `~+` | On a line of its own, suppress the next automatic cut between units. It cannot cancel an explicit stop. |
| `[[Label -> Target]]` or `[[Target]]` | Use the passage's default navigation intent. |
| `[[? Label -> Target]]` or `[[? Target]]` | Look up a passage and keep the current reading position. |
| `[[! Label -> Target]]` or `[[! Target]]` | Make a decision, leaving the current passage. |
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
      v.lazy((current) => v.p(current.continuation('summary', () => ''))),
      ctx.link('Definitions', 'Glossary', {}, 'reference'),
    ),
});
```

Use `v.step` for a lazy segment with a reading stop before the next instruction. A final step completes without an extra click. Use `v.lazy` for deferred construction without a stop and `v.suspend()` for a required manual wait. Ordinary JavaScript executes eagerly, so put work that must be deferred inside callbacks. The host can inspect `story.suspension` and resume a matching wait with `advance(value)`, `tick(now)`, `signal(name, value)` or `completeTask(operation, value)`. In this example the host calls `story.completeTask('report', 'Ready')`. The host owns task execution, timers and event delivery.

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

The first `save()` starts a lazy Story so that it captures the actual first beat. Loading runs the setup plan again to rebuild registrations, including any explicit setup writes. Keep setup idempotent for values that should survive loading. Back, Forward, Undo and Redo restore existing positions without running setup. Previously reached passage effects stay completed.

Saves include the reading trail, JSON locals, lexical slots, loop snapshots, crossed suspensions and bounded timeline history. Changing the projection alone is safe. Loading a different execution plan (segmentation, reading policy, roles, grouping or default intent) fails before applying the save. Start a fresh Story for those changes. Source offsets do not identify pauses. Structural edits to a work still require an application migration policy.

See [Work identity and save compatibility](WORK_IDENTITY.md) for stable IDs, versions and legacy saves.

See [Story lifecycle](LIFECYCLE.md) for route entry, commit observation and cleanup.
