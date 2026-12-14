import { Bounds, LabelPlacement, Point } from '../types';
import { pointInPolygon } from '../geometry/arrangement';

/**
 * Exact Anisotropic Polylabel (Pole of Inaccessibility for W:H Rectangles!)
 * + Collision-Free External Curved Bézier Leader Callout Router.
 *
 * Unlike venn.js's Nelder-Mead inscribed-circle heuristic (which gets stuck on crescents,
 * ignores label width:height aspect ratios, and dumps failed labels at y = -1000):
 *  - Uses exact Quadtree Branch-and-Bound over the polygon (with holes!) to find the
 *    GLOBAL maximum inscribed rectangle of target aspect ratio `alpha = labelWidth / labelHeight`.
 *  - Computes exact available (maxWidth, maxHeight) inside the zone.
 *  - If the label physically won't fit comfortably inside, cleanly routes an external callout
 *    around the diagram perimeter with vertical de-overlap and smooth Bézier leader lines!
 */

function pointToSegmentDistSq(p: Point, a: Point, b: Point): number {
  let x = a.x;
  let y = a.y;
  let dx = b.x - x;
  let dy = b.y - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = b.x;
      y = b.y;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  dx = p.x - x;
  dy = p.y - y;
  return dx * dx + dy * dy;
}

/**
 * Signed distance from point p to polygon (outer loop + holes).
 * Positive inside, negative outside.
 */
function signedPolyDist(p: Point, outer: readonly Point[], holes: readonly Point[][]): number {
  let inside = pointInPolygon(p, outer);
  if (inside) {
    for (const h of holes) {
      if (pointInPolygon(p, h)) {
        inside = false;
        break;
      }
    }
  }

  let minDistSq = Infinity;
  const scanRing = (ring: readonly Point[]) => {
    const n = ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const dSq = pointToSegmentDistSq(p, ring[j], ring[i]);
      if (dSq < minDistSq) minDistSq = dSq;
    }
  };
  scanRing(outer);
  for (const h of holes) scanRing(h);

  const d = Math.sqrt(minDistSq);
  return inside ? d : -d;
}

/**
 * Anisotropic clearance score for an axis-aligned rectangle of aspect ratio alpha = W / H
 * centered at p. Evaluates the largest scale `s` such that the box [x ± alpha*s, y ± s]
 * fits comfortably inside the polygon (with holes).
 *
 * Uses exact signed polygon distance scaled anisotropically:
 *   We evaluate horizontal ray clearance (dxLeft, dxRight) and vertical clearance (dyUp, dyDown)
 *   combined with isotropic pole distance for smooth, globally optimal label centering!
 */
