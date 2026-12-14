import { PatternKind, SetItem, ZoneSpec } from '../core/types';

function parseNumAttr(val: string | null): number | undefined {
  if (val === null || val.trim() === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

function parseSetsAttr(val: string | null): string[] {
  if (!val || !val.trim()) return [];
  return val
    .split(/[\s,&∩]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseItemsAttr(val: string | null): SetItem[] | undefined {
  if (val === null || val.trim() === '') return undefined;
  return val
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined' ? HTMLElement : (class {} as unknown as typeof HTMLElement);

/**
 * `<venn-zone>` — Declarative intersection or boolean region element for Venny v2.
 * Supports `sets="A B"`, `expr="(A & B) - C"`, `size`, `label`, `metric` (for bivariate choropleth),
 * `color`, `pattern`, `items`, and `weight`.
 */
export class VennZoneElement extends BaseHTMLElement {
  private _sets?: string[];
  private _size?: number;
  private _metric?: number;
  private _weight?: number;
  private _items?: SetItem[];

  static get observedAttributes(): string[] {
    return ['sets', 'expr', 'size', 'label', 'items', 'color', 'metric', 'pattern', 'weight'];
  }

  get sets(): string[] {
    if (this._sets !== undefined) return [...this._sets];
    return parseSetsAttr(this.getAttribute('sets'));
  }

  set sets(val: string[] | string) {
    if (typeof val === 'string') {
      this._sets = parseSetsAttr(val);
      this.setAttribute('sets', val);
    } else {
      this._sets = [...val];
      this.setAttribute('sets', val.join(' '));
    }
  }

  get expr(): string | undefined {
    return this.getAttribute('expr') ?? undefined;
  }

  set expr(val: string | undefined) {
    if (val === undefined) this.removeAttribute('expr');
    else this.setAttribute('expr', val);
  }

  get size(): number | undefined {
    if (this._size !== undefined) return this._size;
    return parseNumAttr(this.getAttribute('size'));
  }

  set size(val: number | string | undefined) {
    if (val === undefined || val === null || val === '') {
      this._size = undefined;
      this.removeAttribute('size');
    } else {
      const n = Number(val);
      if (Number.isFinite(n)) {
        this._size = n;
        this.setAttribute('size', String(n));
      }
    }
  }

  get metric(): number | undefined {
    if (this._metric !== undefined) return this._metric;
    return parseNumAttr(this.getAttribute('metric'));
  }

  set metric(val: number | string | undefined) {
    if (val === undefined || val === null || val === '') {
      this._metric = undefined;
      this.removeAttribute('metric');
    } else {
      const n = Number(val);
      if (Number.isFinite(n)) {
        this._metric = n;
        this.setAttribute('metric', String(n));
      }
    }
  }

  get weight(): number | undefined {
    if (this._weight !== undefined) return this._weight;
    return parseNumAttr(this.getAttribute('weight'));
  }

  set weight(val: number | undefined) {
    if (val === undefined) {
      this._weight = undefined;
      this.removeAttribute('weight');
    } else if (Number.isFinite(val)) {
      this._weight = val;
      this.setAttribute('weight', String(val));
    }
  }

  get label(): string | undefined {
    const attr = this.getAttribute('label');
    if (attr !== null) return attr;
    const txt = this.textContent?.trim();
    return txt && txt.length > 0 ? txt : undefined;
  }

  set label(val: string | undefined) {
    if (val === undefined) this.removeAttribute('label');
    else this.setAttribute('label', val);
  }

  get items(): SetItem[] | undefined {
    if (this._items !== undefined) return this._items;
    return parseItemsAttr(this.getAttribute('items'));
  }

  set items(val: SetItem[] | string | undefined) {
    if (val === undefined) {
      this._items = undefined;
      this.removeAttribute('items');
    } else if (typeof val === 'string') {
      this._items = parseItemsAttr(val);
      this.setAttribute('items', val);
    } else {
      this._items = [...val];
      this.dispatchEvent(new CustomEvent('venn-spec-change', { bubbles: true, composed: true }));
    }
  }

  get color(): string | undefined {
    return this.getAttribute('color') ?? undefined;
  }

  set color(val: string | undefined) {
    if (val === undefined) this.removeAttribute('color');
    else this.setAttribute('color', val);
  }

  get pattern(): PatternKind | undefined {
    return (this.getAttribute('pattern') as PatternKind | null) ?? undefined;
  }

  set pattern(val: PatternKind | undefined) {
    if (val === undefined) this.removeAttribute('pattern');
    else this.setAttribute('pattern', val);
  }

  attributeChangedCallback(name: string, _old: string | null, next: string | null): void {
    if (name === 'sets') this._sets = parseSetsAttr(next);
    else if (name === 'size') this._size = parseNumAttr(next);
    else if (name === 'metric') this._metric = parseNumAttr(next);
    else if (name === 'weight') this._weight = parseNumAttr(next);
    else if (name === 'items') this._items = parseItemsAttr(next);
    this.dispatchEvent(new CustomEvent('venn-spec-change', { bubbles: true, composed: true }));
  }

  toSpec(): ZoneSpec | null {
    const sets = this.sets;
    const expr = this.expr;
    if (sets.length === 0 && !expr) return null;
    return {
      sets,
      expr,
      size: this.size,
      label: this.label,
      items: this.items,
      color: this.color,
      metric: this.metric,
      pattern: this.pattern,
      weight: this.weight,
    };
  }
}

export function registerVennZone(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('venn-zone')) {
    customElements.define('venn-zone', VennZoneElement);
  }
}
