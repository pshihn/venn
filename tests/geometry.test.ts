import { describe, expect, it } from 'vitest';
import {
  CircleRaw,
  circleIntersectionAreaAndGrad,
  circleOverlap,
  circleOverlapAndGrad,
  distanceFromIntersectArea,
} from '../src/core/geometry/circle';
import {
  EllipseRaw,
  ellipseEllipseIntersection,
  ellipseIntersectionAreaAndGrad,
} from '../src/core/geometry/ellipse';
import { generateVennTemplate } from '../src/core/geometry/templates';
import { buildConicArrangement, buildGeneralShapeArrangement } from '../src/core/geometry/arrangement';
import { CircleGeometry, EllipseGeometry } from '../src/core/types';

describe('Circle geometry & exact Reynolds-transport analytical gradients', () => {
  it('matches finite differences for 2-circle overlap w.r.t. x, y, r', () => {
    const c1: CircleRaw = { x: 1.2, y: -0.7, r: 2.3 };
    const c2: CircleRaw = { x: 2.9, y: 0.4, r: 1.9 };
    const { g1, g2 } = circleOverlapAndGrad(c1, c2);
    const eps = 1e-6;

    const fd = (mod1: Partial<CircleRaw>, mod2: Partial<CircleRaw>) => {
      const a1 = { ...c1, ...mod1 };
      const a2 = { ...c2, ...mod2 };
      const b1 = {
        x: c1.x - ((mod1.x ?? c1.x) - c1.x),
        y: c1.y - ((mod1.y ?? c1.y) - c1.y),
        r: c1.r - ((mod1.r ?? c1.r) - c1.r),
      };
      const b2 = {
        x: c2.x - ((mod2.x ?? c2.x) - c2.x),
        y: c2.y - ((mod2.y ?? c2.y) - c2.y),
        r: c2.r - ((mod2.r ?? c2.r) - c2.r),
      };
      const fa = circleOverlap(a1.r, a2.r, Math.hypot(a1.x - a2.x, a1.y - a2.y));
      const fb = circleOverlap(b1.r, b2.r, Math.hypot(b1.x - b2.x, b1.y - b2.y));
      return (fa - fb) / (2 * eps);
    };

    expect(g1.dx).toBeCloseTo(fd({ x: c1.x + eps }, {}), 5);
    expect(g1.dy).toBeCloseTo(fd({ y: c1.y + eps }, {}), 5);
    expect(g1.dr).toBeCloseTo(fd({ r: c1.r + eps }, {}), 5);
    expect(g2.dx).toBeCloseTo(fd({}, { x: c2.x + eps }), 5);
    expect(g2.dy).toBeCloseTo(fd({}, { y: c2.y + eps }), 5);
    expect(g2.dr).toBeCloseTo(fd({}, { r: c2.r + eps }), 5);
  });

  it('matches finite differences for 3-circle and 4-circle intersections w.r.t. every x, y, r', () => {
    const circles: CircleRaw[] = [
      { x: -0.8, y: -0.4, r: 2.1 },
      { x: 0.9, y: -0.3, r: 2.0 },
      { x: 0.1, y: 1.0, r: 1.9 },
      { x: -0.2, y: 0.2, r: 2.4 },
    ];
    const res = circleIntersectionAreaAndGrad(circles);
    expect(res.area).toBeGreaterThan(2);
    const eps = 1e-6;

    for (let i = 0; i < circles.length; i++) {
      for (const prop of ['x', 'y', 'r'] as const) {
        const plus = circles.map((c, idx) => (idx === i ? { ...c, [prop]: c[prop] + eps } : c));
        const minus = circles.map((c, idx) => (idx === i ? { ...c, [prop]: c[prop] - eps } : c));
        const numGrad =
          (circleIntersectionAreaAndGrad(plus, false).area -
            circleIntersectionAreaAndGrad(minus, false).area) /
          (2 * eps);
        const anaGrad = prop === 'x' ? res.grads[i].dx : prop === 'y' ? res.grads[i].dy : res.grads[i].dr;
        expect(anaGrad).toBeCloseTo(numGrad, 4);
      }
    }
  });

  it('roundtrips distanceFromIntersectArea cleanly and clamps invalid inputs safely', () => {
    const r1 = 3.2;
    const r2 = 2.1;
    for (const frac of [0.05, 0.25, 0.5, 0.85, 0.98]) {
      const target = Math.PI * r2 * r2 * frac;
      const d = distanceFromIntersectArea(r1, r2, target);
      expect(circleOverlap(r1, r2, d)).toBeCloseTo(target, 7);
    }
    // Invalid out-of-range targets must never throw!
    expect(() => distanceFromIntersectArea(r1, r2, -5)).not.toThrow();
    expect(() => distanceFromIntersectArea(r1, r2, 9999)).not.toThrow();
  });
});

