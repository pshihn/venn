import { LossKind, Point } from '../types';
import {
  CircleRaw,
  circleIntersectionAreaAndGrad,
  circleOverlapAndGrad,
} from '../geometry/circle';
import { SetComponent, constrainedMDSInitialLayout, greedyInitialLayout } from './init';
import { procrustesRotation, solveLinearSystem } from './linalg';

export interface CircleSolveOptions {
  loss?: LossKind;
  maxIterations?: number;
  seed?: number;
  restarts?: number;
  orientation?: number;
  warmStart?: Map<string, CircleRaw>;
}

export interface CircleSolveOutput {
  circles: CircleRaw[];
  loss: number;
  iterations: number;
}

/**
 * Exact Analytical-Jacobian Levenberg-Marquardt Circle Layout Solver!
 *
 * Key upgrades over venn.js Nelder-Mead:
 *  1. Flat Float64Array state & Jacobian buffers (zero inner-loop object GC).
 *  2. Exact closed-form Reynolds Transport Theorem gradients for k-way intersections.
 *  3. Smooth Barrier Continuation penalties on disjoint/subset states so gradients NEVER vanish.
 *  4. Levenberg-Marquardt quadratic convergence (~8-25 iters vs 500+ Nelder-Mead).
 *  5. Warm-starting + Procrustes alignment for smooth reactive/animated transitions.
 */
