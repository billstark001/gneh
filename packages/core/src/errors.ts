/** A half-open UTF-16 source range, matching TypeScript/LSP offsets. */
export interface Span {
  file: string;
  start: number;
  end: number;
}

export interface Diagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  span: Span;
  hint?: string;
}

/** An expected, user-facing failure carrying a stable diagnostic code. */
export class GnehError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly span?: Span,
  ) {
    super(message);
    this.name = 'GnehError';
  }
}

export function invariant(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new GnehError(code, message);
}

/** A suspended host job must resume through a new input, never a retained draft. */
export function assertSync<T>(result: T): T {
  if (
    result != null &&
    (typeof result === 'object' || typeof result === 'function') &&
    typeof (result as { then?: unknown }).then === 'function'
  ) {
    // The caller receives the synchronous diagnostic. Observe a later rejection too.
    void Promise.resolve(result).catch(() => {});
    throw new GnehError('ASYNC_RESULT', 'Expected a synchronous result. Deliver asynchronous work through a task.');
  }
  return result;
}
