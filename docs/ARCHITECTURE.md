# Architecture and ownership

## The central boundary

[Decision 0003](decisions/0003-scope-of-the-narrative-kernel.md) explains how to choose between application code, optional libraries, runtime facilities, IR and authoring syntax.

```text
Inkdown ─────┐
Karlowe ─────┼─> semantic IR ─┬─> interpreter ─┐
Sugarcast ───┘                 └─> ESM module ──┤
handwritten ESM ────────────────────────────────┤
                                               v
                                          Fragment ABI
                                               |
                                      Story transactions
                                               |
                                        semantic View[]
                                               |
                                      renderer adapter
                                               |
                                  host application / template
```

The IR describes story behavior, not DOM behavior. `View.kind = "paragraph"` is document semantics rather than an `HTMLElement`. Source spans remain attached to IR for diagnostics, generated code, and language-service mapping. The current ABI is 2.

## Frontend phases

Karlowe and Sugarcast do not ask a semantic registry how to tokenize or balance source. Their delimiter-aware scanners first build dialect-owned, lossless CST, including unknown macro names and container bodies. Built-in or caller-provided lowerings then translate those nodes to the shared story IR:

```text
source -> dialect CST -> CST-to-IR lowerings -> StoryIR
                                                |
                                declared invoke capabilities
                                                |
                                    RuntimeExtension
```

Inkdown directives use the same lowering contract, although its native grammar can assemble passage structure directly. A lowering is trusted build code; it is not a runtime callback. Application values enter evaluation through explicit runtime bindings.

Expressions are the restricted ESTree subset owned by `pure-expr`; gneh has no parallel expression IR. `$name` and `_name` remain ordinary ESTree identifiers whose sigils are interpreted by a runtime `BindingStore`: persistent state, mounted-fragment temporary state, lexical props/loop locals, and application capabilities are layered in one evaluation environment. Sugarcast and Inkdown add lexer-level operator aliases, while Karlowe's Pratt parser emits the same nodes directly.

Render and effect phases select separate evaluator policies. Render denies writes and sees deeply read-only state. Enter/actions enable identifier and member writes, but those writes target the Story transaction's private state copy. Gneh owns a small effect IR (`expression`, `bind`, `if`, `each`, and named effect invocation), not JavaScript statements. pure-expr owns expression and binding-pattern parsing, calls, property access, optional chains, assignments, and updates.

Unknown compatibility macros lower to `invoke` IR. Compilation requires the application to declare each extension ID; execution requires a matching phase-limited `RuntimeExtension`. This is intentionally parallel to renderer and host boundaries. Sugarcast `<<widget>>` declarations and portable Karlowe `(macro:)` values lower to authored callables; source code still cannot register runtime extensions, scripts, or DOM operations.

## Dependency direction

The dependency graph is intentionally one-way:

```text
core
├── source
├── expression
├── syntax
│   └── dialect frontends (with source + expression)
└── runtime
    └── renderer-dom

source + expression + syntax
└── compiler (dialect-neutral; frontends are registered by callers)
    ├── vite
    ├── language-service ─> lsp
    ├── vendor
    └── cli

create ─> editable Vite application template
```

The diagram omits some direct imports, but its ownership rules are strict:

- `core` has no parser, DOM, build-tool, or application dependency.
- `source` parses Twee/front matter and does not choose a story language.
- `syntax` is dialect-neutral infrastructure. `MarkupParser` receives both an expression parser and an optional special-syntax reader from its caller. Its caller-owned `MacroLoweringRegistry` dispatches dialect tokens without global state or a dependency from core to authoring syntax.
- Inkdown owns structural `@if`/`@each`, source-ordered `@do`/`@let`/`@const`, lexical `@action`/`@view`, explicit `@publish`, and source-position `@effect`. Static ESM linkage belongs to file YAML; Inkdown has no embedded JavaScript module or script block.
- Karlowe and Sugarcast own their compatibility syntax and do not recognize Inkdown directives. Shared tools do not imply a shared surface language.
- All dialects lower to the same IR and never own a separate runtime. None is enabled implicitly, including Inkdown.
- The compiler has no CLI I/O; the CLI composes compiler and filesystem concerns.
- Vite owns frontend serving, asset graphs and production builds. The CLI does not maintain a parallel web server or HTML bundler.
- The runtime knows the renderer protocol but not the DOM renderer.

This division is why `@gneh/syntax` remains a package while the three frontends are not collapsed into it. Conversely, `src/index.ts` files are kept as small public export surfaces. Implementation lives in named files such as `renderer.ts`, `project.ts`, and `directives.ts`.

Lowering registries are build configuration, not runtime ABI. Frontends register their built-ins through the same path exposed to applications; only delimiters, attached body/section structure, and dynamic Fragment calls remain parser grammar. Unknown compatibility macros become explicit `invoke` IR and cross the separately declared `RuntimeExtension` boundary. See [Syntax and runtime extensions](EXTENSIONS.md).

## Fragment ABI

The public type is defined in `@gneh/core`:

