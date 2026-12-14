import {
  AtomicFace,
  BlendMode,
  CircleGeometry,
  DiagramMode,
  Diagnostics,
  EllipseGeometry,
  InputMode,
  LayoutOptions,
  LayoutResult,
  LossKind,
  Point,
  RendererKind,
  ShapeGeometry,
  ShapeKind,
  SketchyFillStyle,
  ThemeName,
  VennInput,
  ViewKind,
} from '../core/types';
import {
  GeneratedQueries,
  evalBooleanExpr,
  parseBooleanExpr,
  selectionToQueries,
} from '../core/boolean';
import { parseVennDSL } from '../core/input';
import { buildGeneralShapeArrangement, pointInShape, shapeToSvgPath } from '../core/geometry/arrangement';
import { describeDiagram } from '../core/layout/diagnostics';
import { layoutVenn } from '../core/layout/engine';
import { findOptimalLabelAnchor } from '../core/layout/polylabel';
import { RenderOptions, RoughAdapter, formatValue, renderLayout } from '../renderers/index';
import { VennSetElement } from './venn-set';
import { VennZoneElement } from './venn-zone';

const COMPONENT_STYLES = `
:host {
  display: block;
  position: relative;
  width: 100%;
  box-sizing: border-box;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.venny-stage {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: var(--venny-radius, 12px);
}
.venny-viewport {
  width: 100%;
  height: 100%;
  transform-origin: 0 0;
  will-change: transform;
}
.venny-stage svg {
  display: block;
  width: 100%;
  height: auto;
}
.venny-zone {
  cursor: pointer;
  outline: none;
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
}
.venny-zone:focus-visible .venny-zone-path {
  stroke: var(--venny-focus-color, #2563eb);
  stroke-width: 3;
}
.venny-zone-path {
  transition: fill-opacity 160ms ease, stroke-width 160ms ease;
}
.venny-swarm-dot {
  transition: r 140ms ease, opacity 140ms ease;
  cursor: pointer;
}
.venny-swarm-dot:hover {
  stroke-width: 2;
}
.venny-tooltip {
  position: absolute;
  z-index: 20;
  pointer-events: none;
  min-width: 170px;
  max-width: 270px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--venny-tooltip-bg, rgba(15, 23, 42, 0.94));
  color: var(--venny-tooltip-fg, #f8fafc);
  font-size: 12.5px;
  line-height: 1.45;
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.25);
  backdrop-filter: blur(8px);
  opacity: 0;
  transform: translate3d(0, 4px, 0);
  transition: opacity 120ms ease, transform 120ms ease;
}
.venny-tooltip.is-visible {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}
.venny-tooltip-title {
  font-weight: 700;
  font-size: 13px;
  margin-bottom: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.venny-tooltip-swatch {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 1px solid rgba(255,255,255,0.4);
}
.venny-tooltip-stats {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 10px;
  font-size: 11.5px;
  opacity: 0.92;
}
.venny-tooltip-label {
  opacity: 0.68;
}
.venny-tooltip-items {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.14);
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.venny-chip {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
}
.venny-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.venny-drop-active {
  outline: 2px dashed var(--venny-focus-color, #3b82f6);
  outline-offset: -4px;
}
@media (prefers-reduced-motion: reduce) {
  .venny-zone, .venny-zone-path, .venny-tooltip {
    transition: none;
  }
}
`;

let sharedSheet: CSSStyleSheet | null = null;
function getSharedStyleSheet(): CSSStyleSheet | null {
  if (sharedSheet) return sharedSheet;
  try {
    if (typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(COMPONENT_STYLES);
      sharedSheet = sheet;
      return sheet;
    }
  } catch {
    // Fallback for environments without constructable stylesheets (e.g. older happy-dom)
  }
  return null;
}

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined' ? HTMLElement : (class {} as unknown as typeof HTMLElement);

let instanceCounter = 0;

/**
 * `<venn-diagram>` — Clean-slate Venny v2 flagship Web Component.
 *
 * Features:
 *  - Declarative HTML (`<venn-set>`, `<venn-zone>`, nested subsets), programmatic `data`, OR compact `dsl`
 *  - Responsive SVG `viewBox` + `ResizeObserver` + `MutationObserver`
 *  - Form-associated custom element (`ElementInternals`) + CSS `:state(...)` + `::part(...)`
 *  - Interactive atomic selection, live Boolean/SQL query highlighting, Bayesian conditioning,
 *    exploded atomic shards, direct manipulation drag/resize ("Reverse Venn"), drag-and-drop item sorting,
 *    zoom/pan, floating rich inspector tooltip, and full keyboard navigation
 *  - Built-in `toSVG()`, `toPNG()`, `toJSON()`, `describe()`, `diagnostics`, and `generatedQueries`
 */
export class VennDiagramElement extends BaseHTMLElement {
  static formAssociated = true;

  static get observedAttributes(): string[] {
    return [
      'width',
      'height',
      'padding',
      'input-mode',
      'shape',
      'mode',
      'view',
      'renderer',
      'theme',
      'blend',
      'loss',
      'dark',
      'universe',
      'universe-label',
      'show-counts',
      'show-percent',
      'show-labels',
      'show-patterns',
      'show-diagnostics',
      'selectable',
      'exploded',
      'editable',
      'sortable',
      'zoomable',
      'tooltip',
      'animate',
      'animate-draw',
      'query',
      'condition-on',
      'roughness',
      'fill-style',
      'seed',
      'dsl',
    ];
  }

  private _root: ShadowRoot;
  private _internals: ElementInternals | null = null;
  private _stageEl!: HTMLDivElement;
  private _viewportEl!: HTMLDivElement;
  private _tooltipEl!: HTMLDivElement;
  private _liveRegionEl!: HTMLDivElement;
  private _idPrefix = `venny-${++instanceCounter}`;

