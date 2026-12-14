import { Bounds, CircleGeometry, EllipseGeometry, Point, ShapeGeometry } from '../types';
import { circleCircleIntersection } from './circle';
import {
  EllipseRaw,
  ellipseCurvatureAt,
  ellipseEllipseIntersection,
  ellipseParamAt,
  ellipsePointAt,
  ellipseTangentAt,
  pointInEllipse,
} from './ellipse';

const TWO_PI = Math.PI * 2;
const MERGE_EPS = 1e-4;

export interface RawAtomicFace {
  setIndices: number[];
  bitmask: number;
  path: string;
  outerLoop: Point[];
  holes: Point[][];
  area: number;
  centroid: Point;
  bounds: Bounds;
  samplePoint: Point;
}

/**
 * Converts CircleGeometry or EllipseGeometry into a unified EllipseRaw representation.
 */
function toEllipseRaw(s: CircleGeometry | EllipseGeometry): EllipseRaw {
  if (s.kind === 'circle') {
    return { x: s.x, y: s.y, rx: s.r, ry: s.r, rotation: 0 };
  }
  return { x: s.x, y: s.y, rx: s.rx, ry: s.ry, rotation: s.rotation };
}

/**
 * Tests if a point lies inside a polygon (ray casting).
 */
export function pointInPolygon(p: Point, poly: readonly Point[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInShape(p: Point, s: ShapeGeometry, tol = 1e-6): boolean {
  if (s.kind === 'circle') {
    const dx = p.x - s.x;
    const dy = p.y - s.y;
    return dx * dx + dy * dy <= (s.r + tol) * (s.r + tol);
  }
  if (s.kind === 'ellipse') {
    return pointInEllipse(p, s, tol);
  }
  return pointInPolygon(p, s.points);
}

export function shapeToSvgPath(s: ShapeGeometry): string {
  if (s.kind === 'circle') {
    const x1 = s.x - s.r;
    const x2 = s.x + s.r;
    return `M ${x1.toFixed(3)} ${s.y.toFixed(3)} A ${s.r.toFixed(3)} ${s.r.toFixed(3)} 0 1 1 ${x2.toFixed(3)} ${s.y.toFixed(3)} A ${s.r.toFixed(3)} ${s.r.toFixed(3)} 0 1 1 ${x1.toFixed(3)} ${s.y.toFixed(3)} Z`;
  }
  if (s.kind === 'ellipse') {
    const p1 = ellipsePointAt(s, 0);
    const p2 = ellipsePointAt(s, Math.PI);
    const deg = (s.rotation * 180) / Math.PI;
    return `M ${p1.x.toFixed(3)} ${p1.y.toFixed(3)} A ${s.rx.toFixed(3)} ${s.ry.toFixed(3)} ${deg.toFixed(3)} 1 1 ${p2.x.toFixed(3)} ${p2.y.toFixed(3)} A ${s.rx.toFixed(3)} ${s.ry.toFixed(3)} ${deg.toFixed(3)} 1 1 ${p1.x.toFixed(3)} ${p1.y.toFixed(3)} Z`;
  }
  return s.path;
}

function sampleEllipseArc(e: EllipseRaw, t1: number, dt: number, stepsPerQuarter = 10): Point[] {
  const steps = Math.max(2, Math.ceil((Math.abs(dt) / (Math.PI * 0.5)) * stepsPerQuarter));
  const pts: Point[] = [];
  for (let i = 0; i < steps; i++) {
    const t = t1 + (dt * i) / steps;
    pts.push(ellipsePointAt(e, t));
  }
  return pts;
}

function computeLoopBounds(pts: readonly Point[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function polygonSignedAreaAndCentroid(pts: readonly Point[]): { area: number; centroid: Point } {
  const n = pts.length;
  if (n < 3) return { area: 0, centroid: { x: 0, y: 0 } };
  let a2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const cross = p1.x * p2.y - p2.x * p1.y;
    a2 += cross;
    cx += (p1.x + p2.x) * cross;
    cy += (p1.y + p2.y) * cross;
  }
  const area = 0.5 * a2;
  if (Math.abs(area) < 1e-12) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    return { area: 0, centroid: { x: sx / n, y: sy / n } };
  }
  return { area, centroid: { x: cx / (6 * area), y: cy / (6 * area) } };
}

interface ArcHalfEdge {
  id: number;
  from: number;
  to: number;
  shapeIndex: number;
  tStart: number;
  tEnd: number;
  deltaT: number; // > 0 for forward (+t), < 0 for reverse (-t)
  outAngle: number;
  signedCurvature: number;
  twin: number;
  next: number;
  visited: boolean;
}

interface TracedLoop {
  signedArea: number;
  path: string;
  sampled: Point[];
  sampleInteriorPoint: Point;
  bounds: Bounds;
  centroid: Point;
  shapeMaskHint?: number;
}

/**
 * Builds the EXACT Circular/Elliptical-Arc Planar Arrangement (DCEL / Half-Edge Subdivision)
 * for any combination of circles and rotated ellipses!
 *
 * Extracts every single atomic disjoint face (including holes inside nested sets),
 * computes exact Green's-theorem areas and exact SVG `M ... A ... Z` paths,
 * and tags each face with its exact set membership bitmask.
 */
export function buildConicArrangement(
  shapes: readonly (CircleGeometry | EllipseGeometry)[],
): RawAtomicFace[] {
  const n = shapes.length;
  if (n === 0) return [];

  const ellipses = shapes.map(toEllipseRaw);

  // 1. Collect all pairwise intersection vertices (merged within MERGE_EPS)
  const vertices: Point[] = [];
  const shapeVerts: Array<Array<{ vIdx: number; t: number }>> = Array.from({ length: n }, () => []);

  const addVertex = (p: Point): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (Math.hypot(vertices[i].x - p.x, vertices[i].y - p.y) < MERGE_EPS) {
        return i;
      }
    }
    vertices.push({ x: p.x, y: p.y });
    return vertices.length - 1;
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let pts: Point[];
      if (shapes[i].kind === 'circle' && shapes[j].kind === 'circle') {
        const ci = shapes[i] as CircleGeometry;
        const cj = shapes[j] as CircleGeometry;
        pts = circleCircleIntersection(
          { x: ci.x, y: ci.y, r: ci.r },
          { x: cj.x, y: cj.y, r: cj.r },
        );
      } else {
        pts = ellipseEllipseIntersection(ellipses[i], ellipses[j]);
      }

      for (const p of pts) {
        const vIdx = addVertex(p);
        shapeVerts[i].push({ vIdx, t: ellipseParamAt(ellipses[i], vertices[vIdx]) });
        shapeVerts[j].push({ vIdx, t: ellipseParamAt(ellipses[j], vertices[vIdx]) });
      }
    }
  }

  // 2. Split each curve with intersections into elementary directed half-edges;
  //    curves with 0 intersections become isolated full-ellipse loops (1 positive face + 1 negative hole)
  const halfEdges: ArcHalfEdge[] = [];
  const outgoing: number[][] = Array.from({ length: vertices.length }, () => []);
  const isolatedLoops: TracedLoop[] = [];

  for (let si = 0; si < n; si++) {
    const e = ellipses[si];
    // Deduplicate vertex entries on this curve
    const seen = new Set<number>();
    const uniqueVerts: Array<{ vIdx: number; t: number }> = [];
    for (const entry of shapeVerts[si]) {
      if (!seen.has(entry.vIdx)) {
        seen.add(entry.vIdx);
        uniqueVerts.push(entry);
      }
    }

    if (uniqueVerts.length <= 1) {
      // Isolated full closed shape (disjoint or strictly nested)
      const fullArea = Math.PI * e.rx * e.ry;
      const fwdPath = shapeToSvgPath(shapes[si]);
      const sampled = sampleEllipseArc(e, 0, TWO_PI, 16);
      const bounds = computeLoopBounds(sampled);
      const center = { x: e.x, y: e.y };

      // Positive interior loop
      isolatedLoops.push({
        signedArea: fullArea,
        path: fwdPath,
        sampled,
        sampleInteriorPoint: center,
        bounds,
        centroid: center,
      });

      // Negative hole loop (punches a hole inside any containing outer shape!)
      const p1 = ellipsePointAt(e, 0);
      const p2 = ellipsePointAt(e, Math.PI);
      const deg = (e.rotation * 180) / Math.PI;
      const revPath = `M ${p1.x.toFixed(3)} ${p1.y.toFixed(3)} A ${e.rx.toFixed(3)} ${e.ry.toFixed(3)} ${deg.toFixed(3)} 1 0 ${p2.x.toFixed(3)} ${p2.y.toFixed(3)} A ${e.rx.toFixed(3)} ${e.ry.toFixed(3)} ${deg.toFixed(3)} 1 0 ${p1.x.toFixed(3)} ${p1.y.toFixed(3)} Z`;
      isolatedLoops.push({
        signedArea: -fullArea,
        path: revPath,
        sampled: [...sampled].reverse(),
        sampleInteriorPoint: center,
        bounds,
        centroid: center,
      });
      continue;
    }

    // Sort intersection points along shape perimeter by eccentric angle t ascending
    uniqueVerts.sort((a, b) => a.t - b.t);
    const m = uniqueVerts.length;

    for (let k = 0; k < m; k++) {
      const a = uniqueVerts[k];
      const b = uniqueVerts[(k + 1) % m];
      if (a.vIdx === b.vIdx) continue;

      let dt = b.t - a.t;
      if (dt <= 0) dt += TWO_PI;
      if (dt < 1e-7) continue;

      const tangA = ellipseTangentAt(e, a.t);
      const tangB = ellipseTangentAt(e, b.t);
      const curvA = ellipseCurvatureAt(e, a.t);
      const curvB = ellipseCurvatureAt(e, b.t);

      const fwdId = halfEdges.length;
      const revId = fwdId + 1;

      halfEdges.push({
        id: fwdId,
        from: a.vIdx,
        to: b.vIdx,
        shapeIndex: si,
        tStart: a.t,
        tEnd: b.t,
        deltaT: dt,
        outAngle: Math.atan2(tangA.y, tangA.x),
        signedCurvature: curvA,
        twin: revId,
        next: -1,
        visited: false,
      });
      halfEdges.push({
        id: revId,
        from: b.vIdx,
        to: a.vIdx,
        shapeIndex: si,
        tStart: b.t,
        tEnd: a.t,
        deltaT: -dt,
        outAngle: Math.atan2(-tangB.y, -tangB.x),
        signedCurvature: -curvB,
        twin: fwdId,
        next: -1,
        visited: false,
      });

      outgoing[a.vIdx].push(fwdId);
      outgoing[b.vIdx].push(revId);
    }
  }

  // 3. Sort outgoing half-edges at each vertex ascending by (outAngle, +signedCurvature)
  //    and link next(e) = outgoing edge immediately BEFORE twin(e) in cyclic order!
  for (let v = 0; v < vertices.length; v++) {
    const edges = outgoing[v];
    if (edges.length === 0) continue;
    edges.sort((ia, ib) => {
      const ea = halfEdges[ia];
      const eb = halfEdges[ib];
      const diff = ea.outAngle - eb.outAngle;
      if (Math.abs(diff) > 1e-6) return diff;
      return ea.signedCurvature - eb.signedCurvature;
    });

    const deg = edges.length;
    for (let i = 0; i < deg; i++) {
      const outEdge = halfEdges[edges[i]];
      const inEdge = halfEdges[outEdge.twin];
      const prevIdx = (i - 1 + deg) % deg;
      inEdge.next = edges[prevIdx];
    }
  }

  // 4. Trace all minimal half-edge cycles
  const loops: TracedLoop[] = [...isolatedLoops];

  for (let i = 0; i < halfEdges.length; i++) {
    if (halfEdges[i].visited || halfEdges[i].next < 0) continue;

    const cycle: ArcHalfEdge[] = [];
    let cur = i;
    let guard = 0;
    while (cur >= 0 && !halfEdges[cur].visited && guard++ <= halfEdges.length) {
      const he = halfEdges[cur];
      he.visited = true;
      cycle.push(he);
      cur = he.next;
    }
    if (cycle.length === 0) continue;

    // Compute exact signed area (shoelace of chords + signed elliptical segments)
    // and build exact SVG path + sampled polyline
    let polyArea2 = 0;
    let segArea = 0;
    const sampled: Point[] = [];
    const firstPt = vertices[cycle[0].from];
    const pathSegs: string[] = [`M ${firstPt.x.toFixed(3)} ${firstPt.y.toFixed(3)}`];

    for (const he of cycle) {
      const p1 = vertices[he.from];
      const p2 = vertices[he.to];
      const e = ellipses[he.shapeIndex];

      polyArea2 += p1.x * p2.y - p2.x * p1.y;
      const absDt = Math.abs(he.deltaT);
      const sArea = 0.5 * e.rx * e.ry * (absDt - Math.sin(absDt));
      segArea += he.deltaT > 0 ? sArea : -sArea;

      const largeArc = absDt > Math.PI ? 1 : 0;
      const sweep = he.deltaT > 0 ? 1 : 0;
      const deg = (e.rotation * 180) / Math.PI;
      pathSegs.push(
        `A ${e.rx.toFixed(3)} ${e.ry.toFixed(3)} ${deg.toFixed(3)} ${largeArc} ${sweep} ${p2.x.toFixed(3)} ${p2.y.toFixed(3)}`,
      );

      const arcPts = sampleEllipseArc(e, he.tStart, he.deltaT, 10);
      for (const pt of arcPts) sampled.push(pt);
    }
    pathSegs.push('Z');

    const signedArea = 0.5 * polyArea2 + segArea;
    if (Math.abs(signedArea) < 1e-4) continue;

    const bounds = computeLoopBounds(sampled);
    const { centroid } = polygonSignedAreaAndCentroid(sampled);

    // Find a guaranteed interior sample point for positive loops (or boundary midpoint for holes)
    const samplePt = findInteriorSamplePoint(cycle, ellipses, sampled, centroid, signedArea > 0);

    loops.push({
      signedArea,
      path: pathSegs.join(' '),
      sampled,
      sampleInteriorPoint: samplePt,
      bounds,
      centroid,
    });
  }

  // 5. Partition loops into positive outer boundaries and negative holes,
  //    attaching each hole to its smallest enclosing positive face!
  const positives = loops.filter((l) => l.signedArea > 1e-4);
  const negatives = loops.filter((l) => l.signedArea < -1e-4);

  const attachedHoles: TracedLoop[][] = positives.map(() => []);

  for (const hole of negatives) {
    // Pick a point strictly inside the hole (or on its boundary) to find enclosing positive faces
    const probe = hole.sampled[0] ?? hole.centroid;
    const probeAlt = hole.sampleInteriorPoint;
    let bestParent = -1;
    let bestArea = Infinity;

    for (let pi = 0; pi < positives.length; pi++) {
      const pos = positives[pi];
      if (pos.signedArea <= Math.abs(hole.signedArea) + 1e-3) continue;
      if (
        probe.x < pos.bounds.minX - 1e-3 ||
        probe.x > pos.bounds.maxX + 1e-3 ||
        probe.y < pos.bounds.minY - 1e-3 ||
        probe.y > pos.bounds.maxY + 1e-3
      ) {
        continue;
      }
      if (pointInPolygon(probeAlt, pos.sampled) || pointInPolygon(probe, pos.sampled)) {
        if (pos.signedArea < bestArea) {
          bestArea = pos.signedArea;
          bestParent = pi;
        }
      }
    }

    if (bestParent >= 0) {
      attachedHoles[bestParent].push(hole);
    }
  }

  // 6. Build final RawAtomicFace list with exact bitmasks & hole-subtracted areas
  const faces: RawAtomicFace[] = [];

  for (let pi = 0; pi < positives.length; pi++) {
    const outer = positives[pi];
    const holes = attachedHoles[pi];

    let netArea = outer.signedArea;
    for (const h of holes) netArea += h.signedArea; // h.signedArea < 0
    if (netArea <= 1e-4) continue;

    // Pick a sample point guaranteed inside `outer` and OUTSIDE every `hole`!
    const validSample = pickPointOutsideHoles(outer, holes);

    // Test set membership against every conic shape
    const setIndices: number[] = [];
    let bitmask = 0;
    for (let si = 0; si < n; si++) {
      if (pointInEllipse(validSample, ellipses[si], 1e-6)) {
        setIndices.push(si);
        if (n <= 30) bitmask |= 1 << si;
      }
    }
    if (setIndices.length === 0) continue; // Interior void surrounded by circles (belongs to complement!)

    const fullPath =
      holes.length > 0
        ? `${outer.path} ${holes.map((h) => h.path).join(' ')}`
        : outer.path;

    faces.push({
      setIndices,
      bitmask: n <= 30 ? bitmask : -1,
      path: fullPath,
      outerLoop: outer.sampled,
      holes: holes.map((h) => h.sampled),
      area: netArea,
      centroid: holes.length === 0 ? outer.centroid : validSample,
      bounds: outer.bounds,
      samplePoint: validSample,
    });
  }

  return faces;
}

