import { Point } from '../types';

const EPS = 1e-10;
const TWO_PI = Math.PI * 2;

export interface CircleRaw {
  x: number;
  y: number;
  r: number;
}

export interface CircleArc {
  circleIndex: number;
  p1: Point; // CCW start point
  p2: Point; // CCW end point
  startAngle: number;
  endAngle: number;
  deltaAngle: number; // in (0, 2*PI]
}

export interface CircleGrad {
  dx: number;
  dy: number;
  dr: number;
}

export interface CircleIntersectionResult {
  area: number;
  arcs: CircleArc[];
  grads: CircleGrad[];
  containedIndex: number; // >= 0 if a single circle is completely inside all others
}

export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Exact overlap area of two circles with radii r1, r2 separated by distance d.
 */
export function circleOverlap(r1: number, r2: number, d: number): number {
  if (r1 <= 0 || r2 <= 0) return 0;
  if (d >= r1 + r2) return 0;
  if (d <= Math.abs(r1 - r2)) {
    const rMin = Math.min(r1, r2);
    return Math.PI * rMin * rMin;
  }
  const r1Sq = r1 * r1;
  const r2Sq = r2 * r2;
  const dSq = d * d;
  const cos1 = Math.max(-1, Math.min(1, (dSq + r1Sq - r2Sq) / (2 * d * r1)));
  const cos2 = Math.max(-1, Math.min(1, (dSq + r2Sq - r1Sq) / (2 * d * r2)));
  const theta1 = 2 * Math.acos(cos1);
  const theta2 = 2 * Math.acos(cos2);
  return 0.5 * r1Sq * (theta1 - Math.sin(theta1)) + 0.5 * r2Sq * (theta2 - Math.sin(theta2));
}

/**
 * Exact 2-circle overlap area AND analytical derivatives w.r.t. (x1, y1, r1, x2, y2, r2).
 */
export function circleOverlapAndGrad(
  c1: CircleRaw,
  c2: CircleRaw,
): { area: number; g1: CircleGrad; g2: CircleGrad } {
  const g1: CircleGrad = { dx: 0, dy: 0, dr: 0 };
  const g2: CircleGrad = { dx: 0, dy: 0, dr: 0 };

  if (c1.r <= 0 || c2.r <= 0) return { area: 0, g1, g2 };

  const vx = c1.x - c2.x;
  const vy = c1.y - c2.y;
  const d = Math.hypot(vx, vy);

  if (d >= c1.r + c2.r - EPS) {
    return { area: 0, g1, g2 };
  }
  if (d <= Math.abs(c1.r - c2.r) + EPS) {
    if (c1.r <= c2.r) {
      g1.dr = TWO_PI * c1.r;
      return { area: Math.PI * c1.r * c1.r, g1, g2 };
    }
    g2.dr = TWO_PI * c2.r;
    return { area: Math.PI * c2.r * c2.r, g1, g2 };
  }

  const r1 = c1.r;
  const r2 = c2.r;
  const r1Sq = r1 * r1;
  const r2Sq = r2 * r2;
  const dSq = d * d;

  const a = (r1Sq - r2Sq + dSq) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1Sq - a * a));
  const cos1 = Math.max(-1, Math.min(1, a / r1));
  const cos2 = Math.max(-1, Math.min(1, (d - a) / r2));
  const theta1 = 2 * Math.acos(cos1);
  const theta2 = 2 * Math.acos(cos2);

  const area =
    0.5 * r1Sq * (theta1 - Math.sin(theta1)) + 0.5 * r2Sq * (theta2 - Math.sin(theta2));

  // Analytical derivative: dA/dd = -2h
  const dAd = -2 * h;
  const invD = 1 / d;
  g1.dx = dAd * vx * invD;
  g1.dy = dAd * vy * invD;
  g2.dx = -g1.dx;
  g2.dy = -g1.dy;
  g1.dr = r1 * theta1;
  g2.dr = r2 * theta2;

  return { area, g1, g2 };
}

/**
 * Exact center-to-center distance required for two circles (r1, r2) to have overlap `targetArea`.
 * Uses bracketed Newton-Raphson with analytical derivative dA/dd = -2h (4-6 iterations to 1e-12).
 * Safely clamps invalid target areas without throwing.
 */
