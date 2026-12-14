export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export type PatternKind =
  | 'none'
  | 'stripes'
  | 'stripes-rev'
  | 'crosshatch'
  | 'dots'
  | 'grid';

export type InputMode = 'exclusive' | 'inclusive' | 'items';
export type ShapeKind = 'circle' | 'ellipse' | 'organic' | 'template' | 'auto';
export type DiagramMode = 'euler' | 'venn' | 'probability';
export type ViewKind = 'auto' | 'diagram' | 'linear' | 'upset';
export type BlendMode = 'alpha' | 'multiply' | 'screen' | 'pigment' | 'choropleth';
export type LossKind = 'sse' | 'stress' | 'barrier';
export type RendererKind = 'svg' | 'sketchy' | 'swarm';
export type SketchyFillStyle = 'hachure' | 'cross-hatch' | 'dots' | 'zigzag' | 'solid';

export type ThemeName =
  | 'default'
  | 'editorial'
  | 'vibrant'
  | 'pastel'
  | 'blueprint'
  | 'chalkboard'
  | 'academic'
  | 'okabe-ito'
  | 'tol'
  | 'viridis';

export interface NormalizedItem {
  id: string;
  label: string;
  color?: string;
  group?: string;
  value?: number;
  meta?: Record<string, unknown>;
}

export type SetItem = string | (Partial<NormalizedItem> & { id: string });

export interface SetSpec {
  id: string;
  label?: string;
  size?: number;
  items?: SetItem[];
  color?: string;
  pattern?: PatternKind;
  parent?: string;
  meta?: Record<string, unknown>;
}

export interface ZoneSpec {
  sets: string[];
  excluded?: string[];
  expr?: string;
  size?: number;
  label?: string;
  items?: SetItem[];
  color?: string;
  metric?: number;
  pattern?: PatternKind;
  weight?: number;
  meta?: Record<string, unknown>;
}

export interface RecordItem {
  id?: string;
  label?: string;
  sets: string[];
  color?: string;
  group?: string;
  value?: number;
  meta?: Record<string, unknown>;
}

export interface VennInput {
  sets: SetSpec[];
  zones?: ZoneSpec[];
  records?: RecordItem[];
  inputMode?: InputMode;
  universe?: number;
  universeLabel?: string;
}

export interface NormalizedSet {
  id: string;
  index: number;
  label: string;
  size: number;          // total inclusive size of the set
  exclusiveSize: number; // size belonging ONLY to this set
  items: NormalizedItem[];
  color?: string;
  pattern?: PatternKind;
  parent?: string;
  meta?: Record<string, unknown>;
}

export interface NormalizedZone {
  key: string;           // canonical sorted set ids joined by '&'
  sets: string[];
  setIndices: number[];
  bitmask: number;       // valid for N <= 30; -1 otherwise
  exclusiveSize: number; // exact disjoint region cardinality
  inclusiveSize: number; // total intersection cardinality (sum of supersets)
  label?: string;
  color?: string;
  metric?: number;
  pattern?: PatternKind;
  weight: number;
  items: NormalizedItem[];
  meta?: Record<string, unknown>;
}

export interface NormalizedData {
  setIds: string[];
  setIndex: Map<string, number>;
  sets: NormalizedSet[];
  zones: Map<string, NormalizedZone>; // keyed by canonical key (e.g. 'A&B')
  inclusiveOverlaps: Map<string, number>;
  totalSize: number;
  universeSize: number;
  complementSize: number;
  universeLabel: string;
  inputMode: InputMode;
  warnings: string[];
  feasible: boolean;
}

export interface CircleGeometry {
  kind: 'circle';
  id: string;
  x: number;
  y: number;
  r: number;
}

export interface EllipseGeometry {
  kind: 'ellipse';
  id: string;
  x: number;
  y: number;
  rx: number;
  ry: number;
  rotation: number; // radians
}

export interface PolygonGeometry {
  kind: 'polygon';
  id: string;
  points: Point[]; // closed contour vertices (CCW)
  smooth?: boolean;
  path: string;    // precomputed SVG path
}

