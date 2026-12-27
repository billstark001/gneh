import {
  bindingNames,
  isEntryEffect,
  type CallableIR,
  type FragmentContext,
  type Scope,
  type StoryNode,
} from '@gneh/core';
import { childrenSlot, isRuntimeCallable, type ChildrenInvocation } from './callable-runtime.js';
import { hasDeclaredEntryEffects } from '../definitions/callable.js';
import { isLocalBinding } from './entry-bindings.js';
import { inspectBinding } from './module-bindings.js';

type ViewDeclaration = Extract<CallableIR, { phase: 'view' }>;

type Resolve = (name: string) =>
  | 'entry'
  | {
      declaration: ViewDeclaration;
      resolve: Resolve;
      cache: Map<object, boolean>;
      key: object;
    }
  | undefined;

/** Follow lexical view calls in source order, without running expressions or opening a future scope. */
export function hasEntryEffects(
  control: Extract<StoryNode, { type: 'if' | 'each' }>,
  scope: Scope,
  context: FragmentContext,
): boolean {
  const active = new Set<ViewDeclaration>();
  const linkedViews = new Map<object, boolean>();
  const linked =
    (environment: Scope): Resolve =>
    (name) => {
      const value = inspectBinding(environment, name, context);
      if (hasDeclaredEntryEffects(value)) return 'entry';
      if (isRuntimeCallable(value) && value.declaration.phase === 'view')
        return { declaration: value.declaration, resolve: linked(value.environment), cache: linkedViews, key: value };
    };

  // The control may itself be inside a view that has already received its caller's children.
  function inserted(environment: Scope): boolean {
    const slot = Reflect.get(environment, childrenSlot) as ChildrenInvocation | undefined;
    return !!slot && scan(slot.body, linked(slot.environment), [], () => inserted(slot.environment));
  }

  function scan(body: StoryNode[], parent: Resolve, shadows: string[] = [], children?: () => boolean): boolean {
    const names = new Map<string, ViewDeclaration | undefined>();
    const cache = new Map<object, boolean>();
    const declare = (name: string, view?: ViewDeclaration) => {
      names.set(name, view);
      // A later declaration can change the bindings seen by an earlier local view.
      cache.clear();
    };
    for (const name of shadows) declare(name);
    const local = (declaration: ViewDeclaration) => ({ declaration, resolve, cache, key: declaration });
    const resolve: Resolve = (name) => {
      if (!names.has(name)) return parent(name);
      const declaration = names.get(name);
      return declaration && local(declaration);
    };
    const nested = (nodes: StoryNode[], locals?: string[]) => scan(nodes, resolve, locals, children);
    for (const node of body) {
      if (node.type === 'effect') {
        for (const effect of node.effects) {
          if (effect.type !== 'bind' || !isLocalBinding(effect)) return true;
          for (const name of bindingNames(effect.binding)) declare(name);
        }
        continue;
      }
      if (isEntryEffect(node)) return true;
      if (node.type === 'callable') {
        const declaration = node.callable;
        if (declaration.name) declare(declaration.name, declaration.phase === 'view' ? declaration : undefined);
      } else if (node.type === 'call') {
        const callee = node.call.callee;
        const target =
          callee.type === 'binding'
            ? resolve(callee.name)
            : callee.type === 'inline' && callee.callable.phase === 'view'
              ? local(callee.callable)
              : undefined;
        if (target === 'entry') return true;
        if (!target) {
          if (nested(node.children)) return true;
          continue;
        }
        const { declaration } = target;
        if (active.has(declaration)) continue;
        // Scan a shared view once. Only its caller can supply the body of @children.
        let inserts = target.cache.get(target.key);
        if (inserts === undefined) {
          active.add(declaration);
          inserts = false;
          const params = declaration.params.flatMap(bindingNames);
          if (
            scan(declaration.body, target.resolve, params, () => {
              inserts = true;
              return false;
            })
          )
            return true;
          active.delete(declaration);
          target.cache.set(target.key, inserts);
        }
        if (inserts && nested(node.children)) return true;
      } else if (node.type === 'children') {
        if (children?.()) return true;
      } else if (node.type === 'if') {
        if (nested(node.yes) || nested(node.no)) return true;
      } else if (node.type === 'each') {
        if (nested(node.children, [node.name, 'index', '_index'])) return true;
      } else if (node.type === 'select') {
        if (nested(node.children)) return true;
        if (node.name) declare(node.name);
        if (nested(node.empty)) return true;
      } else if (node.type === 'suspend' && node.bind) {
        for (const name of bindingNames(node.bind)) declare(name);
      } else if ('label' in node) {
        // The reveal body and control handlers are deferred until an input.
        if (nested(node.label)) return true;
      } else if ('children' in node && nested(node.children)) return true;
    }
    return false;
  }

  return scan([control], linked(scope), [], () => inserted(scope));
}
