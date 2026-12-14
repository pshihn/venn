# Venny v2

**Zero-dependency declarative, algorithmic, and interactive Venn & Euler diagrams for the modern web.**

Venny v2 is a ground-up clean-slate engine built in pure TypeScript with **zero runtime dependencies**, offering both framework-agnostic Web Components (`<venn-diagram>`, `<venn-set>`, `<venn-zone>`) and a tree-shakeable headless core (`venny/core`) for Node, SSR, React, Vue, Svelte, or custom renderers.

---

## Highlights

- **Exact Analytical-Gradient Layout Engine**: Replaces derivative-free Nelder-Mead with exact closed-form Reynolds-transport Jacobians + smooth barrier continuation + **Levenberg-Marquardt** over flat `Float64Array` buffers (with connected-component pre-splitting, warm-starting, and Procrustes mental-map stability).
- **Multi-Primitive Geometry**:
  - `shape="circle"` — analytical LM circles
  - `shape="ellipse"` — area-preserving rotated ellipses (`rx = r·e^η`, `ry = r·e^-η`) with exact conic quartic intersection & 5-parameter analytical gradients
  - `shape="organic"` — **Semi-Discrete Optimal Transport** (Laguerre/Power diagrams) + smooth contours achieving **< 0.1% area error** on arbitrary 4–6+ set specifications
  - `mode="venn"` (`shape="template"`) — exact topological templates guaranteeing all $2^N - 1$ non-empty regions: Venn 4-ellipse (**15/15**), Branko Grünbaum 5-ellipse (**31/31**), and A.W.F. Edwards 6-set polar cogwheels (**63/63**)
- **Exact Planar Arrangement (DCEL)**: Extracts every atomic disjoint face (including holes for nested subsets) with exact SVG arc paths, enabling independent zone styling, selection, exploded shards, and Boolean algebra highlighting.
- **Anisotropic Polylabel + Curved Leader Callouts**: Quadtree branch-and-bound label placement tuned to label aspect ratios, with collision-free curved Bézier exterior callouts for sliver regions.
- **4 Input Paradigms**: Exclusive counts (`input-mode="exclusive"`), inclusive overlaps (`input-mode="inclusive"` via Möbius inversion + infeasibility repair), raw item lists/records (`input-mode="items"`), and a compact Mermaid-style DSL.
- **Pluggable Renderers & Fallback Views**:
  - `renderer="svg"` — crisp vector SVG with perceptual OKLab pigment blending, bivariate choropleth encoding, and CVD-safe themes/patterns
  - `renderer="sketchy"` — built-in zero-dep hand-drawn whiteboard renderer (`hachure`, `cross-hatch`, `dots`, `zigzag`, `solid`) + optional `roughAdapter` hook for external `roughjs`
  - `renderer="swarm"` — dot-matrix particle-packed Venn rendering individual items inside their exact atomic regions
  - `view="upset"` & `view="linear"` — automatic or manual UpSet and Linear Diagram views from the exact same data
- **Rich Interactivity & Accessibility**:
  - Atomic multi-select (form-associated via `ElementInternals` + CSS `:state(...)` & `::part(...)`)
  - Boolean expression & SQL JOIN highlighting (`query="A LEFT ANTI JOIN B"`) + reverse SQL/Boolean/JS/Python code generation
  - Bayesian conditional probability mode (`mode="probability"`, `condition-on="B"`)
  - Direct manipulation (`editable` — drag/resize circles to compute live areas)
  - Drag-and-drop item sorting (`sortable`), exploded atomic view (`exploded`), wheel zoom/pan (`zoomable`), `toSVG()` / `toPNG()` / `toJSON()` / `describe()`, and WCAG 2.2 keyboard navigation & ARIA roles.

---

## Quick Start

### 1. Declarative HTML

```html
<script type="module" src="./dist/venny.esm.js"></script>

<venn-diagram input-mode="exclusive" show-counts selectable>
  <venn-set name="A" label="Web" size="24"></venn-set>
  <venn-set name="B" label="Mobile" size="18"></venn-set>
  <venn-set name="C" label="Desktop" size="14"></venn-set>
  <venn-zone sets="A B" size="9"></venn-zone>
  <venn-zone sets="B C" size="6"></venn-zone>
  <venn-zone sets="A C" size="5"></venn-zone>
  <venn-zone sets="A B C" size="4" label="All"></venn-zone>
</venn-diagram>
```

### 2. Raw Items & Particle Swarm Mode

```html
<venn-diagram input-mode="items" renderer="swarm" selectable>
  <venn-set name="FE" label="Frontend" items="Ada, Lin, Sam, Kai"></venn-set>
  <venn-set name="BE" label="Backend" items="Lin, Sam, Max, Zoe"></venn-set>
  <venn-set name="UX" label="Design" items="Ada, Sam, Nia"></venn-set>
</venn-diagram>
```

### 3. Compact Venny DSL + Sketchy Renderer

```html
<venn-diagram renderer="sketchy" fill-style="hachure" theme="chalkboard" animate-draw>
  <script type="text/venn">
    @mode exclusive
    A "Fast" = 20
    B "Good" = 20
    C "Cheap" = 20
    A & B "Expensive" = 8
    B & C "Slow" = 8
    A & C "Buggy" = 8
    A & B & C "Unicorn" = 2
  </script>
</venn-diagram>
```

### 4. Nested Subsets

```html
<venn-diagram show-counts>
  <venn-set name="Fruit" size="40">
    <venn-set name="Citrus" size="18">
      <venn-set name="Lime" size="6"></venn-set>
    </venn-set>
  </venn-set>
</venn-diagram>
```

### 5. Headless Core API (Node / SSR / Any Framework)

```ts
import { layoutVenn, describeDiagram } from 'venny/core';
import { renderLayout } from 'venny/renderers';

const layout = layoutVenn(
  {
    inputMode: 'exclusive',
    sets: [{ id: 'A', size: 12 }, { id: 'B', size: 9 }, { id: 'C', size: 14 }, { id: 'D', size: 7 }],
    zones: [
      { sets: ['A', 'B'], size: 5 },
      { sets: ['B', 'C'], size: 8 },
      { sets: ['A', 'B', 'C', 'D'], size: 7 },
    ],
  },
  { shape: 'organic', theme: 'editorial', width: 640, height: 420 },
);

console.log(layout.diagnostics.diagError); // ~0.0003
console.log(describeDiagram(layout));
const svgMarkup = renderLayout(layout, { showCounts: true });
```

### 6. Optional External Rough.js Hook

Venny ships a zero-dependency sketchy renderer out of the box, and also accepts a native `roughjs` generator if you already use it:

```ts
import rough from 'roughjs';
const diagram = document.querySelector('venn-diagram')!;
diagram.renderer = 'sketchy';
diagram.roughAdapter = rough.svg(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
```

---

## Development & Studio Demo

```bash
npm install
npm run dev        # Launches the interactive Venny v2 Studio via Vite with live HMR
npm run typecheck
npm test
npm run build
```

Run `npm run dev` (or `npm run demo`) to launch the interactive **Venny v2 Studio** (`demo/index.html`) directly from live TypeScript source with Vite HMR (all presets, live DSL editor, SQL/Boolean query builder, drag-and-drop sorting lab, Reverse Venn drag/resize lab, and animated time-series morphing).

## License

MIT © Preet Shihn
