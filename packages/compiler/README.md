# @gneh/compiler

Narrative project analysis, ESM generation and portable migration.

Every native passage header declares a route, including `:: StoryTitle` and `:: StoryData`. Set project metadata through file YAML `metadata` or the compiler's `metadata` option. Pass initial state explicitly through `compileProject(sources, { dialects, state })` or `new Story(input, { state })`. A `state` field in passage header JSON is metadata local to that passage.

## Module boundaries

`parseSource(source, file, dialect, { dialects })` returns `{ module, diagnostics }`. Use `generateModule(module, source, { namespace })` to emit one ESM file. The optional namespace qualifies local passage IDs, static references and setup IDs. JS handles imports, native cycles and live exports.

`compileProject` and `compileSource` return `{ story, diagnostics }`. `story.modules` preserves input order, including files that contain only a primary initializer. Use `getPassages(story)` to derive the route list for analysis. Each module owns its ordered setup IDs, primary declarations, linkage, metadata and passages.

The same program can run from serialized data with explicit host values.

```ts
import { assertValid, compileSource } from '@gneh/compiler';
import { inkdown } from '@gneh/inkdown';
import { defineAction, Story } from '@gneh/runtime';

const result = compileSource(
  `---
imports:
  ./shop.mjs:
    purchase: buy
---
@const item = "tea"
:: Start [start]
[[Buy {{ item }} => buy(item)]]`,
  'market.inkdown',
  { dialects: [inkdown()] },
);
assertValid(result);
const buy = defineAction((ctx, item: string) => {
  ctx.state.purchase = item;
});
const story = new Story(JSON.parse(JSON.stringify(result.story)), {
  imports: { 'market.inkdown': { buy } },
}).start();
```

The host supplies each local import by module ID and local name. The runtime checks missing slots across the project before running any primary. A getter preserves a live binding and is checked on access. Ordinary Story bindings provide shared capabilities and cannot satisfy a declared module import.

Part of gneh 0.1.0. See the workspace README and docs for the supported language profile and verification limitations.

This is a source-workspace package; build with `pnpm build` at the workspace root. Its public entry exports ESM plus TypeScript declarations.

New gneh code is MIT licensed.
