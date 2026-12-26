import { render } from 'preact';
import { App } from './App';
import passages from './story/main.inkdown';
import { bindBrowserHistory } from '@gneh/renderer-dom';
import { storyFlow } from '@gneh/runtime';
import { createStory } from './story';
import './style.css';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('Missing #app host');
const story = createStory(passages, { ...storyFlow, entry: 'Start', state: { visits: 0 } }).start();
const unbind = bindBrowserHistory(story);
render(<App story={story} />, root);

if (import.meta.hot)
  import.meta.hot.dispose(() => {
    render(null, root);
    unbind();
    story.dispose();
  });
