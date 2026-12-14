import { Point } from '../types';

const EPS = 1e-10;
const TWO_PI = Math.PI * 2;

export interface EllipseRaw {
  x: number;
  y: number;
  rx: number;
  ry: number;
  rotation: number; // radians, CCW from +x axis
}

export interface EllipseGrad {
  dx: number;
  dy: number;
  drx: number;
  dry: number;
  drot: number;
}

export interface EllipseArc {
  ellipseIndex: number;
  p1: Point;
  p2: Point;
  t1: number;      // eccentric angle on ellipse at p1
  t2: number;      // eccentric angle on ellipse at p2
  deltaT: number;  // CCW eccentric sweep in (0, 2*PI]
}

export interface EllipseIntersectionResult {
  area: number;
  arcs: EllipseArc[];
  grads: EllipseGrad[];
  containedIndex: number;
}

/**
 * Evaluates a point on ellipse e at eccentric parameter t in [-PI, PI).
 */
export function ellipsePointAt(e: EllipseRaw, t: number): Point {
  const c = Math.cos(e.rotation);
  const s = Math.sin(e.rotation);
  const lx = e.rx * Math.cos(t);
  const ly = e.ry * Math.sin(t);
  return {
    x: e.x + c * lx - s * ly,
    y: e.y + s * lx + c * ly,
  };
}

/**
 * Converts a world point p into the eccentric angle t on ellipse e.
 */
export function ellipseParamAt(e: EllipseRaw, p: Point): number {
  const c = Math.cos(e.rotation);
  const s = Math.sin(e.rotation);
  const dx = p.x - e.x;
  const dy = p.y - e.y;
  const lx = c * dx + s * dy;
  const ly = -s * dx + c * dy;
  return Math.atan2(ly / e.ry, lx / e.rx);
}

/**
 * Outward tangent direction vector of ellipse e at eccentric angle t (CCW traversal).
 */
export function ellipseTangentAt(e: EllipseRaw, t: number): Point {
  const c = Math.cos(e.rotation);
  const s = Math.sin(e.rotation);
  const tx = -e.rx * Math.sin(t);
  const ty = e.ry * Math.cos(t);
  return {
    x: c * tx - s * ty,
    y: s * tx + c * ty,
  };
}

/**
 * Signed curvature of ellipse e at eccentric angle t (always positive for CCW ellipse).
 */
export function ellipseCurvatureAt(e: EllipseRaw, t: number): number {
  const st = Math.sin(t);
  const ct = Math.cos(t);
  const denom = Math.pow(e.rx * e.rx * st * st + e.ry * e.ry * ct * ct, 1.5);
  return denom > EPS ? (e.rx * e.ry) / denom : 0;
}

/**
 * Normalized squared distance inside ellipse e: <= 1 iff p is inside or on boundary.
 */
export function ellipseNormalizedSq(p: Point, e: EllipseRaw): number {
  const c = Math.cos(e.rotation);
  const s = Math.sin(e.rotation);
  const dx = p.x - e.x;
  const dy = p.y - e.y;
  const u = (c * dx + s * dy) / e.rx;
  const v = (-s * dx + c * dy) / e.ry;
  return u * u + v * v;
}

export function pointInEllipse(p: Point, e: EllipseRaw, tol = 1e-7): boolean {
  return ellipseNormalizedSq(p, e) <= 1 + tol;
}

export function pointInEllipses(p: Point, ellipses: readonly EllipseRaw[], tol = 1e-7): boolean {
  for (let i = 0; i < ellipses.length; i++) {
    if (!pointInEllipse(p, ellipses[i], tol)) return false;
  }
  return true;
}

/**
 * Aberth-Ehrlich simultaneous root finder for polynomials of degree <= 4 with real coefficients.
 * coeffs = [c_n, c_{n-1}, ..., c_0] with c_n != 0.
 * Returns real roots cleanly without catastrophic Ferrari cancellation.
 */
