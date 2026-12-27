import { safeKey } from './json.js';
import type { Scope } from './view.js';

/** A lexical environment has only an outward edge, so unreachable call frames
 * and their closures are collectible as one graph. */
export function lexicalScope(parent?: Scope, values: Scope = {}): Scope {
  const scope = Object.create(parent ?? null) as Scope;
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(scope, safeKey(name), { value, enumerable: true, configurable: true, writable: true });
  return scope;
}

export function hasBinding(scope: Scope, name: string): boolean {
  safeKey(name);
  let current: Scope | null = scope;
  while (current) {
    if (Object.hasOwn(current, name)) return true;
    current = Object.getPrototypeOf(current) as Scope | null;
  }
  return false;
}

export function bindingOwner(scope: Scope, name: string): Scope | undefined {
  safeKey(name);
  let current: Scope | null = scope;
  while (current) {
    if (Object.hasOwn(current, name)) return current;
    current = Object.getPrototypeOf(current) as Scope | null;
  }
}

/** Project lexical names without reading any live cells, including cyclic ESM imports. */
export function flattenScope(scope: Scope, adapt?: (value: unknown) => unknown): Scope {
  const result: Scope = Object.create(null);
  for (
    let current: Scope | null = scope;
    current && current !== Object.prototype;
    current = Object.getPrototypeOf(current) as Scope | null
  ) {
    const owner = current;
    for (const key of Object.keys(owner)) {
      if (Object.hasOwn(result, key)) continue;
      Object.defineProperty(result, key, {
        enumerable: true,
        configurable: true,
        get: () => (adapt ? adapt(owner[key]) : owner[key]),
      });
    }
  }
  return result;
}
