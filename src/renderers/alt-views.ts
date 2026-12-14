import { AtomicFace, LayoutResult } from '../core/types';
import { THEMES } from '../core/layout/color';
import { describeDiagram } from '../core/layout/diagnostics';
import { RenderOptions, escapeXml, formatValue } from './types';

/**
 * Alternative High-Dimensional Set Visualizations from the EXACT SAME Venny Data:
 *
 *  1. UpSet Plot (Lex et al., 2014):
 *     - Top: Vertical intersection cardinality bars (clickable/selectable!)
 *     - Bottom-Right: Connected set-membership dot matrix
 *     - Bottom-Left: Horizontal total set-size bars
 *
 *  2. Linear Diagram (Rodgers et al., 2015):
 *     - Parallel horizontal set tracks split into exact proportional columns
 *     - Greedy minimum-breaks column ordering (keeps set segments maximally contiguous!)
 *     - Proven in HCI research to outperform Euler diagrams for cardinality tasks at N >= 4.
 */

export function renderUpSet(layout: LayoutResult, options: RenderOptions = {}): string {
  const theme = THEMES[layout.theme] ?? THEMES.default;
  const w = layout.width;
  const h = layout.height;
  const pad = 20;
  const fontSize = Math.min(13, options.fontSize ?? 12);
  const selected = options.selectedKeys;
  const highlighted = options.highlightedKeys ?? null;
  const hovered = options.hoveredKey ?? null;

  const textCol = layout.dark ? '#f1f5f9' : theme.text;
  const mutedCol = layout.dark ? '#94a3b8' : theme.mutedText;
  const stripeBg = layout.dark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.035)';
  const emptyDot = layout.dark ? '#334155' : '#e2e8f0';
  const activeDot = layout.dark ? '#f8fafc' : '#1e293b';

  const sets = layout.sets;
  const nSets = sets.length;
  const zones = [...layout.faces]
    .filter((f) => f.targetSize > 1e-9)
    .sort((a, b) => b.targetSize - a.targetSize)
    .slice(0, 24);

  const nCols = Math.max(1, zones.length);
  const maxZone = Math.max(1e-9, ...zones.map((z) => z.targetSize));
  const maxSet = Math.max(1e-9, ...sets.map((s) => s.size));

  const leftPanelW = Math.min(180, Math.max(110, w * 0.28));
  const matrixX = leftPanelW + 18;
  const matrixW = Math.max(120, w - matrixX - pad);

  const matrixRowH = Math.min(28, Math.max(16, (h * 0.42) / Math.max(1, nSets)));
  const matrixH = matrixRowH * nSets;
  const matrixY = h - pad - matrixH;

  const barAreaTop = pad + 22;
  const barAreaBottom = matrixY - 16;
  const barAreaH = Math.max(40, barAreaBottom - barAreaTop);

  const colW = matrixW / nCols;
  const barW = Math.min(34, Math.max(8, colW * 0.62));
  const dotR = Math.min(6.5, Math.max(3.5, Math.min(colW, matrixRowH) * 0.27));

  const parts: string[] = [];

  if (theme.background !== 'transparent') {
    parts.push(`<rect width="${w}" height="${h}" fill="${escapeXml(theme.background)}" rx="12"/>`);
  }

  // Title header
  parts.push(
    `<text x="${matrixX}" y="${pad + 8}" fill="${mutedCol}" font-size="${fontSize - 1}" font-weight="600" font-family="${escapeXml(theme.fontFamily)}">Intersection Size (UpSet View)</text>`,
  );
  parts.push(
    `<text x="${leftPanelW - 6}" y="${matrixY - 8}" text-anchor="end" fill="${mutedCol}" font-size="${fontSize - 1}" font-weight="600" font-family="${escapeXml(theme.fontFamily)}">Set Size</text>`,
  );

  // Horizontal set rows + left-side set size bars
  const setBarMaxW = Math.max(30, leftPanelW - 84);
  for (let r = 0; r < nSets; r++) {
    const s = sets[r];
    const ry = matrixY + r * matrixRowH;
    const cy = ry + matrixRowH * 0.5;
    if (r % 2 === 0) {
      parts.push(
        `<rect x="${matrixX - 6}" y="${ry.toFixed(1)}" width="${(matrixW + 12).toFixed(1)}" height="${matrixRowH.toFixed(1)}" rx="4" fill="${stripeBg}"/>`,
      );
    }

    const sw = (s.size / maxSet) * setBarMaxW;
    const bx = leftPanelW - 6 - sw;
    const bh = Math.min(14, matrixRowH * 0.58);
    parts.push(
      `<g class="venny-upset-set" data-set-id="${escapeXml(s.id)}">
        <text x="${(leftPanelW - setBarMaxW - 14).toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="end" dominant-baseline="central" fill="${textCol}" font-size="${(fontSize - 0.5).toFixed(1)}" font-weight="600" font-family="${escapeXml(theme.fontFamily)}">${escapeXml(s.label)}</text>
        <rect x="${bx.toFixed(1)}" y="${(cy - bh * 0.5).toFixed(1)}" width="${Math.max(2, sw).toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${escapeXml(s.color)}"/>
        <text x="${(bx - 4).toFixed(1)}" y="${cy.toFixed(1)}" text-anchor="end" dominant-baseline="central" fill="${mutedCol}" font-size="10" font-family="${escapeXml(theme.fontFamily)}">${formatValue(s.size)}</text>
      </g>`,
    );
  }

  // Baseline under top bars
  parts.push(
    `<line x1="${matrixX - 4}" y1="${barAreaBottom.toFixed(1)}" x2="${(matrixX + matrixW + 4).toFixed(1)}" y2="${barAreaBottom.toFixed(1)}" stroke="${mutedCol}" stroke-opacity="0.3" stroke-width="1"/>`,
  );

  // Columns: top intersection bar + vertical connecting stem + membership dots
  for (let c = 0; c < zones.length; c++) {
    const z = zones[c];
    const cx = matrixX + (c + 0.5) * colW;
    const bh = Math.max(3, (z.targetSize / maxZone) * barAreaH);
    const by = barAreaBottom - bh;

    const isSelected = Boolean(selected?.has(z.key));
    const isHovered = hovered === z.key;
    const isHighlighted = highlighted ? highlighted.has(z.key) : null;
    const dimmed =
      isHighlighted === false ||
      (selected && selected.size > 0 && !isSelected && !isHovered && !highlighted);

    const activeRows: number[] = [];
    for (let r = 0; r < nSets; r++) {
      if (z.sets.includes(sets[r].id)) activeRows.push(r);
    }

    const barColor = isSelected || isHovered ? activeDot : z.color;
    const ariaLabel = `${z.expression}: ${formatValue(z.targetSize)} (${z.percentage.toFixed(1)}%)`;

    const dots: string[] = [];
    if (activeRows.length > 1) {
      const yTop = matrixY + (activeRows[0] + 0.5) * matrixRowH;
      const yBot = matrixY + (activeRows[activeRows.length - 1] + 0.5) * matrixRowH;
      dots.push(
        `<line x1="${cx.toFixed(1)}" y1="${yTop.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yBot.toFixed(1)}" stroke="${activeDot}" stroke-width="2.4" stroke-opacity="${dimmed ? '0.25' : '0.85'}"/>`,
      );
    }
    for (let r = 0; r < nSets; r++) {
      const cy = matrixY + (r + 0.5) * matrixRowH;
      const on = z.sets.includes(sets[r].id);
      dots.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${dotR.toFixed(1)}" fill="${on ? (isSelected ? sets[r].color : activeDot) : emptyDot}" fill-opacity="${on && dimmed ? '0.3' : '1'}"/>`,
      );
    }

    parts.push(
      `<g class="venny-zone${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}${dimmed ? ' is-dimmed' : ''}" data-zone-key="${escapeXml(z.key)}" data-zone-id="${escapeXml(z.id)}" data-sets="${escapeXml(z.sets.join(' '))}" part="zone" role="graphics-object" tabindex="0" aria-label="${escapeXml(ariaLabel)}" aria-selected="${isSelected}">
        <rect x="${(cx - colW * 0.48).toFixed(1)}" y="${barAreaTop.toFixed(1)}" width="${(colW * 0.96).toFixed(1)}" height="${(h - pad - barAreaTop).toFixed(1)}" fill="${isHovered || isSelected ? stripeBg : 'transparent'}" rx="4"/>
        <rect class="venny-zone-path" x="${(cx - barW * 0.5).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3.5" fill="${escapeXml(barColor)}" fill-opacity="${dimmed ? '0.25' : '0.92'}" stroke="${isSelected ? activeDot : 'none'}" stroke-width="${isSelected ? 2 : 0}"/>
        <text x="${cx.toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" fill="${textCol}" font-size="10.5" font-weight="600" font-family="${escapeXml(theme.fontFamily)}" opacity="${dimmed ? '0.35' : '1'}">${formatValue(z.targetSize)}</text>
        ${dots.join('')}
      </g>`,
    );
  }

  const description = describeDiagram(layout);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="100%" height="100%" role="graphics-document" aria-label="${escapeXml(description)}" part="svg">
  <title>${escapeXml(layout.sets.map((s) => s.label).join(' / '))} UpSet Plot</title>
  <desc>${escapeXml(description)}</desc>
  ${parts.join('\n')}