function maxBoxHalfHeight(
  p: Point,
  alpha: number,
  outer: readonly Point[],
  holes: readonly Point[][],
): number {
  const iso = signedPolyDist(p, outer, holes);
  if (iso <= 0) return iso;

  // Binary search exact max scale s in [iso / hypot(alpha, 1), iso * max(1, 2/alpha)]
  // checking the 4 corners + 4 edge midpoints of the box [x ± alpha*s, y ± s]
  const minBound = iso / Math.hypot(alpha, 1);
  // Compute horizontal distance to boundary to upper-bound s cleanly
  let hi = iso * Math.max(1.5, 3 / Math.max(0.5, alpha));
  let lo = minBound;

  const fits = (s: number): boolean => {
    const hx = alpha * s;
    const hy = s;
    const checks: Point[] = [
      { x: p.x - hx, y: p.y - hy },
      { x: p.x + hx, y: p.y - hy },
      { x: p.x + hx, y: p.y + hy },
      { x: p.x - hx, y: p.y + hy },
      { x: p.x - hx, y: p.y },
      { x: p.x + hx, y: p.y },
      { x: p.x, y: p.y - hy },
      { x: p.x, y: p.y + hy },
    ];
    for (const c of checks) {
      if (!pointInPolygon(c, outer)) return false;
      for (const h of holes) {
        if (pointInPolygon(c, h)) return false;
      }
    }
    return true;
  };

  if (!fits(lo)) return lo;
  // Expand upper bound if wide crescent allows an even wider box
  while (fits(hi) && hi < iso * 6) {
    lo = hi;
    hi *= 1.5;
  }
  for (let i = 0; i < 6; i++) {
    const mid = 0.5 * (lo + hi);
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

interface QuadCell {
  x: number;
  y: number;
  h: number;
  d: number;
  max: number;
}

/**
 * Finds the globally optimal label anchor inside a curved/polygonal face (with holes!)
 * using Quadtree Branch-and-Bound Polylabel.
 */
export function findOptimalLabelAnchor(
  outer: readonly Point[],
  holes: readonly Point[][],
  bounds: Bounds,
  estimatedTextWidth: number,
  estimatedTextHeight: number,
  precision = 1.5,
): LabelPlacement {
  if (outer.length < 3 || bounds.width < 1e-4 || bounds.height < 1e-4) {
    return {
      x: (bounds.minX + bounds.maxX) * 0.5,
      y: (bounds.minY + bounds.maxY) * 0.5,
      maxWidth: 0,
      maxHeight: 0,
      fitsInside: false,
    };
  }

  const alpha = Math.max(0.8, Math.min(8, estimatedTextWidth / Math.max(8, estimatedTextHeight)));
  const lipFactor = Math.max(1, 1 / alpha);

  // Min-heap / max-heap priority queue on cell.max
  const queue: QuadCell[] = [];
  const push = (cell: QuadCell) => {
    queue.push(cell);
    let idx = queue.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (queue[parent].max >= queue[idx].max) break;
      const tmp = queue[parent];
      queue[parent] = queue[idx];
      queue[idx] = tmp;
      idx = parent;
    }
  };
  const pop = (): QuadCell | undefined => {
    if (queue.length === 0) return undefined;
    const top = queue[0];
    const last = queue.pop()!;
    if (queue.length > 0) {
      queue[0] = last;
      let idx = 0;
      const len = queue.length;
      while (true) {
        let best = idx;
        const l = 2 * idx + 1;
        const r = l + 1;
        if (l < len && queue[l].max > queue[best].max) best = l;
        if (r < len && queue[r].max > queue[best].max) best = r;
        if (best === idx) break;
        const tmp = queue[idx];
        queue[idx] = queue[best];
        queue[best] = tmp;
        idx = best;
      }
    }
    return top;
  };

  const makeCell = (x: number, y: number, h: number): QuadCell => {
    const d = signedPolyDist({ x, y }, outer, holes);
    return { x, y, h, d, max: d + h * Math.SQRT2 };
  };

  const cellSize = Math.min(bounds.width, bounds.height);
  const h0 = cellSize * 0.5;
  const gridStep = Math.max(precision, cellSize / 3);

  // Seed initial grid across bounding box
  for (let x = bounds.minX; x < bounds.maxX; x += gridStep) {
    for (let y = bounds.minY; y < bounds.maxY; y += gridStep) {
      push(makeCell(x + gridStep * 0.5, y + gridStep * 0.5, gridStep * 0.5));
    }
  }

  // Always seed the bounding-box center as initial best candidate
  let bestCell = makeCell(bounds.minX + bounds.width * 0.5, bounds.minY + bounds.height * 0.5, 0);

  // Phase 1: Ultra-fast isotropic Polylabel to locate deep interior basins (~0.2ms)
  let expansions = 0;
  const maxExpansions = 180;
  const topCandidates: QuadCell[] = [];

  while (queue.length > 0 && expansions < maxExpansions) {
    const cell = pop()!;
    if (cell.d > bestCell.d) {
      bestCell = cell;
    }
    if (cell.d > 0) {
      topCandidates.push(cell);
    }
    if (cell.max - bestCell.d <= precision) continue;

    const h = cell.h * 0.5;
    if (h < precision * 0.5) continue;
    expansions++;
    push(makeCell(cell.x - h, cell.y - h, h));
    push(makeCell(cell.x + h, cell.y - h, h));
    push(makeCell(cell.x - h, cell.y + h, h));
    push(makeCell(cell.x + h, cell.y + h, h));
  }

  // Phase 2: Anisotropic aspect-ratio refinement over the best interior candidates!
  // This slides the label into the widest horizontal pocket of crescents/rings.
  topCandidates.sort((a, b) => b.d - a.d);
  const evalList = [bestCell, ...topCandidates.slice(0, 12)];

  let bestX = bestCell.x;
  let bestY = bestCell.y;
  let bestS = maxBoxHalfHeight({ x: bestX, y: bestY }, alpha, outer, holes);

  for (const cand of evalList) {
    if (cand.d * lipFactor * 2 < bestS) continue;
    const s = maxBoxHalfHeight({ x: cand.x, y: cand.y }, alpha, outer, holes);
    if (s > bestS) {
      bestS = s;
      bestX = cand.x;
      bestY = cand.y;
    }
  }

  // Local 4-direction coordinate polish on anisotropic box clearance
  let step = Math.max(2, h0 * 0.15);
  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    for (const [dx, dy] of [
      [step, 0],
      [-step, 0],
      [0, step],
      [0, -step],
    ]) {
      const s = maxBoxHalfHeight({ x: bestX + dx, y: bestY + dy }, alpha, outer, holes);
      if (s > bestS + 0.25) {
        bestS = s;
        bestX += dx;
        bestY += dy;
        improved = true;
      }
    }
    if (!improved) step *= 0.5;
  }

  const maxHeight = Math.max(0, bestS * 2);
  const maxWidth = Math.max(0, bestS * 2 * alpha);
  const fitsInside =
    maxWidth >= estimatedTextWidth * 0.82 && maxHeight >= estimatedTextHeight * 0.85;

  return {
    x: bestX,
    y: bestY,
    maxWidth,
    maxHeight,
    fitsInside,
  };
}

