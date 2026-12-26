/** Built-in spellings are flexible. User macros refer to exact lexical or registry identifiers. */
export const harloweMacroName = (name: string): string =>
  name.startsWith('$') || name.startsWith('_') ? name : name.toLowerCase().replaceAll(/[-_]/g, '');
