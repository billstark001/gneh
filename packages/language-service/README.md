# @gneh/language-service

TypeScript-backed virtual narrative language service.

Each source module projects to a TypeScript document. Its primary declarations provide the outer scope for passage expressions. The service derives route completions from the compiled module table. External imports are typed as `any` in the projection and checked by the application’s TypeScript build.

Part of gneh 0.1.0. See the workspace README and docs for the supported language profile and verification limitations.

This is a source-workspace package; build with `pnpm build` at the workspace root. Its public entry exports ESM plus TypeScript declarations.

New gneh code is MIT licensed.
