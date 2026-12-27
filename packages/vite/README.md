# @gneh/vite

Vite transforms for explicitly imported narrative modules.

Import the named `gneh` plugin and register each authoring frontend in `vite.config.ts`.

```ts
import { defineConfig } from 'vite';
import { gneh } from '@gneh/vite';
import { inkdown } from '@gneh/inkdown';

export default defineConfig({ plugins: [gneh({ dialects: [inkdown()] })] });
```

Application code owns the project graph and imports every story module it ships:

```ts
import main from './story/main.inkdown';
import appendix from './story/appendix.inkdown';
import { definePassages } from '@gneh/runtime';

const passages = definePassages(main, appendix);
```

Each transformed module invokes `instantiateModule` from `@gneh/runtime/compiler`. Its default export is a `PassageSet`. A primary-only source still executes once and can expose named live exports. The plugin emits native ESM imports and preserves lazy reads across module cycles. File-local setup entries run in declaration order within each set, and `definePassages` composes these plans in argument order.

Native extensions are claimed only for registered dialects: `.inkdown`, `.karlowe`, and `.sugarcast`. `.md`, `.twee`, `.tw`, and the removed `.sugar` alias are not claimed. Vite asset queries such as `?raw` and `?url` remain Vite-owned.

The plugin does not scan story directories, expose a virtual project alias, mount UI, inject CSS, import project helpers, or write generated files beside sources. Each frontend owns its conservative module declaration, such as `@gneh/inkdown/client`; the gneh language server supplies authoring diagnostics and projections.

See [the explicit-import decision](../../docs/decisions/0001-explicit-story-imports.md).
