import { assertSync, invariant } from '@gneh/core';
import type { CommitEvent, CommitKind, RouteEnterEvent, Transaction } from '../api-types.js';

type Listener<T> = (event: T) => void;

export interface Operation {
  kind: CommitKind;
  checkpoint: boolean;
  routes: string[];
  input?: string;
}

function listen<T>(listeners: Set<Listener<T>>, listener: Listener<T>): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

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
    const jobs = this.jobs!;
    this.jobs = undefined;
    return jobs;
  }
}

/** Notifications are outside rollback. Queue follow-ups so observer B sees commit 1 before commit 2. */
export class StoryLifecycle {
  private readonly entries = new Set<Listener<RouteEnterEvent>>();
  private readonly commits = new Set<Listener<CommitEvent>>();
  private readonly cleanups = new Set<() => void>();
  private queue?: CommitQueue;
  private current?: Operation;
  private disposed = false;
  private delivering = false;
  private draining = false;
  private readonly followups: (() => void)[] = [];
  private sequence = 0;

  constructor(private readonly event: (op: Operation, sequence: number) => CommitEvent) {}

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
    this.current!.routes.push(event.passage.id);
    for (const listener of this.entries) assertSync(listener(event));
  }
  get transaction(): Transaction | undefined {
    return this.queue?.handle;
  }

  post(job: () => void): void {
    this.assertOpen();
    invariant(!this.queue, 'STORY_REENTRY', 'Schedule work via afterCommit during a transaction.');
    if (this.delivering) this.followups.push(job);
    else job();
  }

  run(kind: CommitKind, execute: (operation: Operation) => (() => void)[]): void {
    this.assertOpen();
    invariant(!this.queue && !this.delivering, 'STORY_REENTRY', 'Use Story.post for follow-up actions.');
    const operation: Operation = { kind, checkpoint: false, routes: [] };
    this.current = operation;
    const queue = (this.queue = new CommitQueue());
    let notifications: (() => void)[];
    let after: (() => void)[];
    try {
      notifications = execute(operation);
    } finally {
      after = queue.close();
      this.current = undefined;
      this.queue = undefined;
    }
    const event = Object.freeze(this.event(operation, ++this.sequence));
    const jobs = [...notifications, ...after, ...[...this.commits].map((listener) => () => listener(event))];
    const errors: unknown[] = [];
    this.delivering = true;
    try {
      notify(jobs, errors);
    } finally {
      this.delivering = false;
    }
    if (!this.draining) {
      this.draining = true;
      try {
        while (this.followups.length) notify(this.followups.splice(0), errors);
      } finally {
        this.draining = false;
      }
    }
    report(errors);
  }

  dispose(release: () => void): void {
    if (this.disposed) return;
    invariant(!this.queue && !this.delivering, 'STORY_REENTRY', 'Dispose outside an active operation.');
    this.disposed = true;
    const cleanups = [release, ...this.cleanups];
    this.entries.clear();
    this.commits.clear();
    this.cleanups.clear();
    const errors: unknown[] = [];
    notify(cleanups, errors);
    report(errors);
  }
}

function notify(jobs: Iterable<() => void>, errors: unknown[]): void {
  for (const job of jobs) {
    try {
      job();
    } catch (error) {
      errors.push(error);
    }
  }
}

function report(errors: unknown[]): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, 'Story callbacks failed.');
}
