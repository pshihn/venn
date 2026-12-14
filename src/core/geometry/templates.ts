import { CircleGeometry, EllipseGeometry, Point, PolygonGeometry, ShapeGeometry } from '../types';

/**
 * Exact Topological Venn Diagram Templates (guaranteeing all 2^N - 1 non-empty regions):
 *
 *  - N = 1: Single centered circle
 *  - N = 2: Classic symmetric 2-circle Venn (3 regions)
 *  - N = 3: Classic symmetric 3-circle Venn (7 regions)
 *  - N = 4: John Venn's symmetric-pair 4-ellipse construction (all 15 non-empty regions!)
 *  - N = 5: Branko Grünbaum's 5-fold rotationally symmetric 5-ellipse diagram (all 31 regions!)
 *  - N = 6, 7: A.W.F. Edwards' smooth polar cogwheel curves (all 63 / 127 regions!)
 */

function pointsToClosedSmoothPath(pts: readonly Point[]): string {
  const n = pts.length;
  if (n < 3) return '';
  // Catmull-Rom to cubic Bézier closed curve for ultra-crisp Edwards curves
  const segs: string[] = [`M ${pts[0].x.toFixed(3)} ${pts[0].y.toFixed(3)}`];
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
      `C ${cp1x.toFixed(3)} ${cp1y.toFixed(3)} ${cp2x.toFixed(3)} ${cp2y.toFixed(3)} ${p2.x.toFixed(3)} ${p2.y.toFixed(3)}`,
    );
  }
  segs.push('Z');
  return segs.join(' ');
}

/**
 * Generates exact unit-scale Venn templates centered around (0, 0) in math coordinates.
 * Caller scales/centers them cleanly into the target viewport.
 */
