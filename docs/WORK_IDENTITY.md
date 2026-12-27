# Work identity and save compatibility

Two works can both start at a passage named `Start` and use the same reading settings. Give each published work a stable ID when composing the Story so that one work cannot accidentally load the other's state.

```ts
import { Story, type WorkDefinition } from '@gneh/runtime';
import passages from './harbor.inkdown';

const work: WorkDefinition = { id: 'org.example.harbor', saveVersion: 2 };
const story = new Story(passages, { work, entry: 'Start' });
```

Use the same ID across entry points and compatible releases. The ID must be a nonblank string and is compared exactly. The version must be a positive safe integer and defaults to 1. The runtime copies the definition at construction. The frozen `story.work` exposes the ID and resolved version to the host. An anonymous Story has `story.work === undefined`.

The project generator writes a fresh ID into `src/work.ts` once. Keep this file in version control. The vanilla, React, Preact and Vue starters use that ID to separate toolbar saves and script slots for projects hosted on the same origin. Changing the schema version leaves existing storage keys visible for migration.

## Loading a save

`story.load(raw)` tries to rebuild the current position with the installed work. A difference in save versions, reading settings, setup code or layout checksums alone does not prevent loading. New captures record `executionKey` and a per-frame `layout` for diagnostics. Either field may be absent in an older save or upgrade draft. They do not establish compatibility or authenticity.

The runtime checks these fields before running an upgrade.

| JSON field    | Requirement                                                   | Error          |
| ------------- | ------------------------------------------------------------- | -------------- |
| `abi`         | A format this runtime can read                                | `SAVE_ABI`     |
| `storyId`     | Exactly the current work ID, or absent for an anonymous Story | `SAVE_STORY`   |
| `saveVersion` | A positive safe integer                                       | `SAVE_VERSION` |

After an optional upgrade, loading checks the history containers, current route, reference URL policy, state, props, random seed, continuation data and callable references. Setup runs against the restored world. Rebuilding must reach the saved wait at the same mounted address with a compatible condition. For example, renaming a later pause is safe while removing the current pause raises `SAVE_WAIT`. Compiled requests preserve their saved arguments and check the instruction's type, task operation, signal name or timer clock. A handwritten lazy request is opaque and is not invoked again to inspect its result.

Undo, redo, back and forward positions are checked when visited. Retired routes in those histories do not prevent opening a playable position. A failed traversal leaves the current position and both stacks intact. A reference traversal or an upgrade can remove the last option from a pending selection. Reaching that same selection with no offers binds `null` and continues into its empty arm. New entry effects [wait for an advance](READING.md#first-reach-during-restoration).

An upgrade, validation or reconstruction failure leaves the previous Story, input handles and wait token in place. Errors from subscribers and other post-commit callbacks occur after the new position has become current. See [Story lifecycle](LIFECYCLE.md).

## Upgrading stored data

Pass a synchronous `upgrade` callback to `load` to migrate an older schema. The runtime calls it once with a private draft, the stored version and the current work version. Use ordered version checks to cover releases that the reader skipped. This example moves a score and renames a passage, including every saved route and reference.

```ts
story.load(raw, {
  upgrade(draft, oldVersion, newVersion) {
    for (const snapshot of [draft.present, ...draft.past, ...draft.future]) {
      if (oldVersion < 2 && newVersion >= 2) {
        snapshot.state.score = snapshot.state.points ?? 0;
        delete snapshot.state.points;
        for (const position of [snapshot, ...snapshot.back, ...snapshot.forward]) {
          if (position.current === 'Pier') {
            position.current = 'Harbor';
            position.continuations.root.fragment = 'Harbor';
          }
        }
      }
    }
  },
});
```

Edit the draft in place. The runtime ignores return values and rejects thenables with `ASYNC_RESULT`. Throw to cancel the load. Keep external work and Story operations outside the callback. The runtime copies the edited data before installing it, so later changes to a retained draft cannot alter the Story.

Without a callback, loading tries the stored data as supplied. Equal and newer versions skip the callback. The next `story.save()` writes the current work version. Loading does not overwrite the original storage slot.

## Publishing changes

Keep the work ID stable. Increase `saveVersion` when changing the meaning of stored data or the addresses of stateful instructions. Use explicit IDs for reading boundaries and stable keys for repeated rows. The runtime cannot detect every semantic change at a reused address. Migrate affected data, including stored callable references and application slots, or clear incompatible histories in the upgrade callback. Register dynamic destinations before visiting them. See [Reading and navigation](READING.md).

Use a work-specific namespace for storage slots. Load checks catch incompatible data after retrieval. They cannot prevent another application from overwriting the same storage key.
