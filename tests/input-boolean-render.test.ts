import { describe, expect, it } from 'vitest';
import { normalizeInput, parseVennDSL } from '../src/core/input';
import {
  evalBooleanExpr,
  parseBooleanExpr,
  parseSqlJoin,
  selectionToQueries,
} from '../src/core/boolean';
import { autoContrastText, mixZoneColor, rgbToOklab, parseColor } from '../src/core/layout/color';
import { layoutVenn } from '../src/core/layout/engine';
import { describeDiagram } from '../src/core/layout/diagnostics';
import {
  renderLayout,
  renderLinearDiagram,
  renderSketchy,
  renderSvg,
  renderSwarm,
  renderUpSet,
} from '../src/renderers/index';

describe('Input normalization (exclusive, inclusive, items, DSL, feasibility)', () => {
  it('computes exact lossless intersections from raw item arrays', () => {
    const data = normalizeInput({
      inputMode: 'items',
      sets: [
        { id: 'FE', label: 'Frontend', items: ['Alice', 'Bob', 'Carol'] },
        { id: 'BE', label: 'Backend', items: ['Bob', 'Dave'] },
        { id: 'UX', label: 'Design', items: ['Alice', 'Eve'] },
      ],
    });

    expect(data.totalSize).toBe(5);
    expect(data.zones.get('BE&FE')?.exclusiveSize).toBe(1);
    expect(data.zones.get('BE&FE')?.items.map((i) => i.id)).toEqual(['Bob']);
    expect(data.zones.get('FE&UX')?.items.map((i) => i.id)).toEqual(['Alice']);
    expect(data.zones.get('FE')?.items.map((i) => i.id)).toEqual(['Carol']);
    expect(data.sets.find((s) => s.id === 'FE')?.size).toBe(3);
  });

  it('converts inclusive overlaps to exact exclusive counts via Möbius inversion and repairs impossible specs', () => {
    const valid = normalizeInput({
      inputMode: 'inclusive',
      sets: [
        { id: 'A', size: 20 },
        { id: 'B', size: 15 },
        { id: 'C', size: 10 },
      ],
      zones: [
        { sets: ['A', 'B'], size: 6 },
        { sets: ['B', 'C'], size: 4 },
        { sets: ['A', 'C'], size: 3 },
        { sets: ['A', 'B', 'C'], size: 2 },
      ],
    });
    expect(valid.feasible).toBe(true);
    expect(valid.zones.get('A&B&C')?.exclusiveSize).toBe(2);
    expect(valid.zones.get('A&B')?.exclusiveSize).toBe(4);
    expect(valid.zones.get('A')?.exclusiveSize).toBe(13); // 20 - 4 - 1 - 2

    // Infeasible: |A & B| = 50 > |A| = 10 -> gracefully clamped, never crashes
    const broken = normalizeInput({
      inputMode: 'inclusive',
      sets: [
        { id: 'A', size: 10 },
        { id: 'B', size: 10 },
      ],
      zones: [{ sets: ['A', 'B'], size: 50 }],
    });
    expect(broken.feasible).toBe(false);
    expect(broken.warnings.length).toBeGreaterThan(0);
    expect(broken.inclusiveOverlaps.get('A&B')).toBe(10);
  });

  it('parses Mermaid-style Venny DSL including directives, colors, metrics, subsets, and items', () => {
    const parsed = parseVennDSL(`
      # Demo Venn DSL
      @mode exclusive
      @shape ellipse
      @universe 100 "All Customers"
      A "Pro" = 30 #3b82f6 metric=4.8
      B "Mobile" = 25 #f97316
      A & B "Power Users" = 12 metric=9.4 pattern=stripes
    `);

    expect(parsed.input.inputMode).toBe('exclusive');
    expect(parsed.input.universe).toBe(100);
    expect(parsed.input.universeLabel).toBe('All Customers');
    expect(parsed.directives['shape']).toBe('ellipse');
    expect(parsed.input.sets.length).toBe(2);
    const ab = parsed.input.zones?.find((z) => z.sets.includes('A') && z.sets.includes('B'));
    expect(ab?.size).toBe(12);
    expect(ab?.metric).toBe(9.4);
    expect(ab?.pattern).toBe('stripes');
  });
});