export type ShapeGeometry = CircleGeometry | EllipseGeometry | PolygonGeometry;

export interface LabelPlacement {
  x: number;
  y: number;
  maxWidth: number;
  maxHeight: number;
  fitsInside: boolean;
  external?: {
    x: number;
    y: number;
    align: 'start' | 'end' | 'middle';
    leaderPath: string;
  };
}

export interface LaidOutSet {
  id: string;
  index: number;
  label: string;
  size: number;
  exclusiveSize: number;
  percentage: number;
  color: string;
  strokeColor: string;
  textColor: string;
  pattern: PatternKind;
  shape: ShapeGeometry;
  path: string;
  labelAnchor: LabelPlacement;
  items: NormalizedItem[];
  parent?: string;
}

export interface AtomicFace {
  id: string;            // canonical key e.g. 'A&B' (or 'A&B#1' if multi-component)
  key: string;           // canonical set key e.g. 'A&B'
  sets: string[];
  excludedSets: string[];
  bitmask: number;
  expression: string;    // human-readable set notation e.g. '(A ∩ B) \ C'
  path: string;          // exact SVG path (outer + holes, fill-rule="evenodd")
  outerLoop: Point[];    // dense polyline approximation for sampling/hit-testing
  holes: Point[][];
  area: number;          // geometric area in viewport px^2
  normalizedArea: number;// geometric area converted to data units
  targetSize: number;    // exclusive data size
  inclusiveSize: number; // inclusive data size of intersection
  percentage: number;    // % of total (or universe in probability mode)
  centroid: Point;
  bounds: Bounds;
  labelAnchor: LabelPlacement;
  color: string;
  textColor: string;
  label?: string;
  items: NormalizedItem[];
  metric?: number;
  pattern: PatternKind;
  isPhantom: boolean;
}

export interface PairwiseStats {
  setA: string;
  setB: string;
  intersection: number;
  union: number;
  jaccard: number;
  dice: number;
  overlapCoeff: number;
  pAGivenB: number;
  pBGivenA: number;
}

export interface ResidualStat {
  key: string;
  sets: string[];
  target: number;
  actual: number;
  error: number;
  relativeError: number;
}

export interface Diagnostics {
  stress: number;
  diagError: number;
  maxRelativeError: number;
  residuals: ResidualStat[];
  missingRegions: string[];
  phantomRegions: string[];
  feasible: boolean;
  warnings: string[];
  iterations: number;
  solveTimeMs: number;
  recommendedView: ViewKind;
}

export interface LayoutOptions {
  width?: number;
  height?: number;
  padding?: number;
  shape?: ShapeKind;
  mode?: DiagramMode;
  view?: ViewKind;
  loss?: LossKind;
  theme?: ThemeName;
  blend?: BlendMode;
  dark?: boolean;
  orientation?: number;
  maxIterations?: number;
  restarts?: number;
  seed?: number;
  fontSize?: number;
  showCounts?: boolean;
  showPercent?: boolean;
  conditionOn?: string;
  warmStart?: Map<string, ShapeGeometry>;
  /** Custom palette override */
  palette?: string[];
  /** Custom choropleth color ramp [low, mid?, high] */
  choroplethRamp?: string[];
  /** Auto-switch threshold for diagError when view='auto' */
  autoFallbackError?: number;
  /** Auto-switch threshold for set count when view='auto' */
  autoFallbackMaxSets?: number;
}

export interface LayoutResult {
  width: number;
  height: number;
  padding: number;
  shapeUsed: Exclude<ShapeKind, 'auto'>;
  viewUsed: Exclude<ViewKind, 'auto'>;
  mode: DiagramMode;
  theme: ThemeName;
  blend: BlendMode;
  dark: boolean;
  sets: LaidOutSet[];
  faces: AtomicFace[];
  universeBox?: {
    bounds: Bounds;
    complementSize: number;
    complementPercent: number;
    label: string;
  };
  diagnostics: Diagnostics;
  data: NormalizedData;
  pairwiseStats: PairwiseStats[];
  conditionOn?: string;
}

export function canonicalKey(sets: readonly string[]): string {
  return [...sets].sort().join('&');
}
