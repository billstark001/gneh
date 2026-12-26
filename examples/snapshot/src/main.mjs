import { bindBrowserHistory, mountStory, sectionDOM } from '@gneh/renderer-dom';
import { definePassages, visualNovel } from '@gneh/runtime';
import project from '../gneh.config.json';
import definitions from '../story/00-definitions.inkdown';
import arrival from '../story/01-arrival.inkdown';
import theCircle from '../story/02-the-circle.inkdown';
import sisterShift from '../story/03-sister-shift.inkdown';
import offer from '../story/04-the-offer.inkdown';
import theCall from '../story/05-the-call.inkdown';
import endings from '../story/06-endings.inkdown';
import caseNotes from '../story/07-case-notes.inkdown';
import './style.css';

const root = document.querySelector('#app');
const content = document.querySelector('#story');
const route = document.querySelector('#route');
const routeTitle = document.querySelector('#route-title');
const status = document.querySelector('#app-status');
const dialogue = document.querySelector('#dialogue-window');
const next = document.querySelector('#next');
const back = document.querySelector('#back');
const undo = document.querySelector('#undo');
const redo = document.querySelector('#redo');
const save = document.querySelector('#save');
const load = document.querySelector('#load');
const reset = document.querySelector('#reset');
const quickMenu = document.querySelector('#quick-menu');
const metrics = {
  trust: document.querySelector('#metric-trust'),
  heat: document.querySelector('#metric-heat'),
  debt: document.querySelector('#metric-debt'),
};
const work = { id: 'gneh.example.no-clean-getaway' };
const saveKey = `gneh:${work.id}:quick`;

document.title = project.title;
const passages = definePassages(definitions, arrival, theCircle, sisterShift, offer, theCall, endings, caseNotes);
const app = mountStory(content, passages, {
  ...visualNovel,
  flow: {
    ...visualNovel.flow,
    roles: { ...visualNovel.flow.roles, Chapter: 'prefix', Pulse: 'attached' },
  },
  work,
  entry: project.entry,
  state: structuredClone(project.state),
  renderer: {
    plugins: [sectionDOM('chapter', 'ending', 'discovery')],
    onError(error) {
      announce(error instanceof Error ? error.message : String(error), true);
    },
  },
});
const { story } = app;
const unbind = bindBrowserHistory(story);
const controls = new AbortController();
const { signal } = controls;

function announce(message, error = false) {
  status.textContent = message;
  status.toggleAttribute('data-error', error);
}

// Story owns the playback position and exposes only the current beat.
// Keep inline actions and decisions in their authored positions.
const unsubscribe = story.subscribe((view) => {
  const metadata = story.passages.get(story.current).metadata;
  root.dataset.scene = metadata.scene ?? 'kitchen';
  const speech = view.find((node) => node.kind === 'extension:dialogue');
  root.dataset.activeCharacter = String(speech?.attrs?.speaker ?? 'narrator').toLowerCase();
  route.textContent = story.current.replace(/([a-z])([A-Z])/g, '$1 $2');
  routeTitle.textContent = String(metadata.title ?? story.current).replace(/^.*?\s\/\s/, '');
  metrics.trust.textContent = String(story.state.trust);
  metrics.heat.textContent = String(story.state.heat);
  metrics.debt.textContent = `$${story.state.debt}`;
  next.disabled = story.suspension?.resume.type !== 'manual';
  next.hidden = next.disabled;
  back.hidden = !story.canBack;
  undo.disabled = !story.canUndo;
  redo.disabled = !story.canRedo;
  load.disabled = localStorage.getItem(saveKey) === null;
  content.scrollTop = 0;
  announce(next.disabled ? 'Choose your next move.' : 'Click the dialogue box or press Space to continue.');
});

function advance() {
  if (!next.disabled) story.advance();
}

next.addEventListener('click', advance, { signal });
dialogue.addEventListener(
  'click',
  (event) => {
    if (!event.target.closest('a, button')) advance();
  },
  { signal },
);

back.addEventListener('click', () => story.back(), { signal });
undo.addEventListener(
  'click',
  () => {
    if (story.undo()) announce('Rewound one decision.');
  },
  { signal },
);
redo.addEventListener(
  'click',
  () => {
    if (story.redo()) announce('Restored one decision.');
  },
  { signal },
);
save.addEventListener(
  'click',
  () => {
    localStorage.setItem(saveKey, story.save());
    load.disabled = false;
    announce('QUICK SAVE complete.');
  },
  { signal },
);
load.addEventListener(
  'click',
  () => {
    const snapshot = localStorage.getItem(saveKey);
    if (!snapshot) return;
    story.load(snapshot);
    announce('QUICK LOAD complete.');
  },
  { signal },
);
reset.addEventListener(
  'click',
  () => {
    story.reset();
    announce('Returned to 2:17 a.m.');
  },
  { signal },
);
quickMenu.addEventListener('click', () => root.toggleAttribute('data-menu-open'), { signal });

document.addEventListener(
  'keydown',
  (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === ' ' || event.key === 'Enter') {
      if (document.activeElement?.matches('button, a')) return;
      event.preventDefault();
      advance();
    } else if (event.key === 'ArrowLeft' && !undo.disabled) undo.click();
    else if (event.key === 'ArrowRight') advance();
    else if (event.key.toLowerCase() === 's') save.click();
    else if (event.key.toLowerCase() === 'l' && !load.disabled) load.click();
  },
  { signal },
);

window.gnehApp = {
  story,
  advance,
  dispose() {
    controls.abort();
    unsubscribe();
    unbind();
    app.dispose();
  },
};

if (import.meta.hot) import.meta.hot.dispose(() => window.gnehApp.dispose());
