import { bindBrowserHistory, mountStory, sectionDOM } from '@gneh/renderer-dom';
import { definePassages, wiki } from '@gneh/runtime';
import 'katex/dist/katex.min.css';
import ModelLab from './ModelLab.mjs';
import { latexDOM } from './latex-plugin.mjs';
import notes from './notes.md?raw';
import wikiPassages from './story.inkdown';
import './style.css';

const host = document.querySelector('#story');
const navigation = document.querySelector('#wiki-navigation');
const search = document.querySelector('#wiki-search');
const context = document.querySelector('#app-context');
const route = document.querySelector('#current-route');
const completed = document.querySelector('#completed-count');
const progress = document.querySelector('#reading-progress');
const status = document.querySelector('#app-status');

if (!host || !navigation || !search || !context || !route || !completed || !progress || !status) {
  throw new Error('The opinion Wiki application shell is incomplete.');
}

context.textContent = notes;

const passages = definePassages(wikiPassages, ModelLab);
const app = mountStory(host, passages, {
  ...wiki,
  navigation: { ...wiki.navigation, referenceProps: { ModelLab: ['label'] } },
  work: { id: 'gneh.example.opinion-wiki' },
  entry: 'Primer',
  state: { completed: [], confidence: 0.25 },
  renderer: { plugins: [sectionDOM('topic-header', 'key-idea', 'callout', 'flow'), latexDOM()] },
});

const unbind = bindBrowserHistory(app.story);
const entries = Object.values(passages)
  .filter((passage) => passage.metadata.nav !== false)
  .sort((left, right) => Number(left.metadata.order ?? 0) - Number(right.metadata.order ?? 0));
const navLinks = new Map();

for (const passage of entries) {
  const group = String(passage.metadata.group ?? 'Explore');
  let section = [...navigation.querySelectorAll('section')].find((item) => item.dataset.group === group);
  if (!section) {
    section = document.createElement('section');
    section.dataset.group = group;
    const heading = document.createElement('h2');
    heading.textContent = group;
    const list = document.createElement('div');
    list.className = 'nav-list';
    section.append(heading, list);
    navigation.append(section);
  }

  const link = document.createElement('a');
  link.href = app.story.href(passage.id);
  link.textContent = String(passage.metadata.title ?? passage.id);
  link.dataset.passage = passage.id;
  section.querySelector('.nav-list').append(link);
  navLinks.set(passage.id, link);
}

search.addEventListener('input', () => {
  const query = search.value.trim().toLocaleLowerCase();
  for (const [id, link] of navLinks) {
    const passage = passages[id];
    const haystack = [id, passage.metadata.title, passage.metadata.group, ...(passage.metadata.tags ?? [])]
      .join(' ')
      .toLocaleLowerCase();
    link.hidden = Boolean(query) && !haystack.includes(query);
  }
  for (const section of navigation.querySelectorAll('section')) {
    section.hidden = ![...section.querySelectorAll('a')].some((link) => !link.hidden);
  }
});

const next = document.querySelector('[data-command="next"]');
next.addEventListener('click', () => app.story.advance());
const back = document.querySelector('[data-command="back"]');
const forward = document.querySelector('[data-command="forward"]');
back.addEventListener('click', () => app.story.back());
forward.addEventListener('click', () => app.story.forward());
document.querySelector('[data-command="save"]').addEventListener('click', () => {
  localStorage.setItem('gneh:opinion-wiki:v2', app.story.save());
  status.textContent = 'Reading state saved locally.';
});
document.querySelector('[data-command="load"]').addEventListener('click', () => {
  const saved = localStorage.getItem('gneh:opinion-wiki:v2');
  if (!saved) {
    status.textContent = 'No local reading state found.';
    return;
  }
  app.story.load(saved);
  status.textContent = 'Reading state restored.';
});

let previousPassage = app.story.current;
const unsubscribe = app.story.subscribe(() => {
  const current = passages[app.story.current];
  const count = Array.isArray(app.story.state.completed) ? app.story.state.completed.length : 0;
  route.textContent = `Primer / ${String(current?.metadata.title ?? app.story.current)}`;
  completed.textContent = `${count} / 5 topics`;
  progress.value = count;
  next.hidden = app.story.suspension?.resume.type !== 'manual';
  back.disabled = !app.story.canBack;
  forward.disabled = !app.story.canForward;
  for (const [id, link] of navLinks) {
    link.setAttribute('aria-current', id === app.story.current ? 'page' : 'false');
  }
  if (previousPassage !== app.story.current) {
    previousPassage = app.story.current;
    window.scrollTo({ top: 0 });
  }
});

window.gnehApp = app;
window.gnehTest = { passages };

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    unsubscribe();
    unbind();
    navigation.replaceChildren();
    app.dispose();
  });
}