</svg>`;
}

/**
 * Greedy minimum-breaks column ordering for Linear Diagrams (Gray-code-inspired heuristic):
 * places intersections adjacent when they share the most sets so horizontal bars stay continuous!
 */
function orderLinearColumns(zones: readonly AtomicFace[]): AtomicFace[] {
  if (zones.length <= 2) return [...zones];
  const remaining = [...zones].sort((a, b) => b.targetSize - a.targetSize);
  const ordered: AtomicFace[] = [remaining.shift()!];

  while (remaining.length > 0) {
    const prev = ordered[ordered.length - 1];
    const prevSet = new Set(prev.sets);
    let bestIdx = 0;
    let bestScore = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      let shared = 0;
      for (const s of cand.sets) if (prevSet.has(s)) shared++;
      const transitions = prev.sets.length + cand.sets.length - 2 * shared;
      const score = shared * 3 - transitions + cand.targetSize * 1e-4;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    ordered.push(remaining.splice(bestIdx, 1)[0]);
  }
  return ordered;
}

export function renderLinearDiagram(layout: LayoutResult, options: RenderOptions = {}): string {
  const theme = THEMES[layout.theme] ?? THEMES.default;
  const w = layout.width;
  const h = layout.height;
  const pad = 20;
  const fontSize = Math.min(13, options.fontSize ?? 12.5);
  const selected = options.selectedKeys;
  const highlighted = options.highlightedKeys ?? null;
  const hovered = options.hoveredKey ?? null;

  const textCol = layout.dark ? '#f1f5f9' : theme.text;
  const mutedCol = layout.dark ? '#94a3b8' : theme.mutedText;
  const guideCol = layout.dark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.08)';

  const sets = layout.sets;
  const nSets = Math.max(1, sets.length);
  const zones = orderLinearColumns(layout.faces.filter((f) => f.targetSize > 1e-9));
  const totalSize = Math.max(1e-9, zones.reduce((acc, z) => acc + z.targetSize, 0));

  const labelColW = Math.min(130, Math.max(85, w * 0.2));
  const trackX = labelColW + 14;
  const trackW = Math.max(120, w - trackX - pad);
  const topY = pad + 34;
  const trackH = Math.max(60, h - topY - pad - 18);
  const rowH = trackH / nSets;
  const barH = Math.min(26, Math.max(10, rowH * 0.56));

  const parts: string[] = [];
  if (theme.background !== 'transparent') {
    parts.push(`<rect width="${w}" height="${h}" fill="${escapeXml(theme.background)}" rx="12"/>`);
  }

  parts.push(
    `<text x="${trackX}" y="${pad + 8}" fill="${mutedCol}" font-size="${fontSize - 1}" font-weight="600" font-family="${escapeXml(theme.fontFamily)}">Linear Set Diagram (Width ∝ Region Size)</text>`,
  );

  // Set row labels + faint guide tracks
  for (let r = 0; r < sets.length; r++) {
    const s = sets[r];
    const cy = topY + (r + 0.5) * rowH;
    parts.push(
      `<text x="${labelColW}" y="${cy.toFixed(1)}" text-anchor="end" dominant-baseline="central" fill="${textCol}" font-size="${fontSize.toFixed(1)}" font-weight="600" font-family="${escapeXml(theme.fontFamily)}">${escapeXml(s.label)}</text>`,
    );
    parts.push(
      `<line x1="${trackX}" y1="${cy.toFixed(1)}" x2="${(trackX + trackW).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${guideCol}" stroke-width="1.5" stroke-dasharray="3 3"/>`,
    );
  }

  // Proportional columns
  let curX = trackX;
  for (const z of zones) {
    const cw = Math.max(4, (z.targetSize / totalSize) * trackW);
    const isSelected = Boolean(selected?.has(z.key));
    const isHovered = hovered === z.key;
    const isHighlighted = highlighted ? highlighted.has(z.key) : null;
    const dimmed =
      isHighlighted === false ||
      (selected && selected.size > 0 && !isSelected && !isHovered && !highlighted);

    const colBars: string[] = [];
    for (let r = 0; r < sets.length; r++) {
      if (!z.sets.includes(sets[r].id)) continue;
      const cy = topY + (r + 0.5) * rowH;
      colBars.push(
        `<rect x="${(curX + 0.8).toFixed(1)}" y="${(cy - barH * 0.5).toFixed(1)}" width="${Math.max(2, cw - 1.6).toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${escapeXml(sets[r].color)}" fill-opacity="${dimmed ? '0.24' : '0.9'}"/>`,
      );
    }

    const ariaLabel = `${z.expression}: ${formatValue(z.targetSize)} (${z.percentage.toFixed(1)}%)`;
    parts.push(
      `<g class="venny-zone${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}${dimmed ? ' is-dimmed' : ''}" data-zone-key="${escapeXml(z.key)}" data-zone-id="${escapeXml(z.id)}" data-sets="${escapeXml(z.sets.join(' '))}" part="zone" role="graphics-object" tabindex="0" aria-label="${escapeXml(ariaLabel)}" aria-selected="${isSelected}">
        <rect class="venny-zone-path" x="${curX.toFixed(1)}" y="${(topY - 14).toFixed(1)}" width="${cw.toFixed(1)}" height="${(trackH + 18).toFixed(1)}" fill="${isSelected || isHovered ? guideCol : 'transparent'}" stroke="${isSelected ? textCol : guideCol}" stroke-width="${isSelected ? 1.5 : 0.7}"/>
        ${cw >= 20 ? `<text x="${(curX + cw * 0.5).toFixed(1)}" y="${(topY - 4).toFixed(1)}" text-anchor="middle" fill="${textCol}" font-size="10.5" font-weight="600" font-family="${escapeXml(theme.fontFamily)}" opacity="${dimmed ? '0.35' : '1'}">${formatValue(z.targetSize)}</text>` : ''}
        ${colBars.join('')}
      </g>`,
    );

    curX += cw;
  }

  const description = describeDiagram(layout);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="100%" height="100%" role="graphics-document" aria-label="${escapeXml(description)}" part="svg">
  <title>${escapeXml(layout.sets.map((s) => s.label).join(' / '))} Linear Set Diagram</title>
  <desc>${escapeXml(description)}</desc>
  ${parts.join('\n')}
</svg>`;
}
