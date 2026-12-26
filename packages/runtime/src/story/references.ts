import { assertJson, invariant, type FragmentProps } from '@gneh/core';
import type { ReadingPosition } from '../api-types.js';

export function referenceURL(target: string, props: FragmentProps, allowed: readonly string[] = []): string {
  assertJson(props);
  invariant(
    props !== null && typeof props === 'object' && !Array.isArray(props),
    'E_PROPS',
    'Reference props must be an object.',
  );
  const query = new URLSearchParams();
  for (const key of Object.keys(props).sort()) {
    invariant(allowed.includes(key), 'REFERENCE_PROPS', 'Undeclared URL property ' + target + '.' + key);
    query.set(key, JSON.stringify(props[key]));
  }
  return '#' + encodeURIComponent(target) + (query.size ? '?' + query.toString() : '');
}

/** Browsing moves only the reading position. It never rewinds story state or randomness. */
export class ReferenceHistory {
  back: ReadingPosition[] = [];
  forward: ReadingPosition[] = [];
  active = false;

  clear() {
    this.back = [];
    this.forward = [];
    this.active = false;
  }

  restore(position: { back: ReadingPosition[]; forward: ReadingPosition[]; reference: boolean }) {
    this.back = position.back.slice(-100);
    this.forward = position.forward.slice(-100);
    this.active = position.reference;
  }

  move(from: ReadingPosition, direction: 'push' | 'back' | 'forward', next?: ReadingPosition): ReadingPosition {
    if (direction === 'push') this.forward = [];
    const source = direction === 'back' ? this.back : this.forward;
    const destination = direction === 'back' ? this.forward : this.back;
    const target = next ?? source.pop();
    invariant(target, 'REFERENCE_HISTORY', 'Missing reference position.');
    destination.push(from);
    if (destination.length > 100) destination.shift();
    this.active = target.reference;
    return target;
  }
}
