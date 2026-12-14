import { PatternKind, SetItem, SetSpec } from '../core/types';

function parseNumAttr(val: string | null): number | undefined {
  if (val === null || val.trim() === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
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
 * `<venn-set>` — Declarative set element for Venny v2.
 * Supports nested `<venn-set>` children for strict subsets, raw `items`, numeric `size`,
 * custom `color`, and accessibility `pattern` fills.
 */
export class VennSetElement extends BaseHTMLElement {
  private _items?: SetItem[];
  private _size?: number;

  static get observedAttributes(): string[] {
    return ['name', 'label', 'size', 'items', 'color', 'pattern'];
  }

  get name(): string {
    return (
      this.getAttribute('name')?.trim() ||
      this.getAttribute('label')?.trim() ||
      this.id?.trim() ||
      ''
    );
  }

  set name(val: string) {
    this.setAttribute('name', val);
  }

  get label(): string | undefined {
    const attr = this.getAttribute('label');
    if (attr !== null) return attr;
    // Allow direct light-DOM text label: <venn-set name="A">Apples</venn-set>
    let directText = '';
    for (const node of Array.from(this.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        directText += node.textContent ?? '';
      }
    }
    const trimmed = directText.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  set label(val: string | undefined) {
    if (val === undefined) this.removeAttribute('label');
    else this.setAttribute('label', val);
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

  get items(): SetItem[] | undefined {
    if (this._items !== undefined) return this._items;
    return parseItemsAttr(this.getAttribute('items'));
  }

  set items(val: SetItem[] | Set<SetItem> | string | undefined) {
    if (val === undefined) {
      this._items = undefined;
      this.removeAttribute('items');
    } else if (typeof val === 'string') {
      this._items = parseItemsAttr(val);
      this.setAttribute('items', val);
    } else {
      this._items = Array.from(val);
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
    if (name === 'size') {
      this._size = parseNumAttr(next);
    } else if (name === 'items') {
      this._items = parseItemsAttr(next);
    }
    this.dispatchEvent(new CustomEvent('venn-spec-change', { bubbles: true, composed: true }));
  }

  /**
   * Collects this set AND any nested `<venn-set>` subsets cleanly into flat `SetSpec[]`
   * with explicit `parent` links (never mutating child sizes!).
   */
  toSpecs(parentId?: string): SetSpec[] {
    const id = this.name;
    if (!id) return [];
    const own: SetSpec = {
      id,
      label: this.label ?? id,
      size: this.size,
      items: this.items,
      color: this.color,
      pattern: this.pattern,
      parent: parentId,
    };
    const out: SetSpec[] = [own];
    for (const child of Array.from(this.children)) {
      if (child instanceof VennSetElement) {
        out.push(...child.toSpecs(id));
      }
    }
    return out;
  }
}

export function registerVennSet(): void {
  if (typeof customElements !== 'undefined' && !customElements.get('venn-set')) {
    customElements.define('venn-set', VennSetElement);
  }
}