describe('Rotated Ellipse geometry & exact 5-parameter analytical gradients', () => {
  it('finds all 4 intersection points of two crossing rotated ellipses', () => {
    const e1: EllipseRaw = { x: 0, y: 0, rx: 3, ry: 1.2, rotation: 0.2 };
    const e2: EllipseRaw = { x: 0.1, y: -0.05, rx: 3, ry: 1.2, rotation: Math.PI / 2 + 0.2 };
    const pts = ellipseEllipseIntersection(e1, e2);
    expect(pts.length).toBe(4);
  });

  it('matches finite differences for rotated 2-ellipse and 3-ellipse intersections across all 5 params (x, y, rx, ry, rot)', () => {
    const ellipses: EllipseRaw[] = [
      { x: -0.6, y: -0.2, rx: 2.4, ry: 1.4, rotation: 0.45 },
      { x: 0.7, y: 0.1, rx: 2.1, ry: 1.5, rotation: -0.6 },
      { x: 0.0, y: 0.8, rx: 2.0, ry: 1.3, rotation: 1.1 },
    ];
    const res = ellipseIntersectionAreaAndGrad(ellipses);
    expect(res.area).toBeGreaterThan(0.5);
    const eps = 1e-6;

    for (let i = 0; i < ellipses.length; i++) {
      for (const prop of ['x', 'y', 'rx', 'ry', 'rotation'] as const) {
        const plus = ellipses.map((e, idx) => (idx === i ? { ...e, [prop]: e[prop] + eps } : e));
        const minus = ellipses.map((e, idx) => (idx === i ? { ...e, [prop]: e[prop] - eps } : e));
        const numGrad =
          (ellipseIntersectionAreaAndGrad(plus, false).area -
            ellipseIntersectionAreaAndGrad(minus, false).area) /
          (2 * eps);
        const anaGrad =
          prop === 'x'
            ? res.grads[i].dx
            : prop === 'y'
              ? res.grads[i].dy
              : prop === 'rx'
                ? res.grads[i].drx
                : prop === 'ry'
                  ? res.grads[i].dry
                  : res.grads[i].drot;
        expect(anaGrad).toBeCloseTo(numGrad, 3);
      }
    }
  });
});