function findInteriorSamplePoint(
  cycle: readonly ArcHalfEdge[],
  ellipses: readonly EllipseRaw[],
  sampled: readonly Point[],
  centroid: Point,
  isPositive: boolean,
): Point {
  if (isPositive && pointInPolygon(centroid, sampled)) {
    return centroid;
  }
  // Nudge slightly inward along the left normal of the longest arc midpoint
  let bestEdge = cycle[0];
  let bestArcLen = -1;
  for (const he of cycle) {
    const e = ellipses[he.shapeIndex];
    const approxLen = Math.abs(he.deltaT) * 0.5 * (e.rx + e.ry);
    if (approxLen > bestArcLen) {
      bestArcLen = approxLen;
      bestEdge = he;
    }
  }
  const e = ellipses[bestEdge.shapeIndex];
  const midT = bestEdge.tStart + bestEdge.deltaT * 0.5;
  const midPt = ellipsePointAt(e, midT);
  const tang = ellipseTangentAt(e, midT);
  const sign = bestEdge.deltaT > 0 ? 1 : -1;
  const tx = tang.x * sign;
  const ty = tang.y * sign;
  const tLen = Math.hypot(tx, ty) || 1;
  // Left normal in numerical (x,y) coords is (-ty, +tx)
  const nx = -ty / tLen;
  const ny = tx / tLen;

  for (const step of [0.5, 0.15, 0.04, 0.01, 0.002]) {
    const d = Math.min(bestArcLen * 0.25, step * Math.min(e.rx, e.ry) * 0.1 + step);
    const cand = { x: midPt.x + nx * d, y: midPt.y + ny * d };
    if (isPositive && pointInPolygon(cand, sampled)) return cand;
    if (!isPositive) return cand;
  }
  return midPt;
}

