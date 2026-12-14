import {
  AtomicFace,
  Diagnostics,
  LayoutResult,
  NormalizedData,
  PairwiseStats,
  ResidualStat,
  ViewKind,
  canonicalKey,
} from '../types';

/**
 * Computes rigorous goodness-of-fit diagnostics matching `eulerr` / Wilkinson standards:
 *  - `stress`: normalized sum-of-squared residuals (0 = exact fit, < 0.01 = excellent, > 0.05 = poor)
 *  - `diagError`: max absolute proportional discrepancy across all regions (max |target_p - actual_p|)
 *  - `missingRegions`: non-zero data zones that geometrically collapsed to 0
 *  - `phantomRegions`: zero-data zones that falsely appeared geometrically
 *  - `recommendedView`: suggests switching to 'upset' or 'linear' when circles/ellipses can't faithfully represent the data
 */
export function computeDiagnostics(
  data: NormalizedData,
  faces: readonly AtomicFace[],
  iterations: number,
  solveTimeMs: number,
): Diagnostics {
  // Aggregate geometric area by canonical zone key (in case a zone split into multiple faces)
  const actualAreaByKey = new Map<string, number>();
  let totalGeomArea = 0;
  for (const f of faces) {
    actualAreaByKey.set(f.key, (actualAreaByKey.get(f.key) ?? 0) + f.area);
    totalGeomArea += f.area;
  }

  const totalTarget = Math.max(1e-9, data.totalSize);
  const scaleToData = totalGeomArea > 1e-9 ? totalTarget / totalGeomArea : 1;

  const allKeys = new Set<string>([
    ...actualAreaByKey.keys(),
    ...[...data.zones.values()].filter((z) => z.exclusiveSize > 1e-9).map((z) => z.key),
  ]);

  const residuals: ResidualStat[] = [];
  const missingRegions: string[] = [];
  const phantomRegions: string[] = [];

  let sse = 0;
  let sumTargetSq = 0;
  let diagError = 0;
  let maxRelativeError = 0;

  for (const key of allKeys) {
    const zone = data.zones.get(key);
    const target = zone?.exclusiveSize ?? 0;
    const rawArea = actualAreaByKey.get(key) ?? 0;
    const actual = rawArea * scaleToData;
    const error = actual - target;

    const targetProp = target / totalTarget;
    const actualProp = totalGeomArea > 1e-9 ? rawArea / totalGeomArea : 0;
    const absPropDiff = Math.abs(actualProp - targetProp);
    if (absPropDiff > diagError) diagError = absPropDiff;

    const relErr = target > 1e-9 ? Math.abs(error) / target : actual > 1e-6 ? 1 : 0;
    if (relErr > maxRelativeError) maxRelativeError = relErr;

    sse += error * error;
    sumTargetSq += target * target;

    if (target > 1e-9 && rawArea <= 1e-4) {
      missingRegions.push(key);
    } else if (target <= 1e-9 && actualProp > 0.004) {
      phantomRegions.push(key);
    }

    residuals.push({
      key,
      sets: key.split('&'),
      target,
      actual,
      error,
      relativeError: relErr,
    });
  }

  residuals.sort((a, b) => Math.abs(b.error) - Math.abs(a.error));
  const stress = sumTargetSq > 1e-12 ? sse / sumTargetSq : 0;

  let recommendedView: ViewKind = 'diagram';
  if (data.sets.length >= 6) {
    recommendedView = 'upset';
  } else if (data.sets.length >= 4 && (diagError > 0.08 || missingRegions.length > 0)) {
    recommendedView = 'upset';
  } else if (diagError > 0.12) {
    recommendedView = 'linear';
  }

  const warnings = [...data.warnings];
  if (missingRegions.length > 0) {
    warnings.push(
      `${missingRegions.length} non-empty region(s) could not be represented geometrically: ${missingRegions.join(', ')}. Consider shape="ellipse", shape="organic", or view="upset".`,
    );
  }

  return {
    stress,
    diagError,
    maxRelativeError,
    residuals,
    missingRegions,
    phantomRegions,
    feasible: data.feasible,
    warnings,
    iterations,
    solveTimeMs,
    recommendedView,
  };
}

