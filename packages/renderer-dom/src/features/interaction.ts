import type { View } from '@gneh/core';
import type { ElementFeature } from '../rules.js';

export function activationFeature(): ElementFeature {
  return {
    attach(element, context) {
      let current: View | undefined;

      const activate = (event: Event) => {
        if (event.defaultPrevented) return;
        if (current?.kind === 'reference') {
          const mouse = event as MouseEvent;
          if (
            mouse.ctrlKey ||
            mouse.metaKey ||
            mouse.shiftKey ||
            mouse.altKey ||
            mouse.button > 0 ||
            element.hasAttribute('download') ||
            (element.getAttribute('target') || '_self') !== '_self'
          )
            return;
        }
        event.preventDefault();
        try {
          current?.activate?.();
        } catch (error) {
          context.onError(error);
        }
      };

      element.addEventListener('click', activate);

      return {
        update(view) {
          current = view;
        },
        dispose() {
          element.removeEventListener('click', activate);
        },
      };
    },
  };
}

export function regionNameFeature(): ElementFeature {
  return {
    attach(element) {
      return {
        update(view) {
          element.dataset.region = String(view.attrs?.name ?? '');
        },
      };
    },
  };
}

export function buttonTypeFeature(): ElementFeature {
  return {
    attach(element) {
      const button = element as HTMLButtonElement;
      return {
        update(view) {
          button.type = 'button';
          button.disabled = view.attrs?.disabled === true;
        },
      };
    },
  };
}