function pickPointOutsideHoles(outer: TracedLoop, holes: readonly TracedLoop[]): Point {
  const inAnyHole = (p: Point) => holes.some((h) => pointInPolygon(p, h.sampled));

  if (pointInPolygon(outer.sampleInteriorPoint, outer.sampled) && !inAnyHole(outer.sampleInteriorPoint)) {
    return outer.sampleInteriorPoint;
  }
  if (pointInPolygon(outer.centroid, outer.sampled) && !inAnyHole(outer.centroid)) {
    return outer.centroid;
  }

  // Grid scan across outer bounding box to find a clear point inside the ring
  const b = outer.bounds;
  for (const res of [9, 19, 33]) {
    for (let gy = 1; gy < res; gy++) {
      for (let gx = 1; gx < res; gx++) {
        const pt = {
          x: b.minX + (b.width * gx) / res,
          y: b.minY + (b.height * gy) / res,
        };
        if (pointInPolygon(pt, outer.sampled) && !inAnyHole(pt)) {
          return pt;
        }
      }
    }
  }
  return outer.sampleInteriorPoint;
}

/**
 * Raster-to-Contour Atomic Face Extractor for mixed/general Polygon shapes
 * (e.g., A.W.F. Edwards 6/7-set polar cogwheel templates where curves have >100 vertices).
 * Uses crisp Marching-Squares contour extraction per bitmask region.
 */