```ts
interface Fragment<P extends object = Record<string, unknown>> {
  readonly kind: 'gneh.fragment';
  readonly id: string;
  readonly metadata: Metadata;
  readonly capabilities: readonly string[];
  readonly bindings?: Readonly<Record<string, unknown>>;
  enter?: (ctx: FragmentContext, props: P) => void;
  render: (ctx: FragmentContext, props: P) => RenderInput;
}
```

`definePassage()` creates a branded handwritten passage, while `defineIRFragment()` from `@gneh/runtime/compiler` adapts passage IR to the same brand. `defineFragment()` remains the lower-level API for non-navigable nested fragments. Generated ESM and interpreted data both call `instantiateModule(module, imports, cells)` from `@gneh/runtime/compiler` to construct a branded immutable `PassageSet`.

The statement that `.inkdown` and `.mjs` are equivalent means that they meet at this ABI. It does not imply byte-identical output, reversible JavaScript, or identical source maps. Generated modules are normal ESM and do not use string evaluation.

## Modules and large projects

Each file produces one `ModuleIR` with its source ID, optional primary initializer, imports, exports, metadata, ordered setup IDs and passages. `StoryIR.modules` preserves source order and `getPassages(story)` derives a route list. The data loader checks all declared import slots before any initializer executes. Supply them under `StoryOptions.imports[moduleId][localName]`. The JS host owns dependency resolution.

A multi-passage source file has one generated ESM scope. Its first YAML block declares static imports, named exports, metadata, and an ordered setup plan. A headerless `primary` region initializes module lexical bindings once per ESM instance; generated live cells connect selected bindings to named ESM exports. The default export is the file's keyed `PassageSet`. Application code composes sets with `definePassages`; no first-passage fallback or display-name route alias exists.

## Authored callables and lexical environments

Value, view, and effect callables share one phase-typed IR. A call records its callee as a lexical binding, an expression value, or an inline declaration; the runtime rejects phase mismatches instead of relying on separate action/view lookup tables. Every declaration states whether it captures its lexical environment or reconstructs from story state.

Lexical environments are parent-linked records. Declarations materialize in source order, calls allocate child environments for parameters and locals, and closures retain only the outward chain that they captured. Environments never retain child call frames. Unmounting a Fragment clears its local, region, prop, and cleanup stores, so unreachable closure graphs remain collectable by the JavaScript runtime.

Inkdown actions and views use lexical capture. Normal Sugarcast widgets publish captured views into the transient Story registry; `local` widgets remain lexical. Karlowe assigns lexical macros to temporaries. Persistent assignments store a passage ID, a declaration ID and JSON copies of referenced lexical inputs. Invocation resolves the declaration against the installed work and reads world variables from current state. The registry and closure environments are never serialized. Value callables execute in a read-only story-state phase; they may update invocation-local temporaries but cannot consume effect-time randomness.

Generated modules preserve authored Fragment IDs. Because application code explicitly combines story modules, those IDs are project-global at the composition boundary and `Story` rejects collisions instead of silently namespacing or overwriting them. Applications that rename IDs or require long-term save compatibility should own a route/state migration policy.

CLI project compilation requires globally unique passage IDs. Individual ESM modules may each compile the same authored ID, but an application cannot register both Fragments in one `Story` without choosing explicit distinct IDs; Vite does not invent a namespace for them. Compiler callers that intentionally need private module scopes can request a namespace directly when generating a module.

## Effects, transactions, and rendering

The kernel uses a synchronous candidate for each operation. It detaches JSON state, journals mounted execution cells, settles entry effects and redirects, validates the result and publishes the world, position, view and active inputs together. A failed attempt keeps committed instances and tokens alive. Cleanup, traces, subscribers and external work run after publication. See [Lifecycle](LIFECYCLE.md) for ordering and storage ownership.

`render` and value calls read the world. Entry and dispatched actions can write during the operation. A new game initializes the world before repeatable setup installs bindings. Setup is read-only with respect to the world. History policy chooses whether a successful decision, action or resume captures a checkpoint. References keep a separate reading trail.

Evaluation time is local. Inkdown defaults to reactive output. `@materialized` captures values on first reach and `@reactive` explicitly requests a repeatable projection. An `@effect` records its own execution without changing the whole passage. Branches controlling one-shot writes retain the reached path. Karlowe and Sugarcast default to materialized source order. Bound controls observe the current value. The interpreter reads the IR policy independently of dialect.

Version 0.1 recomputes the current semantic view after a transaction. Stable include and loop keys preserve Fragment and DOM identity, but this is not a fine-grained signal graph and does not promise O(changed nodes) work.

Snapshot mode can render and navigate but rejects action buttons and mutable regions. Live mode enables those capabilities. They use one runtime, not separate interpreters.

## Planning reading units

The shared syntax layer emits unresolved navigation intents, explicit reading suspensions and joins. The runtime compiles a per-passage plan from the immutable source IR and resolved options. This allows one imported module to serve multiple Story instances. The planner resolves the effective intent for grouping and puts candidate suspensions before the next unit's effects. The interpreter checks these boundaries on the actual execution path. Empty branches consume no click. A grouped decision stops at the end of the available choices.