/**
 * Computes rich pairwise set similarity & conditional probability metrics:
 *  - Jaccard index J(A, B) = |A ∩ B| / |A ∪ B|
 *  - Sørensen-Dice coefficient = 2|A ∩ B| / (|A| + |B|)
 *  - Szymkiewicz-Simpson overlap coefficient = |A ∩ B| / min(|A|, |B|)
 *  - Conditional probabilities P(A | B) and P(B | A)
 */
export function computePairwiseStats(data: NormalizedData): PairwiseStats[] {
  const stats: PairwiseStats[] = [];
  const sets = data.sets;

  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      const a = sets[i];
      const b = sets[j];
      const key = canonicalKey([a.id, b.id]);
      const inter = data.inclusiveOverlaps.get(key) ?? 0;
      const union = Math.max(0, a.size + b.size - inter);
      const minAB = Math.min(a.size, b.size);
      const sumAB = a.size + b.size;

      stats.push({
        setA: a.id,
        setB: b.id,
        intersection: inter,
        union,
        jaccard: union > 0 ? inter / union : 0,
        dice: sumAB > 0 ? (2 * inter) / sumAB : 0,
        overlapCoeff: minAB > 0 ? inter / minAB : 0,
        pAGivenB: b.size > 0 ? inter / b.size : 0,
        pBGivenA: a.size > 0 ? inter / a.size : 0,
      });
    }
  }
  return stats;
}

/**
 * Auto-generates a concise, human-readable textual summary of the diagram —
 * great for screen-reader `aria-describedby` accessibility AND executive analytics summaries!
 */
export function describeDiagram(result: LayoutResult): string {
  const { data, pairwiseStats, diagnostics } = result;
  const n = data.sets.length;
  if (n === 0) return 'Empty Venn diagram with no sets.';

  const labelOf = (id: string) => data.sets.find((s) => s.id === id)?.label ?? id;
  const parts: string[] = [];

  parts.push(
    `${n}-set ${result.mode === 'venn' ? 'Venn' : 'Euler'} diagram totaling ${formatNum(data.totalSize)} across ${data.sets.map((s) => `${s.label} (${formatNum(s.size)})`).join(', ')}.`,
  );

  if (data.complementSize > 0) {
    const pct = ((data.complementSize / Math.max(1e-9, data.universeSize)) * 100).toFixed(1);
    parts.push(`${formatNum(data.complementSize)} (${pct}%) lie outside all sets in ${data.universeLabel}.`);
  }

  // Highlight strongest overlap and any strict subsets / disjoint pairs
  const overlapping = pairwiseStats.filter((p) => p.intersection > 0).sort((a, b) => b.jaccard - a.jaccard);
  if (overlapping.length > 0) {
    const top = overlapping[0];
    parts.push(
      `Strongest overlap is between ${labelOf(top.setA)} and ${labelOf(top.setB)} (${formatNum(top.intersection)}, Jaccard ${(top.jaccard * 100).toFixed(0)}%).`,
    );
  }

  const subsets: string[] = [];
  for (const p of pairwiseStats) {
    if (p.overlapCoeff >= 0.999 && p.intersection > 0) {
      const a = data.sets.find((s) => s.id === p.setA)!;
      const b = data.sets.find((s) => s.id === p.setB)!;
      if (a.size < b.size) subsets.push(`${a.label} ⊂ ${b.label}`);
      else if (b.size < a.size) subsets.push(`${b.label} ⊂ ${a.label}`);
    }
  }
  if (subsets.length > 0) {
    parts.push(`Strict subsets: ${subsets.join(', ')}.`);
  }

  if (diagnostics.diagError > 0.05 && result.viewUsed === 'diagram' && result.mode !== 'venn') {
    parts.push(
      `Geometric fit note: max proportional error is ${(diagnostics.diagError * 100).toFixed(1)}%.`,
    );
  }

  return parts.join(' ');
}

function formatNum(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}
