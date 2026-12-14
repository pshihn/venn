import {
  AtomicFace,
  BlendMode,
  Bounds,
  CircleGeometry,
  DiagramMode,
  EllipseGeometry,
  LaidOutSet,
  LayoutOptions,
  LayoutResult,
  Point,
  ShapeGeometry,
  ShapeKind,
  ThemeName,
  VennInput,
  ViewKind,
  canonicalKey,
} from '../types';
import { normalizeInput } from '../input';
import { formatZoneExpression } from '../boolean';
import { CircleRaw } from '../geometry/circle';
import { EllipseRaw, ellipsePointAt } from '../geometry/ellipse';
import { generateVennTemplate } from '../geometry/templates';
import { buildGeneralShapeArrangement, shapeToSvgPath } from '../geometry/arrangement';
import { computeCircleBounds, packComponentBounds, splitIntoComponents } from '../solver/init';
import { solveCircleComponent } from '../solver/circle-solver';
import { solveEllipseComponent } from '../solver/ellipse-solver';
import { OrganicCell, solveOrganicLayout } from '../solver/organic-solver';
import { CalloutItem, findOptimalLabelAnchor, routeExternalCallouts } from './polylabel';
import {
  THEMES,
  autoContrastText,
  darkenHex,
  getSetColor,
  mixZoneColor,
  sampleColorRamp,
} from './color';
import { computeDiagnostics, computePairwiseStats } from './diagnostics';