describe('Exact Planar Arrangement (DCEL) & Topological Venn Templates', () => {
  it('extracts nested subset rings with exact hole areas', () => {
    const shapes: CircleGeometry[] = [
      { kind: 'circle', id: 'Outer', x: 100, y: 100, r: 80 },
      { kind: 'circle', id: 'Inner', x: 115, y: 100, r: 30 },
    ];
    const faces = buildConicArrangement(shapes);
    expect(faces.length).toBe(2);

    const outerOnly = faces.find((f) => f.setIndices.length === 1 && f.setIndices[0] === 0)!;
    const both = faces.find((f) => f.setIndices.length === 2)!;
    expect(outerOnly).toBeDefined();
    expect(both).toBeDefined();
    expect(outerOnly.holes.length).toBe(1);
    expect(outerOnly.area).toBeCloseTo(Math.PI * (80 * 80 - 30 * 30), 1);
    expect(both.area).toBeCloseTo(Math.PI * 30 * 30, 1);
  });

  it('extracts all 7 atomic faces of a 3-circle Venn diagram with exact total area', () => {
    const shapes = generateVennTemplate(['A', 'B', 'C']) as CircleGeometry[];
    // Scale up to viewport coordinates
    const scaled = shapes.map((c) => ({ ...c, x: c.x * 100 + 200, y: c.y * 100 + 200, r: c.r * 100 }));
    const faces = buildConicArrangement(scaled);
    expect(faces.length).toBe(7);
    const masks = new Set(faces.map((f) => f.bitmask));
    expect(masks.size).toBe(7);

    // Inclusion-exclusion check: sum of atomic faces == Σ|A_i| - Σ|A_i∩A_j| + |A∩B∩C|
    const sumFaces = faces.reduce((acc, f) => acc + f.area, 0);
    const r = 100;
    const single = 3 * Math.PI * r * r;
    const pairs =
      circleOverlap(r, r, Math.hypot(scaled[0].x - scaled[1].x, scaled[0].y - scaled[1].y)) +
      circleOverlap(r, r, Math.hypot(scaled[1].x - scaled[2].x, scaled[1].y - scaled[2].y)) +
      circleOverlap(r, r, Math.hypot(scaled[0].x - scaled[2].x, scaled[0].y - scaled[2].y));
    const triple = circleIntersectionAreaAndGrad(scaled.map((c) => ({ x: c.x, y: c.y, r: c.r }))).area;
    expect(sumFaces).toBeCloseTo(single - pairs + triple, 0);
  });

  it('guarantees all 15 non-empty regions for the 4-ellipse Venn template', () => {
    const shapes = generateVennTemplate(['A', 'B', 'C', 'D']) as EllipseGeometry[];
    const scaled = shapes.map((e) => ({
      ...e,
      x: e.x * 100 + 250,
      y: e.y * 100 + 250,
      rx: e.rx * 100,
      ry: e.ry * 100,
    }));
    const faces = buildConicArrangement(scaled);
    const uniqueMasks = new Set(faces.map((f) => f.bitmask));
    expect(uniqueMasks.size).toBe(15);
  });

  it('guarantees all 31 non-empty regions for Branko Grünbaum 5-ellipse symmetric Venn template', () => {
    const shapes = generateVennTemplate(['A', 'B', 'C', 'D', 'E']) as EllipseGeometry[];
    const scaled = shapes.map((e) => ({
      ...e,
      x: e.x * 100 + 250,
      y: e.y * 100 + 250,
      rx: e.rx * 100,
      ry: e.ry * 100,
    }));
    const faces = buildConicArrangement(scaled);
    const uniqueMasks = new Set(faces.map((f) => f.bitmask));
    expect(uniqueMasks.size).toBe(31);
  });

  it('guarantees all 63 non-empty regions for A.W.F. Edwards 6-set polar cogwheel template', () => {
    const shapes = generateVennTemplate(['A', 'B', 'C', 'D', 'E', 'F']);
    const scaled = shapes.map((s) =>
      s.kind === 'circle'
        ? { ...s, x: s.x * 100 + 260, y: s.y * 100 + 260, r: s.r * 100 }
        : s.kind === 'polygon'
          ? {
              ...s,
              points: s.points.map((p) => ({ x: p.x * 100 + 260, y: p.y * 100 + 260 })),
            }
          : s,
    );
    const faces = buildGeneralShapeArrangement(
      scaled,
      { minX: 40, minY: 40, maxX: 480, maxY: 480, width: 440, height: 440 },
      200,
    );
    const uniqueMasks = new Set(faces.map((f) => f.bitmask));
    expect(uniqueMasks.size).toBe(63);
  });
});
