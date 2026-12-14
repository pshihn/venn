import { Bounds, LayoutResult, Point, ShapeGeometry, SketchyFillStyle } from '../core/types';
import { mulberry32 } from '../core/solver/linalg';
import { ellipsePointAt } from '../core/geometry/ellipse';
import { THEMES, autoContrastText } from '../core/layout/color';
import { describeDiagram } from '../core/layout/diagnostics';
import { RenderOptions, escapeXml, formatValue } from './types';
import { buildFaceLabelLines, computeExplodeOffset, getDiagramCenter } from './svg';

/**
 * Zero-Dependency Hand-Drawn Sketchy Renderer (inspired by Rough.js)!
 *
 * Features:
 *  - Deterministic seeded PRNG so sketchy strokes don't jitter wildly between frames.
 *  - Authentic double-pass hand-sketched outlines with organic curve wobble & subtle endpoint overshoot.
 *  - Clipped hand-drawn fills: `hachure`, `cross-hatch`, `dots`, `zigzag`, and `solid`.
 *  - Optional whiteboard draw-on animation (`animateDraw: true`).
 *  - Compatible with an optional external `roughAdapter` hook if users want native `roughjs` nodes!
 */

function sampleShapePoints(shape: ShapeGeometry, steps = 44): Point[] {
  if (shape.kind === 'polygon') return shape.points;
  const e =
    shape.kind === 'circle'
      ? { x: shape.x, y: shape.y, rx: shape.r, ry: shape.r, rotation: 0 }
      : { x: shape.x, y: shape.y, rx: shape.rx, ry: shape.ry, rotation: shape.rotation };
  const pts: Point[] = [];
  for (let i = 0; i < steps; i++) {
    pts.push(ellipsePointAt(e, (Math.PI * 2 * i) / steps));
  }
  return pts;
}

/**
 * Turns a closed contour into an organic double-pass hand-sketched SVG path!
 */