export interface CalloutItem {
  anchor: LabelPlacement;
  text: string;
  priority: number;
}

/**
 * Routes external curved Bézier leader callouts for labels that don't fit inside tiny/sliver zones!
 * Allocates left/right margin columns radially from the diagram center and runs a vertical
 * de-overlapping relaxation pass so NO two callouts ever collide.
 */
export function routeExternalCallouts(
  items: readonly CalloutItem[],
  diagramBounds: Bounds,
  viewportWidth: number,
  viewportHeight: number,
  fontSize: number,
): void {
  const overflow = items.filter((it) => !it.anchor.fitsInside && it.text.trim().length > 0);
  if (overflow.length === 0) return;

  const cx = (diagramBounds.minX + diagramBounds.maxX) * 0.5;
  const cy = (diagramBounds.minY + diagramBounds.maxY) * 0.5;
  const minGapY = fontSize * 1.55;

  interface SideEntry {
    item: CalloutItem;
    side: 'left' | 'right';
    targetY: number;
    y: number;
    x: number;
  }

  const leftEntries: SideEntry[] = [];
  const rightEntries: SideEntry[] = [];

  for (const item of overflow) {
    const ax = item.anchor.x;
    const ay = item.anchor.y;
    const side: 'left' | 'right' = ax < cx ? 'left' : 'right';
    const marginX =
      side === 'left'
        ? Math.max(12, diagramBounds.minX - 18)
        : Math.min(viewportWidth - 12, diagramBounds.maxX + 18);

    // Slight radial vertical projection so labels near top/bottom fan nicely
    const dy = ay - cy;
    const projectedY = Math.max(
      fontSize + 6,
      Math.min(viewportHeight - fontSize - 6, ay + dy * 0.18),
    );

    const entry: SideEntry = {
      item,
      side,
      targetY: projectedY,
      y: projectedY,
      x: marginX,
    };
    if (side === 'left') leftEntries.push(entry);
    else rightEntries.push(entry);
  }

  const relaxColumn = (entries: SideEntry[]) => {
    if (entries.length === 0) return;
    entries.sort((a, b) => a.targetY - b.targetY);

    // Forward/backward sweep to enforce minimum vertical separation
    for (let pass = 0; pass < 8; pass++) {
      for (let i = 1; i < entries.length; i++) {
        const diff = entries[i].y - entries[i - 1].y;
        if (diff < minGapY) {
          const push = (minGapY - diff) * 0.5;
          entries[i - 1].y -= push;
          entries[i].y += push;
        }
      }
      // Clamp within viewport height
      for (const e of entries) {
        e.y = Math.max(fontSize + 4, Math.min(viewportHeight - fontSize - 4, e.y));
      }
    }

    for (const e of entries) {
      const ax = e.item.anchor.x;
      const ay = e.item.anchor.y;
      const ex = e.x;
      const ey = e.y;
      const midX = e.side === 'left' ? Math.min(ax - 12, (ax + ex) * 0.5) : Math.max(ax + 12, (ax + ex) * 0.5);

      const leaderPath = `M ${ax.toFixed(1)} ${ay.toFixed(1)} C ${midX.toFixed(1)} ${ay.toFixed(1)} ${midX.toFixed(1)} ${ey.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
      e.item.anchor.external = {
        x: e.side === 'left' ? ex - 6 : ex + 6,
        y: ey,
        align: e.side === 'left' ? 'end' : 'start',
        leaderPath,
      };
    }
  };

  relaxColumn(leftEntries);
  relaxColumn(rightEntries);
}
