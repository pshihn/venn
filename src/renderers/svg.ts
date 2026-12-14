import { AtomicFace, LayoutResult, PatternKind, Point } from '../core/types';
import { THEMES, autoContrastText, sampleColorRamp } from '../core/layout/color';
import { describeDiagram } from '../core/layout/diagnostics';
import { RenderOptions, escapeXml, formatValue } from './types';

function makePatternDef(id: string, kind: PatternKind, strokeColor: string): string {
  if (kind === 'none') return '';
  const stroke = escapeXml(strokeColor);
  switch (kind) {
    case 'stripes':
      return `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="8" stroke="${stroke}" stroke-width="2.2" stroke-opacity="0.45"/>
      </pattern>`;
    case 'stripes-rev':
      return `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
        <line x1="0" y1="0" x2="0" y2="8" stroke="${stroke}" stroke-width="2.2" stroke-opacity="0.45"/>
      </pattern>`;
    case 'crosshatch':
      return `<pattern id="${id}" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="9" stroke="${stroke}" stroke-width="1.6" stroke-opacity="0.4"/>
        <line x1="0" y1="0" x2="9" y2="0" stroke="${stroke}" stroke-width="1.6" stroke-opacity="0.4"/>
      </pattern>`;
    case 'dots':
      return `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse">
        <circle cx="4" cy="4" r="1.5" fill="${stroke}" fill-opacity="0.45"/>
      </pattern>`;
    case 'grid':
      return `<pattern id="${id}" width="10" height="10" patternUnits="userSpaceOnUse">
        <path d="M 10 0 L 0 0 0 10" fill="none" stroke="${stroke}" stroke-width="1.2" stroke-opacity="0.38"/>
      </pattern>`;
  }
}

export function computeExplodeOffset(
  face: AtomicFace,
  center: Point,
  distance: number,
): Point {
  const dx = face.centroid.x - center.x;
  const dy = face.centroid.y - center.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return { x: 0, y: 0 };
  return {
    x: (dx / len) * distance,
    y: (dy / len) * distance,
  };
}

export function getDiagramCenter(layout: LayoutResult): Point {
  if (layout.faces.length === 0) return { x: layout.width * 0.5, y: layout.height * 0.5 };
  let sx = 0;
  let sy = 0;
  let wSum = 0;
  for (const f of layout.faces) {
    const w = Math.max(1, f.area);
    sx += f.centroid.x * w;
    sy += f.centroid.y * w;
    wSum += w;
  }
  return { x: sx / wSum, y: sy / wSum };
}

export function buildFaceLabelLines(
  face: AtomicFace,
  layout: LayoutResult,
  options: RenderOptions,
  conditionedDenom: number | null,
): string[] {
  const lines: string[] = [];
  const labelMap = new Map(layout.sets.map((s) => [s.id, s.label]));

  if (face.label) {
    lines.push(face.label);
  } else if (face.sets.length === 1) {
    lines.push(labelMap.get(face.sets[0]) ?? face.sets[0]);
  }

  const metricParts: string[] = [];
  if (options.showCounts && face.targetSize > 0) {
    metricParts.push(formatValue(face.targetSize));
  }
  if (conditionedDenom !== null) {
    if (options.conditionOn && face.sets.includes(options.conditionOn) && face.targetSize > 0) {
      const p = (face.targetSize / Math.max(1e-9, conditionedDenom)) * 100;
      metricParts.push(`P=${p.toFixed(1)}%`);
    }
  } else if ((options.showPercent || layout.mode === 'probability') && face.targetSize > 0) {
    metricParts.push(`${face.percentage.toFixed(1)}%`);
  }

  if (metricParts.length > 0) {
    lines.push(metricParts.join(' · '));
  }
  return lines;
}

/**
 * Pure, self-contained, WCAG-accessible SVG renderer for Venny v2!
 * Supports atomic faces, patterns, perceptual/pigment/choropleth colors, exploded view,
 * Bayesian conditioning, diagnostics error overlay, curved leader callouts, and edit handles.
 */
