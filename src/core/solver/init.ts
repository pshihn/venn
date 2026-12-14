import { Bounds, NormalizedData, Point } from '../types';
import {
  CircleRaw,
  circleCircleIntersection,
  circleOverlap,
  distanceFromIntersectArea,
} from '../geometry/circle';
import { mulberry32 } from './linalg';

const EPS = 1e-10;

export interface OverlapConstraint {
  indices: number[]; // local indices within component (0..m-1)
  size: number;
  weight: number;
}

export interface SetComponent {
  setIds: string[];
  radii: number[];
  sizes: number[];
  constraints: OverlapConstraint[];
  parents: Map<number, number>; // child local idx -> parent local idx
}

/**
 * Splits sets into independent connected components using Union-Find BEFORE optimization!
 * Eliminates the O(N^2) high-dimensional penalty when a dataset has disjoint clusters.
 */
export function splitIntoComponents(data: NormalizedData): SetComponent[] {
  const activeSets = data.sets.filter((s) => s.size > EPS);
  const n = activeSets.length;
  if (n === 0) return [];

  const localIdx = new Map<string, number>();
  activeSets.forEach((s, i) => localIdx.set(s.id, i));

  // Union-Find
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  for (const [key, size] of data.inclusiveOverlaps.entries()) {
    if (size <= EPS) continue;
    const ids = key.split('&').filter((id) => localIdx.has(id));
    if (ids.length < 2) continue;
    const first = localIdx.get(ids[0])!;
    for (let i = 1; i < ids.length; i++) {
      unite(first, localIdx.get(ids[i])!);
    }
  }

  // Also link explicit parent-child sets
  for (const s of activeSets) {
    if (s.parent && localIdx.has(s.parent)) {
      unite(localIdx.get(s.id)!, localIdx.get(s.parent)!);
    }
  }

  // Group indices by root
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = groups.get(r) ?? [];
    list.push(i);
    groups.set(r, list);
  }

  const components: SetComponent[] = [];
  for (const group of groups.values()) {
    const setIds = group.map((gi) => activeSets[gi].id);
    const compIdx = new Map<string, number>();
    setIds.forEach((id, i) => compIdx.set(id, i));

    const sizes = group.map((gi) => activeSets[gi].size);
    const radii = sizes.map((sz) => Math.sqrt(sz / Math.PI));

    const parents = new Map<number, number>();
    group.forEach((gi, ci) => {
      const pId = activeSets[gi].parent;
      if (pId && compIdx.has(pId)) {
        parents.set(ci, compIdx.get(pId)!);
      }
    });

    const constraints: OverlapConstraint[] = [];
    const seenPairs = new Set<string>();

    for (const [key, size] of data.inclusiveOverlaps.entries()) {
      const ids = key.split('&');
      if (ids.length < 2) continue;
      if (!ids.every((id) => compIdx.has(id))) continue;
      const indices = ids.map((id) => compIdx.get(id)!).sort((a, b) => a - b);
      const zone = data.zones.get(key);
      constraints.push({
        indices,
        size,
        weight: zone?.weight ?? 1,
      });
      if (indices.length === 2) {
        seenPairs.add(`${indices[0]},${indices[1]}`);
      }
    }

    // Add explicit 0-overlap pairwise constraints for pairs within the same component that don't intersect
    const m = setIds.length;
    for (let i = 0; i < m; i++) {
      for (let j = i + 1; j < m; j++) {
        if (!seenPairs.has(`${i},${j}`)) {
          constraints.push({ indices: [i, j], size: 0, weight: 1 });
        }
      }
    }

    components.push({ setIds, radii, sizes, constraints, parents });
  }

  // Sort components deterministically by total size descending
  components.sort((a, b) => {
    const sumA = a.sizes.reduce((acc, v) => acc + v, 0);
    const sumB = b.sizes.reduce((acc, v) => acc + v, 0);
    return sumB - sumA;
  });

  return components;
}

/**
 * Evaluates fast pairwise circle loss for initial placement scoring.
 */
function pairwiseLoss(
  xs: Float64Array,
  ys: Float64Array,
  radii: readonly number[],
  pairs: readonly OverlapConstraint[],
  placedMask: Uint8Array,
): number {
  let loss = 0;
  for (let k = 0; k < pairs.length; k++) {
    const c = pairs[k];
    const i = c.indices[0];
    const j = c.indices[1];
    if (!placedMask[i] || !placedMask[j]) continue;
    const d = Math.hypot(xs[i] - xs[j], ys[i] - ys[j]);
    const actual = circleOverlap(radii[i], radii[j], d);
    const diff = actual - c.size;
    loss += c.weight * diff * diff;
  }
  return loss;
}

