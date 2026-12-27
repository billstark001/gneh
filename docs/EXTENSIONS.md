# Syntax lowerings and runtime extensions

gneh deliberately separates two extension boundaries:

```text
dialect CST -- trusted lowering --> semantic IR -- RuntimeExtension --> View[] / effect
```

A `MacroLoweringRegistry` is build-time configuration. It maps a dialect CST node to renderer-neutral IR and never participates in story execution. A `RuntimeExtension` is application-owned runtime behavior invoked by an explicit `invoke` IR node. Neither API is a runtime SugarCube macro engine or a Harlowe custom-macro runtime.

## CST-to-IR lowerings

Every frontend owns its concrete syntax and built-in lowerings. Registries are caller-owned, have no process-global state, and are captured by the explicit frontend registration passed to the compiler, vendor helpers, or Vite plugin.

```ts
import { createInkdownLowerings, inkdown } from '@gneh/inkdown';
import { gneh } from '@gneh/vite';

const lowerings = createInkdownLowerings();

lowerings.register('build-name', ({ node, parser, base }) => ({
  nodes: [
    {
      type: 'text',
      value: 'nightly',
      span: parser.span(base + node.start, base + node.headEnd),
    },
  ],
  end: node.headEnd,
}));

export default {
  plugins: [gneh({ dialects: [inkdown(lowerings)] })],
};
```

`createKarloweLowerings()` and `createSugarcastLowerings()` expose the same trusted lowering boundary. `register()` rejects accidental canonical-name collisions; `clone()` creates an independently mutable registry. Inkdown names are exact, Karlowe names follow Harlowe's ASCII-case-insensitive/internal-hyphen-optional rule, and Sugarcast names are ASCII-case-insensitive.

Karlowe and Sugarcast first preserve unknown macro syntax in dialect-owned CST. Known names are lowered by their built-in registry. Unknown names lower to a generic `invoke` node such as `karlowe/badge` or `sugarcast/badge`; they do not make parsing fail and they never execute source text.

## Runtime extensions

An application must declare every generic invocation to the compiler and install an implementation in the runtime:

```ts
const result = compileProject(sources, {
  dialects: [sugarcast()],
  runtimeExtensionIds: ['sugarcast/badge'],
});

const story = new Story(result.story, {
  runtimeExtensions: {
    'sugarcast/badge': {
      phases: ['view'],
      invoke({ args, children }) {
        return {
          kind: 'extension:badge',
          attrs: { tone: args[0] },
          children: children(),
        };
      },
    },
  },
});
```

The compiler emits `RUNTIME_EXTENSION_UNDECLARED` when an invocation has no declared ID. The runtime separately rejects missing implementations and phase mismatches. This makes builds auditable without coupling the parser or core IR to DOM behavior.

## Calling JavaScript from a story

Use a plain synchronous JavaScript function for pure computation. The callable helpers in `@gneh/runtime` supply a phase-specific first argument when the function also needs Story facilities. Import these names from a source module or supply them through `StoryOptions.bindings`.

```ts
import { v } from '@gneh/core';
import { defineAction, defineValue, defineView } from '@gneh/runtime';

export const price = defineValue((ctx, count: number) => Number(ctx.state.rate) * count);
export const Card = defineView((ctx, title: string) => v.group(v.p(title), ...ctx.children()));
export const buy = defineAction((ctx, count: number) => {
  ctx.state.stock = Number(ctx.state.stock) - count;
});
```

```inkdown
@Card("Order") {
  Cost {{ price(2) }}
  [[Buy => buy(2)]]
}
```

| Declaration | Context | Contract |
| --- | --- | --- |
| `defineValue` | `ValueContext` | Read-only state and arguments, including inside assignments and materialized output. Returns a synchronous value. |
| `defineView` | `ViewContext` | Read-only state and arguments, `slot`, `link`, `include`, `children` and `dispatch`. Returns a View, scalar, View array or declarative Flow. |
| `defineAction` | `ActionContext` | Changes the current transaction's state and slots, with `random`, `navigate`, `host` and `afterCommit`. |

`ctx.children()` inserts the body lazily in the caller's lexical scope, just like Inkdown `@children`. Skipping the call skips the body. For multiple insertions, give each one a stable key such as `ctx.children('left')` and `ctx.children('right')`. A duplicate key fails with `DUPLICATE_KEY`. Invoke it during rendering. For a later button handler use `ctx.dispatch(action => { ... })`, which receives an `ActionContext` for that action.

If displaying a JS view can run a one-shot effect, declare it with `defineView(ctx => ctx.include(Prize), { entryEffects: true })`. For example, `Prize.enter` might award coins. The containing story condition or loop keeps its initial decision so a repaint cannot grant another reward. This flag only affects planning. It grants no write access to the view. Leave it off for a button whose action runs on click.

The runtime rejects calls in the wrong phase and reports `ASYNC_RESULT` for thenable results. Use a task suspension to await a host result. These boundaries control which Story capabilities a callable receives. JavaScript modules remain trusted application code.

## Source-defined callables and host extensions

A callable reads slots on the containing Fragment. Two actions and a view in the same mount can share a slot by name. For independent state in repeated components, include a keyed Fragment. A JS view's include keys are local to that call site. Keep names stable when the order of repeated items changes.

Inkdown `@action` and `@view`, Sugarcast `<<widget>>`, and portable Karlowe `(macro:)` values lower to the shared `CallableIR` union. Its `phase` selects an effect list, a story node list, or a value body containing local effects and a result expression. Each declaration identifies its capture policy. Lexical callables keep the defining environment for the lifetime of the instance. A story reference stores the passage ID, declaration ID and explicit JSON captures. Installed code supplies the body after load.

Unknown dialect macros require explicit `invoke` IR and a matching `RuntimeExtension`. Scripts, DOM queries, runtime code injection, and SugarCube's `MacroContext` remain outside the portable profiles.

For DOM-specific results, keep the runtime extension renderer-neutral and return an `extension:<name>` View, then install the matching application-owned extension renderer. The complete story-to-DOM bridge is shown in [DOM behavior and host integration](DOM_BEHAVIORS.md).
