# gneh

**Know how a story behaves without deciding how it must look.**

`gneh` is named after the Proto-Indo-European root _\*ǵneh₃-_ (“to know”). It is a renderer-neutral narrative toolkit with three authoring frontends, one semantic IR, one Fragment ABI, and one transactional story runtime. It is not a drop-in Harlowe or SugarCube engine.

- **Inkdown** combines Markdown-like prose with portable JavaScript expressions, actions, and ESM bindings.
- **Karlowe** is an explicit, portable Harlowe-like subset. It supports value/view macros stored in story state, anonymous and semantic named hooks, source-order effects, interactions, and portable presentation changers; selectors that depend on Harlowe's DOM runtime are rejected.
- **Sugarcast** is an explicit, portable SugarCube-like subset. Declarative `<<widget>>` definitions lower to the shared callable IR; runtime macro injection, scripts, and DOM injection are rejected.

All three languages use the same Twee 3 passage container and metadata merger. A navigable passage and an embedded component are the same typed `Fragment`.

gneh aims to let authors build and maintain rich stories through public interfaces. Applications can combine story code, ordinary npm libraries and replaceable host services. [How we decide what belongs in the kernel](docs/decisions/0003-scope-of-the-narrative-kernel.md) explains how we evaluate new features and compatibility requests.

## Create and run a project

Node.js 22.16 or newer is required. New applications use the standard npm initializer and Vite workflow:

```sh
npm create @gneh@latest my-story
# Framework-native starters are separate:
npm create @gneh@latest my-story -- --template react
# or: --template preact | vue
cd my-story
npm install
npm run dev
```

The generated interface is application source, not a runtime-owned shell. Vanilla, React, Preact, and Vue receive separate native implementations. React and Preact do not alias one another and the Preact starter does not use `preact/compat`.

The CLI remains focused on story-domain tooling and can also be used from the generated standalone distribution:

```sh
node standalone/gneh.mjs check examples/playground
node standalone/gneh.mjs metadata examples/playground -o metadata.json
node standalone/gneh.mjs graph examples/playground
node standalone/gneh.mjs import-twine story.html -o imported-story
node standalone/gneh.mjs inspect imported-story --level ir
```

Development servers, production web builds, asset handling and preview are Vite's responsibility. The CLI deliberately does not maintain competing `init`, `dev`, or HTML `build` implementations.

## Develop it

```sh
pnpm typecheck
pnpm lint
pnpm fmt:check
pnpm test
pnpm build:examples
pnpm test:browser
```

The workspace uses pnpm 12, TypeScript 7 for builds, Oxlint, and Oxfmt. The language service intentionally uses a separate TypeScript 6 compiler-API alias because the TypeScript 7 native CLI package does not expose the classic JavaScript language service API.

`pnpm build` produces three distinct artifact shapes:

1. `packages/*/dist`: ordinary ESM packages with declarations and source maps.
2. `dist/gneh*.global.js`: browser IIFE bundles built by Vite.
3. `standalone/`: a standard dependency-free Node module graph derived from the package outputs by `scripts/standalone.mjs`.

All three directories are generated. Each example owns its commands and writes generated output to its own `dist/`; `pnpm build:examples` runs those package scripts. See [Generated artifacts](docs/GENERATED_ARTIFACTS.md) for the exact provenance and regeneration commands.

Each project under `examples/` is an independently runnable Vite application. From an example directory, `pnpm start` runs its development server, `pnpm check` validates its story sources, `pnpm build` emits a deployable `dist/index.html`, and `pnpm preview` serves that production build.

## One source module, several passages

```inkdown
---
metadata:
  tags: [chapter-one]
---
@view EnemyCard({ enemy }) {
  **{{ enemy.name }}** / HP: {{ enemy.hp }}
}

:: Start [start] {"title":"The Night Archive"}
@action takeKey {
  @do $hasKey = true;
}

# The Night Archive

@if (!$hasKey) {
  [[Take the key => takeKey]]
} @else {
  [[Open the door -> Room]]
}

@EnemyCard({ enemy: $enemy })

:: Room
The room beyond the door is quiet.
```

`$hp`, `$player.stats.hp`, and `_items[0]?.name` in prose use pure-expr's interpolation scanner and are syntax sugar for explicit `{{ ... }}` values. Use `@view` for reusable Inkdown render behavior; a `::` header always declares a navigable passage, never an implicit view. Initial state is ordinary application data passed to `Story`.

File YAML owns module metadata, imports, named exports, and setup. Passage metadata lives only in Twee header JSON. The generated module default-exports an immutable `PassageSet` keyed by canonical ID. ABI 2 keeps each source module in `story.modules`. For data-mode execution, provide imported bindings under `StoryOptions.imports[moduleId]` by local name.