export function solveCircleComponent(
  comp: SetComponent,
  options: CircleSolveOptions = {},
): CircleSolveOutput {
  const m = comp.setIds.length;
  if (m === 0) return { circles: [], loss: 0, iterations: 0 };
  if (m === 1) {
    return {
      circles: [{ x: 0, y: 0, r: comp.radii[0] }],
      loss: 0,
      iterations: 0,
    };
  }

  const lossKind: LossKind = options.loss ?? 'barrier';
  const maxIter = options.maxIterations ?? 80;
  const seed = options.seed ?? 42;
  const restarts = options.restarts ?? (m >= 4 ? 4 : 2);
  const constraints = comp.constraints;
  const nVars = 2 * m;

  // Compute reference area scale for balanced barrier & relative weights
  const meanArea =
    comp.sizes.reduce((acc, v) => acc + v, 0) / Math.max(1, m);
  const meanR = Math.sqrt(meanArea / Math.PI);
  const barrierScale = meanArea * 0.65;
  const sepMargin = meanR * 0.08;

  // Build candidate initial layouts:
  // 1. Warm start (if all sets exist in previous layout)
  // 2. Greedy analytical layout
  // 3. Constrained MDS layout (for m >= 3)
  const initialCandidates: Float64Array[] = [];

  if (options.warmStart) {
    let allPresent = true;
    const warm = new Float64Array(nVars);
    for (let i = 0; i < m; i++) {
      const prev = options.warmStart.get(comp.setIds[i]);
      if (!prev) {
        allPresent = false;
        break;
      }
      warm[2 * i] = prev.x;
      warm[2 * i + 1] = prev.y;
    }
    if (allPresent) initialCandidates.push(warm);
  }

  const greedy = greedyInitialLayout(comp);
  const greedyVec = new Float64Array(nVars);
  for (let i = 0; i < m; i++) {
    greedyVec[2 * i] = greedy[i].x;
    greedyVec[2 * i + 1] = greedy[i].y;
  }
  initialCandidates.push(greedyVec);

  if (m >= 3 && !options.warmStart) {
    for (let r = 0; r < restarts; r++) {
      const mds = constrainedMDSInitialLayout(comp, seed + r * 997, 3);
      const v = new Float64Array(nVars);
      for (let i = 0; i < m; i++) {
        v[2 * i] = mds[i].x;
        v[2 * i + 1] = mds[i].y;
      }
      initialCandidates.push(v);
    }
  }

  // Preallocate reusable buffers for residual evaluation & LM normal equations
  // Each constraint produces 1 area residual + at most 1 smooth barrier residual
  const maxResiduals = constraints.length * 2;
  const residuals = new Float64Array(maxResiduals);
  const J = new Float64Array(maxResiduals * nVars);
  const H = new Float64Array(nVars * nVars);
  const g = new Float64Array(nVars);
  const trialX = new Float64Array(nVars);
  const workCircles: CircleRaw[] = Array.from({ length: m }, (_, i) => ({
    x: 0,
    y: 0,
    r: comp.radii[i],
  }));

  // Compute constraint weights based on selected loss mode
  const cWeights = new Float64Array(constraints.length);
  for (let k = 0; k < constraints.length; k++) {
    const c = constraints[k];
    let w = Math.sqrt(Math.max(0.01, c.weight));
    if (lossKind === 'barrier' && c.size > 0) {
      // Boost small non-zero intersections so big circles don't obliterate them
      const boost = Math.sqrt(meanArea / Math.max(c.size, meanArea * 0.05));
      w *= Math.min(3.5, Math.max(1, boost));
    } else if (lossKind === 'stress') {
      w /= Math.max(meanArea, 1e-6);
    }
    cWeights[k] = w;
  }

  /**
   * Evaluates residuals and analytical Jacobian J at state vector x.
   * Returns total objective 0.5 * ||r||^2 and the active residual count.
   */
  const evalSystem = (x: Float64Array, computeJacobian: boolean): { cost: number; nRes: number } => {
    for (let i = 0; i < m; i++) {
      workCircles[i].x = x[2 * i];
      workCircles[i].y = x[2 * i + 1];
    }

    let nRes = 0;
    let sumSq = 0;

    for (let k = 0; k < constraints.length; k++) {
      const c = constraints[k];
      const w = cWeights[k];
      const idxs = c.indices;

      let actualArea = 0;
      const rowOffset = nRes * nVars;
      if (computeJacobian) {
        J.fill(0, rowOffset, rowOffset + nVars);
      }

      if (idxs.length === 2) {
        const i0 = idxs[0];
        const i1 = idxs[1];
        const { area, g1, g2 } = circleOverlapAndGrad(workCircles[i0], workCircles[i1]);
        actualArea = area;
        if (computeJacobian) {
          J[rowOffset + 2 * i0] = w * g1.dx;
          J[rowOffset + 2 * i0 + 1] = w * g1.dy;
          J[rowOffset + 2 * i1] = w * g2.dx;
          J[rowOffset + 2 * i1 + 1] = w * g2.dy;
        }
      } else {
        const sub: CircleRaw[] = new Array(idxs.length);
        for (let s = 0; s < idxs.length; s++) sub[s] = workCircles[idxs[s]];
        const res = circleIntersectionAreaAndGrad(sub, false);
        actualArea = res.area;
        if (computeJacobian) {
          for (let s = 0; s < idxs.length; s++) {
            const ci = idxs[s];
            J[rowOffset + 2 * ci] = w * res.grads[s].dx;
            J[rowOffset + 2 * ci + 1] = w * res.grads[s].dy;
          }
        }
      }

      const rVal = w * (actualArea - c.size);
      residuals[nRes] = rVal;
      sumSq += rVal * rVal;
      nRes++;

      // Smooth Barrier Continuation on pairwise constraints to guarantee non-zero gradient everywhere!
      if (idxs.length === 2) {
        const i0 = idxs[0];
        const i1 = idxs[1];
        const c0 = workCircles[i0];
        const c1 = workCircles[i1];
        const dx = c0.x - c1.x;
        const dy = c0.y - c1.y;
        const d = Math.hypot(dx, dy);
        const sumR = c0.r + c1.r;
        const diffR = Math.abs(c0.r - c1.r);
        const minSize = Math.min(comp.sizes[i0], comp.sizes[i1]);

        let barrierRes = 0;
        let dBdd = 0;

        if (c.size > 1e-8 && d > sumR - sepMargin * 0.25) {
          // Should overlap, but currently disjoint or barely kissing -> smooth pull
          const deficit = d - (sumR - sepMargin * 0.25);
          const bw = w * barrierScale / Math.max(meanR, 1e-6);
          barrierRes = bw * deficit;
          dBdd = bw;
        } else if (c.size <= 1e-8 && d < sumR + sepMargin) {
          // Should be disjoint, but currently overlapping or touching -> smooth push
          const excess = sumR + sepMargin - d;
          const bw = w * barrierScale * 0.5 / Math.max(meanR, 1e-6);
          barrierRes = bw * excess;
          dBdd = -bw;
        } else if (c.size >= minSize - 1e-6 && d > diffR) {
          // Strict subset not yet fully contained -> pull centers together
          const excess = d - diffR;
          const bw = w * barrierScale * 0.75 / Math.max(meanR, 1e-6);
          barrierRes = bw * excess;
          dBdd = bw;
        }

        if (barrierRes !== 0) {
          const bOff = nRes * nVars;
          residuals[nRes] = barrierRes;
          sumSq += barrierRes * barrierRes;
          if (computeJacobian) {
            J.fill(0, bOff, bOff + nVars);
            const ux = d > 1e-10 ? dx / d : 1;
            const uy = d > 1e-10 ? dy / d : 0;
            J[bOff + 2 * i0] = dBdd * ux;
            J[bOff + 2 * i0 + 1] = dBdd * uy;
            J[bOff + 2 * i1] = -dBdd * ux;
            J[bOff + 2 * i1 + 1] = -dBdd * uy;
          }
          nRes++;
        }
      }
    }

    return { cost: 0.5 * sumSq, nRes };
  };

  /**
   * Pure area SSE (without barrier terms) used to compare candidate starts fairly.
   */
  const pureAreaLoss = (x: Float64Array): number => {
    for (let i = 0; i < m; i++) {
      workCircles[i].x = x[2 * i];
      workCircles[i].y = x[2 * i + 1];
    }
    let total = 0;
    for (let k = 0; k < constraints.length; k++) {
      const c = constraints[k];
      let actual = 0;
      if (c.indices.length === 2) {
        actual = circleOverlapAndGrad(workCircles[c.indices[0]], workCircles[c.indices[1]]).area;
      } else {
        const sub = c.indices.map((ci) => workCircles[ci]);
        actual = circleIntersectionAreaAndGrad(sub, false).area;
      }
      const diff = actual - c.size;
      total += c.weight * diff * diff;
    }
    return total;
  };

  let bestVec = initialCandidates[0].slice();
  let bestPureLoss = Infinity;
  let totalIterations = 0;

  for (let candIdx = 0; candIdx < initialCandidates.length; candIdx++) {
    const x = initialCandidates[candIdx].slice();
    let mu = 1e-3;
    let { cost, nRes } = evalSystem(x, true);

    for (let iter = 0; iter < maxIter; iter++) {
      totalIterations++;
      if (cost < 1e-14 * meanArea * meanArea) break;

      // Form H = J^T * J and g = J^T * r
      H.fill(0);
      g.fill(0);
      for (let r = 0; r < nRes; r++) {
        const rOff = r * nVars;
        const rv = residuals[r];
        for (let i = 0; i < nVars; i++) {
          const ji = J[rOff + i];
          if (ji === 0) continue;
          g[i] += ji * rv;
          for (let j = i; j < nVars; j++) {
            H[i * nVars + j] += ji * J[rOff + j];
          }
        }
      }
      // Mirror upper triangle to lower triangle
      let gMax = 0;
      for (let i = 0; i < nVars; i++) {
        if (Math.abs(g[i]) > gMax) gMax = Math.abs(g[i]);
        for (let j = 0; j < i; j++) {
          H[i * nVars + j] = H[j * nVars + i];
        }
      }
      if (gMax < 1e-10) break;

      // Damped LM inner trial loop
      let accepted = false;
      const negG = new Float64Array(nVars);
      for (let i = 0; i < nVars; i++) negG[i] = -g[i];
      const dampedH = new Float64Array(nVars * nVars);

      for (let attempt = 0; attempt < 8; attempt++) {
        dampedH.set(H);
        for (let i = 0; i < nVars; i++) {
          const diag = H[i * nVars + i];
          dampedH[i * nVars + i] = diag + mu * Math.max(diag, 1e-5);
        }

        const step = solveLinearSystem(dampedH, negG, nVars);
        if (!step) {
          mu *= 10;
          continue;
        }

        // Guard against wild steps
        let stepNorm = 0;
        for (let i = 0; i < nVars; i++) stepNorm += step[i] * step[i];
        stepNorm = Math.sqrt(stepNorm);
        const maxStep = meanR * 2.5;
        const clamp = stepNorm > maxStep ? maxStep / stepNorm : 1;

        for (let i = 0; i < nVars; i++) {
          trialX[i] = x[i] + step[i] * clamp;
        }

        const nextEval = evalSystem(trialX, false);
        if (nextEval.cost < cost) {
          x.set(trialX);
          const improvement = cost - nextEval.cost;
          const full = evalSystem(x, true);
          cost = full.cost;
          nRes = full.nRes;
          mu = Math.max(1e-7, mu * 0.35);
          accepted = true;
          if (improvement < 1e-12 * Math.max(1, cost) && stepNorm < 1e-6 * meanR) {
            iter = maxIter; // converged
          }
          break;
        }
        mu = Math.min(1e8, mu * 4);
      }
      if (!accepted) break;
    }

    const pLoss = pureAreaLoss(x);
    if (pLoss < bestPureLoss) {
      bestPureLoss = pLoss;
      bestVec = x.slice();
    }
    // Early exit if already near-exact!
    if (bestPureLoss < 1e-8 * meanArea * meanArea) break;
  }

  const result: CircleRaw[] = Array.from({ length: m }, (_, i) => ({
    x: bestVec[2 * i],
    y: bestVec[2 * i + 1],
    r: comp.radii[i],
  }));

  // Orient component deterministically (or Procrustes-align to warmStart to preserve mental map!)
  orientCircleComponent(result, comp.setIds, options.orientation ?? Math.PI / 2, options.warmStart);

  return {
    circles: result,
    loss: bestPureLoss,
    iterations: totalIterations,
  };
}