export function buildGeneralShapeArrangement(
  shapes: readonly ShapeGeometry[],
  bounds: Bounds,
  gridRes = 140,
): RawAtomicFace[] {
  const n = shapes.length;
  if (n === 0) return [];

  // Fast path: if all shapes are circles or ellipses, use exact analytical DCEL!
  if (shapes.every((s) => s.kind === 'circle' || s.kind === 'ellipse')) {
    return buildConicArrangement(shapes as Array<CircleGeometry | EllipseGeometry>);
  }

  const cols = gridRes;
  const rows = Math.max(40, Math.round((gridRes * bounds.height) / Math.max(1, bounds.width)));
  const dx = bounds.width / cols;
  const dy = bounds.height / rows;
  const cellArea = dx * dy;

  const grid = new Int32Array(cols * rows);
  const regionStats = new Map<
    number,
    { count: number; sumX: number; sumY: number; minX: number; minY: number; maxX: number; maxY: number; sample: Point }
  >();

  for (let r = 0; r < rows; r++) {
    const y = bounds.minY + (r + 0.5) * dy;
    for (let c = 0; c < cols; c++) {
      const x = bounds.minX + (c + 0.5) * dx;
      const pt = { x, y };
      let mask = 0;
      for (let si = 0; si < n; si++) {
        if (pointInShape(pt, shapes[si])) {
          mask |= 1 << si;
        }
      }
      grid[r * cols + c] = mask;
      if (mask > 0) {
        let st = regionStats.get(mask);
        if (!st) {
          st = {
            count: 0,
            sumX: 0,
            sumY: 0,
            minX: x,
            minY: y,
            maxX: x,
            maxY: y,
            sample: pt,
          };
          regionStats.set(mask, st);
        }
        st.count++;
        st.sumX += x;
        st.sumY += y;
        if (x < st.minX) st.minX = x;
        if (y < st.minY) st.minY = y;
        if (x > st.maxX) st.maxX = x;
        if (y > st.maxY) st.maxY = y;
      }
    }
  }

  // Extract clean orthogonal/smoothed boundary polygons for each mask via directed grid boundary tracing
  const faces: RawAtomicFace[] = [];
  for (const [mask, st] of regionStats.entries()) {
    if (st.count < 2) continue;

    // Collect directed boundary edges around cells belonging to `mask`
    const edgeMap = new Map<string, { fx: number; fy: number; tx: number; ty: number }>();
    const vKey = (gx: number, gy: number) => `${gx},${gy}`;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (grid[r * cols + c] !== mask) continue;
        // Top edge (left -> right)
        if (r === 0 || grid[(r - 1) * cols + c] !== mask) {
          edgeMap.set(`${vKey(c, r)}->${vKey(c + 1, r)}`, { fx: c, fy: r, tx: c + 1, ty: r });
        }
        // Right edge (top -> bottom)
        if (c === cols - 1 || grid[r * cols + c + 1] !== mask) {
          edgeMap.set(`${vKey(c + 1, r)}->${vKey(c + 1, r + 1)}`, { fx: c + 1, fy: r, tx: c + 1, ty: r + 1 });
        }
        // Bottom edge (right -> left)
        if (r === rows - 1 || grid[(r + 1) * cols + c] !== mask) {
          edgeMap.set(`${vKey(c + 1, r + 1)}->${vKey(c, r + 1)}`, { fx: c + 1, fy: r + 1, tx: c, ty: r + 1 });
        }
        // Left edge (bottom -> top)
        if (c === 0 || grid[r * cols + c - 1] !== mask) {
          edgeMap.set(`${vKey(c, r + 1)}->${vKey(c, r)}`, { fx: c, fy: r + 1, tx: c, ty: r });
        }
      }
    }

    // Stitch boundary loops
    const adj = new Map<string, Array<{ fx: number; fy: number; tx: number; ty: number; key: string }>>();
    for (const [ek, e] of edgeMap.entries()) {
      const fk = vKey(e.fx, e.fy);
      const list = adj.get(fk) ?? [];
      list.push({ ...e, key: ek });
      adj.set(fk, list);
    }

    const visited = new Set<string>();
    const loops: Point[][] = [];

    for (const [ek, startEdge] of edgeMap.entries()) {
      if (visited.has(ek)) continue;
      const pts: Point[] = [];
      let cur = { ...startEdge, key: ek };
      let guard = 0;
      while (guard++ < edgeMap.size + 4) {
        if (visited.has(cur.key)) break;
        visited.add(cur.key);
        pts.push({
          x: bounds.minX + cur.fx * dx,
          y: bounds.minY + cur.fy * dy,
        });
        const nexts = adj.get(vKey(cur.tx, cur.ty));
        const next = nexts?.find((ne) => !visited.has(ne.key));
        if (!next) break;
        cur = next;
      }
      if (pts.length >= 4) {
        // Gentle Laplacian smoothing (2 iterations) to remove pixel staircases
        const smoothed = smoothLoop(pts, 2);
        loops.push(smoothed);
      }
    }

    if (loops.length === 0) continue;
    loops.sort(
      (a, b) =>
        Math.abs(polygonSignedAreaAndCentroid(b).area) -
        Math.abs(polygonSignedAreaAndCentroid(a).area),
    );
    const outer = loops[0];
    const holes = loops.slice(1);
    const path = loops
      .map(
        (lp) =>
          `M ${lp[0].x.toFixed(2)} ${lp[0].y.toFixed(2)} ` +
          lp
            .slice(1)
            .map((p) => `L ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
            .join(' ') +
          ' Z',
      )
      .join(' ');

    const setIndices: number[] = [];
    for (let si = 0; si < n; si++) {
      if (mask & (1 << si)) setIndices.push(si);
    }

    const centroid = { x: st.sumX / st.count, y: st.sumY / st.count };
    const samplePoint = pointInPolygon(centroid, outer) ? centroid : st.sample;

    faces.push({
      setIndices,
      bitmask: mask,
      path,
      outerLoop: outer,
      holes,
      area: st.count * cellArea,
      centroid,
      bounds: {
        minX: st.minX,
        minY: st.minY,
        maxX: st.maxX,
        maxY: st.maxY,
        width: st.maxX - st.minX,
        height: st.maxY - st.minY,
      },
      samplePoint,
    });
  }

  return faces;
}

function smoothLoop(pts: readonly Point[], iterations: number): Point[] {
  let cur = pts.map((p) => ({ ...p }));
  const n = cur.length;
  for (let it = 0; it < iterations; it++) {
    const next: Point[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const prev = cur[(i - 1 + n) % n];
      const self = cur[i];
      const nxt = cur[(i + 1) % n];
      next[i] = {
        x: 0.25 * prev.x + 0.5 * self.x + 0.25 * nxt.x,
        y: 0.25 * prev.y + 0.5 * self.y + 0.25 * nxt.y,
      };
    }
    cur = next;
  }
  return cur;
}
