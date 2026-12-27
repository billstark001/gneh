import type { Scope } from '@gneh/core';

export const passageBrand: unique symbol = Symbol('gneh.passage');
export const passageSetBrand: unique symbol = Symbol('gneh.passage-set');
export const passageSetSetup: unique symbol = Symbol('gneh.passage-set.setup');
export const authoredCallableBrand: unique symbol = Symbol('gneh.authored-callable');

/** Capture the outward lexical edge without retaining a closure or its originating frame. */
export const runtimeClosures = new WeakMap<object, Scope>();
