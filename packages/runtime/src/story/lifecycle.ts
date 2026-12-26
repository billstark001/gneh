import { invariant } from '@gneh/core';
import type { CommitEvent, CommitKind, RouteEnterEvent } from '../api-types.js';

type Listener<T> = (event: T) => void;

type Operation = { kind: CommitKind };

function listen<T>(listeners: Set<Listener<T>>, listener: Listener<T>): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Once a change is durable, one failed observer cannot cancel the others.
function notify(jobs: Iterable<() => void>): void {
  const errors: unknown[] = [];
  for (const job of jobs) {
    try {
      job();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, 'Story callbacks failed.');
}

/** The enclosing operation owns the rollback boundary, even when a restore replaces its work. */
export class StoryLifecycle {
  private readonly entries = new Set<Listener<RouteEnterEvent>>();
  private readonly commits = new Set<Listener<CommitEvent>>();
  private readonly cleanups = new Set<() => void>();
  private scope?: { current?: Operation };
  private disposed = false;

  constructor(private readonly event: (kind: CommitKind) => CommitEvent) {}

  beforeRouteEnter(listener: Listener<RouteEnterEvent>): () => void {
    invariant(!this.disposed, 'STORY_DISPOSED', 'Cannot register an entry handler after disposal.');
    return listen(this.entries, listener);
  }

  onCommit(listener: Listener<CommitEvent>): () => void {
    invariant(!this.disposed, 'STORY_DISPOSED', 'Cannot observe commits after disposal.');
    return listen(this.commits, listener);
  }

  onDispose(cleanup: () => void): () => void {
    invariant(!this.disposed, 'STORY_DISPOSED', 'Cannot register a cleanup after disposal.');
    this.cleanups.add(cleanup);
    return () => {
      this.cleanups.delete(cleanup);
    };
  }

  enter(event: RouteEnterEvent): void {
    for (const listener of this.entries) listener(event);
  }

  supersede(): void {
    if (this.scope) this.scope.current = undefined;
  }

  run<T>(kind: CommitKind, execute: (operation: Operation) => T): T {
    const outer = !this.scope;
    const scope = (this.scope ??= {});
    const operation = (scope.current ??= { kind });
    let result: T;
    try {
      result = execute(operation);
    } finally {
      if (outer) this.scope = undefined;
    }
    if (outer && scope.current && this.commits.size) {
      const event = Object.freeze(this.event(scope.current.kind));
      notify([...this.commits].map((listener) => () => listener(event)));
    }
    return result;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.supersede();
    const cleanups = [...this.cleanups];
    this.entries.clear();
    this.commits.clear();
    this.cleanups.clear();
    notify(cleanups);
  }
}
