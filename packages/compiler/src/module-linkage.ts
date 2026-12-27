import { bindingNames, type Diagnostic, type ImportIR, type ExportIR, type ParseResult } from '@gneh/core';

/** Validate names that become real ESM bindings before code generation. */
export function validateModuleLinkage(parsed: ParseResult, source: string, file: string): void {
  const importNames = new Map<string, ImportIR>();
  const report = (diagnostic: Omit<Diagnostic, 'severity'>) =>
    parsed.diagnostics.push({ ...diagnostic, severity: 'error' });
  for (const binding of parsed.module.imports) {
    const previous = importNames.get(binding.local);
    if (previous && (previous.source !== binding.source || previous.imported !== binding.imported))
      report({
        code: 'IMPORT_CONFLICT',
        message: `Import name ${binding.local} refers to both ${previous.source}:${previous.imported} and ${binding.source}:${binding.imported}.`,
        span: { file, start: 0, end: Math.min(source.length, 3) },
      });
    importNames.set(binding.local, binding);
  }
  parsed.module.imports = [...importNames.values()];
  const passages = new Map(parsed.module.passages.map((p) => [p.id, p]));
  const span = parsed.module.primary?.span ?? { file, start: 0, end: Math.min(source.length, 3) };
  const seen = new Set<string>();
  for (const id of parsed.module.setup) {
    if (!passages.has(id) && !parsed.diagnostics.some((d) => d.code === 'SETUP_MISSING'))
      report({ code: 'SETUP_MISSING', message: `Setup passage does not exist in this module: ${id}`, span });
    if (seen.has(id))
      report({
        code: 'DUPLICATE_SETUP',
        message: `Duplicate setup passage: ${id}`,
        span: passages.get(id)?.span ?? span,
      });
    seen.add(id);
  }
  for (const [name, passage] of passages) {
    if (importNames.has(name))
      report({ code: 'MODULE_SHADOW', message: `Passage id shadows an import: ${name}`, span: passage.span });
  }
  const direct = new Set<string>();
  for (const node of parsed.module.primary?.body ?? []) {
    const names =
      node.type === 'callable' && node.callable.name
        ? [node.callable.name]
        : node.type === 'effect'
          ? node.effects.flatMap((effect) => {
              if (effect.type === 'bind') return bindingNames(effect.binding);
              if (
                effect.type === 'expression' &&
                effect.expression.type === 'AssignmentExpression' &&
                effect.expression.operator === '=' &&
                effect.expression.left.type === 'Identifier' &&
                effect.expression.left.name.startsWith('_')
              )
                return [effect.expression.left.name];
              return [];
            })
          : [];
    for (const name of names) {
      if (name.startsWith('$'))
        report({
          code: 'PRIMARY_STATE',
          message: 'Primary declarations cannot bind Story state.',
          span: node.span,
        });
      if (direct.has(name))
        report({ code: 'DUPLICATE_BINDING', message: `Duplicate primary binding: ${name}`, span: node.span });
      if (importNames.has(name))
        report({ code: 'IMPORT_SHADOW', message: `Primary binding shadows import: ${name}`, span: node.span });
      direct.add(name);
    }
  }
  const exports = new Map<string, ExportIR>();
  for (const item of parsed.module.exports) {
    const previous = exports.get(item.exported);
    if (item.exported === 'default' || (previous && previous.local !== item.local))
      report({ code: 'EXPORT_CONFLICT', message: `Duplicate or reserved ESM export: ${item.exported}`, span });
    exports.set(item.exported, item);
    if (!direct.has(item.local))
      report({
        code: 'EXPORT_UNKNOWN',
        message: `Exported binding is not definitely assigned in primary: ${item.local}`,
        span,
      });
  }
  parsed.module.exports = [...exports.values()];
}