export function distanceFromIntersectArea(r1: number, r2: number, targetArea: number): number {
  if (r1 <= 0 || r2 <= 0) return Math.max(0, r1 + r2);
  const minR = Math.min(r1, r2);
  const maxOverlap = Math.PI * minR * minR;

  if (targetArea <= EPS) return r1 + r2;
  if (targetArea >= maxOverlap - EPS) return Math.abs(r1 - r2);

  let lo = Math.abs(r1 - r2);
  let hi = r1 + r2;
  // Smooth initial guess
  let d = lo + (hi - lo) * (1 - Math.sqrt(targetArea / maxOverlap));

  for (let iter = 0; iter < 40; iter++) {
    const f = circleOverlap(r1, r2, d) - targetArea;
    if (Math.abs(f) < 1e-12 * maxOverlap) return d;
    if (f > 0) lo = d;
    else hi = d;

    // Derivative dA/dd = -2h
    const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
    const df = -2 * h;

    let next = Math.abs(df) > 1e-12 ? d - f / df : 0.5 * (lo + hi);
    if (next <= lo || next >= hi || !Number.isFinite(next)) {
      next = 0.5 * (lo + hi);
    }
    if (Math.abs(next - d) < 1e-12 * (r1 + r2)) return next;
    d = next;
  }
  return 0.5 * (lo + hi);
}

/**
 * Returns the 0 or 2 intersection points between two circles.
 */
export function circleCircleIntersection(c1: CircleRaw, c2: CircleRaw): Point[] {
  const vx = c2.x - c1.x;
  const vy = c2.y - c1.y;
  const d = Math.hypot(vx, vy);
  if (d <= EPS || d >= c1.r + c2.r - EPS || d <= Math.abs(c1.r - c2.r) + EPS) {
    return [];
  }
  const a = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d);
  const hSq = c1.r * c1.r - a * a;
  if (hSq <= 0) return [];
  const h = Math.sqrt(hSq);
  const invD = 1 / d;
  const x0 = c1.x + a * vx * invD;
  const y0 = c1.y + a * vy * invD;
  const rx = -vy * (h * invD);
  const ry = vx * (h * invD);

  return [
    { x: x0 + rx, y: y0 + ry },
    { x: x0 - rx, y: y0 - ry },
  ];
}

export function pointInCircles(p: Point, circles: readonly CircleRaw[], tol = 1e-8): boolean {
  for (let i = 0; i < circles.length; i++) {
    const c = circles[i];
    const dx = p.x - c.x;
    const dy = p.y - c.y;
    const lim = c.r + tol;
    if (dx * dx + dy * dy > lim * lim) return false;
  }
  return true;
}

interface InnerVertex {
  x: number;
  y: number;
  parents: number[];
  angle: number;
}

/**
 * Computes the EXACT intersection area of k >= 1 circles AND the EXACT analytical gradient
 * ∂A/∂(x_i, y_i, r_i) for every circle via Reynolds Transport Theorem:
 *
 *   ∂A/∂x_i =  Σ (y_end - y_start)
 *   ∂A/∂y_i =  Σ (x_start - x_end)
 *   ∂A/∂r_i =  Σ (r_i * Δθ)
 *
 * summed over all counter-clockwise boundary arcs belonging to circle i.
 */
