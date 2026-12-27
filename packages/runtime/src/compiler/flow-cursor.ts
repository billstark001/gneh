import type { StoryNode, View } from '@gneh/core';
import { deferredDraw } from '../story/execution.js';

export const sameParagraph = Symbol('sameParagraph');

export type PlannedNode = StoryNode & { [sameParagraph]?: boolean };

/** One cursor per pass. Only take a candidate boundary after visible output on the selected path. */
export function createFlowCursor() {
  let content = false;
  let grouping = false;
  let decision = false;
  let joined = false;
  let revisiting = false;
  const seen = new WeakSet<View>();
  function observe(views: View[]) {
    for (const view of views) {
      // The interpreter reports both a child and its enclosing containers.
      if (seen.has(view)) continue;
      seen.add(view);
      if (view.kind === 'suspend') {
        content = decision = joined = false;
      } else if (view.kind === 'choice') {
        content = decision = true;
      } else if (view.children?.length) {
        observe(view.children);
      } else if (view.kind !== 'break' && (view.kind !== 'text' || view.text?.trim())) {
        content = true;
        decision = false;
      }
    }
  }
  return {
    observe,
    get revisiting() {
      return revisiting;
    },
    visit(node: PlannedNode, completed: boolean, render: () => View[]) {
      // A source line continuation expires with the conditional or loop even
      // when it renders nothing. An authored join lasts to the next cut.
      const attached = node[sameParagraph] && content && !joined;
      const previous = revisiting;
      if (attached) joined = true;
      revisiting ||= completed;
      try {
        return render();
      } catch (error) {
        if (error === deferredDraw) return [];
        throw error;
      } finally {
        revisiting = previous;
        if (attached) joined = false;
      }
    },
    join() {
      joined = content;
    },
    startDecisions() {
      if (!grouping) decision = false;
      grouping = true;
    },
    shouldSuspend(node: Extract<StoryNode, { type: 'suspend' }>) {
      const stop = !node.automatic || (content && !joined);
      joined = false;
      return stop;
    },
    shouldGate() {
      const stop = grouping && decision;
      grouping = false;
      return stop;
    },
  };
}