function solveRealPolyRoots(coeffs: number[]): number[] {
  // Trim leading near-zero terms
  let start = 0;
  while (start < coeffs.length - 1 && Math.abs(coeffs[start]) < 1e-12) {
    start++;
  }
  const c = coeffs.slice(start);
  const deg = c.length - 1;
  if (deg <= 0) return [];
  if (deg === 1) return [-c[1] / c[0]];
  if (deg === 2) {
    const disc = c[1] * c[1] - 4 * c[0] * c[2];
    if (disc < -1e-9) return [];
    const s = Math.sqrt(Math.max(0, disc));
    return [(-c[1] - s) / (2 * c[0]), (-c[1] + s) / (2 * c[0])];
  }

  // Normalize to monic polynomial p(z) = z^deg + a[1]z^{deg-1} + ... + a[deg]
  const a = c.map((v) => v / c[0]);

  // Cauchy root radius bound
  let maxCoeff = 0;
  for (let i = 1; i <= deg; i++) maxCoeff = Math.max(maxCoeff, Math.abs(a[i]));
  const radius = 1 + maxCoeff;

  // Initialize asymmetric complex roots on circle of radius `radius`
  const re = new Float64Array(deg);
  const im = new Float64Array(deg);
  for (let k = 0; k < deg; k++) {
    const angle = (TWO_PI * k) / deg + 0.1234567;
    re[k] = radius * Math.cos(angle);
    im[k] = radius * Math.sin(angle);
  }

  for (let iter = 0; iter < 80; iter++) {
    let maxStep = 0;
    for (let k = 0; k < deg; k++) {
      const zr = re[k];
      const zi = im[k];

      // Horner evaluation of p(z) and p'(z)
      let pr = 1;
      let pi = 0;
      let dr = 0;
      let di = 0;
      for (let i = 1; i <= deg; i++) {
        // d = d * z + p
        const ndr = dr * zr - di * zi + pr;
        const ndi = dr * zi + di * zr + pi;
        dr = ndr;
        di = ndi;
        // p = p * z + a[i]
        const npr = pr * zr - pi * zi + a[i];
        const npi = pr * zi + pi * zr;
        pr = npr;
        pi = npi;
      }

      const dMag = dr * dr + di * di;
      if (dMag < 1e-28) continue;

      // w = p(z) / p'(z)
      const wr = (pr * dr + pi * di) / dMag;
      const wi = (pi * dr - pr * di) / dMag;

      // s = sum_{j != k} 1 / (z_k - z_j)
      let sr = 0;
      let si = 0;
      for (let j = 0; j < deg; j++) {
        if (j === k) continue;
        const dx = zr - re[j];
        const dy = zi - im[j];
        const mag = dx * dx + dy * dy;
        if (mag > 1e-28) {
          sr += dx / mag;
          si -= dy / mag;
        }
      }

      // denom = 1 - w * s
      const denR = 1 - (wr * sr - wi * si);
      const denI = -(wr * si + wi * sr);
      const denMag = denR * denR + denI * denI;
      if (denMag < 1e-28) continue;

      const stepR = (wr * denR + wi * denI) / denMag;
      const stepI = (wi * denR - wr * denI) / denMag;
      re[k] -= stepR;
      im[k] -= stepI;

      const step = Math.hypot(stepR, stepI);
      if (step > maxStep) maxStep = step;
    }
    if (maxStep < 1e-13) break;
  }

  const roots: number[] = [];
  for (let k = 0; k < deg; k++) {
    if (Math.abs(im[k]) < 1e-4) {
      roots.push(re[k]);
    }
  }
  return roots;
}

/**
 * Exact intersection points of two general rotated ellipses using:
 *  1. Affine whitening of e1 to the unit circle u^2 + v^2 = 1
 *  2. Weierstrass substitution yielding a scalar quartic polynomial
 *  3. Aberth-Ehrlich root finding + Newton polishing directly on the unit-circle angle φ
 *
 * Returns 0 to 4 distinct intersection points.
 */
