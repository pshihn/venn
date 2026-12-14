// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import '../src/elements/index';
import { VennDiagramElement, VennSetElement, VennZoneElement } from '../src/elements/index';

const flush = () => new Promise((r) => setTimeout(r, 20));

describe('Venny v2 Web Components (<venn-diagram>, <venn-set>, <venn-zone>)', () => {
  it('properly coerces numeric size attributes (fixes v0.1 string comparison bug)', async () => {
    const s1 = document.createElement('venn-set') as VennSetElement;
    s1.setAttribute('name', 'A');
    s1.setAttribute('size', '20');
    const s2 = document.createElement('venn-set') as VennSetElement;
    s2.setAttribute('name', 'B');
    s2.setAttribute('size', '100');
    const s3 = document.createElement('venn-set') as VennSetElement;
    s3.setAttribute('name', 'Zero');
    s3.setAttribute('size', '0');

    expect(typeof s1.size).toBe('number');
    expect(s1.size).toBe(20);
    expect(s1.size! < s2.size!).toBe(true);
    expect(s3.size).toBe(0);
  });

  it('reacts cleanly to attribute changes, adding sets, and removing sets without stale paths or ghost labels', async () => {
    document.body.innerHTML = `
      <venn-diagram width="500" height="320" animate="false" show-counts>
        <venn-set name="A" label="Apples" size="20"></venn-set>
        <venn-set name="B" label="Oranges" size="15"></venn-set>
        <venn-zone sets="A B" size="5" label="Both"></venn-zone>
      </venn-diagram>
    `;
    await flush();

    const diagram = document.querySelector('venn-diagram') as VennDiagramElement;
    expect(diagram.layout).not.toBeNull();
    expect(diagram.layout!.faces.length).toBe(3);
    const origAbPath = diagram.layout!.faces.find((f) => f.key === 'A&B')!.path;

    // Reactive size update -> intersection path MUST update (was frozen in v0.1!)
    const zone = diagram.querySelector('venn-zone') as VennZoneElement;
    zone.size = 12;
    await flush();

    const updatedAbPath = diagram.layout!.faces.find((f) => f.key === 'A&B')!.path;
    expect(updatedAbPath).not.toBe(origAbPath);

    // Removing a set via DOM remove() MUST re-render and leave ZERO ghost labels!
    const setB = diagram.querySelector('venn-set[name="B"]')!;
    setB.remove();
    await flush();

    expect(diagram.layout!.sets.length).toBe(1);
    expect(diagram.shadowRoot!.innerHTML).not.toContain('Oranges');
  });

  it('supports selectable atomic zones, SQL/Boolean query highlighting, and reverse SQL generation', async () => {
    document.body.innerHTML = `
      <venn-diagram selectable animate="false" width="480" height="300">
        <venn-set name="A" size="20"></venn-set>
        <venn-set name="B" size="20"></venn-set>
        <venn-zone sets="A B" size="6"></venn-zone>
      </venn-diagram>
    `;
    await flush();

    const diagram = document.querySelector('venn-diagram') as VennDiagramElement;
    let lastSelectKeys: string[] = [];
    diagram.addEventListener('venn-select', (e) => {
      lastSelectKeys = (e as CustomEvent).detail.keys;
    });

    const matched = diagram.selectByQuery('A LEFT ANTI JOIN B', true);
    expect(matched.map((f) => f.key)).toEqual(['A']);
    expect(lastSelectKeys).toEqual(['A']);
    expect(diagram.generatedQueries.sql).toContain('LEFT JOIN B');
    expect(diagram.generatedQueries.sql).toContain('WHERE B.id IS NULL');

    diagram.clearSelection();
    expect(diagram.selectedKeys).toEqual([]);
  });

  it('supports compact DSL, Sketchy renderer, Swarm items, and UpSet view switching', async () => {
    const diagram = document.createElement('venn-diagram') as VennDiagramElement;
    diagram.setAttribute('animate', 'false');
    diagram.setAttribute('renderer', 'sketchy');
    diagram.setAttribute('fill-style', 'hachure');
    diagram.dsl = `
      @mode items
      FE "Frontend" : Alice, Bob, Carol
      BE "Backend" : Bob, Dave
    `;
    document.body.appendChild(diagram);
    await flush();

    expect(diagram.layout!.data.totalSize).toBe(4);
    expect(diagram.toSVG()).toContain('venny-sk-stroke');

    diagram.renderer = 'swarm';
    expect(diagram.toSVG()).toContain('venny-swarm-dot');

    diagram.view = 'upset';
    await flush();
    expect(diagram.toSVG()).toContain('UpSet View');
    expect(diagram.describe()).toContain('2-set');
    diagram.remove();
  });
});
