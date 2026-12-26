# gneh story

```sh
npm install
npm run dev
```

Story sources live in `src/story/`. The example uses `~>` to pause before the bell, `~+` to keep adjacent blocks together, `[[? …]]` to browse the keeper’s notes and `[[! …]]` to make a decision. Use **Back** to return from a reference. **Undo** restores the previous story checkpoint.

Edit the options passed to the story in the app entry point. Each group can come from a different preset.

```ts
import { storyFlow, visualNovel, wiki } from '@gneh/runtime';

const options = {
  entry: 'Start',
  state: { visits: 0 },
  flow: { ...visualNovel.flow, projection: 'revealed' },
  navigation: wiki.navigation,
  history: storyFlow.history,
};
```

The vanilla starter also exposes the groups in a form. **Apply and restart** starts a new story. Each combination has its own local save slot. A reference changes the URL and preserves the execution position. Keep `bindBrowserHistory(story)` if you want browser Back and Forward to follow these references.

Edit the app’s components and `src/style.css` to change its layout. Use `npm run build` for a production build and `npm run preview` to inspect it.
