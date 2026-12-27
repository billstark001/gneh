# Limitations and security boundaries

gneh 0.1 is a working reference implementation, not an audited game engine or an arbitrary-code sandbox.

## Implemented scope

| Area | Current scope |
| --- | --- |
| Authoring | Three portable profiles over shared container and document tools; not full Harlowe or SugarCube |
| Metadata | JSON plus a JSON-compatible YAML subset; not YAML 1.2 |
| JavaScript | The restricted ESTree subset parsed and evaluated by pure-expr; ordinary JavaScript only in trusted ESM |
| Generated code | ESM embeds Story IR plus declarations and maps; the shared runtime evaluates its ESTree expressions |
| Reactivity | Transaction-level full-view recomputation with keyed identities; not fine-grained signals |
| Types | Handwritten `Fragment<P>` props, typed state and explicit view locals; authored route props and external module bindings remain conservative |
| LSP | Protocol diagnostics, completion, hover, definitions, references, and conservative rename; no editor extension |
| Presentation | DOM rendering, configurable vanilla starter, and framework-native starters |
| Visual novel | Text beats, dialogue, and choices; no asset timeline, audio, skip, or read-history engine |
| Hot reload | Normal Vite module propagation; the starter does not preserve Story state across module replacement |
| Migration | Supported-profile rewrite plus diagnostics; not a universal legacy importer |
| Distribution | ESM, Vite applications, source/IR vendor APIs, and standalone domain CLI; no Twine story-format adapter |

## Trusted and untrusted code

Portable expressions do not use `eval` or `new Function`. They use pure-expr's parser/evaluator and access-policy APIs, deep read-only render state, finite Story execution budgets, and post-transaction JSON validation. gneh is not a hostile-code sandbox: source, imported bindings, and extensions are application-owned, and permissive call access is deliberate.

Structural parsers, nested lists, runtime IR traversal, and portable JSON validation also enforce nesting budgets. Excessively nested Karlowe input fails with a typed CST diagnostic, while Sugarcast's inspection CST preserves the over-deep remainder as lossless text and reports a diagnostic. Lists, StoryNode evaluation, metadata, and story state deeper than 128 containers are rejected before the JavaScript call stack can overflow. These limits are resource boundaries, not additional language features.

Imported `.mjs`, module helpers, and renderer extensions are normal trusted host JavaScript. Passing them to the runtime does not sandbox them. Their purity and host permissions remain the application's responsibility.

Interpolation emits scalar text and never reparses a returned string as HTML or markup. The DOM renderer does not use `innerHTML` and filters URL schemes. This is defense in depth, not an independent security audit. Host isolation and resource limits are still required for hostile files, remote plugins, or very large input.

## Saves and versioning

A save contains the ABI, optional work ID, save version, execution key, route, props, JSON state, PRNG state, continuations, browsing positions and bounded history. Karlowe macro slots contain a portable declaration reference and JSON captures. The referenced passage and declaration must exist in the installed work. Authored region edits, materialized values, JSON slots and crossed suspensions are saved. Recomputed arguments, DOM handles, host region overrides and executable closures remain transient. Reconstruction skips completed effects and waits before newly reached entry effects. Loading rebuilds registrations by running the ordered setup plan against read-only state. World initialization runs only on start and reset. See [Reading and navigation](READING.md).

Loading checks whether the current position can be reconstructed. Reusing a structural address for a different instruction can silently change the meaning of saved data. The application owns schema and route changes through [optional version upgrades](WORK_IDENTITY.md). Register required dynamic destinations before visiting them. A native JS implementation or import change may require a new save version even when the IR layout is unchanged.

## Toolchain and test claims

The workspace declares pnpm 12, TypeScript 7, Oxlint, Oxfmt, and Vite 8. The language service separately uses a TypeScript 6 compiler API alias. `pnpm check` runs lint, format verification, a clean build, and Node tests.

The browser suite serves generated Vite applications to a real Chromium process through `puppeteer-core`. It checks starter behavior and coexistence with an unrelated frontend root; it is not a compatibility matrix for every framework.

Compatibility audits parse passages from real compiled Twine HTML. Their acceptance ratio measures the documented portable profile only. A customized story with private widgets can be a useful stress sample without defining SugarCube compatibility.

## Explicit rejection is part of the contract

Unknown, well-formed macros must become explicit `invoke` IR rather than silently becoming prose; compilation then requires a declared runtime-extension ID. Malformed syntax still produces diagnostics. Karlowe accepts portable value/view `(macro:)` definitions, semantic named hooks, and a documented presentation changer set, but not DOM/text selectors, `enchant`, `click` matching, timers, or arbitrary Harlowe macro protocols. Sugarcast accepts declarative source widgets by lowering them to portable callables, but excludes `Macro.add`, scripts and Wikifier/DOM integration. Trusted build configuration can register additional IR lowerings, but cannot silently expand the portable runtime boundary. Both compatibility dialects use explicit source-position effects rather than guessed hoisting. They share IR with Inkdown but do not accept Inkdown syntax.
