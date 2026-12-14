import { LossKind } from '../types';
import {
  EllipseRaw,
  ellipseIntersectionAreaAndGrad,
} from '../geometry/ellipse';
import { SetComponent } from './init';
import { solveCircleComponent } from './circle-solver';
import { mulberry32, solveLinearSystem } from './linalg';

export interface EllipseSolveOptions {
  loss?: LossKind;
  maxIterations?: number;
  seed?: number;
  maxAspectRatio?: number;
  warmStart?: Map<string, EllipseRaw>;
}

export interface EllipseSolveOutput {
  ellipses: EllipseRaw[];
  loss: number;
  iterations: number;
}

/**
 * Exact Area-Preserving Analytical-Jacobian Levenberg-Marquardt Ellipse Solver!
 *
 * Parameterizes each ellipse i with 4 unconstrained variables:
 *   (x_i, y_i, eta_i, rot_i)
 * where:
 *   rx_i = r_i * exp(+eta_i)
 *   ry_i = r_i * exp(-eta_i)
 *
 * Guarantees:
 *   - Exact area preservation: π * rx_i * ry_i === π * r_i^2 === targetSize_i identically!
 *   - Analytical derivative w.r.t. eta_i: ∂A/∂eta_i = rx_i * (∂A/∂rx_i) - ry_i * (∂A/∂ry_i)
 *   - Smooth eccentricity regularization keeping ellipses natural and readable.
 */
