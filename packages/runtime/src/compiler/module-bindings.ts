import { bindingOwner, invariant, safeKey, type FragmentContext, type Scope } from '@gneh/core';
import type { ModuleBindingCell } from '../api-types.js';

// Only the linker can supply a side-effect-free way to inspect an accessor.
const previews = new WeakMap<() => unknown, () => unknown>();

export function bindExport(scope: Scope, name: string, cell: ModuleBindingCell): void {
  const key = safeKey(name);
  const binding = Object.getOwnPropertyDescriptor(scope, key);
  invariant(binding, 'EXPORT_UNKNOWN', `Primary binding is not definitely assigned: ${name}`);
  const get = () => cell.get();
  let current: unknown;
  previews.set(get, () => current);
  const write = (value: unknown) => {
    cell.set(value);
    current = value;
  };
  write(binding.value);
  Object.defineProperty(scope, key, {
    enumerable: true,
    configurable: false,
    get,
    set(value: unknown) {
      invariant(binding.writable, 'E_ASSIGN', `Cannot assign to constant binding: ${name}`);
      write(value);
    },
  });
}

export function bindImport(
  scope: Scope,
  name: string,
  imports: Readonly<Record<string, unknown>>,
  get: () => unknown,
  readESM?: (name: string) => unknown,
): void {
  Object.defineProperty(scope, name, { enumerable: true, get });
  previews.set(get, () => {
    if (!readESM) return Object.getOwnPropertyDescriptor(imports, name)?.value;
    // The generated reader returns a native ESM binding. A cycle can leave it uninitialized.
    try {
      return readESM(name);
    } catch (error) {
      if (!(error instanceof ReferenceError)) throw error;
    }
  });
}

export function inspectBinding(scope: Scope, name: string, context: FragmentContext): unknown {
  const owner = bindingOwner(scope, name) ?? context.bindings;
  const binding = Object.getOwnPropertyDescriptor(owner, name);
  return binding?.get ? previews.get(binding.get)?.() : binding?.value;
}
