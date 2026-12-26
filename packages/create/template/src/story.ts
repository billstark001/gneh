import { Story, type PassageSet, type StoryOptions, type Transaction } from '@gneh/runtime';

function browserHost(operation: string, args: readonly unknown[], story: Story, tx?: Transaction): unknown {
  const slot = String(args[0] ?? 'default');
  switch (operation) {
    case 'prompt':
      return window.prompt(String(args[0] ?? ''), String(args[1] ?? '')) ?? String(args[1] ?? '');
    case 'open-external':
      return window.open(String(args[0] ?? ''), '_blank', 'noopener,noreferrer');
    case 'restart':
      window.location.reload();
      return;
    case 'save': {
      if (!tx) throw new Error('Save requires an entry effect or action.');
      const snapshot = story.save();
      tx.afterCommit(() => localStorage.setItem(`gneh:slot:${slot}`, snapshot));
      return null;
    }
    case 'load': {
      const saved = localStorage.getItem(`gneh:slot:${slot}`);
      if (saved) story.load(saved);
      return Boolean(saved);
    }
    case 'saved-games':
      return Object.keys(localStorage)
        .filter((key) => key.startsWith('gneh:slot:'))
        .map((key) => key.slice('gneh:slot:'.length));
    case 'undo':
      return story.undo();
    default:
      throw new Error(`Host operation is unavailable: ${operation}`);
  }
}

export function createStory(passages: PassageSet, options: StoryOptions): Story {
  return new Story(passages, { ...options, host: options.host ?? browserHost });
}
