import { LayoutResult } from '../core/types';
import { RenderOptions } from './types';
import { renderSvg } from './svg';
import { renderSketchy } from './sketchy';
import { renderSwarm } from './swarm';
import { renderLinearDiagram, renderUpSet } from './alt-views';

export * from './types';
export * from './svg';
export * from './sketchy';
export * from './swarm';
export * from './alt-views';

/**
 * Unified top-level SVG string renderer dispatching automatically across views & visual renderers!
 */
export function renderLayout(layout: LayoutResult, options: RenderOptions = {}): string {
  if (layout.viewUsed === 'upset') {
    return renderUpSet(layout, options);
  }
  if (layout.viewUsed === 'linear') {
    return renderLinearDiagram(layout, options);
  }
  const renderer = options.renderer ?? 'svg';
  if (renderer === 'sketchy') {
    return renderSketchy(layout, options);
  }
  if (renderer === 'swarm') {
    return renderSwarm(layout, options);
  }
  return renderSvg(layout, options);
}