export function circleIntersectionAreaAndGrad(
  circles: readonly CircleRaw[],
  needArcs = true,
): CircleIntersectionResult {
  const k = circles.length;
  const grads: CircleGrad[] = Array.from({ length: k }, () => ({ dx: 0, dy: 0, dr: 0 }));
  const arcs: CircleArc[] = [];

  if (k === 0) {
    return { area: 0, arcs, grads, containedIndex: -1 };
  }
  if (k === 1) {
    const c = circles[0];
    if (c.r <= 0) return { area: 0, arcs, grads, containedIndex: -1 };
    grads[0].dr = TWO_PI * c.r;
    return { area: Math.PI * c.r * c.r, arcs, grads, containedIndex: 0 };
  }
  if (k === 2 && !needArcs) {
    const { area, g1, g2 } = circleOverlapAndGrad(circles[0], circles[1]);
    grads[0] = g1;
    grads[1] = g2;
    let containedIndex = -1;
    const d = Math.hypot(circles[0].x - circles[1].x, circles[0].y - circles[1].y);
    if (d <= Math.abs(circles[0].r - circles[1].r) + EPS) {
      containedIndex = circles[0].r <= circles[1].r ? 0 : 1;
    }
    return { area, arcs, grads, containedIndex };
  }

  // Fast pairwise disjointness reject before generating intersection points
  for (let i = 0; i < k; i++) {
    if (circles[i].r <= 0) return { area: 0, arcs, grads, containedIndex: -1 };
    for (let j = i + 1; j < k; j++) {
      const d = Math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y);
      if (d >= circles[i].r + circles[j].r - EPS) {
        return { area: 0, arcs, grads, containedIndex: -1 };
      }
    }
  }

  // Collect all pairwise intersection points contained inside all circles (deduplicated for triple points)
  const innerPoints: InnerVertex[] = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const pts = circleCircleIntersection(circles[i], circles[j]);
      for (let m = 0; m < pts.length; m++) {
        const p = pts[m];
        if (!pointInCircles(p, circles, 1e-7)) continue;
        // Merge duplicate points (e.g. exact 3-circle concurrency)
        let merged = false;
        for (let u = 0; u < innerPoints.length; u++) {
          const ex = innerPoints[u];
          if (Math.hypot(ex.x - p.x, ex.y - p.y) < 1e-7) {
            if (!ex.parents.includes(i)) ex.parents.push(i);
            if (!ex.parents.includes(j)) ex.parents.push(j);
            merged = true;
            break;
          }
        }
        if (!merged) {
          innerPoints.push({ x: p.x, y: p.y, parents: [i, j], angle: 0 });
        }
      }
    }
  }

  if (innerPoints.length > 1) {
    // Compute centroid of inner intersection vertices
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < innerPoints.length; i++) {
      cx += innerPoints[i].x;
      cy += innerPoints[i].y;
    }
    cx /= innerPoints.length;
    cy /= innerPoints.length;

    // Sort in strict counter-clockwise order (math coordinates: +x right, +y up)
    for (let i = 0; i < innerPoints.length; i++) {
      innerPoints[i].angle = Math.atan2(innerPoints[i].y - cy, innerPoints[i].x - cx);
    }
    innerPoints.sort((a, b) => a.angle - b.angle);

    let polygonArea2 = 0;
    let arcArea = 0;
    const m = innerPoints.length;

    for (let i = 0; i < m; i++) {
      const p1 = innerPoints[i];
      const p2 = innerPoints[(i + 1) % m];

      // CCW shoelace twice-area
      polygonArea2 += p1.x * p2.y - p2.x * p1.y;

      // Pick the shared parent circle whose CCW arc from p1 -> p2 is valid (midpoint inside all circles)
      // and has the smallest sagitta width (= smallest circular segment area)
      let bestCircleIdx = -1;
      let bestStart = 0;
      let bestEnd = 0;
      let bestDelta = Infinity;
      let bestWidth = Infinity;

      for (let pi = 0; pi < p1.parents.length; pi++) {
        const ci = p1.parents[pi];
        if (!p2.parents.includes(ci)) continue;
        const c = circles[ci];
        const a1 = Math.atan2(p1.y - c.y, p1.x - c.x);
        const a2 = Math.atan2(p2.y - c.y, p2.x - c.x);
        let dTheta = a2 - a1;
        if (dTheta <= 0) dTheta += TWO_PI;

        const midAngle = a1 + dTheta * 0.5;
        const midPt = {
          x: c.x + c.r * Math.cos(midAngle),
          y: c.y + c.r * Math.sin(midAngle),
        };
        if (!pointInCircles(midPt, circles, 1e-6)) continue;

        const width = c.r * (1 - Math.cos(dTheta * 0.5));
        if (width < bestWidth) {
          bestWidth = width;
          bestCircleIdx = ci;
          bestStart = a1;
          bestEnd = a2;
          bestDelta = dTheta;
        }
      }

      if (bestCircleIdx >= 0) {
        const c = circles[bestCircleIdx];
        // Exact circular segment area for any delta in (0, 2*PI]
        arcArea += 0.5 * c.r * c.r * (bestDelta - Math.sin(bestDelta));

        // Exact Reynolds Transport Theorem analytical gradient
        const g = grads[bestCircleIdx];
        g.dx += p2.y - p1.y;
        g.dy += p1.x - p2.x;
        g.dr += c.r * bestDelta;

        if (needArcs) {
          arcs.push({
            circleIndex: bestCircleIdx,
            p1: { x: p1.x, y: p1.y },
            p2: { x: p2.x, y: p2.y },
            startAngle: bestStart,
            endAngle: bestEnd,
            deltaAngle: bestDelta,
          });
        }
      }
    }

    const totalArea = Math.max(0, 0.5 * polygonArea2 + arcArea);
    return { area: totalArea, arcs, grads, containedIndex: -1 };
  }

  // <= 1 inner point: either completely disjoint OR smallest circle is fully contained in all others
  let smallestIdx = 0;
  for (let i = 1; i < k; i++) {
    if (circles[i].r < circles[smallestIdx].r) smallestIdx = i;
  }
  const smallest = circles[smallestIdx];

  for (let i = 0; i < k; i++) {
    if (i === smallestIdx) continue;
    const d = Math.hypot(circles[i].x - smallest.x, circles[i].y - smallest.y);
    if (d > circles[i].r - smallest.r + 1e-7) {
      return { area: 0, arcs, grads, containedIndex: -1 };
    }
  }

  grads[smallestIdx].dr = TWO_PI * smallest.r;
  return {
    area: Math.PI * smallest.r * smallest.r,
    arcs,
    grads,
    containedIndex: smallestIdx,
  };
}