  private _programmaticData: VennInput | null = null;
  private _dslText: string | null = null;
  private _roughAdapter?: RoughAdapter;

  private _layout: LayoutResult | null = null;
  private _lastShapes = new Map<string, ShapeGeometry>();
  private _selectedKeys = new Set<string>();
  private _hoveredKey: string | null = null;
  private _highlightedKeys: Set<string> | null = null;

  // Zoom / Pan state
  private _zoom = 1;
  private _panX = 0;
  private _panY = 0;

  // Direct Manipulation Drag/Resize state
  private _dragState: {
    mode: 'move' | 'resize' | 'pan';
    setId?: string;
    startClientX: number;
    startClientY: number;
    startSvgPt: Point;
    startPanX: number;
    startPanY: number;
    origShape?: ShapeGeometry;
    scaleToData: number;
  } | null = null;

  // Observers & scheduling
  private _connected = false;
  private _mutationObserver: MutationObserver | null = null;
  private _resizeObserver: ResizeObserver | null = null;
  private _observedWidth = 0;
  private _renderScheduled = false;
  private _morphFrameId = 0;

  constructor() {
    super();
    this._root = this.attachShadow({ mode: 'open' });
    if (typeof this.attachInternals === 'function') {
      try {
        this._internals = this.attachInternals();
      } catch {
        this._internals = null;
      }
    }

    const sheet = getSharedStyleSheet();
    if (sheet && 'adoptedStyleSheets' in this._root) {
      this._root.adoptedStyleSheets = [sheet];
    } else {
      const style = document.createElement('style');
      style.textContent = COMPONENT_STYLES;
      this._root.appendChild(style);
    }

    this._stageEl = document.createElement('div');
    this._stageEl.className = 'venny-stage';
    this._stageEl.setAttribute('part', 'stage');

    this._viewportEl = document.createElement('div');
    this._viewportEl.className = 'venny-viewport';
    this._stageEl.appendChild(this._viewportEl);

    this._tooltipEl = document.createElement('div');
    this._tooltipEl.className = 'venny-tooltip';
    this._tooltipEl.setAttribute('part', 'tooltip');
    this._tooltipEl.setAttribute('role', 'tooltip');
    this._stageEl.appendChild(this._tooltipEl);

    this._liveRegionEl = document.createElement('div');
    this._liveRegionEl.className = 'venny-sr-only';
    this._liveRegionEl.setAttribute('aria-live', 'polite');
    this._stageEl.appendChild(this._liveRegionEl);

    this._root.appendChild(this._stageEl);
    this._bindInteractions();
  }

  connectedCallback(): void {
    this._connected = true;
    this.addEventListener('venn-spec-change', this._onSpecChange);

    if (typeof MutationObserver !== 'undefined') {
      this._mutationObserver = new MutationObserver(() => this._scheduleRender(true));
      this._mutationObserver.observe(this, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver((entries) => {
        const w = Math.round(entries[0]?.contentRect.width ?? 0);
        if (w > 40 && Math.abs(w - this._observedWidth) > 8 && !this.hasAttribute('width')) {
          this._observedWidth = w;
          this._scheduleRender(true);
        }
      });
      this._resizeObserver.observe(this);
    }

    this._scheduleRender(true);
  }

  disconnectedCallback(): void {
    this._connected = false;
    this.removeEventListener('venn-spec-change', this._onSpecChange);
    this._mutationObserver?.disconnect();
    this._mutationObserver = null;
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    if (this._morphFrameId && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this._morphFrameId);
      this._morphFrameId = 0;
    }
  }

  attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null): void {
    if (oldVal === newVal) return;
    if (name === 'dsl') {
      this._dslText = newVal;
    }
    const visualOnlyAttrs = new Set([
      'renderer',
      'exploded',
      'editable',
      'show-counts',
      'show-percent',
      'show-labels',
      'show-patterns',
      'show-diagnostics',
      'query',
      'condition-on',
      'roughness',
      'fill-style',
      'animate-draw',
    ]);
    if (visualOnlyAttrs.has(name) && this._layout) {
      if (name === 'query') this._recomputeQueryHighlight();
      this._paintSvg();
      this._syncCustomStates();
      return;
    }
    this._scheduleRender(true);
  }

  // ==================== Public Properties & Methods ====================

  get data(): VennInput | null {
    return this._programmaticData;
  }

  set data(val: VennInput | null) {
    this._programmaticData = val;
    this._scheduleRender(true);
  }

  get dsl(): string {
    return this._dslText ?? this.getAttribute('dsl') ?? '';
  }

  set dsl(val: string) {
    this._dslText = val;
    this._scheduleRender(true);
  }

  get roughAdapter(): RoughAdapter | undefined {
    return this._roughAdapter;
  }

  set roughAdapter(adapter: RoughAdapter | undefined) {
    this._roughAdapter = adapter;
    if (this._layout) this._paintSvg();
  }

  get layout(): LayoutResult | null {
    return this._layout;
  }

  get diagnostics(): Diagnostics | null {
    return this._layout?.diagnostics ?? null;
  }

  get selectedKeys(): string[] {
    return [...this._selectedKeys];
  }

  get selectedZones(): AtomicFace[] {
    if (!this._layout) return [];
    return this._layout.faces.filter((f) => this._selectedKeys.has(f.key));
  }

  get generatedQueries(): GeneratedQueries {
    if (!this._layout) {
      return selectionToQueries([], []);
    }
    const zones = this.selectedZones.map((z) => z.sets);
    return selectionToQueries(zones, this._layout.data.setIds);
  }

  get query(): string {
    return this.getAttribute('query') ?? '';
  }

  set query(val: string) {
    if (!val) this.removeAttribute('query');
    else this.setAttribute('query', val);
  }

  get conditionOn(): string | null {
    return this.getAttribute('condition-on');
  }

  set conditionOn(val: string | null) {
    if (!val) this.removeAttribute('condition-on');
    else this.setAttribute('condition-on', val);
  }

  get exploded(): boolean {
    return this.hasAttribute('exploded');
  }

  set exploded(val: boolean) {
    this.toggleAttribute('exploded', Boolean(val));
  }

  get editable(): boolean {
    return this.hasAttribute('editable');
  }

  set editable(val: boolean) {
    this.toggleAttribute('editable', Boolean(val));
  }

  get renderer(): RendererKind {
    return (this.getAttribute('renderer') as RendererKind | null) ?? 'svg';
  }

  set renderer(val: RendererKind) {
    this.setAttribute('renderer', val);
  }

  get shape(): ShapeKind {
    return (this.getAttribute('shape') as ShapeKind | null) ?? 'auto';
  }

  set shape(val: ShapeKind) {
    this.setAttribute('shape', val);
  }

  get view(): ViewKind {
    return (this.getAttribute('view') as ViewKind | null) ?? 'auto';
  }

  set view(val: ViewKind) {
    this.setAttribute('view', val);
  }

  get theme(): ThemeName {
    return (this.getAttribute('theme') as ThemeName | null) ?? 'default';
  }

  set theme(val: ThemeName) {
    this.setAttribute('theme', val);
  }

  get blend(): BlendMode | undefined {
    return (this.getAttribute('blend') as BlendMode | null) ?? undefined;
  }

  set blend(val: BlendMode | undefined) {
    if (!val) this.removeAttribute('blend');
    else this.setAttribute('blend', val);
  }

  /**
   * Highlights and optionally selects all atomic zones matching a Boolean or SQL JOIN expression!
   */
  selectByQuery(expr: string, alsoSelect = true): AtomicFace[] {
    this.query = expr;
    if (!this._layout) return [];
    this._recomputeQueryHighlight();
    if (alsoSelect && this._highlightedKeys) {
      this._selectedKeys = new Set(this._highlightedKeys);
      this._syncFormValue();
      this._emitSelect();
    }
    this._paintSvg();
    this._syncCustomStates();
    return this._layout.faces.filter((f) => this._highlightedKeys?.has(f.key));
  }

  clearSelection(): void {
    this._selectedKeys.clear();
    this._highlightedKeys = null;
    if (this.hasAttribute('query')) this.removeAttribute('query');
    this._syncFormValue();
    this._paintSvg();
    this._syncCustomStates();
    this._emitSelect();
  }

  resetZoom(): void {
    this._zoom = 1;
    this._panX = 0;
    this._panY = 0;
    this._applyViewportTransform();
  }

  /**
   * Returns a human-readable analytical insight summary (ideal for accessibility & executive captions).
   */
  describe(): string {
    return this._layout ? describeDiagram(this._layout) : 'Empty Venn diagram.';
  }

  /**
   * Exports a crisp, standalone SVG markup string suitable for saving or embedding.
   */
  toSVG(): string {
    if (!this._layout) return '';
    return renderLayout(this._layout, this._buildRenderOptions());
  }

  /**
   * Exports a high-DPI PNG Blob of the current diagram view.
   */
  async toPNG(scale = 2): Promise<Blob> {
    const svgText = this.toSVG();
    if (!svgText || !this._layout) {
      throw new Error('Cannot export PNG before diagram has rendered.');
    }
    const { width, height } = this._layout;
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = (err) => reject(err);
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable.');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, width, height);
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png');
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * Exports structured layout, atomic zone stats, pairwise metrics, and diagnostics as JSON.
   */
  toJSON(): Record<string, unknown> {
    if (!this._layout) return {};
    return {
      mode: this._layout.mode,
      shapeUsed: this._layout.shapeUsed,
      viewUsed: this._layout.viewUsed,
      sets: this._layout.sets.map((s) => ({
        id: s.id,
        label: s.label,
        size: s.size,
        exclusiveSize: s.exclusiveSize,
        percentage: s.percentage,
        shape: s.shape,
      })),
      zones: this._layout.faces.map((f) => ({
        key: f.key,
        sets: f.sets,
        expression: f.expression,
        targetSize: f.targetSize,
        inclusiveSize: f.inclusiveSize,
        percentage: f.percentage,
        items: f.items,
        metric: f.metric,
      })),
      pairwiseStats: this._layout.pairwiseStats,
      diagnostics: this._layout.diagnostics,
      description: this.describe(),
    };
  }

  // ==================== Internal Layout & Rendering Pipeline ====================

  private _onSpecChange = () => {
    this._scheduleRender(true);
  };

  private _scheduleRender(recompute: boolean): void {
    if (!this._connected || this._renderScheduled) return;
    this._renderScheduled = true;
    queueMicrotask(() => {
      this._renderScheduled = false;
      if (!this._connected) return;
      if (recompute) this._recomputeLayout();
      else this._paintSvg();
    });
  }

  private _collectInput(): { input: VennInput; dslDirectives: Record<string, string> } {
    if (this._programmaticData) {
      return { input: this._programmaticData, dslDirectives: {} };
    }

    // Check DSL attribute or embedded <script type="text/venn">
    let dslSource = this._dslText ?? this.getAttribute('dsl');
    if (!dslSource) {
      const scriptEl = this.querySelector('script[type="text/venn"]');
      if (scriptEl?.textContent?.trim()) {
        dslSource = scriptEl.textContent;
      }
    }
    if (dslSource && dslSource.trim()) {
      const parsed = parseVennDSL(dslSource);
      return { input: parsed.input, dslDirectives: parsed.directives };
    }

    // Collect declarative <venn-set> & <venn-zone> children
    const sets: VennInput['sets'] = [];
    const zones: NonNullable<VennInput['zones']> = [];

    for (const child of Array.from(this.children)) {
      if (child instanceof VennSetElement) {
        sets.push(...child.toSpecs());
      } else if (child instanceof VennZoneElement) {
        const spec = child.toSpec();
        if (spec) zones.push(spec);
      }
    }

    const inputModeAttr = this.getAttribute('input-mode') as InputMode | null;
    const univAttr = this.getAttribute('universe');
    const universe = univAttr !== null && univAttr.trim() !== '' ? Number(univAttr) : undefined;

    return {
      input: {
        sets,
        zones,
        inputMode: inputModeAttr ?? undefined,
        universe: Number.isFinite(universe) ? universe : undefined,
        universeLabel: this.getAttribute('universe-label') ?? undefined,
      },
      dslDirectives: {},
    };
  }

  private _buildLayoutOptions(directives: Record<string, string>): LayoutOptions {
    const attrWidth = Number(this.getAttribute('width'));
    const attrHeight = Number(this.getAttribute('height'));
    const width =
      Number.isFinite(attrWidth) && attrWidth > 0
        ? attrWidth
        : this._observedWidth > 120
          ? this._observedWidth
          : 640;
    const height =
      Number.isFinite(attrHeight) && attrHeight > 0
        ? attrHeight
        : Math.round(width * 0.64);
    const padAttr = Number(this.getAttribute('padding'));

    const shape =
      (this.getAttribute('shape') as ShapeKind | null) ??
      (directives['shape'] as ShapeKind | undefined) ??
      'auto';
    const mode =
      (this.getAttribute('mode') as DiagramMode | null) ??
      (directives['mode'] === 'venn' || directives['mode'] === 'probability'
        ? (directives['mode'] as DiagramMode)
        : undefined) ??
      'euler';
    const view =
      (this.getAttribute('view') as ViewKind | null) ??
      (directives['view'] as ViewKind | undefined) ??
      'auto';
    const theme =
      (this.getAttribute('theme') as ThemeName | null) ??
      (directives['theme'] as ThemeName | undefined) ??
      'default';
    const blend =
      (this.getAttribute('blend') as BlendMode | null) ??
      (directives['blend'] as BlendMode | undefined);
    const loss = (this.getAttribute('loss') as LossKind | null) ?? 'barrier';

    const prefersDark =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    const dark = this.hasAttribute('dark')
      ? this.getAttribute('dark') !== 'false'
      : theme === 'blueprint' || theme === 'chalkboard'
        ? true
        : prefersDark && this.getAttribute('theme') === null
          ? false
          : undefined;

    const seedAttr = Number(this.getAttribute('seed'));

    return {
      width,
      height,
      padding: Number.isFinite(padAttr) && padAttr >= 0 ? padAttr : undefined,
      shape,
      mode,
      view,
      theme,
      blend,
      loss,
      dark,
      seed: Number.isFinite(seedAttr) ? seedAttr : 42,
      showCounts: this.hasAttribute('show-counts'),
      showPercent: this.hasAttribute('show-percent'),
      conditionOn: this.getAttribute('condition-on') ?? undefined,
      warmStart: this._lastShapes.size > 0 ? this._lastShapes : undefined,
    };
  }

  private _buildRenderOptions(): RenderOptions {
    const roughAttr = Number(this.getAttribute('roughness'));
    const seedAttr = Number(this.getAttribute('seed'));
    return {
      renderer: this.renderer,
      selectedKeys: this._selectedKeys,
      highlightedKeys: this._highlightedKeys,
      hoveredKey: this._hoveredKey,
      conditionOn: this.getAttribute('condition-on'),
      exploded: this.exploded,
      showCounts: this.hasAttribute('show-counts'),
      showPercent: this.hasAttribute('show-percent'),
      showLabels: this.getAttribute('show-labels') !== 'false',
      showDiagnosticsOverlay: this.hasAttribute('show-diagnostics'),
      showPatterns: this.hasAttribute('show-patterns'),
      editable: this.editable,
      roughness: Number.isFinite(roughAttr) && roughAttr > 0 ? roughAttr : undefined,
      fillStyle: (this.getAttribute('fill-style') as SketchyFillStyle | null) ?? undefined,
      seed: Number.isFinite(seedAttr) ? seedAttr : undefined,
      animateDraw: this.hasAttribute('animate-draw'),
      roughAdapter: this._roughAdapter,
      idPrefix: this._idPrefix,
    };
  }

  private _recomputeLayout(): void {
    const { input, dslDirectives } = this._collectInput();
    const prevLayout = this._layout;
    const options = this._buildLayoutOptions(dslDirectives);
    const nextLayout = layoutVenn(input, options);

    const prevShapeMap = new Map<string, ShapeGeometry>(this._lastShapes);
    this._lastShapes.clear();
    for (const s of nextLayout.sets) {
      this._lastShapes.set(s.id, s.shape);
    }

    this._layout = nextLayout;
    this._recomputeQueryHighlight();
    this._syncCustomStates();

    // Smooth morph animation when shapes transition between circle/ellipse states!
    const shouldAnimate =
      this.getAttribute('animate') !== 'false' &&
      prevLayout !== null &&
      prevLayout.viewUsed === 'diagram' &&
      nextLayout.viewUsed === 'diagram' &&
      nextLayout.sets.length > 0 &&
      nextLayout.sets.every((s) => {
        const prev = prevShapeMap.get(s.id);
        return prev && prev.kind === s.shape.kind && (prev.kind === 'circle' || prev.kind === 'ellipse');
      }) &&
      typeof requestAnimationFrame !== 'undefined' &&
      !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    if (shouldAnimate) {
      this._animateMorph(prevShapeMap, nextLayout);
    } else {
      this._paintSvg();
    }

    this.dispatchEvent(
      new CustomEvent('venn-layout', {
        bubbles: true,
        composed: true,
        detail: {
          layout: nextLayout,
          diagnostics: nextLayout.diagnostics,
          description: this.describe(),
        },
      }),
    );
  }

  private _animateMorph(prevShapes: Map<string, ShapeGeometry>, target: LayoutResult): void {
    if (this._morphFrameId && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this._morphFrameId);
    }
    const duration = 260;
    const start = performance.now();

    const step = (now: number) => {
      const rawT = Math.min(1, (now - start) / duration);
      // Cubic ease-out
      const t = 1 - Math.pow(1 - rawT, 3);
      if (rawT >= 1) {
        this._morphFrameId = 0;
        this._paintSvg();
        return;
      }

      const interpSets = target.sets.map((s) => {
        const prev = prevShapes.get(s.id);
        if (!prev || prev.kind !== s.shape.kind) return s;
        let shape: ShapeGeometry = s.shape;
        if (prev.kind === 'circle' && s.shape.kind === 'circle') {
          shape = {
            kind: 'circle',
            id: s.id,
            x: prev.x + (s.shape.x - prev.x) * t,
            y: prev.y + (s.shape.y - prev.y) * t,
            r: prev.r + (s.shape.r - prev.r) * t,
          };
        } else if (prev.kind === 'ellipse' && s.shape.kind === 'ellipse') {
          shape = {
            kind: 'ellipse',
            id: s.id,
            x: prev.x + (s.shape.x - prev.x) * t,
            y: prev.y + (s.shape.y - prev.y) * t,
            rx: prev.rx + (s.shape.rx - prev.rx) * t,
            ry: prev.ry + (s.shape.ry - prev.ry) * t,
            rotation: prev.rotation + (s.shape.rotation - prev.rotation) * t,
          };
        }
        return { ...s, shape, path: shapeToSvgPath(shape) };
      });

      const shapes = interpSets.map((s) => s.shape);
      const bounds = {
        minX: 0,
        minY: 0,
        maxX: target.width,
        maxY: target.height,
        width: target.width,
        height: target.height,
      };
      const rawFaces = buildGeneralShapeArrangement(shapes, bounds);
      const targetFaceByKey = new Map(target.faces.map((f) => [f.key, f]));
      const frameFaces: AtomicFace[] = rawFaces.map((rf) => {
        const sets = rf.setIndices.map((idx) => shapes[idx].id).sort();
        const key = sets.join('&');
        const base = targetFaceByKey.get(key);
        return {
          ...(base ?? target.faces[0]),
          id: key,
          key,
          sets,
          path: rf.path,
          outerLoop: rf.outerLoop,
          holes: rf.holes,
          area: rf.area,
          centroid: rf.centroid,
          bounds: rf.bounds,
          labelAnchor: {
            x: rf.centroid.x,
            y: rf.centroid.y,
            maxWidth: rf.bounds.width,
            maxHeight: rf.bounds.height,
            fitsInside: true,
          },
        };
      });

      const frameLayout: LayoutResult = {
        ...target,
        sets: interpSets,
        faces: frameFaces,
      };
      this._viewportEl.innerHTML = renderLayout(frameLayout, this._buildRenderOptions());
      this._morphFrameId = requestAnimationFrame(step);
    };

    this._morphFrameId = requestAnimationFrame(step);
  }

  private _paintSvg(): void {
    if (!this._layout) {
      this._viewportEl.innerHTML = '';
      return;
    }
    this._viewportEl.innerHTML = renderLayout(this._layout, this._buildRenderOptions());
    this._applyViewportTransform();

    // Optional external Rough.js adapter enhancement hook when user explicitly attaches `roughAdapter`
    if (this._roughAdapter && this.renderer === 'sketchy') {
      const svg = this._viewportEl.querySelector('svg');
      const outlines = svg?.querySelector('.venny-outlines');
      if (svg && outlines) {
        outlines.innerHTML = '';
        for (const s of this._layout.sets) {
          const roughNode = this._roughAdapter.path(s.path, {
            stroke: s.strokeColor,
            strokeWidth: 2,
            roughness: Number(this.getAttribute('roughness')) || 1.4,
          });
          outlines.appendChild(roughNode);
        }
      }
    }
  }

  private _recomputeQueryHighlight(): void {
    const q = this.query.trim();
    if (!q || !this._layout) {
      this._highlightedKeys = null;
      return;
    }
    try {
      const ast = parseBooleanExpr(q);
      const matched = new Set<string>();
      for (const f of this._layout.faces) {
        if (evalBooleanExpr(ast, new Set(f.sets), this._layout.data.setIds)) {
          matched.add(f.key);
        }
      }
      this._highlightedKeys = matched;
    } catch {
      this._highlightedKeys = null;
    }
  }

  private _syncCustomStates(): void {
    const states = this._internals?.states;
    if (!states) return;
    const setState = (name: string, active: boolean) => {
      if (active) states.add(name);
      else states.delete(name);
    };
    setState('selected', this._selectedKeys.size > 0);
    setState('exploded', this.exploded);
    setState('editing', this.editable);
    setState('dark', Boolean(this._layout?.dark));
    setState('imperfect-fit', Boolean(this._layout && this._layout.diagnostics.diagError > 0.06));
  }

  private _syncFormValue(): void {
    if (!this._internals) return;
    const payload =
      this._selectedKeys.size > 0
        ? JSON.stringify({
            selected: [...this._selectedKeys],
            boolean: this.generatedQueries.boolean,
          })
        : '';
    this._internals.setFormValue(payload);
  }

  private _applyViewportTransform(): void {
    this._viewportEl.style.transform = `translate3d(${this._panX}px, ${this._panY}px, 0) scale(${this._zoom})`;
  }

  // ==================== Interactive Event Handlers ====================

  private _bindInteractions(): void {
    // Pointer move / hover tooltip + direct manipulation drag
    this._stageEl.addEventListener('pointermove', (e: PointerEvent) => {
      if (this._dragState) {
        this._handleDragMove(e);
        return;
      }

      const target = e.target as Element | null;
      const dotEl = target?.closest('.venny-swarm-dot') as Element | null;
      const zoneEl = target?.closest('.venny-zone') as Element | null;
      const key = zoneEl?.getAttribute('data-zone-key') ?? dotEl?.getAttribute('data-zone-key') ?? null;

      if (key !== this._hoveredKey) {
        this._hoveredKey = key;
        this._updateHoverVisuals();
        const face = key ? this._layout?.faces.find((f) => f.key === key) ?? null : null;
        this.dispatchEvent(
          new CustomEvent('venn-hover', {
            bubbles: true,
            composed: true,
            detail: { key, face },
          }),
        );
      }

      if (key && this.getAttribute('tooltip') !== 'false') {
        this._showTooltip(e, key, dotEl?.getAttribute('data-item-label') ?? null);
      } else {
        this._hideTooltip();
      }
    });

    this._stageEl.addEventListener('pointerleave', () => {
      if (this._hoveredKey !== null) {
        this._hoveredKey = null;
        this._updateHoverVisuals();
      }
      this._hideTooltip();
    });

    // Click: atomic selection (multi-select with Shift/Meta/Ctrl)
    this._stageEl.addEventListener('click', (e: MouseEvent) => {
      if (this._dragState) return;
      const zoneEl = (e.target as Element | null)?.closest('.venny-zone');
      if (!zoneEl || !this._layout) return;
      const key = zoneEl.getAttribute('data-zone-key');
      if (!key) return;
      const face = this._layout.faces.find((f) => f.key === key);
      if (!face) return;

      if (this.hasAttribute('selectable')) {
        const multi = e.shiftKey || e.metaKey || e.ctrlKey;
        if (multi) {
          if (this._selectedKeys.has(key)) this._selectedKeys.delete(key);
          else this._selectedKeys.add(key);
        } else {
          if (this._selectedKeys.size === 1 && this._selectedKeys.has(key)) {
            this._selectedKeys.clear();
          } else {
            this._selectedKeys = new Set([key]);
          }
        }
        this._syncFormValue();
        this._paintSvg();
        this._syncCustomStates();
        this._emitSelect();
        this._announce(
          this._selectedKeys.has(key)
            ? `Selected ${face.expression}, ${formatValue(face.targetSize)}`
            : `Cleared selection`,
        );
      }
    });

    // Direct Manipulation Drag / Rim Resize + Zoom Pan
    this._stageEl.addEventListener('pointerdown', (e: PointerEvent) => {
      const target = e.target as Element | null;
      const handle = target?.getAttribute('data-handle');
      const setId = target?.getAttribute('data-set-id');

      if (this.editable && handle && setId && this._layout) {
        const laidSet = this._layout.sets.find((s) => s.id === setId);
        if (!laidSet) return;
        e.preventDefault();
        (e.target as Element).setPointerCapture?.(e.pointerId);
        const totalGeom = this._layout.faces.reduce((acc, f) => acc + f.area, 0);
        this._dragState = {
          mode: handle === 'resize' ? 'resize' : 'move',
          setId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startSvgPt: this._clientToSvg(e.clientX, e.clientY),
          startPanX: this._panX,
          startPanY: this._panY,
          origShape: { ...laidSet.shape },
          scaleToData: totalGeom > 1e-6 ? this._layout.data.totalSize / totalGeom : 1,
        };
        return;
      }

      if (this.hasAttribute('zoomable') && (e.button === 1 || e.altKey || this._zoom > 1.02)) {
        e.preventDefault();
        this._dragState = {
          mode: 'pan',
          startClientX: e.clientX,
          startClientY: e.clientY,
          startSvgPt: { x: 0, y: 0 },
          startPanX: this._panX,
          startPanY: this._panY,
          scaleToData: 1,
        };
      }
    });

    this._stageEl.addEventListener('pointerup', () => {
      if (this._dragState) {
        this._dragState = null;
      }
    });

    // Wheel Zoom & Double-Click Reset
    this._stageEl.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        if (!this.hasAttribute('zoomable')) return;
        e.preventDefault();
        const rect = this._stageEl.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextZoom = Math.max(0.6, Math.min(6, this._zoom * factor));
        const ratio = nextZoom / this._zoom;
        this._panX = mx - (mx - this._panX) * ratio;
        this._panY = my - (my - this._panY) * ratio;
        this._zoom = nextZoom;
        this._applyViewportTransform();
      },
      { passive: false },
    );

    this._stageEl.addEventListener('dblclick', () => {
      if (this.hasAttribute('zoomable')) this.resetZoom();
    });

    // Drag-and-Drop Item Sorting (`sortable`)
    this._stageEl.addEventListener('dragover', (e: DragEvent) => {
      if (!this.hasAttribute('sortable')) return;
      e.preventDefault();
      this._stageEl.classList.add('venny-drop-active');
    });

    this._stageEl.addEventListener('dragleave', () => {
      this._stageEl.classList.remove('venny-drop-active');
    });

    this._stageEl.addEventListener('drop', (e: DragEvent) => {
      if (!this.hasAttribute('sortable') || !this._layout) return;
      e.preventDefault();
      this._stageEl.classList.remove('venny-drop-active');

      const pt = this._clientToSvg(e.clientX, e.clientY);
      const matchingSets: string[] = [];
      for (const s of this._layout.sets) {
        if (pointInShape(pt, s.shape)) matchingSets.push(s.id);
      }

      const rawText = e.dataTransfer?.getData('application/json') || e.dataTransfer?.getData('text/plain') || '';
      let itemId = rawText.trim();
      let itemLabel = itemId;
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object') {
          itemId = String(parsed.id ?? parsed.label ?? 'item');
          itemLabel = String(parsed.label ?? itemId);
        }
      } catch {
        // Plain text drag payload
      }

      this.dispatchEvent(
        new CustomEvent('venn-drop', {
          bubbles: true,
          composed: true,
          detail: {
            item: { id: itemId, label: itemLabel },
            sets: matchingSets.sort(),
            zoneKey: matchingSets.sort().join('&'),
            point: pt,
          },
        }),
      );
    });

    // Keyboard Accessibility: Arrow-key spatial navigation + Enter/Space select + Escape clear
    this._stageEl.addEventListener('keydown', (e: KeyboardEvent) => {
      if (!this._layout) return;
      const focused = this._root.activeElement as Element | null;
      const curKey = focused?.getAttribute('data-zone-key');

      if (e.key === 'Escape') {
        this.clearSelection();
        return;
      }

      if ((e.key === 'Enter' || e.key === ' ') && curKey && this.hasAttribute('selectable')) {
        e.preventDefault();
        if (this._selectedKeys.has(curKey)) this._selectedKeys.delete(curKey);
        else this._selectedKeys.add(curKey);
        this._syncFormValue();
        this._paintSvg();
        this._syncCustomStates();
        this._emitSelect();
        // Restore keyboard focus to same zone
        const refocused = this._viewportEl.querySelector(`[data-zone-key="${CSS.escape(curKey)}"]`) as HTMLElement | null;
        refocused?.focus();
        return;
      }

      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && curKey) {
        e.preventDefault();
        const curFace = this._layout.faces.find((f) => f.key === curKey);
        if (!curFace) return;
        const dir =
          e.key === 'ArrowRight'
            ? { x: 1, y: 0 }
            : e.key === 'ArrowLeft'
              ? { x: -1, y: 0 }
              : e.key === 'ArrowDown'
                ? { x: 0, y: 1 }
                : { x: 0, y: -1 };

        let bestKey: string | null = null;
        let bestScore = Infinity;
        for (const f of this._layout.faces) {
          if (f.key === curKey) continue;
          const dx = f.centroid.x - curFace.centroid.x;
          const dy = f.centroid.y - curFace.centroid.y;
          const proj = dx * dir.x + dy * dir.y;
          if (proj <= 4) continue;
          const perp = Math.abs(dx * dir.y - dy * dir.x);
          const score = proj + perp * 1.8;
          if (score < bestScore) {
            bestScore = score;
            bestKey = f.key;
          }
        }
        if (bestKey) {
          const el = this._viewportEl.querySelector(`[data-zone-key="${CSS.escape(bestKey)}"]`) as HTMLElement | null;
          el?.focus();
        }
      }
    });
  }

  /**
   * Live Reverse-Venn Direct Manipulation: dragging a circle center or rim handle
   * updates the exact DCEL arrangement and live intersection counts at 60fps!
   */
  private _handleDragMove(e: PointerEvent): void {
    const st = this._dragState;
    if (!st || !this._layout) return;

    if (st.mode === 'pan') {
      this._panX = st.startPanX + (e.clientX - st.startClientX);
      this._panY = st.startPanY + (e.clientY - st.startClientY);
      this._applyViewportTransform();
      return;
    }

    if (!st.setId || !st.origShape) return;
    const curPt = this._clientToSvg(e.clientX, e.clientY);
    const dx = curPt.x - st.startSvgPt.x;
    const dy = curPt.y - st.startSvgPt.y;

    const updatedSets = this._layout.sets.map((s) => {
      if (s.id !== st.setId) return s;
      let nextShape: ShapeGeometry = s.shape;
      if (st.origShape!.kind === 'circle') {
        const orig = st.origShape as CircleGeometry;
        if (st.mode === 'move') {
          nextShape = { ...orig, x: orig.x + dx, y: orig.y + dy };
        } else {
          const newR = Math.max(16, Math.hypot(curPt.x - orig.x, curPt.y - orig.y));
          nextShape = { ...orig, r: newR };
        }
      } else if (st.origShape!.kind === 'ellipse') {
        const orig = st.origShape as EllipseGeometry;
        if (st.mode === 'move') {
          nextShape = { ...orig, x: orig.x + dx, y: orig.y + dy };
        } else {
          const ratio = Math.max(0.25, Math.hypot(curPt.x - orig.x, curPt.y - orig.y) / Math.max(1, orig.rx));
          nextShape = { ...orig, rx: orig.rx * ratio, ry: orig.ry * ratio };
        }
      }
      this._lastShapes.set(s.id, nextShape);
      return { ...s, shape: nextShape, path: shapeToSvgPath(nextShape) };
    });

    const shapes = updatedSets.map((s) => s.shape);
    const bounds = {
      minX: 0,
      minY: 0,
      maxX: this._layout.width,
      maxY: this._layout.height,
      width: this._layout.width,
      height: this._layout.height,
    };
    const rawFaces = buildGeneralShapeArrangement(shapes, bounds);
    const totalGeom = rawFaces.reduce((acc, f) => acc + f.area, 0);
    const prevFaceMap = new Map(this._layout.faces.map((f) => [f.key, f]));

    const nextFaces: AtomicFace[] = rawFaces.map((rf) => {
      const sets = rf.setIndices.map((idx) => shapes[idx].id).sort();
      const key = sets.join('&');
      const prev = prevFaceMap.get(key);
      const liveSize = Math.round(rf.area * st.scaleToData * 10) / 10;
      const pct = totalGeom > 1e-6 ? (rf.area / totalGeom) * 100 : 0;
      const anchor = findOptimalLabelAnchor(rf.outerLoop, rf.holes, rf.bounds, 48, 18, 3);
      return {
        ...(prev ?? this._layout!.faces[0]),
        id: key,
        key,
        sets,
        path: rf.path,
        outerLoop: rf.outerLoop,
        holes: rf.holes,
        area: rf.area,
        normalizedArea: liveSize,
        targetSize: liveSize,
        percentage: pct,
        centroid: rf.centroid,
        bounds: rf.bounds,
        labelAnchor: anchor,
        isPhantom: false,
      };
    });

    this._layout = {
      ...this._layout,
      sets: updatedSets,
      faces: nextFaces,
    };
    this._paintSvg();

    // Emit live `venn-change` carrying computed exclusive & set areas from direct manipulation!
    const liveZones = nextFaces.map((f) => ({
      key: f.key,
      sets: f.sets,
      size: f.targetSize,
      percentage: f.percentage,
    }));
    this.dispatchEvent(
      new CustomEvent('venn-change', {
        bubbles: true,
        composed: true,
        detail: {
          movedSet: st.setId,
          zones: liveZones,
        },
      }),
    );
  }

  private _clientToSvg(clientX: number, clientY: number): Point {
    const svg = this._viewportEl.querySelector('svg');
    if (!svg || !this._layout) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: ((clientX - rect.left) / rect.width) * this._layout.width,
      y: ((clientY - rect.top) / rect.height) * this._layout.height,
    };
  }

  private _updateHoverVisuals(): void {
    // Lightweight DOM class toggle without full innerHTML re-parse on mousemove!
    const zones = this._viewportEl.querySelectorAll('.venny-zone');
    zones.forEach((el) => {
      const k = el.getAttribute('data-zone-key');
      el.classList.toggle('is-hovered', k === this._hoveredKey);
      const path = el.querySelector('.venny-zone-path') as SVGElement | null;
      if (path && !el.classList.contains('is-selected')) {
        if (k === this._hoveredKey) {
          path.setAttribute('stroke', this._layout?.dark ? '#ffffff' : '#0f172a');
          path.setAttribute('stroke-width', '2.2');
        } else {
          path.setAttribute('stroke', this.exploded ? '#ffffff' : 'none');
          path.setAttribute('stroke-width', this.exploded ? '1.5' : '0');
        }
      }
    });
  }

  private _showTooltip(e: PointerEvent, key: string, itemLabel: string | null): void {
    if (!this._layout) return;
    const face = this._layout.faces.find((f) => f.key === key);
    if (!face) {
      this._hideTooltip();
      return;
    }

    const condSetId = this.getAttribute('condition-on');
    const condSet = condSetId ? this._layout.data.sets.find((s) => s.id === condSetId) : undefined;
    const condRow =
      condSet && condSet.size > 0 && face.sets.includes(condSet.id)
        ? `<span class="venny-tooltip-label">P(zone | ${this._esc(condSet.label)})</span><span>${((face.targetSize / condSet.size) * 100).toFixed(1)}%</span>`
        : '';

    let jaccardRow = '';
    if (face.sets.length === 2) {
      const pair = this._layout.pairwiseStats.find(
        (p) =>
          (p.setA === face.sets[0] && p.setB === face.sets[1]) ||
          (p.setA === face.sets[1] && p.setB === face.sets[0]),
      );
      if (pair) {
        jaccardRow = `<span class="venny-tooltip-label">Jaccard</span><span>${(pair.jaccard * 100).toFixed(1)}%</span>`;
      }
    }

    const metricRow =
      face.metric !== undefined
        ? `<span class="venny-tooltip-label">Metric</span><span>${formatValue(face.metric)}</span>`
        : '';

    const itemRow = itemLabel
      ? `<span class="venny-tooltip-label">Item</span><span><strong>${this._esc(itemLabel)}</strong></span>`
      : '';

    const itemsPreview =
      face.items.length > 0
        ? `<div class="venny-tooltip-items">${face.items
            .slice(0, 8)
            .map((it) => `<span class="venny-chip">${this._esc(it.label)}</span>`)
            .join('')}${face.items.length > 8 ? `<span class="venny-chip">+${face.items.length - 8} more</span>` : ''}</div>`
        : '';

    this._tooltipEl.innerHTML = `
      <div class="venny-tooltip-title">
        <span class="venny-tooltip-swatch" style="background:${this._esc(face.color)}"></span>
        <span>${this._esc(face.label || face.expression)}</span>
      </div>
      <div class="venny-tooltip-stats">
        ${itemRow}
        <span class="venny-tooltip-label">Formula</span><span>${this._esc(face.expression)}</span>
        <span class="venny-tooltip-label">Exclusive</span><span>${formatValue(face.targetSize)} (${face.percentage.toFixed(1)}%)</span>
        ${face.inclusiveSize !== face.targetSize ? `<span class="venny-tooltip-label">Inclusive</span><span>${formatValue(face.inclusiveSize)}</span>` : ''}
        ${condRow}
        ${jaccardRow}
        ${metricRow}
      </div>
      ${itemsPreview}
    `;

    const rect = this._stageEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const tipW = 240;
    const left = x + 16 + tipW > rect.width ? Math.max(8, x - tipW - 10) : x + 14;
    const top = Math.max(8, Math.min(rect.height - 110, y - 16));
    this._tooltipEl.style.left = `${left}px`;
    this._tooltipEl.style.top = `${top}px`;
    this._tooltipEl.classList.add('is-visible');
  }

  private _hideTooltip(): void {
    this._tooltipEl.classList.remove('is-visible');
  }

  private _emitSelect(): void {
    this.dispatchEvent(
      new CustomEvent('venn-select', {
        bubbles: true,
        composed: true,
        detail: {
          keys: this.selectedKeys,
          zones: this.selectedZones,
          queries: this.generatedQueries,
        },
      }),
    );
  }

  private _announce(text: string): void {
    this._liveRegionEl.textContent = text;
  }

  private _esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
}

export function registerVennDiagram(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('venn-diagram')) {
    customElements.define('venn-diagram', VennDiagramElement);
  }
}
