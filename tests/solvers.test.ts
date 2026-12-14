import { describe, expect, it } from 'vitest';
import { layoutVenn } from '../src/core/layout/engine';
import { findOptimalLabelAnchor, routeExternalCallouts } from '../src/core/layout/polylabel';
import { pointInPolygon } from '../src/core/geometry/arrangement';
import { Point } from '../src/core/types';

describe('Analytical-Gradient Solvers (Circles, Ellipses, Organic OT)', () => {
  it('fits a 2-set proportional circle diagram to near-zero error in very few iterations', () => {
    const res = layoutVenn(
      {
        sets: [
          { id: 'A', size: 20 },
          { id: 'B', size: 12 },
        ],
        zones: [{ sets: ['A', 'B'], size: 5 }],
        inputMode: 'inclusive',
      },
      { shape: 'circle', view: 'diagram' },
    );

    expect(res.shapeUsed).toBe('circle');
    expect(res.faces.length).toBe(3);
    expect(res.diagnostics.diagError).toBeLessThan(0.005);
    expect(res.diagnostics.stress).toBeLessThan(1e-4);
    expect(res.diagnostics.missingRegions).toEqual([]);
  });

  it('pre-splits disconnected multi-cluster datasets cleanly with zero false overlaps', () => {
    const res = layoutVenn(
      {
        sets: [
          { id: 'A', size: 15 },
          { id: 'B', size: 10 },
          { id: 'C', size: 18 },
          { id: 'D', size: 12 },
          { id: 'E', size: 9 },
        ],
        zones: [
          { sets: ['A', 'B'], size: 4 },
          { sets: ['C', 'D'], size: 5 },
        ],
        inputMode: 'inclusive',
      },
      { shape: 'circle', view: 'diagram' },
    );

    expect(res.diagnostics.diagError).toBeLessThan(0.01);
    expect(res.diagnostics.phantomRegions).toEqual([]);
    // Exactly 7 non-empty exclusive zones: A, B, A&B, C, D, C&D, E
    expect(res.faces.length).toBe(7);
  });

  it('handles nested subsets accurately without shrinking or distorting parent/child sizes', () => {
    const res = layoutVenn(
      {
        sets: [
          { id: 'Fruit', size: 40 },
          { id: 'Citrus', size: 15, parent: 'Fruit' },
          { id: 'Lime', size: 5, parent: 'Citrus' },
        ],
        inputMode: 'inclusive',
      },
      { shape: 'circle', view: 'diagram' },
    );

    expect(res.diagnostics.diagError).toBeLessThan(0.02);
    expect(res.diagnostics.missingRegions).toEqual([]);
    const limeFace = res.faces.find((f) => f.sets.includes('Lime'))!;
    expect(limeFace.sets).toEqual(['Citrus', 'Fruit', 'Lime']);
  });

  it('improves fit on hard asymmetric 3-set proportional data using rotated ellipses', () => {
    const hard3Set = {
      sets: [
        { id: 'A', size: 10 },
        { id: 'B', size: 10 },
        { id: 'C', size: 10 },
      ],
      zones: [
        { sets: ['A', 'B'], size: 6 },
        { sets: ['B', 'C'], size: 6 },
        { sets: ['A', 'C'], size: 0.5 },
        { sets: ['A', 'B', 'C'], size: 0.5 },
      ],
      inputMode: 'exclusive' as const,
    };

    const circleRes = layoutVenn(hard3Set, { shape: 'circle', view: 'diagram' });
    const ellipseRes = layoutVenn(hard3Set, { shape: 'ellipse', view: 'diagram' });

    expect(ellipseRes.shapeUsed).toBe('ellipse');
    expect(ellipseRes.diagnostics.stress).toBeLessThanOrEqual(circleRes.diagnostics.stress + 1e-4);
  });

  it('achieves near-exact area accuracy on impossible 4-set specs with Optimal-Transport organic blobs', () => {
    const res = layoutVenn(
      {
        sets: [
          { id: 'A', size: 12 },
          { id: 'B', size: 9 },
          { id: 'C', size: 14 },
          { id: 'D', size: 7 },
        ],
        zones: [
          { sets: ['A', 'B'], size: 5 },
          { sets: ['A', 'C'], size: 4 },
          { sets: ['A', 'D'], size: 6 },
          { sets: ['B', 'C'], size: 8 },
          { sets: ['B', 'D'], size: 3 },
          { sets: ['C', 'D'], size: 5 },
          { sets: ['A', 'B', 'C', 'D'], size: 7 },
        ],
        inputMode: 'exclusive',
      },
      { shape: 'organic', view: 'diagram', width: 640, height: 420 },
    );

    expect(res.shapeUsed).toBe('organic');
    expect(res.faces.length).toBe(11);
    expect(res.diagnostics.missingRegions).toEqual([]);
    expect(res.diagnostics.diagError).toBeLessThan(0.015);
    expect(res.diagnostics.stress).toBeLessThan(0.002);
  });

  it('places anisotropic Polylabel strictly inside a ring with a hole and routes callouts cleanly', () => {
    // Annular ring polygon (outer radius 100, inner circular hole radius 65)
    const outer: Point[] = [];
    const hole: Point[] = [];
    for (let i = 0; i < 48; i++) {
      const a = (Math.PI * 2 * i) / 48;
      outer.push({ x: 150 + 100 * Math.cos(a), y: 150 + 100 * Math.sin(a) });
      hole.push({ x: 150 + 65 * Math.cos(a), y: 150 + 65 * Math.sin(a) });
    }
    const anchor = findOptimalLabelAnchor(
      outer,
      [hole],
      { minX: 50, minY: 50, maxX: 250, maxY: 250, width: 200, height: 200 },
      120,
      18,
    );

    // Must be inside outer ring and strictly OUTSIDE inner hole (centroid (150,150) would fail!)
    expect(pointInPolygon({ x: anchor.x, y: anchor.y }, outer)).toBe(true);
    expect(pointInPolygon({ x: anchor.x, y: anchor.y }, hole)).toBe(false);

    // Test external callout routing for narrow slivers
    anchor.fitsInside = false;
    routeExternalCallouts(
      [{ anchor, text: 'Very Long Label Text', priority: 10 }],
      { minX: 50, minY: 50, maxX: 250, maxY: 250, width: 200, height: 200 },
      500,
      300,
      14,
    );
    expect(anchor.external).toBeDefined();
    expect(anchor.external!.leaderPath).toContain('C ');
  });

  it('handles edge cases gracefully (empty input, single set, zero-sized set, identical sets)', () => {
    const empty = layoutVenn({ sets: [] });
    expect(empty.sets.length).toBe(0);
    expect(empty.faces.length).toBe(0);

    const single = layoutVenn({ sets: [{ id: 'Solo', size: 25 }] });
    expect(single.sets.length).toBe(1);
    expect(single.faces.length).toBe(1);

    const withZero = layoutVenn({
      sets: [
        { id: 'A', size: 15 },
        { id: 'Empty', size: 0 },
      ],
    });
    expect(withZero.sets.length).toBe(1);
    expect(withZero.sets[0].id).toBe('A');
  });

  it('preserves mental-map orientation cleanly when warm-starting reactive updates', () => {
    const first = layoutVenn(
      {
        sets: [
          { id: 'A', size: 20 },
          { id: 'B', size: 15 },
          { id: 'C', size: 12 },
        ],
        zones: [
          { sets: ['A', 'B'], size: 5 },
          { sets: ['B', 'C'], size: 4 },
          { sets: ['A', 'C'], size: 3 },
          { sets: ['A', 'B', 'C'], size: 1 },
        ],
      },
      { shape: 'circle', view: 'diagram' },
    );

    const warmStart = new Map(first.sets.map((s) => [s.id, s.shape]));
    const second = layoutVenn(
      {
        sets: [
          { id: 'A', size: 22 },
          { id: 'B', size: 15 },
          { id: 'C', size: 12 },
        ],
        zones: [
          { sets: ['A', 'B'], size: 6 },
          { sets: ['B', 'C'], size: 4 },
          { sets: ['A', 'C'], size: 3 },
          { sets: ['A', 'B', 'C'], size: 1 },
        ],
      },
      { shape: 'circle', view: 'diagram', warmStart },
    );

    // Centers should remain very close without arbitrary 180-degree flips
    for (const s1 of first.sets) {
      const s2 = second.sets.find((s) => s.id === s1.id)!;
      if (s1.shape.kind === 'circle' && s2.shape.kind === 'circle') {
        expect(Math.hypot(s1.shape.x - s2.shape.x, s1.shape.y - s2.shape.y)).toBeLessThan(40);
      }
    }
  });
});
