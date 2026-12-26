import { linkFeature } from '../features/resources.js';
import { activationFeature, buttonTypeFeature, regionNameFeature } from '../features/interaction.js';
import { metadataFeature } from '../features/metadata.js';
import { kindElementRule } from '../rules.js';
import type { DOMPlugin } from '../types.js';

export function interactionDOM(): DOMPlugin {
  const metadata = metadataFeature();

  return {
    name: 'interaction',
    rules: [
      kindElementRule('region', 'section', [metadata, regionNameFeature()]),
      kindElementRule('choice', 'button', [metadata, buttonTypeFeature(), activationFeature()]),
      kindElementRule('reference', 'a', [metadata, linkFeature(), activationFeature()]),
      kindElementRule('button', 'button', [metadata, buttonTypeFeature(), activationFeature()]),
    ],
  };
}
