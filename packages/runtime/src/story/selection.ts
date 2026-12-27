import { cloneState, invariant, type FragmentContext, type Json, type View } from '@gneh/core';
import { offer } from './inputs.js';
import { execution, type ExecutionStore } from './execution.js';
import { initializeLocal } from './context.js';
import type { ContinuationSnapshot } from '../api-types.js';

type Selection = 'pending' | 'empty' | 'resolved';

const selectionKey = (path: string) => 'selection:' + path;

/** Updated state can legitimately finish a saved question without a reader input. */
export function becameEmpty(saved: ContinuationSnapshot, store?: ExecutionStore): boolean {
  if (saved.pending?.resume.type !== 'decision') return false;
  const key = selectionKey(saved.pending.key);
  return saved.internal[key] === 'pending' && store?.peekSlot(key) === 'empty';
}

/** Collect semantic offers once. No button body, fallback or continuation is probed. */
export function select(
  context: FragmentContext,
  path: string,
  render: () => View[],
  accept?: (ctx: FragmentContext, value: Json) => void,
): { status: Selection; views: View[] } {
  const key = selectionKey(path);
  const store = execution(context);
  const status = store.slot<Selection>(key, () => 'pending');
  if (status === 'empty') return { status, views: [] };
  // Accepting a local result itself advances the reader past the prompt.
  if (status === 'resolved') return { status, views: [{ kind: 'suspend', key: path, attrs: { active: false } }] };
  let available = false;
  function bind(view: View): View {
    invariant(view.kind !== 'suspend', 'FLOW_POSITION', 'Cannot suspend while offering a decision.');
    if (view.kind === 'option') {
      const disabled = view.attrs?.disabled === true;
      const value = disabled ? null : cloneState(view.attrs?.value as Json);
      available ||= !disabled;
      return {
        kind: 'choice',
        key: view.key,
        attrs: { disabled },
        children: view.children,
        activate: disabled
          ? undefined
          : offer(value, () =>
              context.dispatch((action) => {
                execution(action).setSlot(key, 'resolved');
                accept?.(action, value);
              }, 'decision'),
            ),
      };
    }
    if (view.kind === 'choice' && view.activate && !view.attrs?.disabled) available = true;
    return view.children ? { ...view, children: view.children.map(bind) } : view;
  }
  const views = render().map(bind);
  invariant(!context.suspended, 'FLOW_POSITION', 'Cannot suspend while offering a decision.');
  if (!available) {
    store.setSlot(key, 'empty');
    if (accept) initializeLocal(context, key + '/empty', (initial) => accept(initial, null));
    return { status: 'empty', views: [] };
  }
  context.suspend(path, { type: 'decision' });
  return { status, views };
}
