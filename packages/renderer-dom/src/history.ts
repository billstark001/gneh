import type { ReferenceChange, Story } from '@gneh/runtime';

/** Opt-in hash routing for reading positions, independent of decision checkpoints. */
export function bindBrowserHistory(story: Story, browser: Window = window): () => void {
  const { history, location } = browser;
  const base = location.pathname + location.search;
  const binding = Math.random();
  let index = -1;
  let first = 0;
  let last = -1;
  let syncing = false;
  const pending: { change: ReferenceChange; hash: string }[] = [];
  let traversing: string | undefined;

  function record(visit: 'push' | 'replace' | 'native', hash = story.referenceHref ?? '') {
    if (visit !== 'replace' || index < 0) last = ++index;
    const state = { ...history.state, gnehEntry: { binding, index } };
    if (visit === 'push') history.pushState(state, '', base + hash);
    else history.replaceState(state, '', base + hash);
    // Browsers can evict old entries before the runtime drops its positions.
    first = Math.max(first, last - history.length + 1);
  }

  // Runtime changes are synchronous. Each history.go must land before another
  // traversal, push or replacement can act on the intended browser entry.
  function flush() {
    while (pending.length && traversing === undefined) {
      const { change, hash } = pending.shift()!;
      if (change === 'push' || change === 'replace') {
        record(change, hash);
        continue;
      }
      const delta = change === 'back' ? -1 : 1;
      if (index + delta < first || index + delta > last) {
        // A loaded save or a newly opened deep link can predate this tab.
        record(delta > 0 ? 'push' : 'replace', hash);
      } else {
        traversing = hash;
        index += delta;
        history.go(delta);
      }
    }
  }

  function openHash(hash: string) {
    const [raw, query] = hash.slice(1).split('?');
    const target = decodeURIComponent(raw);
    if (!story.passages.has(target)) return false;
    const props = Object.fromEntries([...new URLSearchParams(query)].map(([key, value]) => [key, JSON.parse(value)]));
    story.reference(target, props);
    return true;
  }

  function read(event?: Event) {
    if (syncing) return;
    const hash = location.hash;
    const entry = history.state?.gnehEntry;
    try {
      if (traversing !== undefined) {
        if (event?.type !== 'popstate') return;
        // A sidebar link can arrive before the pending traversal lands. Queue
        // its reference alongside any other synchronous runtime requests.
        if (!entry && hash && openHash(hash)) return;
        if (entry?.binding !== binding || entry.index !== index || hash !== traversing) record('replace', traversing);
        traversing = undefined;
        flush();
        return;
      }
      syncing = true;
      if (entry?.binding === binding) {
        // A restore can change the trail under these browser slots. Only move
        // through positions on the live trail, never replay a discarded visit.
        const offset = entry.index - index;
        index = entry.index;
        if (story.referenceHrefAt(offset) !== undefined) {
          for (let i = 0; i < Math.abs(offset); i++) {
            if (offset < 0) story.back();
            else story.forward();
          }
        }
        if (hash !== (story.referenceHref ?? '')) record('replace');
        return;
      }
      // Even a failed or unrelated native hash visit drops the forward branch.
      last = index;
      if (hash) {
        if (openHash(hash)) record('native');
      } else if (story.canBack) {
        story.back();
        record('replace');
      }
    } catch (error) {
      record('replace');
      browser.dispatchEvent(new CustomEvent('gneh:reference-error', { detail: error }));
    } finally {
      syncing = false;
    }
  }

  story.start();
  if (location.hash) read();
  else record('replace');
  const unsubscribe = story.subscribe((_, change) => {
    if (syncing || !change) return;
    pending.push({ change, hash: story.referenceHref ?? '' });
    flush();
  });
  browser.addEventListener('popstate', read);
  browser.addEventListener('hashchange', read);
  return () => {
    unsubscribe();
    browser.removeEventListener('popstate', read);
    browser.removeEventListener('hashchange', read);
  };
}
