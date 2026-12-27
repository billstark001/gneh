import type { AnyFragment, ModuleIR } from '@gneh/core';
import { executionKey, type ResolvedBehavior } from './behavior.js';

/** Version the executable layout, excluding source offsets and ordinary prose edits. */
export function layoutKey(fragment: AnyFragment, behavior: ResolvedBehavior): string {
  const ir = fragment.ir;
  const layout = ir ? [ir.evaluation, ir.constants, ir.body] : null;
  return checksum([executionKey(behavior), moduleKeys.get(fragment), layout]);
}

function checksum(input: unknown): string {
  const encoded = JSON.stringify(input, function (key, value: unknown) {
    if (key === 'source' || key === 'span' || key === 'targetSpan' || key === 'loc' || key === 'range') return;
    if (key === 'value' && this.type === 'text') return;
    if ((key === 'start' || key === 'end') && typeof value === 'number') return;
    return value;
  });
  // Compact layout checksum for accidental schema drift. Work identity is separate.
  let a = 0x811c9dc5,
    b = 5381;
  for (let i = 0; i < encoded.length; i++) {
    const unit = encoded.charCodeAt(i);
    a = Math.imul(a ^ unit, 16777619);
    b = Math.imul(b, 33) ^ unit;
  }
  return [encoded.length, a >>> 0, b >>> 0].map((n) => n.toString(36)).join('.');
}

const moduleKeys = new WeakMap<AnyFragment, string>();

/** Every position in a module can depend on its initializer. Other passages are independent. */
export function bindModuleLayout(passages: readonly AnyFragment[], module: ModuleIR): void {
  const { primary, imports } = module;
  if (!primary && imports.length === 0) return;
  const key = checksum([imports, primary && [primary.evaluation, primary.constants, primary.body]]);
  for (const passage of passages) moduleKeys.set(passage, key);
}
