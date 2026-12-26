import type { NavigationIntent, ReadingRole, ResolvedFlow, StoryNode, View } from '@gneh/core';

// This annotation belongs to the per-story plan, outside the serializable source IR.
const sameParagraph = Symbol('sameParagraph');

type PlannedNode = StoryNode & { [sameParagraph]?: boolean };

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
      if (!attached && !completed) return render();
      const previous = revisiting;
      if (attached) joined = true;
      revisiting ||= completed;
      try {
        return render();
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

function whitespace(node: StoryNode) {
  return (node.type === 'text' && !node.value.trim()) || (node.type === 'content' && node.kind === 'break');
}

function invisible(node: StoryNode): boolean {
  if (node.type === 'if') return node.yes.every(invisible) && node.no.every(invisible);
  if (node.type === 'each') return node.children.every(invisible);
  return (
    whitespace(node) ||
    node.type === 'effect' ||
    node.type === 'callable' ||
    node.type === 'publish' ||
    node.type === 'region-change' ||
    node.type === 'portal' ||
    (node.type === 'invoke' && node.phase === 'effect')
  );
}

function block(node: StoryNode) {
  if (node.type === 'content')
    return ['paragraph', 'heading', 'quote', 'list', 'code-block', 'rule', 'group'].includes(node.kind);
  if (node.type === 'if') return node.yes.some(block) || node.no.some(block);
  if (node.type === 'each') return node.children.some(block);
  return !['navigation', 'button', 'text', 'value', 'control', 'interaction', 'effect'].includes(node.type);
}

// Preserve line breaks. In Karlowe and Sugarcast an empty line also ends a paragraph.
function* pieces(body: StoryNode[]) {
  let line: StoryNode[] = [];
  let continuation = false;
  for (const node of body) {
    const hardBreak = node.type === 'content' && node.kind === 'break';
    if (!hardBreak && !block(node)) {
      line.push(node);
      continue;
    }
    if (line.length) yield { nodes: line, continuation };
    continuation = hardBreak && line.some((child) => !whitespace(child) && (continuation || !invisible(child)));
    line = [];
    yield { nodes: [node], continuation: false };
  }
  if (line.length) yield { nodes: line, continuation };
}

/** Conditional options and repeated options belong to the same choice as their siblings. */
function onlyDecisions(body: StoryNode[], intent: NavigationIntent): boolean {
  return body.every((node) => {
    if (whitespace(node)) return true;
    if (node.type === 'navigation') return (node.intent === 'default' ? intent : node.intent) === 'decision';
    if (node.type === 'if') return onlyDecisions(node.yes, intent) && onlyDecisions(node.no, intent);
    if (node.type === 'each' || (node.type === 'content' && node.kind === 'paragraph'))
      return onlyDecisions(node.children, intent);
    return false;
  });
}

/** Only evaluate a control beyond a choice if it can expose another contiguous option. */
function optionPaths(body: StoryNode[], intent: NavigationIntent) {
  const paths = new Set<StoryNode>();
  function scan(list: StoryNode[], option = false): boolean {
    for (let i = list.length - 1; i >= 0; i--) {
      const node = list[i];
      if (whitespace(node) || node.type === 'join') continue;
      if (node.type === 'if') {
        const yes = scan(node.yes, option);
        option = scan(node.no, option) || yes;
      } else if (node.type === 'each') option = scan(node.children, option) || option;
      else option = onlyDecisions([node], intent);
      if (option) paths.add(node);
    }
    return option;
  }
  scan(body);
  return paths;
}

function role(nodes: StoryNode[], flow: ResolvedFlow): ReadingRole {
  if (flow.segmentation !== 'narrative') return 'unit';
  const first = nodes[0];
  const children = first.type === 'content' && first.kind === 'paragraph' ? first.children : nodes;
  const visible = children.filter((node) => !whitespace(node));
  if (visible.length && visible.every((node) => node.type === 'button' || node.type === 'control')) return 'attached';
  if (visible.length !== 1) return 'unit';
  const node = visible[0];
  let name: string | undefined;
  if (node.type === 'content') name = node.kind;
  if (node.type === 'extension') name = node.name;
  if (node.type === 'call' && node.call.callee.type === 'binding') name = node.call.callee.name;
  if (node.type === 'include') name = node.target;
  if (node.type === 'invoke') name = node.id;
  if (name && Object.hasOwn(flow.roles, name)) return flow.roles[name];
  return name === 'heading' ? 'prefix' : 'unit';
}

function startsWithPause(node: StoryNode): boolean {
  return (
    node.type === 'content' &&
    node.kind === 'paragraph' &&
    node.children.find((child) => !whitespace(child))?.type === 'suspend'
  );
}

/** Inkdown keeps choices on their own lines within the prompt's paragraph. */
function withOptionTail(node: StoryNode, intent: NavigationIntent): StoryNode | undefined {
  if (node.type !== 'content' || node.kind !== 'paragraph') return;
  const children = node.children;
  let boundary = children.length - 1;
  for (; boundary >= 0; boundary--) {
    const part = children[boundary];
    if (part.type === 'suspend' || (part.type === 'text' && /\n\s*$/.test(part.value))) break;
  }
  if (boundary === -1) return;
  const options = children.slice(boundary + 1);
  if (!options.some((child) => !whitespace(child)) || !onlyDecisions(options, intent)) return;
  const marker: StoryNode = { type: 'decision-gate', start: true, span: options[0].span };
  return { ...node, children: [...children.slice(0, boundary + 1), marker, ...options] };
}

/**
 * Prepare IR without evaluating expressions or changing the source module.
 * Put boundaries BEFORE a unit's effects and prefixes. Never add a trailing
 * suspension. Keep atomic containers intact, including explicit inner stops.
 */
export function planFlow(body: StoryNode[], flow: ResolvedFlow, defaultIntent: NavigationIntent): StoryNode[] {
  const grouped = flow.decisions === 'grouped';
  const automatic = flow.segmentation !== 'explicit';
  if (!automatic && !grouped) return body;
  const paths = grouped && optionPaths(body, defaultIntent);
  function sequence(source: StoryNode[], nested: boolean): StoryNode[] {
    const output: StoryNode[] = [];
    const pending: StoryNode[] = [];
    let hasPrevious = nested;
    // A group can span several if/each arms. Close it only upon encountering
    // a different unit on the path actually taken or reaching the passage end.
    let group = nested && grouped ? source[0] : undefined;
    let prefix = false;

    function gate() {
      if (!group) return;
      output.push({ type: 'decision-gate', span: group.span });
      group = undefined;
    }

    function flush(before?: StoryNode) {
      if (automatic && hasPrevious && before) {
        const span = (pending[0] ?? before).span;
        output.push({
          type: 'suspend',
          purpose: 'reading',
          automatic: true,
          resume: { type: 'manual' },
          span: { ...span, end: span.start },
        });
      }
      output.push(...pending);
      pending.length = 0;
      prefix = false;
    }

    for (const { nodes, continuation } of pieces(source)) {
      const visible = nodes.filter((node) => !whitespace(node));
      if (!visible.length) {
        (pending.length ? pending : output).push(...nodes);
        continue;
      }
      const content = visible.filter((node) => !invisible(node));
      if (!content.length) {
        gate();
        pending.push(...nodes);
        continue;
      }
      const first = content[0];
      if (grouped && onlyDecisions(content, defaultIntent)) {
        flush();
        output.push({ type: 'decision-gate', start: true, span: first.span });
        output.push(...nodes);
        group = first;
        hasPrevious = true;
        continue;
      }
      const control = visible.length === 1 && (first.type === 'if' || first.type === 'each');
      if (first.type !== 'join' && !(control && paths && paths.has(first))) gate();
      if (first.type === 'suspend' || first.type === 'join') {
        flush();
        output.push(first);
        if (first.type === 'suspend') hasPrevious = false;
        continue;
      }
      const kind = role(content, flow);
      if (kind === 'prefix') {
        prefix = true;
        pending.push(...nodes);
        continue;
      }
      if (control) {
        // A branch without output emits no boundary. For loops the same
        // candidate is checked separately for every keyed iteration.
        const attach = prefix;
        flush(pending.length && !continuation ? first : undefined);
        if (attach) output.push({ type: 'join', span: first.span });
        const planned: PlannedNode =
          first.type === 'if'
            ? { ...first, yes: sequence(first.yes, true), no: sequence(first.no, true) }
            : { ...first, children: sequence(first.children, true) };
        if (continuation) planned[sameParagraph] = true;
        output.push(...nodes.map((node) => (node === first ? planned : node)));
        if (grouped) group = first;
      } else {
        flush(kind === 'unit' && !continuation && !startsWithPause(first) ? first : undefined);
        const tail = grouped && withOptionTail(first, defaultIntent);
        if (tail) {
          output.push(tail);
          group = first;
        } else output.push(...nodes);
      }
      hasPrevious = true;
    }
    if (!nested) gate();
    flush();
    return output;
  }
  return sequence(body, false);
}
