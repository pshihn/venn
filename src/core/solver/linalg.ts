import { Point } from '../types';

/**
 * Deterministic fast PRNG (Mulberry32) for reproducible layouts and sketchy strokes.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Solves A * x = b for an n x n dense matrix A (row-major Float64Array)
 * using Gaussian elimination with partial pivoting.
 * Mutates copies internally; returns null if hopelessly singular.
 */
export function solveLinearSystem(
  A: Float64Array,
  b: Float64Array,
  n: number,
): Float64Array | null {
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);

  for (let col = 0; col < n; col++) {
    // Partial pivot selection
    let pivotRow = col;
    let maxVal = Math.abs(M[col * n + col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(M[row * n + col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = row;
      }
    }
    if (maxVal < 1e-14) {
      return null;
    }

    if (pivotRow !== col) {
      for (let j = col; j < n; j++) {
        const tmp = M[col * n + j];
        M[col * n + j] = M[pivotRow * n + j];
        M[pivotRow * n + j] = tmp;
      }
      const tmpB = rhs[col];
      rhs[col] = rhs[pivotRow];
      rhs[pivotRow] = tmpB;
    }

    const pivot = M[col * n + col];
    for (let row = col + 1; row < n; row++) {
      const factor = M[row * n + col] / pivot;
      if (factor === 0) continue;
      M[row * n + col] = 0;
      for (let j = col + 1; j < n; j++) {
        M[row * n + j] -= factor * M[col * n + j];
      }
      rhs[row] -= factor * rhs[col];
    }
  }

  const x = new Float64Array(n);
  for (let row = n - 1; row >= 0; row--) {
    let sum = rhs[row];
    for (let j = row + 1; j < n; j++) {
      sum -= M[row * n + j] * x[j];
    }
    x[row] = sum / M[row * n + row];
  }
  return x;
}

/**
 * Computes optimal 2D pure rotation (no reflection) aligning `next` points to `prev` points
 * in the least-squares sense (Orthogonal Procrustes) to preserve the user's mental map
 * during reactive updates and timeline animations.
 */
export function procrustesRotation(prev: readonly Point[], next: readonly Point[]): number {
  const n = Math.min(prev.length, next.length);
  if (n < 2) return 0;

  let pcx = 0;
  let pcy = 0;
  let ncx = 0;
  let ncy = 0;
  for (let i = 0; i < n; i++) {
    pcx += prev[i].x;
    pcy += prev[i].y;
    ncx += next[i].x;
    ncy += next[i].y;
  }
  pcx /= n;
  pcy /= n;
  ncx /= n;
  ncy /= n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const px = prev[i].x - pcx;
    const py = prev[i].y - pcy;
    const nx = next[i].x - ncx;
    const ny = next[i].y - ncy;
    num += nx * py - ny * px;
    den += nx * px + ny * py;
  }
  if (Math.hypot(num, den) < 1e-10) return 0;
  return Math.atan2(num, den);
}