function shapeBounds(s: ShapeGeometry): Bounds {
  if (s.kind === 'circle') {
    return {
      minX: s.x - s.r,
      minY: s.y - s.r,
      maxX: s.x + s.r,
      maxY: s.y + s.r,
      width: 2 * s.r,
      height: 2 * s.r,
    };
  }
  if (s.kind === 'ellipse') {
    // Exact bounding box of a rotated ellipse!
    const c = Math.cos(s.rotation);
    const sn = Math.sin(s.rotation);
    const halfW = Math.hypot(s.rx * c, s.ry * sn);
    const halfH = Math.hypot(s.rx * sn, s.ry * c);
    return {
      minX: s.x - halfW,
      minY: s.y - halfH,
      maxX: s.x + halfW,
      maxY: s.y + halfH,
      width: 2 * halfW,
      height: 2 * halfH,
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of s.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function unionBounds(list: readonly Bounds[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of list) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function transformShape(s: ShapeGeometry, scale: number, tx: number, ty: number): ShapeGeometry {
  if (s.kind === 'circle') {
    return { kind: 'circle', id: s.id, x: s.x * scale + tx, y: s.y * scale + ty, r: s.r * scale };
  }
  if (s.kind === 'ellipse') {
    return {
      kind: 'ellipse',
      id: s.id,
      x: s.x * scale + tx,
      y: s.y * scale + ty,
      rx: s.rx * scale,
      ry: s.ry * scale,
      rotation: s.rotation,
    };
  }
  const pts = s.points.map((p) => ({ x: p.x * scale + tx, y: p.y * scale + ty }));
  // Re-emit crisp path in transformed coords
  let path: string;
  if (s.smooth) {
    const n = pts.length;
    const segs: string[] = [`M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`];
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      const p3 = pts[(i + 2) % n];
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      segs.push(
        `C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)} ${cp2x.toFixed(2)} ${cp2y.toFixed(2)} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
      );
    }
    segs.push('Z');
    path = segs.join(' ');
  } else {
    path =
      `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)} ` +
      pts
        .slice(1)
        .map((p) => `L ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
        .join(' ') +
      ' Z';
  }
  return { kind: 'polygon', id: s.id, points: pts, smooth: s.smooth, path };
}

function fitShapesToViewport(
  shapes: readonly ShapeGeometry[],
  width: number,
  height: number,
  padding: number,
): { shapes: ShapeGeometry[]; bounds: Bounds } {
  if (shapes.length === 0) {
    return {
      shapes: [],
      bounds: { minX: padding, minY: padding, maxX: width - padding, maxY: height - padding, width: width - 2 * padding, height: height - 2 * padding },
    };
  }
  const rawBounds = unionBounds(shapes.map(shapeBounds));
  const availW = Math.max(20, width - 2 * padding);
  const availH = Math.max(20, height - 2 * padding);
  const scale = Math.min(
    availW / Math.max(1e-6, rawBounds.width),
    availH / Math.max(1e-6, rawBounds.height),
  );
  const scaledW = rawBounds.width * scale;
  const scaledH = rawBounds.height * scale;
  const tx = padding + (availW - scaledW) * 0.5 - rawBounds.minX * scale;
  const ty = padding + (availH - scaledH) * 0.5 - rawBounds.minY * scale;

  const fitted = shapes.map((s) => transformShape(s, scale, tx, ty));
  return { shapes: fitted, bounds: unionBounds(fitted.map(shapeBounds)) };
}

function sampleShapeOutline(s: ShapeGeometry, segments = 48): Point[] {
  if (s.kind === 'polygon') return s.points;
  const e: EllipseRaw =
    s.kind === 'circle'
      ? { x: s.x, y: s.y, rx: s.r, ry: s.r, rotation: 0 }
      : { x: s.x, y: s.y, rx: s.rx, ry: s.ry, rotation: s.rotation };
  const pts: Point[] = [];
  for (let i = 0; i < segments; i++) {
    pts.push(ellipsePointAt(e, (Math.PI * 2 * i) / segments));
  }
  return pts;
}

/**
 * Main Headless Venny v2 Layout Orchestrator!
 *
 * Accepts raw VennInput (sets, zones, records, exclusive/inclusive/items) and produces a complete
 * LayoutResult with shapes, exact DCEL atomic faces, aspect-aware label placements + leader callouts,
 * perceptual colors, pairwise stats, and goodness-of-fit diagnostics.
 */
export function layoutVenn(input: VennInput, options: LayoutOptions = {}): LayoutResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const data = normalizeInput(input);

  const width = options.width ?? 640;
  const height = options.height ?? 420;
  const mode: DiagramMode = options.mode ?? 'euler';
  const themeName: ThemeName = options.theme ?? 'default';
  const theme = THEMES[themeName] ?? THEMES.default;
  const dark =
    options.dark ?? (themeName === 'blueprint' || themeName === 'chalkboard');
  const blend: BlendMode = options.blend ?? (dark ? 'screen' : 'pigment');
  const requestedView: ViewKind = options.view ?? 'auto';
  const requestedShape: ShapeKind = options.shape ?? 'auto';
  const fontSize = options.fontSize ?? 14;

  // Reserve room for universe box if present or in probability mode
  const showUniverse = data.complementSize > 0 || mode === 'probability';
  const basePadding = options.padding ?? 32;
  const innerPadding = showUniverse ? basePadding + 24 : basePadding;

  // Resolve set colors
  const setColorMap = new Map<string, string>();
  const setLabelMap = new Map<string, string>();
  data.sets.forEach((s, idx) => {
    const col =
      s.color ?? getSetColor(idx, data.sets.length, themeName, options.palette, dark);
    setColorMap.set(s.id, col);
    setLabelMap.set(s.id, s.label);
  });

  const pairwiseStats = computePairwiseStats(data);

  // Fast exit if requested view is explicitly linear or upset (skip geometric solver!)
  if (requestedView === 'linear' || requestedView === 'upset') {
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return buildAltViewResult({
      data,
      width,
      height,
      padding: basePadding,
      viewUsed: requestedView,
      mode,
      themeName,
      blend,
      dark,
      setColorMap,
      pairwiseStats,
      conditionOn: options.conditionOn,
      solveTimeMs: t1 - t0,
    });
  }

  // Decide concrete geometry primitive
  let shapeUsed: Exclude<ShapeKind, 'auto'>;
  if (mode === 'venn') {
    shapeUsed = 'template';
  } else if (requestedShape !== 'auto') {
    shapeUsed = requestedShape;
  } else {
    // Smart auto-selection: circles for <= 3 sets (auto-upgraded to ellipse below if stress > 0.015),
    // ellipses for 4-5 sets, organic for 6+ if diagram view is forced
    shapeUsed = data.sets.length <= 3 ? 'circle' : data.sets.length <= 5 ? 'ellipse' : 'organic';
  }

  let finalShapes: ShapeGeometry[] = [];
  let diagramBounds: Bounds = {
    minX: innerPadding,
    minY: innerPadding,
    maxX: width - innerPadding,
    maxY: height - innerPadding,
    width: width - 2 * innerPadding,
    height: height - 2 * innerPadding,
  };
  let totalIterations = 0;
  let organicCells: OrganicCell[] | null = null;

  const solveCirclesOrEllipses = (
    kind: 'circle' | 'ellipse',
  ): { shapes: ShapeGeometry[]; bounds: Bounds; iterations: number } => {
    const comps = splitIntoComponents(data);
    const compShapes: ShapeGeometry[][] = [];
    const compBoxes: Bounds[] = [];
    let iters = 0;

    for (const comp of comps) {
      if (kind === 'circle') {
        const warm = new Map<string, CircleRaw>();
        if (options.warmStart) {
          for (const [id, sh] of options.warmStart.entries()) {
            if (sh.kind === 'circle') warm.set(id, { x: sh.x, y: sh.y, r: sh.r });
          }
        }
        const res = solveCircleComponent(comp, {
          loss: options.loss,
          maxIterations: options.maxIterations,
          seed: options.seed,
          restarts: options.restarts,
          orientation: options.orientation,
          warmStart: warm.size > 0 ? warm : undefined,
        });
        iters += res.iterations;
        const geoms: CircleGeometry[] = res.circles.map((c, idx) => ({
          kind: 'circle',
          id: comp.setIds[idx],
          x: c.x,
          y: c.y,
          r: c.r,
        }));
        compShapes.push(geoms);
        compBoxes.push(computeCircleBounds(res.circles));
      } else {
        const warm = new Map<string, EllipseRaw>();
        if (options.warmStart) {
          for (const [id, sh] of options.warmStart.entries()) {
            if (sh.kind === 'ellipse') {
              warm.set(id, { x: sh.x, y: sh.y, rx: sh.rx, ry: sh.ry, rotation: sh.rotation });
            } else if (sh.kind === 'circle') {
              warm.set(id, { x: sh.x, y: sh.y, rx: sh.r, ry: sh.r, rotation: 0 });
            }
          }
        }
        const res = solveEllipseComponent(comp, {
          loss: options.loss,
          maxIterations: options.maxIterations,
          seed: options.seed,
          warmStart: warm.size > 0 ? warm : undefined,
        });
        iters += res.iterations;
        const geoms: EllipseGeometry[] = res.ellipses.map((e, idx) => ({
          kind: 'ellipse',
          id: comp.setIds[idx],
          x: e.x,
          y: e.y,
          rx: e.rx,
          ry: e.ry,
          rotation: e.rotation,
        }));
        compShapes.push(geoms);
        compBoxes.push(unionBounds(geoms.map(shapeBounds)));
      }
    }

    // Pack independent connected components to match viewport aspect ratio
    const availAspect = (width - 2 * innerPadding) / Math.max(1, height - 2 * innerPadding);
    const offsets = packComponentBounds(compBoxes, availAspect);
    const packed: ShapeGeometry[] = [];
    for (let ci = 0; ci < compShapes.length; ci++) {
      const off = offsets[ci];
      for (const sh of compShapes[ci]) {
        packed.push(transformShape(sh, 1, off.x, off.y));
      }
    }
    const fitted = fitShapesToViewport(packed, width, height, innerPadding);
    return { shapes: fitted.shapes, bounds: fitted.bounds, iterations: iters };
  };

  if (shapeUsed === 'template') {
    const rawTemplates = generateVennTemplate(data.setIds);
    const fitted = fitShapesToViewport(rawTemplates, width, height, innerPadding);
    finalShapes = fitted.shapes;
    diagramBounds = fitted.bounds;
  } else if (shapeUsed === 'organic') {
    const org = solveOrganicLayout(data, width, height, innerPadding, options.seed ?? 42);
    finalShapes = org.shapes;
    organicCells = org.cells;
    totalIterations = org.iterations;
    diagramBounds =
      finalShapes.length > 0 ? unionBounds(finalShapes.map(shapeBounds)) : diagramBounds;
  } else if (shapeUsed === 'circle') {
    const solved = solveCirclesOrEllipses('circle');
    finalShapes = solved.shapes;
    diagramBounds = solved.bounds;
    totalIterations = solved.iterations;

    // Auto-upgrade to ellipses if requestedShape === 'auto' and circles have poor fit!
    if (requestedShape === 'auto' && data.sets.length >= 3 && data.sets.length <= 5) {
      const quickFaces = buildGeneralShapeArrangement(finalShapes, diagramBounds);
      const quickApprox = buildAtomicFaceModels(
        quickFaces,
        finalShapes,
        data,
        setColorMap,
        setLabelMap,
        blend,
        theme,
        dark,
        options,
      );
      const quickDiag = computeDiagnostics(data, quickApprox, totalIterations, 0);
      if (quickDiag.diagError > 0.04 || quickDiag.missingRegions.length > 0) {
        const elSolved = solveCirclesOrEllipses('ellipse');
        const elFaces = buildGeneralShapeArrangement(elSolved.shapes, elSolved.bounds);
        const elApprox = buildAtomicFaceModels(
          elFaces,
          elSolved.shapes,
          data,
          setColorMap,
          setLabelMap,
          blend,
          theme,
          dark,
          options,
        );
        const elDiag = computeDiagnostics(data, elApprox, elSolved.iterations, 0);
        if (elDiag.diagError + 0.005 < quickDiag.diagError || elDiag.missingRegions.length < quickDiag.missingRegions.length) {
          shapeUsed = 'ellipse';
          finalShapes = elSolved.shapes;
          diagramBounds = elSolved.bounds;
          totalIterations += elSolved.iterations;
        }
      }
    }
  } else {
    const solved = solveCirclesOrEllipses('ellipse');
    finalShapes = solved.shapes;
    diagramBounds = solved.bounds;
    totalIterations = solved.iterations;
  }

  // Build exact atomic faces (either directly from Optimal-Transport cells or from DCEL arrangement)
  let faces: AtomicFace[];
  if (organicCells) {
    faces = buildOrganicFaces(
      organicCells,
      data,
      setColorMap,
      setLabelMap,
      blend,
      theme,
      dark,
      options,
    );
  } else {
    const rawFaces = buildGeneralShapeArrangement(finalShapes, diagramBounds);
    faces = buildAtomicFaceModels(
      rawFaces,
      finalShapes,
      data,
      setColorMap,
      setLabelMap,
      blend,
      theme,
      dark,
      options,
    );
  }

  // Compute aspect-aware Polylabel placements for every atomic face
  const calloutItems: CalloutItem[] = [];
  for (const f of faces) {
    const displayText = getFaceDisplayText(f, options, data.totalSize, data.universeSize, mode);
    const estW = Math.max(24, displayText.length * fontSize * 0.58 + 10);
    const estH = fontSize * 1.4;
    f.labelAnchor = findOptimalLabelAnchor(f.outerLoop, f.holes, f.bounds, estW, estH);
    if (displayText && (!f.isPhantom || f.label)) {
      calloutItems.push({
        anchor: f.labelAnchor,
        text: displayText,
        priority: f.targetSize,
      });
    }
  }

  // Build LaidOutSet models with optimal set label placements
  const shapeById = new Map<string, ShapeGeometry>();
  for (const sh of finalShapes) shapeById.set(sh.id, sh);

  const surfaceColor = dark ? (theme.background !== 'transparent' ? theme.background : '#0f172a') : theme.surface;
  const laidOutSets: LaidOutSet[] = [];

  for (const s of data.sets) {
    const shape = shapeById.get(s.id);
    if (!shape) continue;
    const color = setColorMap.get(s.id)!;
    const strokeColor = dark ? color : darkenHex(color, 0.16);
    const soloFace = faces.find((f) => f.sets.length === 1 && f.sets[0] === s.id);

    // Prefer placing the set label inside its exclusive solo pocket if one exists & has room;
    // otherwise fall back to the set shape's own Polylabel / upper arc!
    let labelAnchor = soloFace?.labelAnchor;
    if (!labelAnchor || !labelAnchor.fitsInside) {
      const outline = sampleShapeOutline(shape);
      const b = shapeBounds(shape);
      const estW = Math.max(32, s.label.length * fontSize * 0.62 + 12);
      const estH = fontSize * 1.5;
      labelAnchor = soloFace
        ? findOptimalLabelAnchor(soloFace.outerLoop, soloFace.holes, soloFace.bounds, estW, estH)
        : findOptimalLabelAnchor(outline, [], b, estW, estH);
    }

    const denom = mode === 'probability' ? Math.max(1e-9, data.universeSize) : Math.max(1e-9, data.totalSize);

    laidOutSets.push({
      id: s.id,
      index: s.index,
      label: s.label,
      size: s.size,
      exclusiveSize: s.exclusiveSize,
      percentage: (s.size / denom) * 100,
      color,
      strokeColor,
      textColor: soloFace ? soloFace.textColor : autoContrastText(surfaceColor),
      pattern: s.pattern ?? 'none',
      shape,
      path: shapeToSvgPath(shape),
      labelAnchor,
      items: s.items,
      parent: s.parent,
    });
  }

  // Route external curved leader callouts for any sliver/overflow face labels
  routeExternalCallouts(calloutItems, diagramBounds, width, height, fontSize);

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const diagnostics = computeDiagnostics(data, faces, totalIterations, t1 - t0);

  // Auto-fallback to UpSet / Linear view if requestedView === 'auto' and geometry can't faithfully represent the data
  const autoMaxSets = options.autoFallbackMaxSets ?? 6;
  const autoErrThreshold = options.autoFallbackError ?? 0.16;
  let viewUsed: Exclude<ViewKind, 'auto'> = 'diagram';
  if (
    requestedView === 'auto' &&
    mode !== 'venn' &&
    shapeUsed !== 'organic' &&
    (data.sets.length > autoMaxSets || diagnostics.diagError > autoErrThreshold)
  ) {
    viewUsed = diagnostics.recommendedView === 'linear' ? 'linear' : 'upset';
  }

  const universeBox = showUniverse
    ? {
        bounds: {
          minX: basePadding * 0.5,
          minY: basePadding * 0.5,
          maxX: width - basePadding * 0.5,
          maxY: height - basePadding * 0.5,
          width: width - basePadding,
          height: height - basePadding,
        },
        complementSize: data.complementSize,
        complementPercent:
          data.universeSize > 0 ? (data.complementSize / data.universeSize) * 100 : 0,
        label: data.universeLabel,
      }
    : undefined;

  return {
    width,
    height,
    padding: basePadding,
    shapeUsed,
    viewUsed,
    mode,
    theme: themeName,
    blend,
    dark,
    sets: laidOutSets,
    faces,
    universeBox,
    diagnostics,
    data,
    pairwiseStats,
    conditionOn: options.conditionOn,
  };
}

function getFaceDisplayText(
  f: AtomicFace,
  options: LayoutOptions,
  _total: number,
  _universe: number,
  mode: DiagramMode,
): string {
  const parts: string[] = [];
  if (f.label) parts.push(f.label);
  else if (f.sets.length === 1) parts.push(f.sets[0]);

  if (options.showCounts && f.targetSize > 0) {
    parts.push(Number.isInteger(f.targetSize) ? `${f.targetSize}` : f.targetSize.toFixed(1));
  }
  if ((options.showPercent || mode === 'probability') && f.targetSize > 0) {
    parts.push(`${f.percentage.toFixed(1)}%`);
  }
  return parts.join(' ');
}

function computeFaceColors(
  sets: readonly string[],
  zoneColor: string | undefined,
  metric: number | undefined,
  metricRange: [number, number] | null,
  setColorMap: Map<string, string>,
  blend: BlendMode,
  surface: string,
  fillOpacity: number,
  dark: boolean,
  choroplethRamp?: string[],
): { color: string; textColor: string } {
  let color: string;
  if (zoneColor) {
    color = zoneColor;
  } else if (blend === 'choropleth' && metric !== undefined && metricRange) {
    const [lo, hi] = metricRange;
    const t = hi > lo ? (metric - lo) / (hi - lo) : 0.5;
    color = sampleColorRamp(t, choroplethRamp ?? ['#e0f2fe', '#38bdf8', '#0369a1']);
  } else {
    const cols = sets.map((id) => setColorMap.get(id) ?? '#3b82f6');
    color = mixZoneColor(cols, blend, surface, fillOpacity, dark);
  }
  return { color, textColor: autoContrastText(color) };
}

function getMetricRange(data: ReturnType<typeof normalizeInput>): [number, number] | null {
  let min = Infinity;
  let max = -Infinity;
  for (const z of data.zones.values()) {
    if (typeof z.metric === 'number' && Number.isFinite(z.metric)) {
      if (z.metric < min) min = z.metric;
      if (z.metric > max) max = z.metric;
    }
  }
  return Number.isFinite(min) ? [min, max] : null;
}

function buildAtomicFaceModels(
  rawFaces: ReturnType<typeof buildGeneralShapeArrangement>,
  shapes: readonly ShapeGeometry[],
  data: ReturnType<typeof normalizeInput>,
  setColorMap: Map<string, string>,
  setLabelMap: Map<string, string>,
  blend: BlendMode,
  theme: (typeof THEMES)[ThemeName],
  dark: boolean,
  options: LayoutOptions,
): AtomicFace[] {
  const totalGeomArea = rawFaces.reduce((acc, f) => acc + f.area, 0);
  const scaleToData = totalGeomArea > 1e-9 ? data.totalSize / totalGeomArea : 1;
  const surface = dark
    ? theme.background !== 'transparent'
      ? theme.background
      : '#0f172a'
    : theme.surface;
  const metricRange = getMetricRange(data);
  const mode = options.mode ?? 'euler';
  const denom =
    mode === 'probability'
      ? Math.max(1e-9, data.universeSize)
      : Math.max(1e-9, data.totalSize);

  const keyCounts = new Map<string, number>();

  return rawFaces.map((rf) => {
    const sets = rf.setIndices.map((idx) => shapes[idx].id).sort();
    const key = canonicalKey(sets);
    const count = (keyCounts.get(key) ?? 0) + 1;
    keyCounts.set(key, count);
    const id = count === 1 ? key : `${key}#${count}`;

    const setLookup = new Set(sets);
    const excludedSets = data.setIds.filter((sid) => !setLookup.has(sid));
    const zone = data.zones.get(key);
    const targetSize = zone?.exclusiveSize ?? 0;
    const inclusiveSize = zone?.inclusiveSize ?? data.inclusiveOverlaps.get(key) ?? 0;
    const { color, textColor } = computeFaceColors(
      sets,
      zone?.color,
      zone?.metric,
      metricRange,
      setColorMap,
      blend,
      surface,
      theme.fillOpacity,
      dark,
      options.choroplethRamp,
    );

    const setPattern = sets.length === 1 ? data.sets.find((s) => s.id === sets[0])?.pattern : undefined;

    return {
      id,
      key,
      sets,
      excludedSets,
      bitmask: rf.bitmask,
      expression: formatZoneExpression(sets, excludedSets, setLabelMap),
      path: rf.path,
      outerLoop: rf.outerLoop,
      holes: rf.holes,
      area: rf.area,
      normalizedArea: rf.area * scaleToData,
      targetSize,
      inclusiveSize,
      percentage: (targetSize / denom) * 100,
      centroid: rf.centroid,
      bounds: rf.bounds,
      labelAnchor: { x: rf.centroid.x, y: rf.centroid.y, maxWidth: 0, maxHeight: 0, fitsInside: false },
      color,
      textColor,
      label: zone?.label,
      items: zone?.items ?? [],
      metric: zone?.metric,
      pattern: zone?.pattern ?? setPattern ?? 'none',
      isPhantom: targetSize <= 1e-9 && mode !== 'venn',
    };
  });
}

function buildOrganicFaces(
  cells: readonly OrganicCell[],
  data: ReturnType<typeof normalizeInput>,
  setColorMap: Map<string, string>,
  setLabelMap: Map<string, string>,
  blend: BlendMode,
  theme: (typeof THEMES)[ThemeName],
  dark: boolean,
  options: LayoutOptions,
): AtomicFace[] {
  const totalGeomArea = cells.reduce((acc, c) => acc + c.area, 0);
  const scaleToData = totalGeomArea > 1e-9 ? data.totalSize / totalGeomArea : 1;
  const surface = dark
    ? theme.background !== 'transparent'
      ? theme.background
      : '#0f172a'
    : theme.surface;
  const metricRange = getMetricRange(data);
  const mode = options.mode ?? 'euler';
  const denom =
    mode === 'probability'
      ? Math.max(1e-9, data.universeSize)
      : Math.max(1e-9, data.totalSize);

  return cells.map((cell) => {
    const z = cell.zone;
    const setLookup = new Set(z.sets);
    const excludedSets = data.setIds.filter((sid) => !setLookup.has(sid));
    const { color, textColor } = computeFaceColors(
      z.sets,
      z.color,
      z.metric,
      metricRange,
      setColorMap,
      blend,
      surface,
      theme.fillOpacity,
      dark,
      options.choroplethRamp,
    );

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of cell.polygon) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const bounds: Bounds = Number.isFinite(minX)
      ? { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
      : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

    return {
      id: z.key,
      key: z.key,
      sets: z.sets,
      excludedSets,
      bitmask: z.bitmask,
      expression: formatZoneExpression(z.sets, excludedSets, setLabelMap),
      path: cell.path,
      outerLoop: cell.polygon,
      holes: [],
      area: cell.area,
      normalizedArea: cell.area * scaleToData,
      targetSize: z.exclusiveSize,
      inclusiveSize: z.inclusiveSize,
      percentage: (z.exclusiveSize / denom) * 100,
      centroid: cell.centroid,
      bounds,
      labelAnchor: { x: cell.centroid.x, y: cell.centroid.y, maxWidth: 0, maxHeight: 0, fitsInside: false },
      color,
      textColor,
      label: z.label,
      items: z.items,
      metric: z.metric,
      pattern: z.pattern ?? 'none',
      isPhantom: false,
    };
  });
}

function buildAltViewResult(params: {
  data: ReturnType<typeof normalizeInput>;
  width: number;
  height: number;
  padding: number;
  viewUsed: 'linear' | 'upset';
  mode: DiagramMode;
  themeName: ThemeName;
  blend: BlendMode;
  dark: boolean;
  setColorMap: Map<string, string>;
  pairwiseStats: ReturnType<typeof computePairwiseStats>;
  conditionOn?: string;
  solveTimeMs: number;
}): LayoutResult {
  const { data, setColorMap, themeName, dark, mode } = params;
  const theme = THEMES[themeName] ?? THEMES.default;
  const denom =
    mode === 'probability'
      ? Math.max(1e-9, data.universeSize)
      : Math.max(1e-9, data.totalSize);
  const labelMap = new Map(data.sets.map((s) => [s.id, s.label]));

  const sets: LaidOutSet[] = data.sets.map((s) => {
    const color = setColorMap.get(s.id)!;
    return {
      id: s.id,
      index: s.index,
      label: s.label,
      size: s.size,
      exclusiveSize: s.exclusiveSize,
      percentage: (s.size / denom) * 100,
      color,
      strokeColor: darkenHex(color, 0.16),
      textColor: theme.text,
      pattern: s.pattern ?? 'none',
      shape: { kind: 'circle', id: s.id, x: 0, y: 0, r: 0 },
      path: '',
      labelAnchor: { x: 0, y: 0, maxWidth: 0, maxHeight: 0, fitsInside: true },
      items: s.items,
      parent: s.parent,
    };
  });

  const faces: AtomicFace[] = [...data.zones.values()]
    .filter((z) => z.exclusiveSize > 1e-9)
    .sort((a, b) => b.exclusiveSize - a.exclusiveSize)
    .map((z) => {
      const setLookup = new Set(z.sets);
      const excluded = data.setIds.filter((id) => !setLookup.has(id));
      const color =
        z.color ??
        mixZoneColor(
          z.sets.map((id) => setColorMap.get(id)!),
          params.blend,
          dark ? '#0f172a' : '#ffffff',
          theme.fillOpacity,
          dark,
        );
      return {
        id: z.key,
        key: z.key,
        sets: z.sets,
        excludedSets: excluded,
        bitmask: z.bitmask,
        expression: formatZoneExpression(z.sets, excluded, labelMap),
        path: '',
        outerLoop: [],
        holes: [],
        area: z.exclusiveSize,
        normalizedArea: z.exclusiveSize,
        targetSize: z.exclusiveSize,
        inclusiveSize: z.inclusiveSize,
        percentage: (z.exclusiveSize / denom) * 100,
        centroid: { x: 0, y: 0 },
        bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
        labelAnchor: { x: 0, y: 0, maxWidth: 0, maxHeight: 0, fitsInside: true },
        color,
        textColor: autoContrastText(color),
        label: z.label,
        items: z.items,
        metric: z.metric,
        pattern: z.pattern ?? 'none',
        isPhantom: false,
      };
    });

  return {
    width: params.width,
    height: params.height,
    padding: params.padding,
    shapeUsed: 'circle',
    viewUsed: params.viewUsed,
    mode,
    theme: themeName,
    blend: params.blend,
    dark,
    sets,
    faces,
    diagnostics: {
      stress: 0,
      diagError: 0,
      maxRelativeError: 0,
      residuals: [],
      missingRegions: [],
      phantomRegions: [],
      feasible: data.feasible,
      warnings: data.warnings,
      iterations: 0,
      solveTimeMs: params.solveTimeMs,
      recommendedView: params.viewUsed,
    },
    data,
    pairwiseStats: params.pairwiseStats,
    conditionOn: params.conditionOn,
  };
}
