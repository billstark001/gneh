import { Story, type PassageSet, type StoryOptions, type Transaction } from '@gneh/runtime';
import { work } from './work';

export function storageKey(story: Story, name: string): string {
  if (!story.work) throw new Error('Persistent slots require a work ID.');
  return `gneh:${JSON.stringify(story.work.id)}:${name}`;
}

function browserHost(operation: string, args: readonly unknown[], story: Story, tx?: Transaction): unknown {
  const prefix = storageKey(story, 'slot:');
  const slot = prefix + String(args[0] ?? 'default');
  switch (operation) {
    case 'prompt':
      return window.prompt(String(args[0] ?? ''), String(args[1] ?? '')) ?? String(args[1] ?? '');
    case 'open-external':
      return window.open(String(args[0] ?? ''), '_blank', 'noopener,noreferrer');
    case 'restart':
      story.reset();
      return;
    case 'save': {
      if (!tx) throw new Error('Save requires an entry effect or action.');
      tx.afterCommit(() => localStorage.setItem(slot, story.save()));
      return null;
    }
    case 'load': {
      const saved = localStorage.getItem(slot);
      if (saved) story.load(saved);
      return Boolean(saved);
    }
    case 'saved-games':
      return Object.keys(localStorage)
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
    case 'undo':
      return story.undo();
    default:
      throw new Error(`Host operation is unavailable: ${operation}`);
  }
}

export function createStory(passages: PassageSet, options: StoryOptions): Story {
  const story = new Story(passages, { ...options, work: options.work ?? work, host: options.host ?? browserHost });
  const updateActivity = () => story.setActive(!document.hidden);
  updateActivity();
  document.addEventListener('visibilitychange', updateActivity);
  story.onDispose(() => document.removeEventListener('visibilitychange', updateActivity));
  return story;
}