export function solveEllipseComponent(
  comp: SetComponent,
  options: EllipseSolveOptions = {},
): EllipseSolveOutput {
  const m = comp.setIds.length;
  if (m === 0) return { ellipses: [], loss: 0, iterations: 0 };
  if (m === 1) {
    return {
      ellipses: [{ x: 0, y: 0, rx: comp.radii[0], ry: comp.radii[0], rotation: 0 }],
      loss: 0,
      iterations: 0,
    };
  }

  // Stage 1: Fast circle solution as warm geometric scaffold
  const circleSeed = solveCircleComponent(comp, {
    loss: options.loss,
    maxIterations: 50,
    seed: options.seed,
  });

  const meanArea = comp.sizes.reduce((acc, v) => acc + v, 0) / Math.max(1, m);
  const meanR = Math.sqrt(meanArea / Math.PI);

  // If circles already fit to near-zero error, no need to distort into ellipses!
  if (circleSeed.loss < 1e-6 * meanArea * meanArea && !options.warmStart) {
    return {
      ellipses: circleSeed.circles.map((c) => ({
        x: c.x,
        y: c.y,
        rx: c.r,
        ry: c.r,
        rotation: 0,
      })),
      loss: circleSeed.loss,
      iterations: circleSeed.iterations,
    };
  }

  const maxEta = 0.5 * Math.log(Math.max(1.5, options.maxAspectRatio ?? 4.5));
  const maxIter = options.maxIterations ?? 45;
  const constraints = comp.constraints;
  const nVars = 4 * m; // [x, y, eta, rot] per ellipse
  const eccRegWeight = meanArea * 0.04;
  const sepMargin = meanR * 0.06;

  // Build candidate starting points (circle seed + subtle symmetry-breaking rotations)
  const rand = mulberry32((options.seed ?? 42) + 1337);
  const starts: Float64Array[] = [];

  if (options.warmStart) {
    let allPresent = true;
    const warm = new Float64Array(nVars);
    for (let i = 0; i < m; i++) {
      const prev = options.warmStart.get(comp.setIds[i]);
      if (!prev) {
        allPresent = false;
        break;
      }
      warm[4 * i] = prev.x;
      warm[4 * i + 1] = prev.y;
      warm[4 * i + 2] = Math.max(-maxEta, Math.min(maxEta, 0.5 * Math.log(prev.rx / Math.max(1e-6, prev.ry))));
      warm[4 * i + 3] = prev.rotation;
    }
    if (allPresent) starts.push(warm);
  }

  // Start 1: Circles with mild symmetry-breaking aspect ratio oriented radially
  const baseStart = new Float64Array(nVars);
  for (let i = 0; i < m; i++) {
    const c = circleSeed.circles[i];
    baseStart[4 * i] = c.x;
    baseStart[4 * i + 1] = c.y;
    baseStart[4 * i + 2] = 0.08;
    baseStart[4 * i + 3] = Math.atan2(c.y, c.x) + Math.PI * 0.25;
  }
  starts.push(baseStart);

  // Start 2: Perturbed aspect & angles to escape local symmetric saddles (crucial for 3-5 sets)
  if (!options.warmStart && m >= 3) {
    const altStart = new Float64Array(nVars);
    for (let i = 0; i < m; i++) {
      const c = circleSeed.circles[i];
      altStart[4 * i] = c.x + (rand() - 0.5) * meanR * 0.15;
      altStart[4 * i + 1] = c.y + (rand() - 0.5) * meanR * 0.15;
      altStart[4 * i + 2] = (rand() - 0.5) * 0.35;
      altStart[4 * i + 3] = (Math.PI * i) / m;
    }
    starts.push(altStart);
  }

  const maxRes = constraints.length * 2 + m;
  const residuals = new Float64Array(maxRes);
  const J = new Float64Array(maxRes * nVars);
  const H = new Float64Array(nVars * nVars);
  const g = new Float64Array(nVars);
  const trialX = new Float64Array(nVars);
  const workEllipses: EllipseRaw[] = Array.from({ length: m }, (_, i) => ({
    x: 0,
    y: 0,
    rx: comp.radii[i],
    ry: comp.radii[i],
    rotation: 0,
  }));

  const cWeights = new Float64Array(constraints.length);
  const lossKind = options.loss ?? 'barrier';
  for (let k = 0; k < constraints.length; k++) {
    const c = constraints[k];
    let w = Math.sqrt(Math.max(0.01, c.weight));
    if (lossKind === 'barrier' && c.size > 0) {
      w *= Math.min(3.0, Math.max(1, Math.sqrt(meanArea / Math.max(c.size, meanArea * 0.05))));
    }
    cWeights[k] = w;
  }

  const unpack = (x: Float64Array) => {
    for (let i = 0; i < m; i++) {
      const eta = Math.max(-maxEta, Math.min(maxEta, x[4 * i + 2]));
      workEllipses[i].x = x[4 * i];
      workEllipses[i].y = x[4 * i + 1];
      workEllipses[i].rx = comp.radii[i] * Math.exp(eta);
      workEllipses[i].ry = comp.radii[i] * Math.exp(-eta);
      workEllipses[i].rotation = x[4 * i + 3];
    }
  };

  const evalSystem = (x: Float64Array, computeJacobian: boolean): { cost: number; nRes: number } => {
    unpack(x);
    let nRes = 0;
    let sumSq = 0;

    for (let k = 0; k < constraints.length; k++) {
      const c = constraints[k];
      const w = cWeights[k];
      const idxs = c.indices;
      const sub: EllipseRaw[] = new Array(idxs.length);
      for (let s = 0; s < idxs.length; s++) sub[s] = workEllipses[idxs[s]];

      const res = ellipseIntersectionAreaAndGrad(sub, false);
      const rVal = w * (res.area - c.size);
      residuals[nRes] = rVal;
      sumSq += rVal * rVal;

      if (computeJacobian) {
        const rowOff = nRes * nVars;
        J.fill(0, rowOff, rowOff + nVars);
        for (let s = 0; s < idxs.length; s++) {
          const ei = idxs[s];
          const gr = res.grads[s];
          const el = workEllipses[ei];
          J[rowOff + 4 * ei] = w * gr.dx;
          J[rowOff + 4 * ei + 1] = w * gr.dy;
          // Exact area-preserving eccentricity derivative: dA/d(eta) = rx * dA/drx - ry * dA/dry
          J[rowOff + 4 * ei + 2] = w * (el.rx * gr.drx - el.ry * gr.dry);
          J[rowOff + 4 * ei + 3] = w * gr.drot;
        }
      }
      nRes++;

      // Pairwise smooth distance barrier if disjoint when overlap is wanted
      if (idxs.length === 2 && c.size > 1e-8 && res.area < 1e-8) {
        const i0 = idxs[0];
        const i1 = idxs[1];
        const e0 = workEllipses[i0];
        const e1 = workEllipses[i1];
        const dx = e0.x - e1.x;
        const dy = e0.y - e1.y;
        const d = Math.hypot(dx, dy);
        const reach = Math.min(e0.rx, e0.ry) + Math.min(e1.rx, e1.ry);
        if (d > reach - sepMargin) {
          const bw = (w * meanArea * 0.4) / Math.max(meanR, 1e-6);
          const bVal = bw * (d - (reach - sepMargin));
          residuals[nRes] = bVal;
          sumSq += bVal * bVal;
          if (computeJacobian) {
            const bOff = nRes * nVars;
            J.fill(0, bOff, bOff + nVars);
            const ux = d > 1e-9 ? dx / d : 1;
            const uy = d > 1e-9 ? dy / d : 0;
            J[bOff + 4 * i0] = bw * ux;
            J[bOff + 4 * i0 + 1] = bw * uy;
            J[bOff + 4 * i1] = -bw * ux;
            J[bOff + 4 * i1 + 1] = -bw * uy;
          }
          nRes++;
        }
      }
    }

    // Mild eccentricity regularization (keeps shapes clean & circular when ellipses aren't needed)
    for (let i = 0; i < m; i++) {
      const eta = Math.max(-maxEta, Math.min(maxEta, x[4 * i + 2]));
      const rv = eccRegWeight * eta;
      residuals[nRes] = rv;
      sumSq += rv * rv;
      if (computeJacobian) {
        const rowOff = nRes * nVars;
        J.fill(0, rowOff, rowOff + nVars);
        J[rowOff + 4 * i + 2] = eccRegWeight;
      }
      nRes++;
    }

    return { cost: 0.5 * sumSq, nRes };
  };

  const pureAreaLoss = (x: Float64Array): number => {
    unpack(x);
    let total = 0;
    for (const c of constraints) {
      const sub = c.indices.map((ci) => workEllipses[ci]);
      const actual = ellipseIntersectionAreaAndGrad(sub, false).area;
      const diff = actual - c.size;
      total += c.weight * diff * diff;
    }
    return total;
  };

  // Keep circle solution as baseline so ellipses NEVER perform worse than circles!
  let bestEllipses: EllipseRaw[] = circleSeed.circles.map((c) => ({
    x: c.x,
    y: c.y,
    rx: c.r,
    ry: c.r,
    rotation: 0,
  }));
  let bestLoss = circleSeed.loss;
  let totalIters = circleSeed.iterations;

  const negG = new Float64Array(nVars);
  const dampedH = new Float64Array(nVars * nVars);

  for (const start of starts) {
    const x = start.slice();
    let mu = 1e-2;
    let { cost, nRes } = evalSystem(x, true);

    for (let iter = 0; iter < maxIter; iter++) {
      totalIters++;
      if (cost < 1e-12 * meanArea * meanArea) break;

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
      let gMax = 0;
      for (let i = 0; i < nVars; i++) {
        if (Math.abs(g[i]) > gMax) gMax = Math.abs(g[i]);
        for (let j = 0; j < i; j++) H[i * nVars + j] = H[j * nVars + i];
      }
      if (gMax < 1e-8) break;

      for (let i = 0; i < nVars; i++) negG[i] = -g[i];
      let accepted = false;

      for (let attempt = 0; attempt < 7; attempt++) {
        dampedH.set(H);
        for (let i = 0; i < nVars; i++) {
          const diag = H[i * nVars + i];
          dampedH[i * nVars + i] = diag + mu * Math.max(diag, 1e-4);
        }
        const step = solveLinearSystem(dampedH, negG, nVars);
        if (!step) {
          mu *= 8;
          continue;
        }

        // Per-component step clamping for stability
        for (let i = 0; i < m; i++) {
          const dx = Math.max(-meanR, Math.min(meanR, step[4 * i]));
          const dy = Math.max(-meanR, Math.min(meanR, step[4 * i + 1]));
          const dEta = Math.max(-0.25, Math.min(0.25, step[4 * i + 2]));
          const dRot = Math.max(-0.4, Math.min(0.4, step[4 * i + 3]));

          trialX[4 * i] = x[4 * i] + dx;
          trialX[4 * i + 1] = x[4 * i + 1] + dy;
          trialX[4 * i + 2] = Math.max(-maxEta, Math.min(maxEta, x[4 * i + 2] + dEta));
          trialX[4 * i + 3] = x[4 * i + 3] + dRot;
        }

        const nextEval = evalSystem(trialX, false);
        if (nextEval.cost < cost) {
          x.set(trialX);
          const imp = cost - nextEval.cost;
          const full = evalSystem(x, true);
          cost = full.cost;
          nRes = full.nRes;
          mu = Math.max(1e-6, mu * 0.4);
          accepted = true;
          if (imp < 1e-10 * Math.max(1, cost)) {
            iter = maxIter;
          }
          break;
        }
        mu = Math.min(1e7, mu * 4);
      }
      if (!accepted) break;
    }

    const pLoss = pureAreaLoss(x);
    if (pLoss < bestLoss) {
      bestLoss = pLoss;
      unpack(x);
      bestEllipses = workEllipses.map((e) => ({ ...e }));
    }
    if (bestLoss < 1e-7 * meanArea * meanArea) break;
  }

  return {
    ellipses: bestEllipses,
    loss: bestLoss,
    iterations: totalIters,
  };
}