describe('Boolean Algebra & SQL JOIN engine', () => {
  it('evaluates nested boolean expressions and Unicode operators accurately', () => {
    const ast = parseBooleanExpr('(A | B) & !C');
    expect(evalBooleanExpr(ast, new Set(['A']))).toBe(true);
    expect(evalBooleanExpr(ast, new Set(['A', 'B']))).toBe(true);
    expect(evalBooleanExpr(ast, new Set(['A', 'C']))).toBe(false);
    expect(evalBooleanExpr(ast, new Set(['C']))).toBe(false);

    const xorAst = parseBooleanExpr('A Δ B');
    expect(evalBooleanExpr(xorAst, new Set(['A']))).toBe(true);
    expect(evalBooleanExpr(xorAst, new Set(['A', 'B']))).toBe(false);
  });

  it('translates SQL JOIN queries to canonical boolean set expressions and generates reverse code', () => {
    expect(parseSqlJoin('A INNER JOIN B')).toBe('"A" & "B"');
    expect(parseSqlJoin('A LEFT ANTI JOIN B')).toBe('"A" - "B"');
    expect(parseSqlJoin('SELECT * FROM A LEFT JOIN B ON A.id = B.id WHERE B.id IS NULL')).toBe('"A" - "B"');
    expect(parseSqlJoin('A FULL OUTER JOIN B WHERE A IS NULL OR B IS NULL')).toBe('"A" ^ "B"');

    const queries = selectionToQueries([['A']], ['A', 'B']);
    expect(queries.boolean).toBe('A - B');
    expect(queries.sql).toContain('LEFT JOIN B');
    expect(queries.sql).toContain('WHERE B.id IS NULL');
  });
});

describe('Color science & all 5 Pluggable Renderers', () => {
  it('mixes blue + yellow via OKLab pigment blending without collapsing to gray and picks high-contrast text', () => {
    const mixed = mixZoneColor(['#0066ff', '#ffee00'], 'pigment', '#ffffff', 0.45);
    const lab = rgbToOklab(parseColor(mixed));
    expect(Math.hypot(lab.a, lab.b)).toBeGreaterThan(0.05); // stays colorful!
    expect(autoContrastText('#0f172a')).toBe('#f8fafc');
    expect(autoContrastText('#fef9c3')).toBe('#0f172a');
  });

  it('renders crisp SVG, Sketchy, Swarm, UpSet, and Linear views cleanly with ARIA & interactive attrs', () => {
    const layout = layoutVenn(
      {
        inputMode: 'items',
        sets: [
          { id: 'Design', items: ['Ada', 'Lin', 'Sam', 'Kai'] },
          { id: 'Code', items: ['Lin', 'Sam', 'Max', 'Zoe', 'Ira'] },
          { id: 'Data', items: ['Sam', 'Ira', 'Nia'] },
        ],
        universe: 12,
      },
      { shape: 'circle', view: 'diagram', mode: 'probability' },
    );

    const svg = renderSvg(layout, {
      exploded: true,
      showCounts: true,
      showPercent: true,
      showPatterns: true,
      conditionOn: 'Code',
      editable: true,
    });
    expect(svg).toContain('<svg');
    expect(svg).toContain('role="graphics-document"');
    expect(svg).toContain('venny-universe');
    expect(svg).toContain('Conditioned on Code');
    expect(svg).toContain('data-handle="resize"');

    const sketchy = renderSketchy(layout, { fillStyle: 'hachure', animateDraw: true });
    expect(sketchy).toContain('<clipPath');
    expect(sketchy).toContain('venny-sk-stroke');

    const swarm = renderSwarm(layout, { swarmDotRadius: 5 });
    expect(swarm).toContain('venny-swarm-dot');
    expect(swarm).toContain('data-item-label="Sam"');

    const upset = renderUpSet(layout);
    expect(upset).toContain('UpSet View');
    expect(upset).toContain('venny-upset-set');

    const linear = renderLinearDiagram(layout);
    expect(linear).toContain('Linear Set Diagram');

    expect(renderLayout({ ...layout, viewUsed: 'upset' })).toContain('UpSet');
    expect(describeDiagram(layout)).toContain('3-set');
  });
});
