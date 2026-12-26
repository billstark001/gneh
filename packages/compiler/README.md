# @gneh/compiler

Narrative project analysis, ESM generation and portable migration.

Every native passage header declares a route, including `:: StoryTitle` and `:: StoryData`. Set project metadata through file YAML `metadata` or the compiler's `metadata` option. Pass initial state explicitly through `compileProject(sources, { dialects, state })` or `new Story(input, { state })`. A `state` field in passage header JSON is metadata local to that passage.

Part of gneh 0.1.0. See the workspace README and docs for the supported language profile and verification limitations.

This is a source-workspace package; build with `pnpm build` at the workspace root. Its public entry exports ESM plus TypeScript declarations.

New gneh code is MIT licensed.