export function renderSvg(layout: LayoutResult, options: RenderOptions = {}): string {
  const theme = THEMES[layout.theme] ?? THEMES.default;
  const prefix = options.idPrefix ?? 'venny';
  const showLabels = options.showLabels !== false;
  const exploded = Boolean(options.exploded);
  const explodeDist = options.explodeDistance ?? 14;
  const fontSize = options.fontSize ?? 13.5;
  const selected = options.selectedKeys;
  const highlighted = options.highlightedKeys ?? null;
  const hovered = options.hoveredKey ?? null;
  const conditionOn = options.conditionOn ?? layout.conditionOn ?? null;

  const conditionedSet = conditionOn
    ? layout.data.sets.find((s) => s.id === conditionOn)
    : undefined;
  const conditionedDenom = conditionedSet && conditionedSet.size > 0 ? conditionedSet.size : null;

  const diagCenter = getDiagramCenter(layout);
  const residualsByKey = new Map(layout.diagnostics.residuals.map((r) => [r.key, r]));

  // Build SVG <defs> (patterns & glow filter)
  const defs: string[] = [];
  const usedPatterns = new Map<string, string>();
  const defaultPatterns: PatternKind[] = ['stripes', 'dots', 'crosshatch', 'stripes-rev', 'grid'];

  const getPatternId = (kind: PatternKind, strokeCol: string): string | null => {
    if (kind === 'none') return null;
    const key = `${kind}:${strokeCol}`;
    let pid = usedPatterns.get(key);
    if (!pid) {
      pid = `${prefix}-pat-${usedPatterns.size}`;
      usedPatterns.set(key, pid);
      defs.push(makePatternDef(pid, kind, strokeCol));
    }
    return pid;
  };

  defs.push(
    `<filter id="${prefix}-glow" x="-15%" y="-15%" width="130%" height="130%">
      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#0f172a" flood-opacity="0.22"/>
    </filter>`,
  );

  // Background & Blueprint subtle grid
  const bgParts: string[] = [];
  if (theme.background !== 'transparent') {
    bgParts.push(
      `<rect width="${layout.width}" height="${layout.height}" fill="${escapeXml(theme.background)}" rx="12"/>`,
    );
  }
  if (layout.theme === 'blueprint') {
    const gridId = `${prefix}-bp-grid`;
    defs.push(
      `<pattern id="${gridId}" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#38bdf8" stroke-opacity="0.14" stroke-width="0.8"/>
      </pattern>`,
    );
    bgParts.push(
      `<rect width="${layout.width}" height="${layout.height}" fill="url(#${gridId})" rx="12"/>`,
    );
  }

  // Universe box (for complement or probability mode)
  const universeParts: string[] = [];
  if (layout.universeBox) {
    const ub = layout.universeBox;
    const b = ub.bounds;
    const strokeCol = layout.dark ? '#64748b' : '#94a3b8';
    const textCol = layout.dark ? '#cbd5e1' : '#475569';
    universeParts.push(
      `<g class="venny-universe" part="universe" role="graphics-object" aria-label="${escapeXml(ub.label)}: outside sets ${formatValue(ub.complementSize)} (${ub.complementPercent.toFixed(1)}%)">
        <rect x="${b.minX.toFixed(1)}" y="${b.minY.toFixed(1)}" width="${b.width.toFixed(1)}" height="${b.height.toFixed(1)}" rx="10" fill="none" stroke="${strokeCol}" stroke-width="1.5" stroke-dasharray="6 4"/>
        <text x="${(b.minX + 10).toFixed(1)}" y="${(b.minY + 18).toFixed(1)}" fill="${textCol}" font-size="${(fontSize * 0.85).toFixed(1)}" font-weight="600" font-family="${escapeXml(theme.fontFamily)}">${escapeXml(ub.label)} (U = ${formatValue(layout.data.universeSize)})</text>
        <text x="${(b.maxX - 10).toFixed(1)}" y="${(b.maxY - 10).toFixed(1)}" text-anchor="end" fill="${textCol}" font-size="${(fontSize * 0.82).toFixed(1)}" font-family="${escapeXml(theme.fontFamily)}">Outside: ${formatValue(ub.complementSize)} (${ub.complementPercent.toFixed(1)}%)</text>
      </g>`,
    );
  }

  // Atomic disjoint faces
  const faceParts: string[] = [];
  const labelParts: string[] = [];
  const leaderParts: string[] = [];

  for (let i = 0; i < layout.faces.length; i++) {
    const f = layout.faces[i];
    const isSelected = Boolean(selected?.has(f.key));
    const isHovered = hovered === f.key;
    const isHighlighted = highlighted ? highlighted.has(f.key) : null;
    const outsideCondition = Boolean(conditionOn && !f.sets.includes(conditionOn));

    const dimmed =
      outsideCondition ||
      (isHighlighted === false) ||
      (selected && selected.size > 0 && !isSelected && !isHovered && !highlighted);

    let fillColor = f.color;
    let fillOpacity = f.isPhantom ? 0.12 : 0.92;

    if (options.showDiagnosticsOverlay) {
      const res = residualsByKey.get(f.key);
      if (res) {
        const normErr = Math.max(-1, Math.min(1, res.error / Math.max(1e-6, layout.data.totalSize * 0.12)));
        fillColor = sampleColorRamp((normErr + 1) * 0.5, ['#2563eb', '#f8fafc', '#dc2626']);
        fillOpacity = 0.88;
      }
    }

    if (dimmed) fillOpacity *= 0.24;
    if (isHovered) fillOpacity = Math.min(1, fillOpacity + 0.08);

    const offset = exploded ? computeExplodeOffset(f, diagCenter, explodeDist) : { x: 0, y: 0 };
    const transformAttr =
      exploded && (Math.abs(offset.x) > 0.1 || Math.abs(offset.y) > 0.1)
        ? ` transform="translate(${offset.x.toFixed(2)}, ${offset.y.toFixed(2)})"`
        : '';

    const strokeCol = isSelected
      ? layout.dark
        ? '#f8fafc'
        : '#0f172a'
      : isHovered || isHighlighted === true
        ? layout.dark
          ? '#ffffff'
          : '#1e293b'
        : exploded
          ? theme.stroke
          : 'none';
    const strokeW = isSelected ? 2.8 : isHovered || isHighlighted === true ? 2.2 : exploded ? 1.5 : 0;

    const ariaLabel = `${f.expression}: ${formatValue(f.targetSize)} (${f.percentage.toFixed(1)}%)${f.items.length ? `, ${f.items.length} items` : ''}`;
    const safePartKey = f.key.toLowerCase().replace(/[^a-z0-9_-]/g, '-');

    const activePattern: PatternKind =
      f.pattern !== 'none'
        ? f.pattern
        : options.showPatterns
          ? defaultPatterns[i % defaultPatterns.length]
          : 'none';
    const patId = getPatternId(activePattern, autoContrastText(fillColor));

    faceParts.push(
      `<g class="venny-zone${isSelected ? ' is-selected' : ''}${isHovered ? ' is-hovered' : ''}${dimmed ? ' is-dimmed' : ''}" data-zone-key="${escapeXml(f.key)}" data-zone-id="${escapeXml(f.id)}" data-sets="${escapeXml(f.sets.join(' '))}" part="zone zone-${safePartKey}" role="graphics-object" tabindex="0" aria-label="${escapeXml(ariaLabel)}" aria-selected="${isSelected}"${transformAttr}>
        <path class="venny-zone-path" d="${f.path}" fill="${escapeXml(fillColor)}" fill-opacity="${fillOpacity.toFixed(3)}" fill-rule="evenodd" stroke="${escapeXml(strokeCol)}" stroke-width="${strokeW}" stroke-linejoin="round"${isSelected || isHighlighted === true ? ` filter="url(#${prefix}-glow)"` : ''}/>
        ${patId ? `<path d="${f.path}" fill="url(#${patId})" fill-rule="evenodd" pointer-events="none"/>` : ''}
      </g>`,
    );

    // Render zone labels & curved leader callouts
    if (showLabels && (!f.isPhantom || f.label || options.showDiagnosticsOverlay)) {
      let lines = buildFaceLabelLines(f, layout, options, conditionedDenom);
      if (options.showDiagnosticsOverlay) {
        const res = residualsByKey.get(f.key);
        if (res && Math.abs(res.error) > 0.05) {
          const sign = res.error > 0 ? '+' : '';
          lines = [f.label ?? f.key, `${sign}${formatValue(res.error)}`];
        }
      }

      if (lines.length > 0 && !outsideCondition) {
        const anchor = f.labelAnchor;
        const textColor = options.showDiagnosticsOverlay
          ? autoContrastText(fillColor)
          : f.textColor;

        if (anchor.fitsInside || !anchor.external) {
          const lx = anchor.x + offset.x;
          const ly = anchor.y + offset.y;
          const dynSize =
            anchor.maxWidth > 0 && anchor.maxWidth < 60
              ? Math.max(9.5, fontSize * (anchor.maxWidth / 60))
              : fontSize;
          const lineH = dynSize * 1.2;
          const startY = ly - ((lines.length - 1) * lineH) * 0.5;
          const halo = layout.dark ? 'rgba(15,23,42,0.55)' : 'rgba(255,255,255,0.45)';

          labelParts.push(
            `<text class="venny-label" part="label label-${safePartKey}" data-zone-key="${escapeXml(f.key)}" x="${lx.toFixed(1)}" y="${startY.toFixed(1)}" text-anchor="middle" dominant-baseline="central" fill="${escapeXml(textColor)}" font-size="${dynSize.toFixed(1)}" font-weight="${f.sets.length === 1 ? '600' : '500'}" font-family="${escapeXml(theme.fontFamily)}" paint-order="stroke" stroke="${halo}" stroke-width="2.2" stroke-linejoin="round" opacity="${dimmed ? '0.35' : '1'}" pointer-events="none">
              ${lines
                .map(
                  (line, li) =>
                    `<tspan x="${lx.toFixed(1)}" dy="${li === 0 ? 0 : lineH.toFixed(1)}"${li > 0 ? ` font-size="${(dynSize * 0.85).toFixed(1)}" font-weight="400" opacity="0.88"` : ''}>${escapeXml(line)}</tspan>`,
                )
                .join('')}
            </text>`,
          );
        } else if (anchor.external) {
          const ext = anchor.external;
          const leaderCol = layout.dark ? '#94a3b8' : '#64748b';
          const extTextCol = layout.dark ? '#e2e8f0' : theme.text;
          leaderParts.push(
            `<g class="venny-callout" part="leader" pointer-events="none" opacity="${dimmed ? '0.3' : '0.92'}">
              <circle cx="${(anchor.x + offset.x).toFixed(1)}" cy="${(anchor.y + offset.y).toFixed(1)}" r="2.5" fill="${leaderCol}"/>
              <path d="${ext.leaderPath}" fill="none" stroke="${leaderCol}" stroke-width="1.2" stroke-dasharray="3 2"/>
              <text x="${ext.x.toFixed(1)}" y="${ext.y.toFixed(1)}" text-anchor="${ext.align}" dominant-baseline="central" fill="${escapeXml(extTextCol)}" font-size="${(fontSize * 0.86).toFixed(1)}" font-weight="500" font-family="${escapeXml(theme.fontFamily)}">${escapeXml(lines.join(' · '))}</text>
            </g>`,
          );
        }
      }
    }
  }

  // Crisp Set Contour Outlines (skip when exploded so atomic shards read cleanly!)
  const setOutlineParts: string[] = [];
  if (!exploded) {
    for (const s of layout.sets) {
      const safeSetPart = s.id.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
      const isCond = conditionOn === s.id;
      const strokeW = isCond ? theme.strokeWidth + 1.4 : theme.strokeWidth;
      const strokeOpacity = conditionOn && !isCond ? 0.32 : 0.92;

      setOutlineParts.push(
        `<path class="venny-set-outline" data-set-id="${escapeXml(s.id)}" part="set set-${safeSetPart}" d="${s.path}" fill="none" stroke="${escapeXml(s.strokeColor)}" stroke-width="${strokeW}" stroke-opacity="${strokeOpacity}" pointer-events="none"/>`,
      );
    }
  }

  // Direct Manipulation Edit Handles (for `editable` Reverse-Venn drag & rim resize!)
  const handleParts: string[] = [];
  if (options.editable) {
    for (const s of layout.sets) {
      if (s.shape.kind === 'circle' || s.shape.kind === 'ellipse') {
        const cx = s.shape.x;
        const cy = s.shape.y;
        const rimX = s.shape.kind === 'circle' ? cx + s.shape.r : cx + s.shape.rx * Math.cos(s.shape.rotation);
        const rimY = s.shape.kind === 'circle' ? cy : cy + s.shape.rx * Math.sin(s.shape.rotation);

        handleParts.push(
          `<g class="venny-edit-handles" data-set-id="${escapeXml(s.id)}">
            <circle class="venny-drag-center" data-handle="move" data-set-id="${escapeXml(s.id)}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7" fill="${escapeXml(s.color)}" stroke="#ffffff" stroke-width="2" style="cursor:grab"/>
            <circle class="venny-drag-rim" data-handle="resize" data-set-id="${escapeXml(s.id)}" cx="${rimX.toFixed(1)}" cy="${rimY.toFixed(1)}" r="5.5" fill="#ffffff" stroke="${escapeXml(s.strokeColor)}" stroke-width="2" style="cursor:ew-resize"/>
          </g>`,
        );
      }
    }
  }

  // Optional Choropleth legend bar
  const legendParts: string[] = [];
  if (layout.blend === 'choropleth') {
    const metrics = layout.faces
      .map((f) => f.metric)
      .filter((m): m is number => typeof m === 'number' && Number.isFinite(m));
    if (metrics.length > 0) {
      const minM = Math.min(...metrics);
      const maxM = Math.max(...metrics);
      const gradId = `${prefix}-choro-grad`;
      defs.push(
        `<linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#e0f2fe"/>
          <stop offset="50%" stop-color="#38bdf8"/>
          <stop offset="100%" stop-color="#0369a1"/>
        </linearGradient>`,
      );
      const lw = 120;
      const lx = layout.width - lw - 16;
      const ly = layout.height - 22;
      const tc = layout.dark ? '#cbd5e1' : '#475569';
      legendParts.push(
        `<g class="venny-legend" part="legend">
          <rect x="${lx}" y="${ly}" width="${lw}" height="8" rx="4" fill="url(#${gradId})"/>
          <text x="${lx}" y="${ly - 4}" fill="${tc}" font-size="10" font-family="${escapeXml(theme.fontFamily)}">${formatValue(minM)}</text>
          <text x="${lx + lw}" y="${ly - 4}" text-anchor="end" fill="${tc}" font-size="10" font-family="${escapeXml(theme.fontFamily)}">${formatValue(maxM)}</text>
        </g>`,
      );
    }
  }

  // Conditioned Probability Header Badge
  const condParts: string[] = [];
  if (conditionOn && conditionedSet) {
    const badgeBg = layout.dark ? '#1e293b' : '#f1f5f9';
    const badgeText = layout.dark ? '#f8fafc' : '#0f172a';
    condParts.push(
      `<g class="venny-condition-badge" part="badge">
        <rect x="12" y="10" width="210" height="24" rx="12" fill="${badgeBg}" stroke="${escapeXml(theme.mutedText)}" stroke-opacity="0.3"/>
        <text x="24" y="22" dominant-baseline="central" fill="${badgeText}" font-size="11.5" font-weight="600" font-family="${escapeXml(theme.fontFamily)}">Conditioned on ${escapeXml(conditionedSet.label)} (n=${formatValue(conditionedSet.size)})</text>
      </g>`,
    );
  }

  const description = describeDiagram(layout);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" width="100%" height="100%" role="graphics-document" aria-label="${escapeXml(description)}" part="svg">
  <title>${escapeXml(layout.sets.map((s) => s.label).join(' / '))} Diagram</title>
  <desc>${escapeXml(description)}</desc>
  <defs>${defs.join('\n')}</defs>
  ${bgParts.join('\n')}
  ${universeParts.join('\n')}
  <g class="venny-zones">${faceParts.join('\n')}</g>
  <g class="venny-outlines">${setOutlineParts.join('\n')}</g>
  <g class="venny-leaders">${leaderParts.join('\n')}</g>
  <g class="venny-labels">${labelParts.join('\n')}</g>
  <g class="venny-handles">${handleParts.join('\n')}</g>
  ${legendParts.join('\n')}
  ${condParts.join('\n')}
</svg>`;
}