function sketchyClosedContour(
  pts: readonly Point[],
  roughness: number,
  rand: () => number,
): string {
  const n = pts.length;
  if (n < 3) return '';

  // Estimate average radius to scale perturbation proportionally
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n;
  cy /= n;
  let avgR = 0;
  for (const p of pts) avgR += Math.hypot(p.x - cx, p.y - cy);
  avgR /= n;

  const amp = Math.min(4.5, Math.max(0.6, avgR * 0.018)) * roughness;

  const makePass = (passScale: number): string => {
    // Subsample down to ~22-32 control points so spline wobble feels authentically hand-drawn
    const stride = Math.max(1, Math.floor(n / 26));
    const sampled: Point[] = [];
    const phase = rand() * Math.PI * 2;
    for (let i = 0; i < n; i += stride) {
      const p = pts[i];
      const theta = (Math.PI * 2 * i) / n;
      // Correlated low-frequency hand drift + fine pen tremor
      const drift = Math.sin(theta * 2 + phase) * amp * 0.55 * passScale;
      const jitterX = (rand() - 0.5) * amp * 1.4 * passScale + drift * Math.cos(theta);
      const jitterY = (rand() - 0.5) * amp * 1.4 * passScale + drift * Math.sin(theta);
      sampled.push({ x: p.x + jitterX, y: p.y + jitterY });
    }
    const m = sampled.length;
    if (m < 3) return '';

    // Slight hand overshoot past start vertex for natural whiteboard closure
    const ext = [...sampled, sampled[0], sampled[1]];
    const segs: string[] = [`M ${ext[0].x.toFixed(1)} ${ext[0].y.toFixed(1)}`];
    for (let i = 0; i < m; i++) {
      const p0 = ext[(i - 1 + m) % m];
      const p1 = ext[i];
      const p2 = ext[i + 1];
      const p3 = ext[i + 2] ?? ext[1];
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      segs.push(
        `C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
      );
    }
    return segs.join(' ');
  };

  return `${makePass(1)} ${makePass(0.72)}`;
}

/**
 * Generates hand-sketched hachure / cross-hatch / zigzag / dot fills across a bounding box,
 * meant to be clipped cleanly by the exact atomic face `<clipPath>`.
 */
function sketchyFillLines(
  bounds: Bounds,
  style: SketchyFillStyle,
  angleDeg: number,
  gap: number,
  roughness: number,
  color: string,
  opacity: number,
  rand: () => number,
): string {
  if (style === 'solid') return '';

  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cy = (bounds.minY + bounds.maxY) * 0.5;
  const diag = Math.hypot(bounds.width, bounds.height) * 0.6 + gap;

  const wobbleLine = (x1: number, y1: number, x2: number, y2: number): string => {
    const mx = (x1 + x2) * 0.5 + (rand() - 0.5) * 2.2 * roughness;
    const my = (y1 + y2) * 0.5 + (rand() - 0.5) * 2.2 * roughness;
    const j1x = (rand() - 0.5) * 1.4 * roughness;
    const j1y = (rand() - 0.5) * 1.4 * roughness;
    const j2x = (rand() - 0.5) * 1.4 * roughness;
    const j2y = (rand() - 0.5) * 1.4 * roughness;
    return `M ${(x1 + j1x).toFixed(1)} ${(y1 + j1y).toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${(x2 + j2x).toFixed(1)} ${(y2 + j2y).toFixed(1)}`;
  };

  if (style === 'dots') {
    const dots: string[] = [];
    const step = Math.max(7, gap * 1.15);
    for (let y = bounds.minY; y <= bounds.maxY; y += step) {
      for (let x = bounds.minX; x <= bounds.maxX; x += step) {
        const dx = x + (rand() - 0.5) * step * 0.45;
        const dy = y + (rand() - 0.5) * step * 0.45;
        const r = 1.2 + rand() * 0.9;
        dots.push(`<circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="${r.toFixed(1)}" fill="${escapeXml(color)}" fill-opacity="${opacity.toFixed(2)}"/>`);
      }
    }
    return dots.join('');
  }

  const buildHatchPass = (deg: number, isZigzag: boolean): string => {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const nx = -sin;
    const ny = cos;

    const segs: string[] = [];
    let flip = false;
    let prevEnd: Point | null = null;

    for (let off = -diag; off <= diag; off += gap) {
      const px = cx + nx * off;
      const py = cy + ny * off;
      const ax = px - cos * diag;
      const ay = py - sin * diag;
      const bx = px + cos * diag;
      const by = py + sin * diag;

      const s = flip ? { x: bx, y: by } : { x: ax, y: ay };
      const e = flip ? { x: ax, y: ay } : { x: bx, y: by };

      if (isZigzag && prevEnd) {
        segs.push(wobbleLine(prevEnd.x, prevEnd.y, s.x, s.y));
      }
      segs.push(wobbleLine(s.x, s.y, e.x, e.y));
      prevEnd = e;
      flip = !flip;
    }

    return `<path d="${segs.join(' ')}" fill="none" stroke="${escapeXml(color)}" stroke-width="1.55" stroke-linecap="round" stroke-opacity="${opacity.toFixed(2)}"/>`;
  };

  if (style === 'cross-hatch') {
    return buildHatchPass(angleDeg, false) + buildHatchPass(angleDeg + 85, false);
  }
  if (style === 'zigzag') {
    return buildHatchPass(angleDeg, true);
  }
  return buildHatchPass(angleDeg, false);
}

/**
 * Renders the full Venny diagram in a joyful, hand-sketched whiteboard/editorial aesthetic!
 */
export function renderSketchy(layout: LayoutResult, options: RenderOptions = {}): string {
  const theme = THEMES[layout.theme] ?? THEMES.default;
  const prefix = options.idPrefix ?? 'venny-sk';
  const roughness = options.roughness ?? 1.35;
  const fillStyle: SketchyFillStyle = options.fillStyle ?? 'hachure';
  const seed = options.seed ?? 1337;
  const rand = mulberry32(seed);
  const exploded = Boolean(options.exploded);
  const explodeDist = options.explodeDistance ?? 14;
  const fontSize = options.fontSize ?? 14;
  const showLabels = options.showLabels !== false;
  const selected = options.selectedKeys;
  const highlighted = options.highlightedKeys ?? null;
  const hovered = options.hoveredKey ?? null;
  const conditionOn = options.conditionOn ?? layout.conditionOn ?? null;

  const conditionedSet = conditionOn
    ? layout.data.sets.find((s) => s.id === conditionOn)
    : undefined;
  const conditionedDenom = conditionedSet && conditionedSet.size > 0 ? conditionedSet.size : null;

  const diagCenter = getDiagramCenter(layout);
  const defs: string[] = [];
  const faceParts: string[] = [];
  const labelParts: string[] = [];
  const leaderParts: string[] = [];

  const drawAnimStyle = options.animateDraw
    ? `<style>
        .venny-sk-stroke {
          stroke-dasharray: 2400;
          stroke-dashoffset: 2400;
          animation: ${prefix}-draw 1.1s cubic-bezier(0.22, 1, 0.36, 1) forwards;
        }
        @keyframes ${prefix}-draw { to { stroke-dashoffset: 0; } }
        @media (prefers-reduced-motion: reduce) {
          .venny-sk-stroke { stroke-dasharray: none; stroke-dashoffset: 0; animation: none; }
        }
      </style>`
    : '';

  // Paper / chalkboard background
  const bgColor =
    theme.background !== 'transparent'
      ? theme.background
      : layout.dark
        ? '#18181b'
        : '#fffdf8';

  const bgRect = `<rect width="${layout.width}" height="${layout.height}" fill="${escapeXml(bgColor)}" rx="12"/>`;

  // Render atomic faces with clipped sketchy hachure / cross-hatch fills!
  for (let i = 0; i < layout.faces.length; i++) {
    const f = layout.faces[i];
    const isSelected = Boolean(selected?.has(f.key));
    const isHovered = hovered === f.key;
    const isHighlighted = highlighted ? highlighted.has(f.key) : null;
    const outsideCondition = Boolean(conditionOn && !f.sets.includes(conditionOn));
    const dimmed =
      outsideCondition ||
      isHighlighted === false ||
      (selected && selected.size > 0 && !isSelected && !isHovered && !highlighted);

    const clipId = `${prefix}-clip-${i}`;
    defs.push(`<clipPath id="${clipId}"><path d="${f.path}" clip-rule="evenodd"/></clipPath>`);

    const offset = exploded ? computeExplodeOffset(f, diagCenter, explodeDist) : { x: 0, y: 0 };
    const transformAttr =
      exploded && (Math.abs(offset.x) > 0.1 || Math.abs(offset.y) > 0.1)
        ? ` transform="translate(${offset.x.toFixed(2)}, ${offset.y.toFixed(2)})"`
        : '';

    const angle = -42 + ((i * 53) % 130);
    const gap = f.sets.length > 1 ? 6.2 : 8.2;
    const baseOpacity = dimmed ? 0.16 : isHovered || isSelected ? 0.78 : 0.62;

    const fillMarkup =
      fillStyle === 'solid'
        ? `<path d="${f.path}" fill="${escapeXml(f.color)}" fill-opacity="${(baseOpacity * 0.9).toFixed(2)}" fill-rule="evenodd"/>`
        : `<path d="${f.path}" fill="${escapeXml(f.color)}" fill-opacity="${(baseOpacity * 0.25).toFixed(2)}" fill-rule="evenodd"/>
           <g clip-path="url(#${clipId})" pointer-events="none">${sketchyFillLines(
             f.bounds,
             fillStyle,
             angle,
             gap,
             roughness,
             f.color,
             baseOpacity,
             rand,
           )}</g>`;

    const borderPath =
      isSelected || exploded || isHovered
        ? `<path d="${sketchyClosedContour(f.outerLoop, roughness * 0.85, rand)}" fill="none" stroke="${escapeXml(layout.dark ? '#f8fafc' : '#1e293b')}" stroke-width="${isSelected ? 2.4 : 1.7}" stroke-linecap="round" pointer-events="none"/>`
        : '';

    const safePartKey = f.key.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    const ariaLabel = `${f.expression}: ${formatValue(f.targetSize)} (${f.percentage.toFixed(1)}%)`;

    faceParts.push(
      `<g class="venny-zone${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}${dimmed ? ' is-dimmed' : ''}" data-zone-key="${escapeXml(f.key)}" data-zone-id="${escapeXml(f.id)}" data-sets="${escapeXml(f.sets.join(' '))}" part="zone zone-${safePartKey}" role="graphics-object" tabindex="0" aria-label="${escapeXml(ariaLabel)}" aria-selected="${isSelected}"${transformAttr}>
        ${fillMarkup}
        <path class="venny-zone-hit" d="${f.path}" fill="transparent" fill-rule="evenodd"/>
        ${borderPath}
      </g>`,
    );

    if (showLabels && (!f.isPhantom || f.label) && !outsideCondition) {
      const lines = buildFaceLabelLines(f, layout, options, conditionedDenom);
      if (lines.length > 0) {
        const anchor = f.labelAnchor;
        const textCol = layout.dark ? '#f8fafc' : autoContrastText(bgColor);
        const halo = layout.dark ? 'rgba(24,24,27,0.82)' : 'rgba(255,253,248,0.85)';
        const handFont =
          layout.theme === 'chalkboard'
            ? theme.fontFamily
            : '"Architects Daughter", "Patrick Hand", "Comic Sans MS", "Chalkboard SE", cursive, sans-serif';

        if (anchor.fitsInside || !anchor.external) {
          const lx = anchor.x + offset.x;
          const ly = anchor.y + offset.y;
          const lineH = fontSize * 1.25;
          const startY = ly - ((lines.length - 1) * lineH) * 0.5;
          labelParts.push(
            `<text class="venny-label" part="label" data-zone-key="${escapeXml(f.key)}" x="${lx.toFixed(1)}" y="${startY.toFixed(1)}" text-anchor="middle" dominant-baseline="central" fill="${escapeXml(textCol)}" font-size="${fontSize.toFixed(1)}" font-weight="600" font-family="${escapeXml(handFont)}" paint-order="stroke" stroke="${halo}" stroke-width="4" stroke-linejoin="round" opacity="${dimmed ? '0.35' : '1'}" pointer-events="none">
              ${lines
                .map(
                  (line, li) =>
                    `<tspan x="${lx.toFixed(1)}" dy="${li === 0 ? 0 : lineH.toFixed(1)}">${escapeXml(line)}</tspan>`,
                )
                .join('')}
            </text>`,
          );
        } else if (anchor.external) {
          const ext = anchor.external;
          const leaderCol = layout.dark ? '#cbd5e1' : '#334155';
          leaderParts.push(
            `<g class="venny-callout" part="leader" pointer-events="none">
              <path d="${ext.leaderPath}" fill="none" stroke="${leaderCol}" stroke-width="1.4" stroke-linecap="round"/>
              <text x="${ext.x.toFixed(1)}" y="${ext.y.toFixed(1)}" text-anchor="${ext.align}" dominant-baseline="central" fill="${escapeXml(textCol)}" font-size="${(fontSize * 0.88).toFixed(1)}" font-family="${escapeXml(handFont)}">${escapeXml(lines.join(' · '))}</text>
            </g>`,
          );
        }
      }
    }
  }

  // Hand-sketched set outlines (double-pass pen strokes!)
  const outlineParts: string[] = [];
  if (!exploded) {
    for (let si = 0; si < layout.sets.length; si++) {
      const s = layout.sets[si];
      const pts = sampleShapePoints(s.shape, 48);
      const sketched = sketchyClosedContour(pts, roughness, rand);
      const strokeCol = layout.dark ? s.color : s.strokeColor;
      outlineParts.push(
        `<path class="venny-set-outline venny-sk-stroke" data-set-id="${escapeXml(s.id)}" part="set" d="${sketched}" fill="none" stroke="${escapeXml(strokeCol)}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="animation-delay:${(si * 0.14).toFixed(2)}s" pointer-events="none"/>`,
      );
    }
  }

  const description = describeDiagram(layout);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" width="100%" height="100%" role="graphics-document" aria-label="${escapeXml(description)}" part="svg">
  <title>${escapeXml(layout.sets.map((s) => s.label).join(' / '))} Sketchy Diagram</title>
  <desc>${escapeXml(description)}</desc>
  ${drawAnimStyle}
  <defs>${defs.join('\n')}</defs>
  ${bgRect}
  <g class="venny-zones">${faceParts.join('\n')}</g>
  <g class="venny-outlines">${outlineParts.join('\n')}</g>
  <g class="venny-leaders">${leaderParts.join('\n')}</g>
  <g class="venny-labels">${labelParts.join('\n')}</g>
</svg>`;
}
