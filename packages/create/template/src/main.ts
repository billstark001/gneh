import { storyFlow, visualNovel, wiki } from '@gneh/runtime';
import passages from './story/main.inkdown';
import { createApp } from './ui';
import './style.css';

const host = document.querySelector<HTMLElement>('#app');
if (!host) throw new Error('Missing #app host');

// Each group can come from a different preset. Applying a new combination
// starts a fresh Story so pending effects never move across reading boundaries.
const query = new URLSearchParams(location.search);
const flow =
  query.get('flow') === 'current' ? visualNovel.flow : query.get('flow') === 'continuous' ? wiki.flow : storyFlow.flow;
const navigation = query.get('links') === 'reference' ? wiki.navigation : storyFlow.navigation;
const history =
  query.get('undo') === 'decision'
    ? visualNovel.history
    : query.get('undo') === 'none'
      ? wiki.history
      : storyFlow.history;
const app = createApp(host, passages, {
  entry: 'Start',
  state: { visits: 0 },
  flow,
  navigation,
  history,
});

(window as Window & { gnehApp?: typeof app }).gnehApp = app;
if (import.meta.hot) import.meta.hot.dispose(() => app.dispose());
