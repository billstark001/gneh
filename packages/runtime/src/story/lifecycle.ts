import { invariant } from '@gneh/core';
import type { CommitEvent, CommitKind, RouteEnterEvent, Transaction } from '../api-types.js';

type Listener<T> = (event: T) => void;

type Operation = { kind: CommitKind; queue?: CommitQueue };

// A retained handle must neither retain the Story nor accept jobs for another operation.
class CommitQueue {
  private jobs?: (() => void)[] = [];
  readonly handle: Transaction = Object.freeze({
    afterCommit: (callback: () => void) => {
      invariant(this.jobs, 'TRANSACTION_CLOSED', 'The story transaction has already closed.');
      invariant(typeof callback === 'function', 'TRANSACTION_CALLBACK', 'Expected an afterCommit callback.');
      this.jobs.push(callback);
    },
  });

  close(): (() => void)[] {
    const jobs = this.jobs;
    this.jobs = undefined;
    return jobs ?? [];
  }
}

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

  assertOpen(): void {
    invariant(!this.disposed, 'STORY_DISPOSED', 'This Story has been disposed.');
  }

  beforeRouteEnter(listener: Listener<RouteEnterEvent>): () => void {
    this.assertOpen();
    return listen(this.entries, listener);
  }

  onCommit(listener: Listener<CommitEvent>): () => void {
    this.assertOpen();
    return listen(this.commits, listener);
  }

  onDispose(cleanup: () => void): () => void {
    this.assertOpen();
    this.cleanups.add(cleanup);
    return () => {
      this.cleanups.delete(cleanup);
    };
  }

  enter(event: RouteEnterEvent): void {
    for (const listener of this.entries) listener(event);
  }

  get transaction(): Transaction | undefined {
    const operation = this.scope?.current;
    if (operation) return (operation.queue ??= new CommitQueue()).handle;
  }

  supersede(): void {
    if (!this.scope) return;
    this.scope.current?.queue?.close();
    this.scope.current = undefined;
  }

  run<T>(kind: CommitKind, execute: (operation: Operation) => T): T {
    this.assertOpen();
    // Nested actions already share their caller's draft. The only operation
    // allowed to start here before commit is an explicit replacement restore.
    invariant(
      !this.scope?.current,
      'STORY_REENTRY',
      'Start follow-up operations from onCommit, outside view delivery.',
    );
    const outer = !this.scope;
    const scope = (this.scope ??= {});
    const operation = (scope.current = { kind });
    let jobs: (() => void)[] | undefined;
    let result: T;
    try {
      result = execute(operation);
    } finally {
      if (outer) {
        jobs = scope.current?.queue?.close();
        this.scope = undefined;
      }
    }
    // Only a successful outer return reaches this point. Close the handle
    // before callbacks run, and keep every callback outside rollback handlers.
    if (outer && scope.current) {
      if (this.commits.size) {
        const event = Object.freeze(this.event(scope.current.kind));
        jobs ??= [];
        for (const listener of this.commits) jobs.push(() => listener(event));
      }
      if (jobs?.length) notify(jobs);
    }
    return result;
  }

  dispose(release: () => void): void {
    if (this.disposed) return;
    invariant(!this.scope, 'STORY_REENTRY', 'Dispose the Story outside an active operation.');
    this.disposed = true;
    const cleanups = [release, ...this.cleanups];
    this.entries.clear();
    this.commits.clear();
    this.cleanups.clear();
    notify(cleanups);
  }
}
