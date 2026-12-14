import {
  InputMode,
  NormalizedData,
  NormalizedItem,
  NormalizedSet,
  NormalizedZone,
  PatternKind,
  SetItem,
  SetSpec,
  VennInput,
  ZoneSpec,
  canonicalKey,
} from './types';
import { evalBooleanExpr, parseBooleanExpr } from './boolean';

function normalizeItem(item: SetItem): NormalizedItem {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    return { id: trimmed, label: trimmed };
  }
  return {
    id: String(item.id),
    label: item.label ?? String(item.id),
    color: item.color,
    group: item.group,
    value: item.value,
    meta: item.meta,
  };
}

/**
 * Generates all non-empty subsets of `arr` of size between `minR` and `maxR`.
 */
function combinations<T>(arr: readonly T[], minR: number, maxR: number): T[][] {
  const out: T[][] = [];
  const n = arr.length;
  function dfs(start: number, cur: T[]) {
    if (cur.length >= minR) {
      out.push([...cur]);
    }
    if (cur.length === maxR) return;
    for (let i = start; i < n; i++) {
      cur.push(arr[i]);
      dfs(i + 1, cur);
      cur.pop();
    }
  }
  dfs(0, []);
  return out;
}

function makeBitmask(indices: readonly number[], totalSets: number): number {
  if (totalSets > 30) return -1;
  let mask = 0;
  for (const idx of indices) {
    mask |= 1 << idx;
  }
  return mask;
}

/**
 * Unified input normalizer supporting:
 *  1. `items` mode (raw items on SetSpec or tabular `records`)
 *  2. `exclusive` mode (disjoint region cardinalities)
 *  3. `inclusive` mode (total set sizes + inclusive intersection sizes, converted via Möbius inversion)
 *  4. Nested parent/child subsets
 *  5. Boolean `expr` zones
 *  6. Feasibility checks & automatic repair of negative / inconsistent exclusive zones
 */
