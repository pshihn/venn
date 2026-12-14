import { AtomicFace, LayoutResult, NormalizedItem, Point } from '../core/types';
import { pointInPolygon } from '../core/geometry/arrangement';
import { mulberry32 } from '../core/solver/linalg';
import { THEMES, generateOklchColor, sampleColorRamp } from '../core/layout/color';
import { describeDiagram } from '../core/layout/diagnostics';
import { RenderOptions, escapeXml, formatValue } from './types';
import { computeExplodeOffset, getDiagramCenter } from './svg';

/**
 * Dot-Matrix / Particle-Packed Swarm Venn Renderer (The Pudding / NYT style)!
 *
 * Renders individual data items (or unit dots proportional to zone count) packed organically
 * inside their exact curved atomic face using fast constrained force-directed relaxation.
 * Supports coloring dots by item group, set color, or continuous numeric value!
 */

interface PackedParticle {
  x: number;
  y: number;
  r: number;
  color: string;
  item: NormalizedItem;
  zoneKey: string;
}

function pointInsideFace(p: Point, face: AtomicFace): boolean {
  if (!pointInPolygon(p, face.outerLoop)) return false;
  for (const h of face.holes) {
    if (pointInPolygon(p, h)) return false;
  }
  return true;
}

function packParticlesInFace(
  face: AtomicFace,
  items: readonly NormalizedItem[],
  dotRadius: number,
  colorFn: (item: NormalizedItem) => string,
  rand: () => number,
): PackedParticle[] {
  const count = items.length;
  if (count === 0 || face.outerLoop.length < 3 || face.area < 4) return [];

  // Auto-shrink dot radius if face area is tight so dots stay comfortably packed inside
  const idealR = Math.min(dotRadius, Math.max(2.2, Math.sqrt((face.area * 0.42) / (count * Math.PI))));
  const minSpacing = idealR * 2.35;
  const anchor = face.labelAnchor;
  const b = face.bounds;

  // 1. Seed dots inside the exact face via golden-angle spiral + rejection sampling
  const particles: PackedParticle[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < count; i++) {
    let pt: Point = { x: anchor.x, y: anchor.y };
    let placed = false;

    // First try spiral outward from Polylabel anchor
    for (let attempt = 0; attempt < 18; attempt++) {
      const ring = Math.sqrt(i + attempt * 0.7 + 0.5) * idealR * 1.9;
      const theta = (i + attempt * 3.1) * golden;
      const cand = {
        x: anchor.x + ring * Math.cos(theta),
        y: anchor.y + ring * Math.sin(theta),
      };
      if (pointInsideFace(cand, face)) {
        pt = cand;
        placed = true;
        break;
      }
    }

    // Fallback: uniform rejection sampling inside face bounding box
    if (!placed) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const cand = {
          x: b.minX + rand() * b.width,
          y: b.minY + rand() * b.height,
        };
        if (pointInsideFace(cand, face)) {
          pt = cand;
          placed = true;
          break;
        }
      }
    }

    particles.push({
      x: pt.x,
      y: pt.y,
      r: idealR,
      color: colorFn(items[i]),
      item: items[i],
      zoneKey: face.key,
    });
  }

  // 2. Fast constrained pairwise repulsion + gentle anchor gravity (keeps dots organic & non-overlapping)
  const passes = count > 180 ? 8 : 16;
  const dispX = new Float64Array(count);
  const dispY = new Float64Array(count);

  for (let pass = 0; pass < passes; pass++) {
    dispX.fill(0);
    dispY.fill(0);

    for (let i = 0; i < count; i++) {
      const pi = particles[i];
      // Gentle pull toward face visual center so beads form cohesive organic clusters
      dispX[i] += (anchor.x - pi.x) * 0.025;
      dispY[i] += (anchor.y - pi.y) * 0.025;

      for (let j = i + 1; j < count; j++) {
        const pj = particles[j];
        let dx = pi.x - pj.x;
        let dy = pi.y - pj.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < minSpacing * minSpacing) {
          const d = Math.sqrt(dSq);
          if (d < 1e-4) {
            const ang = rand() * Math.PI * 2;
            dx = Math.cos(ang);
            dy = Math.sin(ang);
          } else {
            dx /= d;
            dy /= d;
          }
          const push = (minSpacing - d) * 0.45;
          dispX[i] += dx * push;
          dispY[i] += dy * push;
          dispX[j] -= dx * push;
          dispY[j] -= dy * push;
        }
      }
    }

    for (let i = 0; i < count; i++) {
      const cand = { x: particles[i].x + dispX[i], y: particles[i].y + dispY[i] };
      if (pointInsideFace(cand, face)) {
        particles[i].x = cand.x;
        particles[i].y = cand.y;
      }
    }
  }

  return particles;
}