function orientCircleComponent(
  circles: CircleRaw[],
  setIds: readonly string[],
  orientation: number,
  warmStart?: Map<string, CircleRaw>,
): void {
  const m = circles.length;
  if (m < 2) return;

  // If warm-starting, align rotation smoothly to previous coordinates so layout never flips!
  if (warmStart) {
    const prevPts: Point[] = [];
    const nextPts: Point[] = [];
    for (let i = 0; i < m; i++) {
      const p = warmStart.get(setIds[i]);
      if (p) {
        prevPts.push({ x: p.x, y: p.y });
        nextPts.push({ x: circles[i].x, y: circles[i].y });
      }
    }
    if (prevPts.length >= 2) {
      const theta = procrustesRotation(prevPts, nextPts);
      const c = Math.cos(theta);
      const s = Math.sin(theta);
      for (let i = 0; i < m; i++) {
        const x = circles[i].x;
        const y = circles[i].y;
        circles[i].x = c * x - s * y;
        circles[i].y = s * x + c * y;
      }
      return;
    }
  }

  // Canonical orientation: sort order by radius descending (stable by index)
  const order = Array.from({ length: m }, (_, i) => i).sort(
    (a, b) => circles[b].r - circles[a].r || a - b,
  );

  // Translate largest to origin
  const ox = circles[order[0]].x;
  const oy = circles[order[0]].y;
  for (let i = 0; i < m; i++) {
    circles[i].x -= ox;
    circles[i].y -= oy;
  }

  // If 2 circles and one is concentric inside the other, offset slightly for clean label room
  if (m === 2) {
    const c0 = circles[order[0]];
    const c1 = circles[order[1]];
    const d = Math.hypot(c1.x - c0.x, c1.y - c0.y);
    if (d < 1e-6 && c0.r > c1.r + 1e-6) {
      c1.x = (c0.r - c1.r) * 0.45;
      c1.y = 0;
    }
  }

  // Rotate so vector from largest -> second largest points along desired orientation
  const dx = circles[order[1]].x;
  const dy = circles[order[1]].y;
  if (Math.hypot(dx, dy) > 1e-8) {
    const targetAngle = Math.PI / 2 - orientation; // orientation=PI/2 => horizontal (+x)
    const curAngle = Math.atan2(dy, dx);
    const rot = targetAngle - curAngle;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    for (let i = 0; i < m; i++) {
      const x = circles[i].x;
      const y = circles[i].y;
      circles[i].x = c * x - s * y;
      circles[i].y = s * x + c * y;
    }
  }

  // Mirror across the axis of first two circles if third circle is below, for deterministic top/bottom symmetry
  if (m >= 3) {
    const c2 = circles[order[2]];
    const c1 = circles[order[1]];
    const cross = c1.x * c2.y - c1.y * c2.x;
    if (cross < -1e-8) {
      // Reflect across line through origin and c1
      const lenSq = c1.x * c1.x + c1.y * c1.y;
      if (lenSq > 1e-10) {
        const ux = c1.x / Math.sqrt(lenSq);
        const uy = c1.y / Math.sqrt(lenSq);
        for (let i = 0; i < m; i++) {
          const dot = circles[i].x * ux + circles[i].y * uy;
          circles[i].x = 2 * dot * ux - circles[i].x;
          circles[i].y = 2 * dot * uy - circles[i].y;
        }
      }
    }
  }
}
