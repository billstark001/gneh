import fs from 'node:fs/promises';
import type { Plugin } from 'vite';
import { assertValid, generateModule, parseSource, type DialectFrontend } from '@gneh/compiler';

export interface GnehViteOptions {
  /** Every authoring dialect is explicit, including Inkdown. */
  dialects: readonly DialectFrontend[];
  live?: boolean;
  runtimeExtensionIds?: readonly string[];
}

const viteAssetQueries = ['raw', 'url', 'worker', 'sharedworker', 'inline'];

function storyRequest(id: string, extensions: ReadonlyMap<string, DialectFrontend>) {
  const query = id.indexOf('?');
  if (query >= 0) {
    const params = new URLSearchParams(id.slice(query + 1));
    if (viteAssetQueries.some((key) => params.has(key))) return;
  }
  const file = query < 0 ? id : id.slice(0, query);
  const lower = file.toLowerCase();
  for (const [extension, frontend] of extensions)
    if (lower.endsWith('.' + extension)) return { file, dialect: frontend.dialect };
}

/** Transform only story modules imported explicitly by application code. */
export function gneh(options: GnehViteOptions): Plugin {
  if (!options?.dialects?.length) throw new Error('gneh requires at least one explicitly registered dialect.');
  const dialectNames = new Set<string>();
  const extensions = new Map<string, DialectFrontend>();
  for (const frontend of options.dialects) {
    if (dialectNames.has(frontend.dialect))
      throw new Error(`gneh dialect ${JSON.stringify(frontend.dialect)} is registered more than once.`);
    dialectNames.add(frontend.dialect);
    if (!Array.isArray(frontend.extensions) || !frontend.extensions.length)
      throw new Error(`gneh dialect ${JSON.stringify(frontend.dialect)} must own at least one native extension.`);
    for (const value of frontend.extensions) {
      const extension = value.toLowerCase().replace(/^\./, '');
      if (!extension) throw new Error(`gneh dialect ${JSON.stringify(frontend.dialect)} has an empty extension.`);
      if (extensions.has(extension))
        throw new Error(`gneh extension ${JSON.stringify(extension)} has multiple owners.`);
      extensions.set(extension, frontend);
    }
  }
  return {
    name: 'gneh',
    enforce: 'pre',
    async load(id) {
      const request = storyRequest(id, extensions);
      if (request) return await fs.readFile(request.file, 'utf8');
    },
    async transform(code, id) {
      const request = storyRequest(id, extensions);
      if (!request) return;
      const { file, dialect } = request;
      const parsed = parseSource(code, file, dialect, { dialects: options.dialects });
      assertValid(parsed);
      const { primary, passages } = parsed.module;
      const all = primary ? [primary, ...passages] : passages;
      const unresolved = all
        .flatMap((passage) => passage.capabilities)
        .find(
          (capability) =>
            capability.startsWith('runtime-extension:') &&
            !(options.runtimeExtensionIds ?? []).includes(capability.slice('runtime-extension:'.length)),
        );
      if (unresolved) this.error(`Undeclared ${unresolved}. Add its ID to gneh({ runtimeExtensionIds: [...] }).`);
      if (options.live === false) {
        const live = all.find((passage) => passage.capabilities.includes('live'));
        if (live) this.error(`${live.id} requires a live context.`);
      }
      const output = generateModule(parsed.module, code);
      return { code: output.code, map: output.map as never };
    },
  };
}