Structural paths, explicit anchors and loop keys identify continuation slots across remounts. Shared settings and per-frame execution layouts exclude display projection. The application supplies the [work ID and save version](WORK_IDENTITY.md). Required suspensions always wait for their matching API. Only the outermost render projects the reached view, so pauses inside included fragments can hide earlier content. Cumulative rendering strips internal markers while preserving paragraphs.

See [Reading and navigation](READING.md) for behavior settings and examples.

## Region ownership

```js
const handle = ctx.region('notes');
handle.set(v.p('replacement'));
handle.append(v.p('more'));
handle.clear();
handle.reset();
```

A region belongs to the Fragment instance that declared it. Handles expire on unmount. Host overrides through `ctx.region` or `story.region` are transient and accept only `ViewInput`. A presentation update replaces the projected content without evaluating the story or moving its frontier. Authored `region-change` instructions store an ordered sequence of template addresses in the reading position. Rebuilding binds these addresses to live content and interaction handlers. Removing the host override exposes the authored result.

Karlowe named hooks lower to these regions. `replace`, `append`, and `prepend` accept only a semantic `?hook` reference. `?sidebar` lowers to a host portal operation, so the application chooses where a sidebar exists and how it is rendered. Missing host operations fail explicitly rather than acquiring browser globals in the core. A portal host may return a cleanup function; the owning Fragment invokes it on dispose.

## Renderer and application boundary

```ts
interface Renderer<Host, Handle> {
  mount(host: Host, view: View[]): Handle;
  update(handle: Handle, view: View[]): void;
  dispose(handle: Handle): void;
}
```

The repository implements a DOM backend plus deterministic XML and plain-text conformance projections. `DOMRenderer` supports typed extension renderers with explicit mount/update/dispose ownership. `XMLRenderer` emits canonical structure and stable callback handles without a host DOM. `mountStory` is a minimal optional bridge: it subscribes one Story to one host and installs no styles, globals, router, or document-level listeners.

`@gneh/conformance` is the end-to-end language boundary. Its Markdown specifications compile complete Inkdown, Karlowe, or Sugarcast documents, execute an explicit sequence of activation, navigation, undo, and redo operations, assert observable Story state, route, and registrations when requested, and compare exact XML or text projections. Package-local suites retain lower-level parser, IR, compiler, and runtime ownership tests.

Navigation chrome, history controls, persistence and layout belong to the editable initializer template. The host composes flow, navigation and history options and can opt into `bindBrowserHistory`. Moving that code out of a runtime package makes the customization boundary honest and lets React, Vue or an existing application use `Story` directly. Extensions and imported JavaScript are trusted host code.

[DOM behavior and host integration](DOM_BEHAVIORS.md) gives concrete patterns for root-scoped event delegation, browser capabilities, post-render behavior, portals, and lifecycle-aware custom widgets.

## Vite coexistence boundary

Registered native story extensions are unambiguous and compile when explicitly imported. GNEH claims only `.inkdown`, `.karlowe`, and `.sugarcast` for their registered frontends; `.md`, `.twee`, `.tw`, and the former `.sugar` alias remain outside the plugin. Asset queries including `?raw` and `?url` remain Vite-owned. The plugin does not inject global CSS, mount an application, scan source directories, aggregate story files behind a virtual alias, or force full-page reloads. Application entry code explicitly imports and composes every story module and any project-scoped JavaScript or JSON. See [decision 0001](decisions/0001-explicit-story-imports.md).

## Import and inspection boundaries

Twine HTML extraction belongs to `@gneh/cli`: it reads only `tw-storydata` and `tw-passagedata`, preserves raw attribute/source representations, and never executes the published page. It uses parse5's HTML tree and source locations instead of a second, partial HTML grammar. Keeping this parser internal to the only runtime consumer prevents `@gneh/source`, compiler, and browser installations from acquiring an HTML-parser dependency. The CLI workflow adds filesystem policy, dialect selection and a compatibility report. Import diagnostics describe the portable gneh profile; they do not claim Harlowe or SugarCube runtime equivalence.

Commander owns CLI tokenization, required arguments, option choices, help, and error reporting. Commands receive typed option objects and do not reinterpret raw argv or retain aliases for removed interfaces.

Inspection exposes three versioned boundaries—container records, frontend-lowered syntax, and resolved Story IR. It deliberately excludes dialect-private token streams so tooling does not become coupled to the implementation inherited from an upstream parser.

## Interpreter and generated-code agreement

Portable expressions are evaluated from their ESTree by pure-expr in both source/IR and generated-ESM workflows. Tests compare state, visible text, choices, and navigation rather than treating the existence of an ESM file as proof of semantic equivalence.

Structural traversal and actions still reuse runtime IR machinery. Generated ESM maps the initializer and passage records to their source lines. Exact expression diagnostics use IR spans.