export function generateVennTemplate(setIds: readonly string[]): ShapeGeometry[] {
  const n = setIds.length;
  if (n === 0) return [];

  if (n === 1) {
    return [{ kind: 'circle', id: setIds[0], x: 0, y: 0, r: 1 }];
  }

  if (n === 2) {
    return [
      { kind: 'circle', id: setIds[0], x: -0.52, y: 0, r: 1 },
      { kind: 'circle', id: setIds[1], x: 0.52, y: 0, r: 1 },
    ];
  }

  if (n === 3) {
    const d = 0.58;
    const angles = [Math.PI / 2, (7 * Math.PI) / 6, (11 * Math.PI) / 6];
    return setIds.map((id, i): CircleGeometry => ({
      kind: 'circle',
      id,
      x: d * Math.cos(angles[i]),
      y: d * Math.sin(angles[i]),
      r: 1,
    }));
  }

  if (n === 4) {
    // Classic 4-ellipse Venn diagram (two intersecting tilted pairs — guarantees all 15 non-empty regions!)
    const rx = 1.48;
    const ry = 0.78;
    const tilt = 0.68; // ~39 deg
    return [
      { kind: 'ellipse', id: setIds[0], x: -0.52, y: -0.18, rx, ry, rotation: -tilt },
      { kind: 'ellipse', id: setIds[1], x: -0.08, y: 0.24, rx, ry, rotation: -tilt },
      { kind: 'ellipse', id: setIds[2], x: 0.08, y: 0.24, rx, ry, rotation: tilt },
      { kind: 'ellipse', id: setIds[3], x: 0.52, y: -0.18, rx, ry, rotation: tilt },
    ] satisfies EllipseGeometry[];
  }

  if (n === 5) {
    // Branko Grünbaum's famous 5-fold rotationally symmetric 5-ellipse Venn diagram (all 31 regions!)
    // Exact geometry: 5 congruent ellipses with aspect ratio ~2.45, displaced off-center along a rotated frame.
    const rx = 1.56;
    const ry = 0.64;
    const offsetR = 0.44;
    const phaseShift = 0.34;
    const out: EllipseGeometry[] = [];
    for (let k = 0; k < 5; k++) {
      const baseAngle = (2 * Math.PI * k) / 5 + Math.PI / 2;
      const cx = offsetR * Math.cos(baseAngle + phaseShift);
      const cy = offsetR * Math.sin(baseAngle + phaseShift);
      out.push({
        kind: 'ellipse',
        id: setIds[k],
        x: cx,
        y: cy,
        rx,
        ry,
        rotation: baseAngle,
      });
    }
    return out;
  }

  // N >= 6 (best for N = 6, 7): A.W.F. Edwards' smooth polar cogwheel Venn curves!
  //  - Set 0: smooth upper half-plane loop (y >= 0)
  //  - Set 1: smooth right half-plane loop (x >= 0)
  //  - Set 2: central unit circle (r = 1)
  //  - Sets 3..N-1: smooth harmonic cogwheel curves r(θ) = 1 + A_k * cos(2^{k-2} * θ)
  // Guarantees all 2^N - 1 = 63 non-empty regions for N = 6!
  const shapes: ShapeGeometry[] = [];
  const samples = 240;

  const makeRoundedRectLoop = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    rad: number,
    cornerSteps = 8,
  ): Point[] => {
    const pts: Point[] = [];
    const corners: Array<[number, number, number, number]> = [
      [x1 - rad, y1 - rad, 0, Math.PI / 2],
      [x0 + rad, y1 - rad, Math.PI / 2, Math.PI],
      [x0 + rad, y0 + rad, Math.PI, (3 * Math.PI) / 2],
      [x1 - rad, y0 + rad, (3 * Math.PI) / 2, 2 * Math.PI],
    ];
    for (const [cx, cy, a0, a1] of corners) {
      for (let i = 0; i <= cornerSteps; i++) {
        const a = a0 + ((a1 - a0) * i) / cornerSteps;
        pts.push({ x: cx + rad * Math.cos(a), y: cy + rad * Math.sin(a) });
      }
    }
    return pts;
  };

  // Set 0: upper half-plane box (y in [0, 1.85], x in [-1.85, 1.85])
  const upperPts = makeRoundedRectLoop(-1.85, 0, 1.85, 1.85, 0.22);
  shapes.push({
    kind: 'polygon',
    id: setIds[0],
    points: upperPts,
    smooth: false,
    path:
      `M ${upperPts[0].x.toFixed(3)} ${upperPts[0].y.toFixed(3)} ` +
      upperPts
        .slice(1)
        .map((p) => `L ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
        .join(' ') +
      ' Z',
  });

  // Set 1: right half-plane box (x in [0, 1.85], y in [-1.85, 1.85])
  const rightPts = makeRoundedRectLoop(0, -1.85, 1.85, 1.85, 0.22);
  shapes.push({
    kind: 'polygon',
    id: setIds[1],
    points: rightPts,
    smooth: false,
    path:
      `M ${rightPts[0].x.toFixed(3)} ${rightPts[0].y.toFixed(3)} ` +
      rightPts
        .slice(1)
        .map((p) => `L ${p.x.toFixed(3)} ${p.y.toFixed(3)}`)
        .join(' ') +
      ' Z',
  });

  // Set 2: central unit circle
  shapes.push({
    kind: 'circle',
    id: setIds[2],
    x: 0,
    y: 0,
    r: 1.0,
  });

  // Sets 3..N-1: Edwards cosine harmonic cogwheels bisecting every prior sector
  for (let k = 3; k < n; k++) {
    const freq = Math.pow(2, k - 2); // 2, 4, 8, ...
    const amp = 0.52 / Math.pow(1.42, k - 3);
    const pts: Point[] = [];
    for (let i = 0; i < samples; i++) {
      const theta = (2 * Math.PI * i) / samples;
      const r = 1.0 + amp * Math.cos(freq * theta);
      pts.push({
        x: r * Math.cos(theta),
        y: r * Math.sin(theta),
      });
    }
    const poly: PolygonGeometry = {
      kind: 'polygon',
      id: setIds[k],
      points: pts,
      smooth: true,
      path: pointsToClosedSmoothPath(pts),
    };
    shapes.push(poly);
  }

  return shapes;
}
