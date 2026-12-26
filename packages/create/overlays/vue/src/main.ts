import { createApp } from 'vue';
import App from './App.vue';
import passages from './story/main.inkdown';
import { bindBrowserHistory } from '@gneh/renderer-dom';
import { storyFlow } from '@gneh/runtime';
import { createStory } from './story';
import './style.css';

const story = createStory(passages, { ...storyFlow, entry: 'Start', state: { visits: 0 } }).start();
const unbind = bindBrowserHistory(story);
const application = createApp(App, { story });
application.mount('#app');

if (import.meta.hot)
  import.meta.hot.dispose(() => {
    application.unmount();
    unbind();
    story.dispose();
  });