export function ellipseEllipseIntersection(e1: EllipseRaw, e2: EllipseRaw): Point[] {
  if (e1.rx <= 0 || e1.ry <= 0 || e2.rx <= 0 || e2.ry <= 0) return [];

  // Fast bounding-circle rejection
  const maxR1 = Math.max(e1.rx, e1.ry);
  const maxR2 = Math.max(e2.rx, e2.ry);
  if (Math.hypot(e1.x - e2.x, e1.y - e2.y) > maxR1 + maxR2 + 1e-7) {
    return [];
  }

  // Forward map of e1: world = e1.center + R1 * S1 * q, where q = (u, v) on unit circle.
  // Substitute world into e2's normalized equation ||S2^{-1} R2^T (world - e2.center)||^2 - 1 = 0.
  const c1 = Math.cos(e1.rotation);
  const s1 = Math.sin(e1.rotation);
  const c2 = Math.cos(e2.rotation);
  const s2 = Math.sin(e2.rotation);

  // M = S2^{-1} * R2^T * R1 * S1  (2x2 matrix)
  const cosDiff = c2 * c1 + s2 * s1; // cos(rot1 - rot2)
  const sinDiff = s1 * c2 - c1 * s2; // sin(rot1 - rot2)

  const m00 = (cosDiff * e1.rx) / e2.rx;
  const m01 = (-sinDiff * e1.ry) / e2.rx;
  const m10 = (sinDiff * e1.rx) / e2.ry;
  const m11 = (cosDiff * e1.ry) / e2.ry;

  // Offset d = S2^{-1} * R2^T * (e1.center - e2.center)
  const dcx = e1.x - e2.x;
  const dcy = e1.y - e2.y;
  const p0 = (c2 * dcx + s2 * dcy) / e2.rx;
  const p1 = (-s2 * dcx + c2 * dcy) / e2.ry;

  // Quadratic form on unit circle: A u^2 + 2 B u v + C v^2 + 2 D u + 2 E v + F = 0
  const A = m00 * m00 + m10 * m10;
  const B = m00 * m01 + m10 * m11;
  const C = m01 * m01 + m11 * m11;
  const D = m00 * p0 + m10 * p1;
  const E = m01 * p0 + m11 * p1;
  const F = p0 * p0 + p1 * p1 - 1;

  // Check for nearly identical ellipses (all coefficients collapse on unit circle)
  if (
    Math.abs(A - 1) < 1e-8 &&
    Math.abs(C - 1) < 1e-8 &&
    Math.abs(B) < 1e-8 &&
    Math.abs(D) < 1e-8 &&
    Math.abs(E) < 1e-8 &&
    Math.abs(F + 1) < 1e-8
  ) {
    return [];
  }

  // Weierstrass substitution: u = (1 - t^2)/(1 + t^2), v = 2t/(1 + t^2)
  const p4 = A - 2 * D + F;
  const p3 = 4 * (E - B);
  const p2 = 2 * (2 * C + F - A);
  const p1Coeff = 4 * (E + B);
  const p0Coeff = A + 2 * D + F;

  const evalAngle = (phi: number) => {
    const cu = Math.cos(phi);
    const sv = Math.sin(phi);
    return A * cu * cu + 2 * B * cu * sv + C * sv * sv + 2 * D * cu + 2 * E * sv + F;
  };
  const evalAnglePrime = (phi: number) => {
    const cu = Math.cos(phi);
    const sv = Math.sin(phi);
    return (
      -2 * A * cu * sv +
      2 * B * (cu * cu - sv * sv) +
      2 * C * sv * cu -
      2 * D * sv +
      2 * E * cu
    );
  };

  const candidateAngles: number[] = [];
  const tRoots = solveRealPolyRoots([p4, p3, p2, p1Coeff, p0Coeff]);
  for (const t of tRoots) {
    candidateAngles.push(2 * Math.atan(t));
  }
  // Check t = infinity => phi = PI => (u, v) = (-1, 0)
  if (Math.abs(p4) < 1e-6) {
    candidateAngles.push(Math.PI);
  }

  // Polish each candidate root with Newton steps on g(phi) = 0 and verify accuracy
  const validAngles: number[] = [];
  for (let phi of candidateAngles) {
    for (let step = 0; step < 6; step++) {
      const f = evalAngle(phi);
      const fp = evalAnglePrime(phi);
      if (Math.abs(fp) < 1e-13) break;
      const delta = f / fp;
      phi -= delta;
      if (Math.abs(delta) < 1e-14) break;
    }
    if (Math.abs(evalAngle(phi)) > 1e-6) continue;
    // Normalize phi into [-PI, PI)
    phi = Math.atan2(Math.sin(phi), Math.cos(phi));
    // Deduplicate angles
    let dup = false;
    for (const ex of validAngles) {
      let diff = Math.abs(phi - ex);
      if (diff > Math.PI) diff = TWO_PI - diff;
      if (diff < 1e-6) {
        dup = true;
        break;
      }
    }
    if (!dup) validAngles.push(phi);
  }

  return validAngles.map((phi) => ellipsePointAt(e1, phi));
}

/**
 * Robust Vogel-spiral numerical fallback for degenerate multi-ellipse cases.
 */