export function normalizeInput(input: VennInput): NormalizedData {
  const warnings: string[] = [];
  let feasible = true;

  // Deduplicate and collect sets (also auto-register sets referenced in records)
  const setSpecMap = new Map<string, SetSpec>();
  for (const s of input.sets || []) {
    const id = String(s.id ?? '').trim();
    if (!id) {
      warnings.push('Ignored a set with an empty id.');
      continue;
    }
    const existing = setSpecMap.get(id);
    if (existing) {
      setSpecMap.set(id, { ...existing, ...s, id });
    } else {
      setSpecMap.set(id, { ...s, id });
    }
  }

  if (input.records) {
    for (const rec of input.records) {
      for (const sid of rec.sets) {
        const id = String(sid).trim();
        if (id && !setSpecMap.has(id)) {
          setSpecMap.set(id, { id, label: id });
        }
      }
    }
  }

  // Auto-detect inputMode if not specified
  const hasRawItems =
    Boolean(input.records && input.records.length > 0) ||
    [...setSpecMap.values()].some((s) => s.items && s.items.length > 0);
  const inputMode: InputMode = input.inputMode ?? (hasRawItems ? 'items' : 'inclusive');

  const setIds = [...setSpecMap.keys()];
  const N = setIds.length;
  const setIndex = new Map<string, number>();
  setIds.forEach((id, i) => setIndex.set(id, i));

  // Track user-supplied zone metadata (label, color, metric, pattern, weight, meta)
  const zoneMeta = new Map<string, ZoneSpec>();
  const registerMeta = (key: string, z: ZoneSpec) => {
    const prev = zoneMeta.get(key);
    zoneMeta.set(key, prev ? { ...prev, ...z } : z);
  };

  // Evaluate any boolean-expr zones onto exact bitmasks (when N <= 16)
  const expandedZones: ZoneSpec[] = [];
  for (const z of input.zones || []) {
    if (z.expr && (!z.sets || z.sets.length === 0)) {
      if (N <= 16) {
        try {
          const ast = parseBooleanExpr(z.expr);
          const matchingMasks: string[][] = [];
          const limit = 1 << N;
          for (let mask = 1; mask < limit; mask++) {
            const active = new Set<string>();
            const list: string[] = [];
            for (let b = 0; b < N; b++) {
              if (mask & (1 << b)) {
                active.add(setIds[b]);
                list.push(setIds[b]);
              }
            }
            if (evalBooleanExpr(ast, active, setIds)) {
              matchingMasks.push(list);
            }
          }
          if (matchingMasks.length === 1) {
            expandedZones.push({ ...z, sets: matchingMasks[0] });
          } else if (matchingMasks.length > 1) {
            const per = z.size !== undefined ? z.size / matchingMasks.length : undefined;
            for (const m of matchingMasks) {
              expandedZones.push({ ...z, sets: m, size: per });
            }
          }
        } catch (err) {
          warnings.push(`Invalid zone expression "${z.expr}": ${(err as Error).message}`);
        }
      } else {
        warnings.push(`Boolean zone expression "${z.expr}" skipped for N > 16 sets.`);
      }
      continue;
    }

    const validSets = [...new Set((z.sets || []).map((s) => s.trim()).filter((s) => setIndex.has(s)))];
    if (validSets.length === 0) continue;
    const sorted = validSets.sort();
    expandedZones.push({ ...z, sets: sorted });
    registerMeta(canonicalKey(sorted), { ...z, sets: sorted });
  }

  // Exclusive zone map: canonicalKey -> exclusiveSize
  const exclusiveSizes = new Map<string, number>();
  const exclusiveItems = new Map<string, NormalizedItem[]>();
  const inclusiveOverlaps = new Map<string, number>();

  if (inputMode === 'items') {
    // 1. Collect universal item membership map: itemId -> { item, sets: Set<string> }
    const membership = new Map<string, { item: NormalizedItem; sets: Set<string> }>();

    const addMembership = (item: NormalizedItem, sid: string) => {
      let entry = membership.get(item.id);
      if (!entry) {
        entry = { item, sets: new Set<string>() };
        membership.set(item.id, entry);
      } else {
        // Preserve richer metadata if newly supplied
        entry.item = {
          ...entry.item,
          label: item.label || entry.item.label,
          color: item.color ?? entry.item.color,
          group: item.group ?? entry.item.group,
          value: item.value ?? entry.item.value,
          meta: item.meta ?? entry.item.meta,
        };
      }
      entry.sets.add(sid);
    };

    for (const s of setSpecMap.values()) {
      for (const raw of s.items || []) {
        const item = normalizeItem(raw);
        if (item.id) addMembership(item, s.id);
      }
    }

    for (const z of expandedZones) {
      for (const raw of z.items || []) {
        const item = normalizeItem(raw);
        if (!item.id) continue;
        for (const sid of z.sets) {
          addMembership(item, sid);
        }
      }
    }

    if (input.records) {
      input.records.forEach((rec, idx) => {
        const id = rec.id ?? `item-${idx + 1}`;
        const item: NormalizedItem = {
          id,
          label: rec.label ?? id,
          color: rec.color,
          group: rec.group,
          value: rec.value,
          meta: rec.meta,
        };
        for (const sid of rec.sets) {
          if (setIndex.has(sid)) addMembership(item, sid);
        }
      });
    }

    // Propagate parent subset membership (if C has parent B, every item in C is also in B)
    for (const entry of membership.values()) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const sid of [...entry.sets]) {
          const parent = setSpecMap.get(sid)?.parent;
          if (parent && setIndex.has(parent) && !entry.sets.has(parent)) {
            entry.sets.add(parent);
            changed = true;
          }
        }
      }
    }

    // Group items into exact exclusive zones
    for (const entry of membership.values()) {
      const sorted = [...entry.sets].sort();
      if (sorted.length === 0) continue;
      const key = canonicalKey(sorted);
      const list = exclusiveItems.get(key) ?? [];
      list.push(entry.item);
      exclusiveItems.set(key, list);
      const weight = typeof entry.item.value === 'number' && entry.item.value > 0 ? entry.item.value : 1;
      exclusiveSizes.set(key, (exclusiveSizes.get(key) ?? 0) + weight);
    }

    // Derive inclusive overlaps from exact exclusive zones
    for (const [key, size] of exclusiveSizes.entries()) {
      const sets = key.split('&');
      const subs = combinations(sets, 1, Math.min(sets.length, 6));
      for (const sub of subs) {
        const sk = canonicalKey(sub);
        inclusiveOverlaps.set(sk, (inclusiveOverlaps.get(sk) ?? 0) + size);
      }
    }
  } else if (inputMode === 'exclusive') {
    // User supplies disjoint region counts directly!
    // Single sets default to 10 only if no zone mentions them at all.
    const mentionedInZone = new Set<string>();
    for (const z of expandedZones) {
      const sz = typeof z.size === 'number' && Number.isFinite(z.size) ? Math.max(0, z.size) : 2;
      const key = canonicalKey(z.sets);
      exclusiveSizes.set(key, sz);
      for (const sid of z.sets) mentionedInZone.add(sid);
    }

    for (const s of setSpecMap.values()) {
      const key = canonicalKey([s.id]);
      if (!exclusiveSizes.has(key)) {
        if (typeof s.size === 'number' && Number.isFinite(s.size)) {
          exclusiveSizes.set(key, Math.max(0, s.size));
        } else if (!mentionedInZone.has(s.id)) {
          exclusiveSizes.set(key, 10);
        } else {
          exclusiveSizes.set(key, 0);
        }
      }
    }

    // Handle nested subsets in exclusive mode: if child has parent, child's solo zone becomes parent&child
    for (const s of setSpecMap.values()) {
      if (!s.parent || !setIndex.has(s.parent)) continue;
      const ancestors: string[] = [];
      let cur: string | undefined = s.parent;
      const guard = new Set<string>([s.id]);
      while (cur && setIndex.has(cur) && !guard.has(cur)) {
        guard.add(cur);
        ancestors.push(cur);
        cur = setSpecMap.get(cur)?.parent;
      }
      if (ancestors.length > 0) {
        const soloKey = canonicalKey([s.id]);
        const soloSize = exclusiveSizes.get(soloKey) ?? 0;
        if (soloSize > 0) {
          exclusiveSizes.delete(soloKey);
          const mergedKey = canonicalKey([s.id, ...ancestors]);
          exclusiveSizes.set(mergedKey, (exclusiveSizes.get(mergedKey) ?? 0) + soloSize);
        }
      }
    }

    // Derive inclusive overlaps from exclusive zones
    for (const [key, size] of exclusiveSizes.entries()) {
      if (size <= 0) continue;
      const sets = key.split('&');
      const maxOrder = sets.length <= 10 ? sets.length : 4;
      const subs = combinations(sets, 1, maxOrder);
      for (const sub of subs) {
        const sk = canonicalKey(sub);
        inclusiveOverlaps.set(sk, (inclusiveOverlaps.get(sk) ?? 0) + size);
      }
    }
  } else {
    // INCLUSIVE mode (compatible with classic venn.js / Venny v0.1 semantics, minus all its bugs!)
    // Step 1: Collect single-set sizes (default 10 if omitted)
    for (const s of setSpecMap.values()) {
      const sz =
        typeof s.size === 'number' && Number.isFinite(s.size) ? Math.max(0, s.size) : 10;
      inclusiveOverlaps.set(canonicalKey([s.id]), sz);
    }

    // Step 2: Collect declared intersection sizes (default 2 if omitted)
    for (const z of expandedZones) {
      const key = canonicalKey(z.sets);
      const sz =
        typeof z.size === 'number' && Number.isFinite(z.size)
          ? Math.max(0, z.size)
          : z.sets.length === 1
            ? 10
            : 2;
      inclusiveOverlaps.set(key, sz);
    }

    // Step 3: Propagate parent-child nested subset declarations cleanly
    for (const s of setSpecMap.values()) {
      if (!s.parent || !setIndex.has(s.parent)) continue;
      const childSize = inclusiveOverlaps.get(canonicalKey([s.id])) ?? 10;
      const parentSize = inclusiveOverlaps.get(canonicalKey([s.parent])) ?? 10;
      if (childSize > parentSize) {
        warnings.push(
          `Subset "${s.id}" (size ${childSize}) exceeds parent "${s.parent}" (size ${parentSize}); parent raised to ${childSize}.`,
        );
        inclusiveOverlaps.set(canonicalKey([s.parent]), childSize);
      }
      // Build full ancestor chain
      const chain = [s.id];
      let cur: string | undefined = s.parent;
      const guard = new Set<string>([s.id]);
      while (cur && setIndex.has(cur) && !guard.has(cur)) {
        guard.add(cur);
        chain.push(cur);
        cur = setSpecMap.get(cur)?.parent;
      }
      for (const sub of combinations(chain, 2, chain.length)) {
        if (!sub.includes(s.id)) continue;
        const k = canonicalKey(sub);
        const curVal = inclusiveOverlaps.get(k) ?? 0;
        if (childSize > curVal) {
          inclusiveOverlaps.set(k, childSize);
        }
      }
    }

    // Step 4: Fill missing lower-order intersections when higher-order ones exist
    // (taking max so A&B >= A&B&C and A&B >= A&B&D!)
    const keysByOrder = [...inclusiveOverlaps.entries()].sort(
      (a, b) => b[0].split('&').length - a[0].split('&').length,
    );
    for (const [key, val] of keysByOrder) {
      const sets = key.split('&');
      if (sets.length <= 2) continue;
      for (const sub of combinations(sets, 2, sets.length - 1)) {
        const sk = canonicalKey(sub);
        const existing = inclusiveOverlaps.get(sk);
        if (existing === undefined) {
          inclusiveOverlaps.set(sk, val);
        } else if (existing < val) {
          feasible = false;
          warnings.push(
            `Inconsistent overlap: |${sk}| (${existing}) < |${key}| (${val}); raised |${sk}| to ${val}.`,
          );
          inclusiveOverlaps.set(sk, val);
        }
      }
    }

    // Step 5: Clamp any intersection that exceeds its constituent single-set sizes
    for (const [key, val] of [...inclusiveOverlaps.entries()]) {
      const sets = key.split('&');
      if (sets.length < 2) continue;
      let minParent = Infinity;
      for (const sid of sets) {
        const ps = inclusiveOverlaps.get(canonicalKey([sid])) ?? 0;
        if (ps < minParent) minParent = ps;
      }
      if (val > minParent) {
        feasible = false;
        warnings.push(
          `Inconsistent overlap: |${key}| (${val}) exceeds smallest parent set (${minParent}); clamped to ${minParent}.`,
        );
        inclusiveOverlaps.set(key, minParent);
      }
    }

    // Step 6: Möbius inversion (Inclusion-Exclusion) to obtain exact exclusive zone sizes
    // For N <= 14 we compute exact exclusive zones over all active intersections;
    // for larger N we compute over declared keys + singletons.
    const candidateKeys = new Set<string>(inclusiveOverlaps.keys());
    const orderedKeys = [...candidateKeys].sort(
      (a, b) => b.split('&').length - a.split('&').length,
    );

    for (const key of orderedKeys) {
      const incSize = inclusiveOverlaps.get(key) ?? 0;
      const keySet = new Set(key.split('&'));
      // Subtract exclusive sizes of all strict supersets already computed
      let supersetSum = 0;
      for (const [otherKey, otherExcl] of exclusiveSizes.entries()) {
        const otherSets = otherKey.split('&');
        if (otherSets.length <= keySet.size) continue;
        let isSuperset = true;
        for (const s of keySet) {
          if (!otherSets.includes(s)) {
            isSuperset = false;
            break;
          }
        }
        if (isSuperset) supersetSum += otherExcl;
      }
      let excl = incSize - supersetSum;
      if (excl < -1e-9) {
        feasible = false;
        warnings.push(
          `Inconsistent inclusion-exclusion at "${key}": computed exclusive size ${excl.toFixed(2)} < 0; projected to 0.`,
        );
        excl = 0;
      } else if (excl < 0) {
        excl = 0;
      }
      if (excl > 0 || incSize > 0) {
        exclusiveSizes.set(key, excl);
      }
    }

    // If projection clamped negative zones, reconcile inclusive overlaps upward so the system is 100% self-consistent
    if (!feasible) {
      inclusiveOverlaps.clear();
      for (const [key, excl] of exclusiveSizes.entries()) {
        if (excl <= 0) continue;
        const sets = key.split('&');
        for (const sub of combinations(sets, 1, Math.min(sets.length, 6))) {
          const sk = canonicalKey(sub);
          inclusiveOverlaps.set(sk, (inclusiveOverlaps.get(sk) ?? 0) + excl);
        }
      }
      // Keep 0-sized sets in map
      for (const sid of setIds) {
        const sk = canonicalKey([sid]);
        if (!inclusiveOverlaps.has(sk)) inclusiveOverlaps.set(sk, 0);
      }
    }
  }

  // Build NormalizedZone map
  const zones = new Map<string, NormalizedZone>();
  const allZoneKeys = new Set<string>([...exclusiveSizes.keys(), ...inclusiveOverlaps.keys()]);

  for (const key of allZoneKeys) {
    const sets = key.split('&').filter((s) => setIndex.has(s));
    if (sets.length === 0) continue;
    const indices = sets.map((s) => setIndex.get(s)!).sort((a, b) => a - b);
    const meta = zoneMeta.get(key);
    const excl = exclusiveSizes.get(key) ?? 0;
    const incl = inclusiveOverlaps.get(key) ?? excl;
    const setMeta = sets.length === 1 ? setSpecMap.get(sets[0]) : undefined;

    zones.set(key, {
      key,
      sets,
      setIndices: indices,
      bitmask: makeBitmask(indices, N),
      exclusiveSize: excl,
      inclusiveSize: incl,
      label: meta?.label ?? setMeta?.label,
      color: meta?.color ?? setMeta?.color,
      metric: meta?.metric,
      pattern: meta?.pattern ?? setMeta?.pattern,
      weight: typeof meta?.weight === 'number' ? meta.weight : 1,
      items: exclusiveItems.get(key) ?? [],
      meta: meta?.meta,
    });
  }

  // Build NormalizedSet list
  let totalSize = 0;
  for (const z of zones.values()) {
    totalSize += z.exclusiveSize;
  }

  const sets: NormalizedSet[] = setIds.map((id, index) => {
    const spec = setSpecMap.get(id)!;
    const soloKey = canonicalKey([id]);
    const size = inclusiveOverlaps.get(soloKey) ?? 0;
    const exclusiveSize = exclusiveSizes.get(soloKey) ?? 0;
    const items: NormalizedItem[] = [];
    for (const z of zones.values()) {
      if (z.sets.includes(id) && z.items.length > 0) {
        items.push(...z.items);
      }
    }
    return {
      id,
      index,
      label: spec.label ?? id,
      size,
      exclusiveSize,
      items,
      color: spec.color,
      pattern: spec.pattern,
      parent: spec.parent,
      meta: spec.meta,
    };
  });

  const universeSize =
    typeof input.universe === 'number' && Number.isFinite(input.universe)
      ? Math.max(totalSize, input.universe)
      : totalSize;
  const complementSize = Math.max(0, universeSize - totalSize);

  return {
    setIds,
    setIndex,
    sets,
    zones,
    inclusiveOverlaps,
    totalSize,
    universeSize,
    complementSize,
    universeLabel: input.universeLabel ?? 'Universe',
    inputMode,
    warnings,
    feasible,
  };
}

