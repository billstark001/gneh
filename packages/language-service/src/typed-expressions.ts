import { printBinding, printExpression } from '@gneh/compiler';
import type { EffectNode } from '@gneh/core';
import type { BindingPattern, ExpressionNode } from '@gneh/expression';

/** Render portable IR as type-checkable TypeScript, never as executable story code. */
function typedIdentifier(name: string): string {
  if (name.startsWith('$')) return `state[${JSON.stringify(name.slice(1))}]`;
  return name;
}

export function typedExpression(expression: ExpressionNode): string {
  return printExpression(expression, typedIdentifier);
}

export function typedParameter(pattern: BindingPattern): string {
  if (pattern.type === 'Identifier') return `${typedIdentifier(pattern.name)}:any`;
  if (pattern.type === 'AssignmentPattern')
    return `${printBinding(pattern.left, typedIdentifier)}:any=${typedExpression(pattern.right)}`;
  if (pattern.type === 'RestElement') return `...${printBinding(pattern.argument, typedIdentifier)}:any[]`;
  return `${printBinding(pattern, typedIdentifier)}:any`;
}

export function typedEffects(effects: EffectNode[], effectName: (name: string) => string = (name) => name): string {
  const print = typedExpression;
  return effects
    .map((effect) => {
      switch (effect.type) {
        case 'bind':
          return `let ${printBinding(effect.binding, typedIdentifier)}=${print(effect.value)};`;
        case 'expression':
          return `${print(effect.expression)};`;
        case 'if':
          return `if(${print(effect.test)}){${typedEffects(effect.yes, effectName)}}else{${typedEffects(effect.no, effectName)}}`;
        case 'each':
          return `for(const ${printBinding(effect.binding, typedIdentifier)} of ${print(effect.items)}){${typedEffects(effect.body, effectName)}}`;
        case 'call':
          return effect.call.callee.type === 'binding'
            ? `${effectName(effect.call.callee.name)}(${effect.call.args.map((argument) => print(argument.ast)).join(',')});`
            : `${effect.call.args.map((argument) => `void(${print(argument.ast)});`).join('')}`;
        case 'publish-callable':
          return '';
        case 'assign-callable':
          if (effect.target.type === 'Identifier' && effect.target.name.startsWith('_'))
            return `var ${effect.target.name}:any;`;
          return `void(${print(effect.target)});`;
      }
    })
    .join('\n');
}