export function renderSwarm(layout: LayoutResult, options: RenderOptions = {}): string {
  const theme = THEMES[layout.theme] ?? THEMES.default;
  const maxDots = options.swarmMaxDots ?? 500;
  const baseDotR = options.swarmDotRadius ?? 4.8;
  const colorBy = options.swarmColorBy ?? 'group';
  const rand = mulberry32(options.seed ?? 2026);
  const exploded = Boolean(options.exploded);
  const explodeDist = options.explodeDistance ?? 14;
  const fontSize = options.fontSize ?? 13.5;
  const selected = options.selectedKeys;
  const highlighted = options.highlightedKeys ?? null;
  const hovered = options.hoveredKey ?? null;
  const conditionOn = options.conditionOn ?? layout.conditionOn ?? null;

  const diagCenter = getDiagramCenter(layout);

  // Collect group palette & value range across all items
  const groupColors = new Map<string, string>();
  let minVal = Infinity;
  let maxVal = -Infinity;
  let totalItems = 0;
  for (const f of layout.faces) {
    totalItems += f.items.length;
    for (const it of f.items) {
      if (it.group && !groupColors.has(it.group)) {
        groupColors.set(it.group, generateOklchColor(groupColors.size, 8, layout.dark));
      }
      if (typeof it.value === 'number' && Number.isFinite(it.value)) {
        if (it.value < minVal) minVal = it.value;
        if (it.value > maxVal) maxVal = it.value;
      }
    }
  }

  // If no explicit items exist, synthesize proportional unit dots up to `maxDots`!
  const hasRealItems = totalItems > 0;
  const unitPerDot =
    !hasRealItems && layout.data.totalSize > maxDots
      ? layout.data.totalSize / maxDots
      : 1;

  const bgRect =
    theme.background !== 'transparent'
      ? `<rect width="${layout.width}" height="${layout.height}" fill="${escapeXml(theme.background)}" rx="12"/>`
      : '';

  const faceParts: string[] = [];
  const dotParts: string[] = [];
  const labelParts: string[] = [];

  for (const f of layout.faces) {
    const isSelected = Boolean(selected?.has(f.key));
    const isHovered = hovered === f.key;
    const isHighlighted = highlighted ? highlighted.has(f.key) : null;
    const outsideCondition = Boolean(conditionOn && !f.sets.includes(conditionOn));
    const dimmed =
      outsideCondition ||
      isHighlighted === false ||
      (selected && selected.size > 0 && !isSelected && !isHovered && !highlighted);

    const offset = exploded ? computeExplodeOffset(f, diagCenter, explodeDist) : { x: 0, y: 0 };
    const transformAttr =
      exploded && (Math.abs(offset.x) > 0.1 || Math.abs(offset.y) > 0.1)
        ? ` transform="translate(${offset.x.toFixed(2)}, ${offset.y.toFixed(2)})"`
        : '';

    const safePartKey = f.key.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
    const ariaLabel = `${f.expression}: ${formatValue(f.targetSize)} (${f.percentage.toFixed(1)}%)`;

    // Subtle translucent backdrop per atomic zone
    faceParts.push(
      `<g class="venny-zone${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}${dimmed ? ' is-dimmed' : ''}" data-zone-key="${escapeXml(f.key)}" data-zone-id="${escapeXml(f.id)}" data-sets="${escapeXml(f.sets.join(' '))}" part="zone zone-${safePartKey}" role="graphics-object" tabindex="0" aria-label="${escapeXml(ariaLabel)}" aria-selected="${isSelected}"${transformAttr}>
        <path class="venny-zone-path" d="${f.path}" fill="${escapeXml(f.color)}" fill-opacity="${dimmed ? '0.07' : isHovered || isSelected ? '0.26' : '0.16'}" fill-rule="evenodd" stroke="${escapeXml(isSelected ? (layout.dark ? '#f8fafc' : '#0f172a') : 'none')}" stroke-width="${isSelected ? 2.2 : 0}"/>
      </g>`,
    );

    // Prepare items for this face
    let items: NormalizedItem[];
    if (hasRealItems) {
      items = f.items.slice(0, maxDots);
    } else {
      const dotCount = Math.min(maxDots, Math.max(0, Math.round(f.targetSize / unitPerDot)));
      items = Array.from({ length: dotCount }, (_, idx) => ({
        id: `${f.key}-${idx + 1}`,
        label: `${f.label ?? f.expression} #${idx + 1}`,
      }));
    }

    const resolveDotColor = (it: NormalizedItem): string => {
      if (it.color) return it.color;
      if (colorBy === 'value' && typeof it.value === 'number' && Number.isFinite(minVal) && maxVal > minVal) {
        return sampleColorRamp((it.value - minVal) / (maxVal - minVal), ['#38bdf8', '#a855f7', '#f43f5e']);
      }
      if (colorBy === 'group' && it.group && groupColors.has(it.group)) {
        return groupColors.get(it.group)!;
      }
      return f.color;
    };

    const packed = packParticlesInFace(f, items, baseDotR, resolveDotColor, rand);
    if (packed.length > 0) {
      const dotsMarkup = packed
        .map(
          (p) =>
            `<circle class="venny-swarm-dot" data-item-id="${escapeXml(p.item.id)}" data-item-label="${escapeXml(p.item.label)}" data-zone-key="${escapeXml(f.key)}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.r.toFixed(1)}" fill="${escapeXml(p.color)}" fill-opacity="${dimmed ? '0.22' : '0.92'}" stroke="${layout.dark ? '#0f172a' : '#ffffff'}" stroke-width="0.9"><title>${escapeXml(p.item.label)}${p.item.group ? ` (${escapeXml(p.item.group)})` : ''}</title></circle>`,
        )
        .join('');
      dotParts.push(`<g class="venny-swarm-cluster" data-zone-key="${escapeXml(f.key)}"${transformAttr}>${dotsMarkup}</g>`);
    }
  }

  // Crisp set outlines + subtle outer set title labels above each set
  const outlineParts: string[] = [];
  if (!exploded) {
    for (const s of layout.sets) {
      outlineParts.push(
        `<path class="venny-set-outline" data-set-id="${escapeXml(s.id)}" part="set" d="${s.path}" fill="none" stroke="${escapeXml(s.strokeColor)}" stroke-width="2" stroke-opacity="0.85" pointer-events="none"/>`,
      );
      if (options.showLabels !== false) {
        const lx = s.labelAnchor.x;
        const ly = s.shape.kind === 'circle'
          ? s.shape.y - s.shape.r - 10
          : s.shape.kind === 'ellipse'
            ? s.shape.y - Math.max(s.shape.rx, s.shape.ry) * 0.85 - 8
            : s.labelAnchor.y;
        const safeY = Math.max(16, Math.min(layout.height - 10, ly));
        const halo = layout.dark ? 'rgba(15,23,42,0.85)' : 'rgba(255,255,255,0.9)';
        labelParts.push(
          `<text class="venny-label" part="label" x="${lx.toFixed(1)}" y="${safeY.toFixed(1)}" text-anchor="middle" fill="${escapeXml(s.strokeColor)}" font-size="${fontSize.toFixed(1)}" font-weight="700" font-family="${escapeXml(theme.fontFamily)}" paint-order="stroke" stroke="${halo}" stroke-width="4" stroke-linejoin="round" pointer-events="none">${escapeXml(s.label)} (${formatValue(s.size)})</text>`,
        );
      }
    }
  }

  // Unit scale badge if dots represent >1 item each
  const scaleBadge =
    unitPerDot > 1.05
      ? `<text x="${layout.width - 14}" y="${layout.height - 10}" text-anchor="end" fill="${escapeXml(theme.mutedText)}" font-size="11" font-family="${escapeXml(theme.fontFamily)}">1 dot ≈ ${formatValue(unitPerDot)} units</text>`
      : '';

  const description = describeDiagram(layout);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" width="100%" height="100%" role="graphics-document" aria-label="${escapeXml(description)}" part="svg">
  <title>${escapeXml(layout.sets.map((s) => s.label).join(' / '))} Swarm Diagram</title>
  <desc>${escapeXml(description)}</desc>
  ${bgRect}
  <g class="venny-zones">${faceParts.join('\n')}</g>
  <g class="venny-outlines">${outlineParts.join('\n')}</g>
  <g class="venny-swarm">${dotParts.join('\n')}</g>
  <g class="venny-labels">${labelParts.join('\n')}</g>
  ${scaleBadge}
</svg>`;
}
