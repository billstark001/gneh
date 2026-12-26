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

`Story.load()` checks the following fields in order before applying a snapshot. A mismatch leaves the running Story unchanged.

| JSON field    | Meaning                                              | Error            |
| ------------- | ---------------------------------------------------- | ---------------- |
| `abi`         | Runtime ABI                                          | `SAVE_ABI`       |
| `storyId`     | The application's work ID                            | `SAVE_STORY`     |
| `saveVersion` | The work's save schema version                       | `SAVE_VERSION`   |
| `story`       | Execution key for passage IDs and effective settings | `SAVE_EXECUTION` |

The runtime omits `storyId` for anonymous saves. Older saves without this field load only into anonymous stories, and a named save always requires the matching ID. A missing `saveVersion` means version 1. An explicit `null` is invalid. New saves always include the version.

## Publishing changes

Keep the ID and version when correcting prose without changing the meaning of stored state or the structure of a saved position. Changing the display projection alone preserves the execution key. Changes to passage IDs, segmentation, reading mode, decision grouping, reading roles or default navigation intent can invalidate it. See [Reading and navigation](READING.md).

The execution key does not track every change to passage contents. Increment `saveVersion` if old state or continuation slots would be misinterpreted, even when passage IDs stay the same. The application owns migration of the current snapshot, history and reference positions. When adding an ID to an anonymous release, establish which old saves belong to the work before migrating them.

Use a work-specific namespace for storage slots. Load checks catch incompatible data after retrieval. They cannot prevent another application from overwriting the same storage key.