## Reading and navigation

All three dialects share `~>` for a reading boundary, a standalone `~+` to join units, `[[? Notes]]` for a reference and `[[! Start]]` for a decision. Combine the exported settings independently.

```js
import { Story, storyFlow, visualNovel, wiki } from '@gneh/runtime';

const story = new Story(passages, {
  flow: visualNovel.flow,
  navigation: wiki.navigation,
  history: storyFlow.history,
}).start();
```

Use `story.advance()` for manual waits. Capture `story.suspension.token` when starting a task and pass it to `story.completeTask(token, result)`. A stale completion returns false. `back()` returns from a reference and keeps reader actions. `undo()` restores a story checkpoint. See [Reading, decisions and references](docs/READING.md) for the complete settings, passage overrides, browser integration and save format.

`story.load(raw)` tries to restore the current position even if the work's save version or layout changed. Supply `story.load(raw, { upgrade })` to edit an older save before restoration. See [Work identity and save upgrades](docs/WORK_IDENTITY.md).

## Handwritten JavaScript uses the same ABI

```js
import { v } from '@gneh/core';
import { definePassage } from '@gneh/runtime';

/** @typedef {{label: string}} Props */
export default definePassage({
  id: 'native:Counter',
  capabilities: ['live'],
  render(ctx, props) {
    return v.p(
      props.label,
      v.text(ctx.state.count),
      v.button('+1', () =>
        ctx.mutate((state) => {
          state.count = Number(state.count) + 1;
        }),
      ),
    );
  },
});
```

A real `.mjs` file is standard ESM; gneh does not rewrite `$name` inside JavaScript. The complete ESM and custom-renderer example is in `examples/opinion-wiki/`.

## Package boundaries

| Package | Responsibility |
| --- | --- |
| `@gneh/core` | JSON state, Story/effect IR, pure-expr runtime integration, semantic views, and Fragment protocols |
| `@gneh/source` | Twee containers, front matter, metadata, and source locations |
| `@gneh/expression` | Shared pure-expr grammar, binding patterns, streaming scanners, and dialect lexer rules |
| `@gneh/syntax` | Dialect-neutral scanning, CST-to-IR lowering, and passage assembly |
| `@gneh/inkdown` | Inkdown directives and frontend assembly |
| `@gneh/karlowe` | Harlowe-like syntax and expression lowering |
| `@gneh/sugarcast` | SugarCube-like macro syntax and expression lowering |
| `@gneh/compiler` | Dialect-neutral project validation, graphing, ESM/declarations/maps, and migration output |
| `@gneh/runtime` | Fragment instances, transactions, navigation, history, regions, and saves |
| `@gneh/renderer-dom` | Keyed DOM reconciliation and an optional minimal Story-to-DOM adapter |
| `@gneh/renderer-xml` | Deterministic XML and plain-text projections for host-neutral verification |
| `@gneh/conformance` | Markdown-authored end-to-end behavior shared by all three language frontends |
| `@gneh/vendor` | Source/IR browser loading and optional dynamic wikification |
| `@gneh/vite` | ESM compilation, project aggregation, and local passage exports |
| `@gneh/create` | Standard npm initializer and editable Vite application template |
| `@gneh/cli` | Diagnostics, metadata, graphs, migration, formatting, and non-Vite ESM output |
| `@gneh/language-service`, `@gneh/lsp` | TypeScript projection and Language Server Protocol adapters |

The package count follows optional dependency and runtime boundaries. Each package exposes its public API through `src/index.ts`. APIs and save formats may change during development. See [Story lifecycle](docs/LIFECYCLE.md) and [Work identity](docs/WORK_IDENTITY.md) for the current contracts.

## Documentation

- [Getting started](docs/GETTING_STARTED.md)
- [Language and compatibility profile](docs/LANGUAGE.md)
- [Reading, decisions and references](docs/READING.md)
- [Syntax and runtime extensions](docs/EXTENSIONS.md)
- [DOM behavior and host integration](docs/DOM_BEHAVIORS.md)
- [Karlowe compatibility design](docs/KARLOWE_COMPATIBILITY.md)
- [Architecture and ownership](docs/ARCHITECTURE.md)
- [CLI reference](docs/CLI.md)
- [LSP setup](docs/LSP.md)
- [Limitations and security boundaries](docs/LIMITATIONS.md)
- [Generated artifacts](docs/GENERATED_ARTIFACTS.md)
- [Language conformance format](packages/conformance/README.md)
- [Third-party provenance](THIRD_PARTY_NOTICES.md)

New gneh code is MIT licensed. Adapted parser code retains its original notices. No legacy interpreter is bundled, and compatibility frontends do not claim the full behavior of their source engines.
