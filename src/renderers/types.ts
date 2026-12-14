import { LayoutResult, RendererKind, SketchyFillStyle } from '../core/types';

/**
 * Optional adapter hook allowing external `roughjs` users to plug in `rough.svg(svg)`
 * while keeping Venny strictly zero-dependency by default.
 */
export interface RoughAdapter {
  path(d: string, options?: Record<string, unknown>): SVGElement;
  circle?(x: number, y: number, diameter: number, options?: Record<string, unknown>): SVGElement;
  ellipse?(
    x: number,
    y: number,
    width: number,
    height: number,
    options?: Record<string, unknown>,
  ): SVGElement;
}

export interface RenderOptions {
  renderer?: RendererKind;
  selectedKeys?: ReadonlySet<string>;
  highlightedKeys?: ReadonlySet<string> | null;
  hoveredKey?: string | null;
  conditionOn?: string | null;
  exploded?: boolean;
  explodeDistance?: number;
  showCounts?: boolean;
  showPercent?: boolean;
  showLabels?: boolean;
  showDiagnosticsOverlay?: boolean;
  showPatterns?: boolean;
  editable?: boolean;
  /** Sketchy renderer knobs */
  roughness?: number;
  bowing?: number;
  fillStyle?: SketchyFillStyle;
  seed?: number;
  animateDraw?: boolean;
  /** Swarm renderer knobs */
  swarmDotRadius?: number;
  swarmMaxDots?: number;
  swarmColorBy?: 'group' | 'set' | 'value';
  /** Optional external Rough.js generator hook */
  roughAdapter?: RoughAdapter;
  /** Unique prefix for SVG <defs> IDs */
  idPrefix?: string;
  /** Optional font size override */
  fontSize?: number;
}

export type VennyRenderer = (layout: LayoutResult, options?: RenderOptions) => string;

export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatValue(v: number): string {
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v - Math.round(v)) < 1e-6) return String(Math.round(v));
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(1);
  return v.toFixed(2);
}
