import { assertJson, cloneState, invariant, type ResumeCondition, type ResumeConditionIR } from '@gneh/core';
import type { ActiveSuspension, PendingWait } from '../api-types.js';
import type { Frame } from './frames.js';

const instruction = Symbol('wait.instruction');

/** Retain the static contract without re-evaluating saved task arguments, filters or timer durations. */
export function deferredWait(condition: ResumeConditionIR, evaluate: () => ResumeCondition): () => ResumeCondition {
  return Object.assign(evaluate, { [instruction]: condition });
}

export function checkWaitRequest(
  pending: ActiveSuspension,
  request: ResumeCondition | (() => ResumeCondition),
  restoring: boolean,
): void {
  // A handwritten lazy request is opaque. Calling it during restoration could start its work twice.
  const expected =
    typeof request === 'function' ? (request as { [instruction]?: ResumeConditionIR })[instruction] : request;
  if (!expected) return;
  const saved = pending.resume;
  invariant(saved.type === expected.type, 'SAVE_WAIT', 'Wait type changed at ' + pending.key);
  if (!restoring) return;
  if (saved.type === 'task' && expected.type === 'task')
    invariant(saved.operation === expected.operation, 'SAVE_WAIT', 'Task operation changed at ' + pending.key);
  if (saved.type === 'signal' && expected.type === 'signal')
    invariant(saved.name === expected.name, 'SAVE_WAIT', 'Signal name changed at ' + pending.key);
  if (saved.type === 'timer' && expected.type === 'timer')
    invariant(
      (saved.clock ?? 'wall') === (expected.clock ?? 'wall'),
      'SAVE_WAIT',
      'Timer clock changed at ' + pending.key,
    );
}

/** Active time stops while the host is inactive. A saved position keeps only its remaining budget. */
export class ReadingClock {
  private pausedAt?: number;
  private offset = 0;
  constructor(private readonly now: () => number) {}

  setActive(active: boolean): void {
    if (!active) this.pausedAt ??= this.now();
    else if (this.pausedAt !== undefined) {
      this.offset += this.now() - this.pausedAt;
      this.pausedAt = undefined;
    }
  }

  time(condition: ResumeCondition, wall = this.now()): number {
    return condition.type === 'timer' && condition.clock === 'active' ? (this.pausedAt ?? wall) - this.offset : wall;
  }

  activate(frame: Frame, key: string, resume: ResumeCondition, saved?: PendingWait): ActiveSuspension {
    assertJson(resume);
    const descriptor = {
      key,
      token: Symbol(key),
      fragment: frame.fragment.id,
      instanceId: frame.id,
      resume: cloneState(resume),
    };
    if (resume.type !== 'timer') return descriptor;
    invariant(
      Number.isFinite(resume.durationMs) && resume.durationMs >= 0,
      'SUSPEND_TIMER',
      'Timer duration must be finite and non-negative.',
    );
    const now = this.time(resume);
    const dueAt = saved?.deadline ?? now + (saved?.remaining ?? resume.durationMs);
    invariant(Number.isFinite(dueAt), 'SUSPEND_TIMER', 'Timer deadline must be finite.');
    return { ...descriptor, dueAt, startedAt: dueAt - resume.durationMs };
  }

  save({ key, resume, dueAt }: ActiveSuspension): PendingWait {
    const pending: PendingWait = { key, resume: cloneState(resume) };
    if (resume.type === 'timer') {
      if (resume.clock === 'active') pending.remaining = Math.max(0, dueAt! - this.time(resume));
      else pending.deadline = dueAt;
    }
    return pending;
  }
}

export function validateWait(wait: PendingWait): void {
  invariant(
    wait && typeof wait.key === 'string' && wait.resume && typeof wait.resume === 'object',
    'SAVE_WAIT',
    'Invalid saved wait.',
  );
  const condition = wait.resume;
  const valid = () => {
    if (condition.type !== 'timer' && (wait.remaining !== undefined || wait.deadline !== undefined)) return false;
    switch (condition.type) {
      case 'manual':
      case 'decision':
        return true;
      case 'signal':
        return typeof condition.name === 'string';
      case 'task':
        return (
          typeof condition.operation === 'string' && (condition.args === undefined || Array.isArray(condition.args))
        );
      case 'timer':
        return (
          Number.isFinite(condition.durationMs) &&
          condition.durationMs >= 0 &&
          (condition.clock === 'active'
            ? Number.isFinite(wait.remaining) && wait.remaining! >= 0 && wait.deadline === undefined
            : (condition.clock === 'wall' || condition.clock === undefined) &&
              Number.isFinite(wait.deadline) &&
              wait.remaining === undefined)
        );
      default:
        return false;
    }
  };
  invariant(valid(), 'SAVE_WAIT', 'Invalid saved wait condition.');
}