/**
 * Deterministic greedy analytical placement:
 *  - Places the most-connected set at (0, 0)
 *  - Places strict subsets cleanly using ring packing inside their parent
 *  - Places each remaining set by evaluating exact circle-circle intersections of target distances
 *    and cardinal axis-aligned points for maximum visual symmetry on 2- and 3-set cases.
 */
export function greedyInitialLayout(comp: SetComponent): CircleRaw[] {
  const m = comp.setIds.length;
  const xs = new Float64Array(m);
  const ys = new Float64Array(m);
  const placed = new Uint8Array(m);
  const pairs = comp.constraints.filter((c) => c.indices.length === 2);

  if (m === 0) return [];
  if (m === 1) return [{ x: 0, y: 0, r: comp.radii[0] }];

  // Pairwise lookup matrix
  const overlapMat = new Float64Array(m * m);
  for (const p of pairs) {
    const [i, j] = p.indices;
    overlapMat[i * m + j] = p.size;
    overlapMat[j * m + i] = p.size;
  }

  // Order sets by total non-subset overlap descending (placing largest / hub sets first)
  const scores = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (let j = 0; j < m; j++) {
      if (i === j) continue;
      const ov = overlapMat[i * m + j];
      const minSize = Math.min(comp.sizes[i], comp.sizes[j]);
      if (ov + EPS < minSize) s += ov;
    }
    // Tie-break by set size so largest circle goes first
    scores[i] = s + comp.sizes[i] * 1e-4;
  }

  const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => scores[b] - scores[a]);

  // Place first set at origin
  const first = order[0];
  xs[first] = 0;
  ys[first] = 0;
  placed[first] = 1;

  // Track sibling count inside a parent for clean ring packing of multiple disjoint subsets
  const parentChildCounter = new Map<number, number>();

  for (let step = 1; step < m; step++) {
    const cur = order[step];
    const rCur = comp.radii[cur];

    // Check if `cur` is a strict subset of an already placed set
    const explicitParent = comp.parents.get(cur);
    let container = explicitParent !== undefined && placed[explicitParent] ? explicitParent : -1;
    if (container < 0) {
      for (let j = 0; j < m; j++) {
        if (!placed[j]) continue;
        if (comp.sizes[j] > comp.sizes[cur] + EPS && overlapMat[cur * m + j] >= comp.sizes[cur] - 1e-6) {
          if (container < 0 || comp.sizes[j] < comp.sizes[container]) {
            container = j;
          }
        }
      }
    }

    const candidates: Point[] = [];

    if (container >= 0) {
      // Sample clean offset positions inside container so sibling subsets pack nicely
      const px = xs[container];
      const py = ys[container];
      const maxOff = Math.max(0, comp.radii[container] - rCur);
      const count = parentChildCounter.get(container) ?? 0;
      parentChildCounter.set(container, count + 1);
      candidates.push({ x: px, y: py });
      for (let k = 0; k < 8; k++) {
        const ang = (Math.PI * 2 * k) / 8 + count * 0.7;
        candidates.push({
          x: px + maxOff * 0.55 * Math.cos(ang),
          y: py + maxOff * 0.55 * Math.sin(ang),
        });
        candidates.push({
          x: px + maxOff * 0.85 * Math.cos(ang),
          y: py + maxOff * 0.85 * Math.sin(ang),
        });
      }
    }

    const placedNeighbors: number[] = [];
    for (let j = 0; j < m; j++) {
      if (placed[j]) placedNeighbors.push(j);
    }

    for (let a = 0; a < placedNeighbors.length; a++) {
      const j = placedNeighbors[a];
      const d1 = distanceFromIntersectArea(rCur, comp.radii[j], overlapMat[cur * m + j]);
      // 8 symmetric radial samples (axis-aligned first for crisp 2/3-set aesthetics)
      candidates.push({ x: xs[j] + d1, y: ys[j] });
      candidates.push({ x: xs[j] - d1, y: ys[j] });
      candidates.push({ x: xs[j], y: ys[j] + d1 });
      candidates.push({ x: xs[j], y: ys[j] - d1 });

      for (let b = a + 1; b < placedNeighbors.length; b++) {
        const k = placedNeighbors[b];
        const d2 = distanceFromIntersectArea(rCur, comp.radii[k], overlapMat[cur * m + k]);
        const pts = circleCircleIntersection(
          { x: xs[j], y: ys[j], r: d1 },
          { x: xs[k], y: ys[k], r: d2 },
        );
        for (const pt of pts) candidates.push(pt);
      }
    }

    placed[cur] = 1;
    let bestLoss = Infinity;
    let bestPt = candidates[0] ?? { x: rCur, y: 0 };
    for (const pt of candidates) {
      xs[cur] = pt.x;
      ys[cur] = pt.y;
      const loss = pairwiseLoss(xs, ys, comp.radii, pairs, placed);
      if (loss < bestLoss) {
        bestLoss = loss;
        bestPt = pt;
      }
    }
    xs[cur] = bestPt.x;
    ys[cur] = bestPt.y;
  }

  return Array.from({ length: m }, (_, i) => ({
    x: xs[i],
    y: ys[i],
    r: comp.radii[i],
  }));
}

