import { disposeFrame, type Frame } from './frames.js';
import { ScopeJournal } from './execution.js';

/** Closures hold frame identities. Journal the cells they address, never recreate a committed mount on failure. */
export class FrameBatch {
  private readonly staged = new Set<Frame>();
  private readonly undo: (() => void)[] = [];
  private readonly journal = new ScopeJournal();

  constructor(original: Iterable<Frame>, published: Iterable<unknown>) {
    this.journal.capturePublished(published);
    for (const frame of original) {
      const { locals, declaredRegions, regions, props, cleanups, passed, pending } = frame;
      const restoreCells = frame.execution.stage(this.journal);
      frame.locals = new Map(locals);
      frame.declaredRegions = new Set(declaredRegions);
      frame.cleanups = new Set(cleanups);
      frame.passed = new Set(passed);
      frame.regions = new Map(
        [...regions].map(([key, r]) => [key, { replace: r.replace, before: r.before.slice(), after: r.after.slice() }]),
      );
      this.undo.push(() => {
        restoreCells();
        const added = [...frame.cleanups].filter((fn) => !cleanups.has(fn));
        Object.assign(frame, { locals, declaredRegions, regions, props, cleanups, passed, pending });
        for (const cleanup of added) release(cleanup);
      });
    }
  }

  created(frame: Frame): void {
    this.staged.add(frame);
  }
  abort(): void {
    this.journal.rollback();
    for (const restore of this.undo) restore();
    for (const frame of this.staged) disposeFrame(frame);
  }
  retired(old: Iterable<Frame>, live: Set<Frame>): Frame[] {
    return [...old, ...this.staged].filter((frame) => !live.has(frame));
  }
}

function release(cleanup: () => void): void {
  try {
    cleanup();
  } catch (error) {
    console.error('gneh cleanup:', error);
  }
}
