import type { Frame, RegionOverride } from './frames.js';
import { invariant, normalizeView, type View } from '@gneh/core';

const offers = new WeakMap<NonNullable<View['activate']>, string>();

/** A reused rendering key cannot authorize a different result or different route props. */
export function offer(value: unknown, activate: () => void): () => void {
  offers.set(activate, JSON.stringify(value));
  return activate;
}

interface Entry {
  offer?: string;
  token: symbol;
  invoke: (payload?: unknown) => void;
}

/** Handles resolve through the most recently committed view. Unmounted inputs never revive. */
export class Inputs {
  private active = new Map<string, Entry>();
  current?: string;

  prepare(views: View[], frames: Map<string, Frame>) {
    const owner = frames.get('root')!.id;
    const overlays = new Map<string, RegionOverride>();
    for (const frame of frames.values()) {
      for (const [name, override] of frame.regions) {
        overlays.set(frame.id + '/region:' + name, override);
      }
    }
    const next = new Map<string, Entry>();
    const bind = (id: string, invoke: Entry['invoke'], keyed: boolean) => {
      invariant(!next.has(id), 'INPUT_KEY', 'Duplicate interactive identity: ' + id);
      const previous = this.active.get(id);
      const currentOffer = offers.get(invoke);
      const reusable = previous && previous.offer === currentOffer && (keyed || previous.invoke === invoke);
      const token = reusable ? previous.token : Symbol();
      next.set(id, { token, invoke, offer: currentOffer });
      return (payload?: unknown) => {
        const current = this.active.get(id);
        if (current?.token !== token) return;
        this.current = id;
        try {
          current.invoke(payload);
        } finally {
          this.current = undefined;
        }
      };
    };
    const visit = (nodes: View[], path: string): View[] =>
      nodes.map((node, index) => {
        invariant(
          node && typeof node.kind === 'string' && !node.kind.startsWith('gneh.'),
          'VIEW_INPUT',
          'Presentation accepts semantic views only.',
        );
        invariant(node.kind !== 'option', 'OPTION_POSITION', 'An option requires a selection scope.');
        const id = path + '/' + JSON.stringify([node.key ?? index, node.kind, node.attrs?.target]);
        const output = { ...node };
        const overlay = node.kind === 'region' && node.key ? overlays.get(node.key) : undefined;
        if (overlay) {
          const { before, after, replace } = overlay;
          output.children = [
            ...visit(before.flatMap(normalizeView), id + '/before'),
            ...(replace ? [] : visit(node.children ?? [], id)),
            ...visit(after.flatMap(normalizeView), id + '/after'),
          ];
        } else if (node.children) output.children = visit(node.children, id);
        if (node.attrs?.disabled === true) {
          delete output.activate;
          delete output.change;
          return output;
        }
        if (node.activate) output.activate = bind(id + '/activate', node.activate, node.key !== undefined);
        if (node.change) output.change = bind(id + '/change', node.change, node.key !== undefined);
        return output;
      });
    return {
      view: visit(views, owner),
      publish: () => {
        this.active = next;
      },
    };
  }
  clear(): void {
    this.active.clear();
  }
}