/**
 * Fixed Constrained MDS initializer (fixing v0.1's falsy index-0 bug!)
 * using gradient descent with adaptive Armijo backtracking on target pairwise distances.
 */
export function constrainedMDSInitialLayout(
  comp: SetComponent,
  seed = 42,
  restarts = 6,
): CircleRaw[] {
  const m = comp.setIds.length;
  if (m <= 2) return greedyInitialLayout(comp);

  const distMat = new Float64Array(m * m);
  const constraintMat = new Int8Array(m * m); // 1 = subset (d <= target), -1 = disjoint (d >= target), 0 = equality

  let distNormSq = 0;
  for (const c of comp.constraints) {
    if (c.indices.length !== 2) continue;
    const [i, j] = c.indices;
    const d = distanceFromIntersectArea(comp.radii[i], comp.radii[j], c.size);
    distMat[i * m + j] = d;
    distMat[j * m + i] = d;
    distNormSq += 2 * d * d;

    const minSize = Math.min(comp.sizes[i], comp.sizes[j]);
    let kind = 0;
    if (c.size + 1e-8 >= minSize) kind = 1;
    else if (c.size <= 1e-8) kind = -1;
    constraintMat[i * m + j] = kind;
    constraintMat[j * m + i] = kind;
  }

  const scale = Math.max(1e-6, Math.sqrt(distNormSq / (m * m)));
  const invScale = 1 / scale;
  for (let i = 0; i < distMat.length; i++) distMat[i] *= invScale;

  const rand = mulberry32(seed);
  const grad = new Float64Array(2 * m);

  const evalLossAndGrad = (x: Float64Array): number => {
    grad.fill(0);
    let loss = 0;
    for (let i = 0; i < m; i++) {
      const xi = x[2 * i];
      const yi = x[2 * i + 1];
      for (let j = i + 1; j < m; j++) {
        const dx = xi - x[2 * j];
        const dy = yi - x[2 * j + 1];
        const dSq = dx * dx + dy * dy;
        const d = Math.sqrt(dSq);
        const dij = distMat[i * m + j];
        const kind = constraintMat[i * m + j];

        if ((kind > 0 && d <= dij) || (kind < 0 && d >= dij)) continue;
        const delta = dSq - dij * dij;
        loss += delta * delta;
        const factor = 4 * delta;
        grad[2 * i] += factor * dx;
        grad[2 * i + 1] += factor * dy;
        grad[2 * j] -= factor * dx;
        grad[2 * j + 1] -= factor * dy;
      }
    }
    return loss;
  };

  let bestX = new Float64Array(2 * m);
  let bestLoss = Infinity;
  const trial = new Float64Array(2 * m);

  for (let r = 0; r < restarts; r++) {
    const x = new Float64Array(2 * m);
    for (let i = 0; i < 2 * m; i++) {
      x[i] = (rand() - 0.5) * 2;
    }

    let loss = evalLossAndGrad(x);
    let lr = 0.08;

    for (let iter = 0; iter < 140; iter++) {
      let gNormSq = 0;
      for (let i = 0; i < 2 * m; i++) gNormSq += grad[i] * grad[i];
      if (gNormSq < 1e-12) break;

      const invNorm = 1 / Math.max(1, Math.sqrt(gNormSq));
      let accepted = false;
      for (let bt = 0; bt < 8; bt++) {
        for (let i = 0; i < 2 * m; i++) {
          trial[i] = x[i] - lr * grad[i] * invNorm;
        }
        const nextLoss = evalLossAndGrad(trial);
        if (nextLoss < loss) {
          x.set(trial);
          loss = nextLoss;
          lr = Math.min(0.4, lr * 1.25);
          accepted = true;
          break;
        }
        lr *= 0.45;
      }
      if (!accepted) {
        // Re-evaluate gradient at current x and terminate if stalled
        evalLossAndGrad(x);
        if (lr < 1e-6) break;
      }
    }

    if (loss < bestLoss) {
      bestLoss = loss;
      bestX = x;
    }
  }

  return Array.from({ length: m }, (_, i) => ({
    x: bestX[2 * i] * scale,
    y: bestX[2 * i + 1] * scale,
    r: comp.radii[i],
  }));
}

