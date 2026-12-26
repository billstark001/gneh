import type { PassageSet, StoryOptions } from '@gneh/runtime';
import { bindBrowserHistory, mountStory } from '@gneh/renderer-dom';
import { createStory, storageKey } from './story';

/** Application code, intentionally kept in the generated project for editing or replacement. */
export function createApp(host: HTMLElement, passages: PassageSet, options: StoryOptions) {
  const story = createStory(passages, options);
  const root = document.createElement('div');
  root.className = 'gneh-app';
  root.dataset.projection = options.flow?.projection ?? 'revealed';
  root.dataset.links = options.navigation?.defaultIntent ?? 'decision';
  root.innerHTML = `<header class="toolbar">
    <strong>GNĒH <small>editable starter</small></strong>
    <button data-command="back">Back</button><button data-command="forward">Forward</button>
    <button data-command="undo">Undo</button><button data-command="redo">Redo</button>
    <button data-command="save">Save</button><button data-command="load">Load</button>
  </header>
  <form class="settings" method="get" aria-label="Reading settings">
    <label>Reading <select name="flow">
      <option value="steps">Reveal steps</option>
      <option value="current">One beat at a time</option>
      <option value="continuous">Show full text</option>
    </select></label>
    <label>Links <select name="links">
      <option value="decision">Make decisions</option>
      <option value="reference">Browse pages</option>
    </select></label>
    <label>Undo <select name="undo">
      <option value="all">All changes</option>
      <option value="decision">Decisions only</option>
      <option value="none">Off</option>
    </select></label>
    <button type="submit">Apply and restart</button>
  </form>
  <div class="layout"><aside><p>PASSAGES</p><nav></nav></aside>
    <main><div class="route"></div><article></article>
      <footer><button data-command="next">Continue reading</button></footer>
      <output class="status" aria-live="polite"></output>
    </main></div>`;
  host.replaceChildren(root);

  const flow = root.querySelector<HTMLSelectElement>('select[name="flow"]')!;
  const links = root.querySelector<HTMLSelectElement>('select[name="links"]')!;
  const undoMode = root.querySelector<HTMLSelectElement>('select[name="undo"]')!;
  flow.value =
    options.flow?.reading === 'continuous'
      ? 'continuous'
      : options.flow?.projection === 'current'
        ? 'current'
        : 'steps';
  links.value = root.dataset.links;
  const checkpoints = options.history?.checkpoints;
  undoMode.value =
    checkpoints?.length === 0
      ? 'none'
      : checkpoints?.length === 1 && checkpoints.includes('decision')
        ? 'decision'
        : 'all';
  const slot = storageKey(story, `starter:${flow.value}:${links.value}:${undoMode.value}`);

  const status = root.querySelector('output')!;
  const command = (name: string) => root.querySelector<HTMLButtonElement>(`[data-command="${name}"]`)!;
  const nav = root.querySelector('nav')!;
  const anchors = new Map<string, HTMLAnchorElement>();
  for (const fragment of story.passages.values()) {
    if (fragment.metadata.nav === false) continue;
    const link = document.createElement('a');
    link.textContent = String(fragment.metadata.title ?? fragment.id);
    link.href = story.href(fragment.id);
    nav.append(link);
    anchors.set(fragment.id, link);
  }

  const app = mountStory(root.querySelector('article')!, story, {
    renderer: {
      onError(error) {
        status.textContent = error instanceof Error ? error.message : String(error);
      },
    },
  });
  const unbind = bindBrowserHistory(story);
  const unsubscribe = story.subscribe(() => {
    root.querySelector('.route')!.textContent = story.current;
    command('next').hidden = story.suspension?.resume.type !== 'manual';
    command('back').disabled = !story.canBack;
    command('forward').disabled = !story.canForward;
    command('undo').disabled = !story.canUndo;
    command('redo').disabled = !story.canRedo;
    for (const [id, anchor] of anchors) anchor.setAttribute('aria-current', id === story.current ? 'page' : 'false');
  });
  command('next').onclick = () => story.advance();
  command('back').onclick = () => story.back();
  command('forward').onclick = () => story.forward();
  command('undo').onclick = () => story.undo();
  command('redo').onclick = () => story.redo();
  command('save').onclick = () => {
    localStorage.setItem(slot, story.save());
    status.textContent = 'Saved.';
  };
  command('load').onclick = () => {
    const saved = localStorage.getItem(slot);
    if (saved) story.load(saved);
    status.textContent = saved ? 'Loaded.' : 'No save for these settings.';
  };

  return {
    story,
    dispose() {
      unsubscribe();
      unbind();
      app.dispose();
      story.dispose();
      root.remove();
    },
  };
}
