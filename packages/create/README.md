# @gneh/create

Create an editable Vite-based gneh project:

```sh
npm create @gneh@latest my-story
# or: pnpm dlx @gneh/create my-story
npm create @gneh@latest my-react-story -- --template react
npm create @gneh@latest my-preact-story -- --template preact
npm create @gneh@latest my-vue-story -- --template vue
```

The generated application owns its layout, controls and CSS. Vanilla, React, Preact, and Vue templates contain native lifecycle and component code; React and Preact are separate targets and the Preact project does not install or use `preact/compat`. Every template explicitly registers Inkdown and imports its story modules from application code.

The Vue template uses `vue-tsc` with TypeScript 6 for SFC type checking; the other templates use the TypeScript 7 CLI.

Every starter drives manual pauses with `story.advance()` and uses `bindBrowserHistory(story)` for references. Vanilla exposes reading, link and checkpoint settings separately. For example, `?flow=current&links=reference&undo=decision` combines the pacing of `visualNovel` with `wiki` links and decision-only undo. The framework starters spread `storyFlow` into their story options. Replace individual option groups in the app entry point to customize them.