export interface PackableBox {
  bounds: Bounds;
  index: number;
}

/**
 * Shelf / Skyline 2D rectangle packer tuned to match the target viewport aspect ratio!
 * Replaces v0.1's naive 2x2 grid packing so disjoint clusters use space tightly and balanced.
 */
export function packComponentBounds(
  boxes: readonly Bounds[],
  targetAspect: number,
  gapRatio = 0.08,
): Point[] {
  const n = boxes.length;
  if (n === 0) return [];
  if (n === 1) return [{ x: -boxes[0].minX, y: -boxes[0].minY }];

  // Sort tallest/largest first
  const order = boxes
    .map((b, i) => ({ b, i, area: b.width * b.height }))
    .sort((a, b) => b.area - a.area);

  const avgSize = Math.sqrt(
    order.reduce((acc, o) => acc + o.area, 0) / n,
  );
  const gap = Math.max(1e-4, avgSize * gapRatio);

  // Estimate target shelf width matching desired viewport aspect ratio
  const totalArea = order.reduce((acc, o) => acc + (o.b.width + gap) * (o.b.height + gap), 0);
  const maxBoxW = Math.max(...boxes.map((b) => b.width));
  const targetWidth = Math.max(maxBoxW, Math.sqrt(totalArea * Math.max(0.5, targetAspect)) * 1.08);

  interface Shelf {
    y: number;
    height: number;
    cursorX: number;
  }

  const shelves: Shelf[] = [];
  const offsets: Point[] = new Array(n);

  for (const item of order) {
    const w = item.b.width;
    const h = item.b.height;

    // Find best shelf where this box fits horizontally with minimal vertical waste
    let chosen: Shelf | null = null;
    for (const s of shelves) {
      if (s.cursorX + w <= targetWidth + 1e-6) {
        if (!chosen || Math.abs(s.height - h) < Math.abs(chosen.height - h)) {
          chosen = s;
        }
      }
    }

    if (!chosen) {
      const nextY =
        shelves.length === 0
          ? 0
          : shelves[shelves.length - 1].y + shelves[shelves.length - 1].height + gap;
      chosen = { y: nextY, height: h, cursorX: 0 };
      shelves.push(chosen);
    } else if (h > chosen.height) {
      chosen.height = h;
    }

    const placeX = chosen.cursorX;
    const placeY = chosen.y + (chosen.height - h) * 0.5;
    offsets[item.i] = {
      x: placeX - item.b.minX,
      y: placeY - item.b.minY,
    };
    chosen.cursorX += w + gap;
  }

  // Horizontally center shorter shelves for balanced visual composition
  const overallW = Math.max(...shelves.map((s) => s.cursorX - gap));
  // Re-apply subtle centering per shelf isn't needed if already well-packed,
  // unless there are multiple shelves of noticeably different widths:
  if (shelves.length > 1) {
    for (let i = 0; i < n; i++) {
      const boxTop = boxes[i].minY + offsets[i].y;
      const shelf = shelves.find(
        (s) => boxTop >= s.y - 1e-4 && boxTop <= s.y + s.height + 1e-4,
      );
      if (shelf) {
        const shelfW = shelf.cursorX - gap;
        if (shelfW < overallW) {
          offsets[i].x += (overallW - shelfW) * 0.5;
        }
      }
    }
  }

  return offsets;
}

export function computeCircleBounds(circles: readonly CircleRaw[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of circles) {
    if (c.x - c.r < minX) minX = c.x - c.r;
    if (c.y - c.r < minY) minY = c.y - c.r;
    if (c.x + c.r > maxX) maxX = c.x + c.r;
    if (c.y + c.r > maxY) maxY = c.y + c.r;
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}