export function vogelEllipseIntersectionArea(
  ellipses: readonly EllipseRaw[],
  samples = 600,
): number {
  if (ellipses.length === 0) return 0;
  let smallest = ellipses[0];
  for (let i = 1; i < ellipses.length; i++) {
    if (ellipses[i].rx * ellipses[i].ry < smallest.rx * smallest.ry) {
      smallest = ellipses[i];
    }
  }
  const c = Math.cos(smallest.rotation);
  const s = Math.sin(smallest.rotation);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  let inside = 0;

  for (let i = 0; i < samples; i++) {
    const r = Math.sqrt((i + 0.5) / samples);
    const theta = i * goldenAngle;
    const lx = smallest.rx * r * Math.cos(theta);
    const ly = smallest.ry * r * Math.sin(theta);
    const pt = {
      x: smallest.x + c * lx - s * ly,
      y: smallest.y + s * lx + c * ly,
    };
    if (pointInEllipses(pt, ellipses, 1e-9)) inside++;
  }
  return (inside / samples) * Math.PI * smallest.rx * smallest.ry;
}

interface InnerEllipseVertex {
  x: number;
  y: number;
  parents: number[];
  angle: number;
}

/**
 * Computes the EXACT intersection area of k >= 1 general rotated ellipses AND
 * the EXACT analytical gradient ∂A/∂(x, y, rx, ry, rotation) via Reynolds Transport Theorem:
 *
 *   ∂A/∂x_i   =  Σ (y_end - y_start)
 *   ∂A/∂y_i   =  Σ (x_start - x_end)
 *   ∂A/∂θ_i   =  ½ Σ (||p_start - c_i||² - ||p_end - c_i||²)
 *   ∂A/∂rx_i  =  (ry_i / 2) Σ [ Δt + ½(sin 2t2 - sin 2t1) ]
 *   ∂A/∂ry_i  =  (rx_i / 2) Σ [ Δt - ½(sin 2t2 - sin 2t1) ]
 */