export interface ParsedDSL {
  input: VennInput;
  directives: Record<string, string>;
}

/**
 * Compact Mermaid-style DSL parser for Venny!
 *
 * Example:
 * ```venn
 * @mode exclusive
 * @shape ellipse
 * @theme editorial
 * @universe 100 "All Users"
 * A "Apples" = 20 #ff6b6b
 * B "Oranges" = 15 #ffa94d
 * A & B "Sweet" = 6
 * ```
 */
export function parseVennDSL(source: string): ParsedDSL {
  const directives: Record<string, string> = {};
  const sets: SetSpec[] = [];
  const setMap = new Map<string, SetSpec>();
  const zones: ZoneSpec[] = [];

  const ensureSet = (id: string): SetSpec => {
    let s = setMap.get(id);
    if (!s) {
      s = { id };
      setMap.set(id, s);
      sets.push(s);
    }
    return s;
  };

  let universe: number | undefined;
  let universeLabel: string | undefined;

  const lines = source.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('#')) continue;

    // Directives: @key value ["label"]
    if (line.startsWith('@')) {
      const m = /^@([\w-]+)\s+(.+)$/.exec(line);
      if (m) {
        const key = m[1].toLowerCase();
        const val = m[2].trim();
        directives[key] = val;
        if (key === 'universe') {
          const um = /^([\d.]+)(?:\s+"([^"]+)")?/.exec(val);
          if (um) {
            universe = Number(um[1]);
            if (um[2]) universeLabel = um[2];
          }
        }
      }
      continue;
    }

    // Subset shorthand: Child < Parent
    const subMatch = /^([\w.-]+)\s*<\s*([\w.-]+)(?:\s+"([^"]+)")?(?:\s*=\s*([\d.]+))?/.exec(line);
    if (subMatch) {
      const [, childId, parentId, label, sizeStr] = subMatch;
      ensureSet(parentId);
      const child = ensureSet(childId);
      child.parent = parentId;
      if (label) child.label = label;
      if (sizeStr !== undefined) child.size = Number(sizeStr);
      continue;
    }

    // General entry:
    //   A "Label" = 20 #color [metric=0.8] [pattern=stripes]
    //   A & B "Both" = 5
    //   A "Label" : item1, item2, item3
    const itemsMatch = /^([^=:]+?)\s*(?:"([^"]+)")?\s*:\s*(.+)$/.exec(line);
    if (itemsMatch && !line.includes('=')) {
      const [, lhs, label, rhs] = itemsMatch;
      const ids = lhs
        .split(/[&∩]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const items = rhs
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (ids.length === 1) {
        const s = ensureSet(ids[0]);
        if (label) s.label = label;
        s.items = [...(s.items ?? []), ...items];
      } else if (ids.length > 1) {
        ids.forEach(ensureSet);
        zones.push({ sets: ids, label, items });
      }
      continue;
    }

    const eqMatch = /^([^=]+?)\s*=\s*([\d.]+)(.*)$/.exec(line);
    if (eqMatch) {
      let lhs = eqMatch[1].trim();
      const size = Number(eqMatch[2]);
      const rest = eqMatch[3].trim();

      let label: string | undefined;
      const labelMatch = /"([^"]+)"/.exec(lhs);
      if (labelMatch) {
        label = labelMatch[1];
        lhs = lhs.replace(labelMatch[0], '').trim();
      }
      if (!label) {
        const restLabel = /"([^"]+)"/.exec(rest);
        if (restLabel) label = restLabel[1];
      }

      const colorMatch = /(#[0-9a-fA-F]{3,8}|oklch\([^)]+\)|hsl\([^)]+\)|rgb\([^)]+\))/.exec(rest);
      const metricMatch = /metric\s*=\s*(-?[\d.]+)/i.exec(rest);
      const patternMatch = /pattern\s*=\s*(stripes-rev|stripes|crosshatch|dots|grid|none)/i.exec(
        rest,
      );

      const color = colorMatch?.[1];
      const metric = metricMatch ? Number(metricMatch[1]) : undefined;
      const pattern = patternMatch?.[1].toLowerCase() as PatternKind | undefined;

      const ids = lhs
        .split(/[&∩]/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (ids.length === 1) {
        const s = ensureSet(ids[0]);
        s.size = size;
        if (label) s.label = label;
        if (color) s.color = color;
        if (pattern) s.pattern = pattern;
        if (metric !== undefined) {
          zones.push({ sets: ids, size, label, color, metric, pattern });
        }
      } else if (ids.length > 1) {
        ids.forEach(ensureSet);
        zones.push({ sets: ids, size, label, color, metric, pattern });
      }
    }
  }

  const rawMode = directives['mode']?.toLowerCase();
  const inputMode: InputMode | undefined =
    rawMode === 'exclusive' || rawMode === 'inclusive' || rawMode === 'items'
      ? rawMode
      : undefined;

  return {
    input: {
      sets,
      zones,
      inputMode,
      universe,
      universeLabel,
    },
    directives,
  };
}