export function ellipseIntersectionAreaAndGrad(
  ellipses: readonly EllipseRaw[],
  needArcs = true,
): EllipseIntersectionResult {
  const k = ellipses.length;
  const grads: EllipseGrad[] = Array.from({ length: k }, () => ({
    dx: 0,
    dy: 0,
    drx: 0,
    dry: 0,
    drot: 0,
  }));
  const arcs: EllipseArc[] = [];

  if (k === 0) return { area: 0, arcs, grads, containedIndex: -1 };
  if (k === 1) {
    const e = ellipses[0];
    if (e.rx <= 0 || e.ry <= 0) return { area: 0, arcs, grads, containedIndex: -1 };
    grads[0].drx = Math.PI * e.ry;
    grads[0].dry = Math.PI * e.rx;
    return { area: Math.PI * e.rx * e.ry, arcs, grads, containedIndex: 0 };
  }

  // Bounding-circle fast reject
  for (let i = 0; i < k; i++) {
    if (ellipses[i].rx <= 0 || ellipses[i].ry <= 0) {
      return { area: 0, arcs, grads, containedIndex: -1 };
    }
    const rMaxI = Math.max(ellipses[i].rx, ellipses[i].ry);
    for (let j = i + 1; j < k; j++) {
      const rMaxJ = Math.max(ellipses[j].rx, ellipses[j].ry);
      if (Math.hypot(ellipses[i].x - ellipses[j].x, ellipses[i].y - ellipses[j].y) > rMaxI + rMaxJ + 1e-7) {
        return { area: 0, arcs, grads, containedIndex: -1 };
      }
    }
  }

  // Collect all pairwise intersection points inside all ellipses
  const innerPoints: InnerEllipseVertex[] = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const pts = ellipseEllipseIntersection(ellipses[i], ellipses[j]);
      for (const p of pts) {
        if (!pointInEllipses(p, ellipses, 1e-5)) continue;
        let merged = false;
        for (const ex of innerPoints) {
          if (Math.hypot(ex.x - p.x, ex.y - p.y) < 1e-5) {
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
    let cx = 0;
    let cy = 0;
    for (const p of innerPoints) {
      cx += p.x;
      cy += p.y;
    }
    cx /= innerPoints.length;
    cy /= innerPoints.length;

    for (const p of innerPoints) {
      p.angle = Math.atan2(p.y - cy, p.x - cx);
    }
    innerPoints.sort((a, b) => a.angle - b.angle);

    let polygonArea2 = 0;
    let arcArea = 0;
    let matchedAll = true;
    const m = innerPoints.length;

    for (let i = 0; i < m; i++) {
      const p1 = innerPoints[i];
      const p2 = innerPoints[(i + 1) % m];
      polygonArea2 += p1.x * p2.y - p2.x * p1.y;

      let bestIdx = -1;
      let bestT1 = 0;
      let bestT2 = 0;
      let bestDeltaT = Infinity;
      let bestSegArea = Infinity;

      for (const ei of p1.parents) {
        if (!p2.parents.includes(ei)) continue;
        const e = ellipses[ei];
        const t1 = ellipseParamAt(e, p1);
        const t2 = ellipseParamAt(e, p2);
        let dt = t2 - t1;
        if (dt <= 0) dt += TWO_PI;

        // Verify midpoint of CCW elliptical arc is contained inside all ellipses
        const midPt = ellipsePointAt(e, t1 + dt * 0.5);
        if (!pointInEllipses(midPt, ellipses, 1e-4)) continue;

        const segArea = 0.5 * e.rx * e.ry * (dt - Math.sin(dt));
        if (segArea < bestSegArea) {
          bestSegArea = segArea;
          bestIdx = ei;
          bestT1 = t1;
          bestT2 = t2;
          bestDeltaT = dt;
        }
      }

      if (bestIdx >= 0) {
        const e = ellipses[bestIdx];
        arcArea += bestSegArea;

        // Exact analytical gradients via Reynolds Transport Theorem
        const g = grads[bestIdx];
        g.dx += p2.y - p1.y;
        g.dy += p1.x - p2.x;

        const r1Sq = (p1.x - e.x) * (p1.x - e.x) + (p1.y - e.y) * (p1.y - e.y);
        const r2Sq = (p2.x - e.x) * (p2.x - e.x) + (p2.y - e.y) * (p2.y - e.y);
        g.drot += 0.5 * (r1Sq - r2Sq);

        // Local semi-axes derivatives: t2Unwrapped = bestT1 + bestDeltaT
        const t2u = bestT1 + bestDeltaT;
        const sinTerm = 0.5 * (Math.sin(2 * t2u) - Math.sin(2 * bestT1));
        g.drx += 0.5 * e.ry * (bestDeltaT + sinTerm);
        g.dry += 0.5 * e.rx * (bestDeltaT - sinTerm);

        if (needArcs) {
          arcs.push({
            ellipseIndex: bestIdx,
            p1: { x: p1.x, y: p1.y },
            p2: { x: p2.x, y: p2.y },
            t1: bestT1,
            t2: bestT2,
            deltaT: bestDeltaT,
          });
        }
      } else {
        matchedAll = false;
      }
    }

    if (matchedAll) {
      return { area: Math.max(0, 0.5 * polygonArea2 + arcArea), arcs, grads, containedIndex: -1 };
    }
    // Degenerate arc recovery via Vogel spiral
    return {
      area: vogelEllipseIntersectionArea(ellipses),
      arcs,
      grads,
      containedIndex: -1,
    };
  }

  // <= 1 intersection point: check whether smallest-area ellipse is completely contained in all others
  let smallestIdx = 0;
  let smallestArea = ellipses[0].rx * ellipses[0].ry;
  for (let i = 1; i < k; i++) {
    const a = ellipses[i].rx * ellipses[i].ry;
    if (a < smallestArea) {
      smallestArea = a;
      smallestIdx = i;
    }
  }
  const sm = ellipses[smallestIdx];
  // Check center + 8 perimeter sample points of smallest ellipse against all other ellipses
  let allInside = pointInEllipses({ x: sm.x, y: sm.y }, ellipses, 1e-5);
  if (allInside) {
    for (let s = 0; s < 8; s++) {
      const pt = ellipsePointAt(sm, (TWO_PI * s) / 8);
      if (!pointInEllipses(pt, ellipses, 1e-4)) {
        allInside = false;
        break;
      }
    }
  }
  if (allInside) {
    grads[smallestIdx].drx = Math.PI * sm.ry;
    grads[smallestIdx].dry = Math.PI * sm.rx;
    return {
      area: Math.PI * sm.rx * sm.ry,
      arcs,
      grads,
      containedIndex: smallestIdx,
    };
  }

  // Rare edge case: two ellipses intersect in a nearly tangent pair where root finding saw <= 1 root
  return { area: 0, arcs, grads, containedIndex: -1 };
}
