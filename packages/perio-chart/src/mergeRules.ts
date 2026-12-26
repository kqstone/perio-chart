import {
  normalizeBoolTriple,
  normalizeKtw,
  normalizePlaque,
  type BoolSiteValue,
  type BoolTriple,
  type PlaqueQuad,
} from './types';

export const KTW_CONFLICT_REVIEW_DIFF = 2;

export interface KtwMergeOutcome {
  value: number | null;
  conflict: boolean;
  /** True when both sides are present and |a - b| >= 2 mm. */
  needsReview: boolean;
  diff: number | null;
}

/**
 * Merge two KTW values under the "worst wins" rule:
 * - Smaller KTW is clinically worse (0 mm is worst).
 * - A missing side (`null`/`undefined`) never overwrites a recorded value (including 0).
 * - When both sides exist and |a - b| >= 2 mm, flag `needsReview: true`.
 */
export function mergeKtwValue(
  a?: number | null,
  b?: number | null,
): KtwMergeOutcome {
  const na = normalizeKtw(a);
  const nb = normalizeKtw(b);
  if (na == null && nb == null) {
    return { value: null, conflict: false, needsReview: false, diff: null };
  }
  if (na == null) {
    return { value: nb, conflict: false, needsReview: false, diff: null };
  }
  if (nb == null) {
    return { value: na, conflict: false, needsReview: false, diff: null };
  }
  const diff = Math.abs(na - nb);
  return {
    value: Math.min(na, nb),
    conflict: na !== nb,
    needsReview: diff >= KTW_CONFLICT_REVIEW_DIFF,
    diff,
  };
}

export interface BoolSideMergeOutcome {
  value: BoolTriple | null;
  conflictIndices: number[];
}

export type SupSideMergeOutcome = BoolSideMergeOutcome;

/**
 * Merge two single-side 3-site boolean arrays (BOP or SUP) under "positive wins":
 * - Both null/undefined -> null (stays unexamined).
 * - One null/undefined -> copy the examined side.
 * - Both examined -> per-site logical OR (`a || b`), reporting differing indices.
 */
export function mergeBoolSide(
  a?: readonly boolean[] | null,
  b?: readonly boolean[] | null,
): BoolSideMergeOutcome {
  const na = normalizeBoolTriple(a);
  const nb = normalizeBoolTriple(b);
  if (na === null && nb === null) {
    return { value: null, conflictIndices: [] };
  }
  if (na === null) {
    return { value: [...nb!] as BoolTriple, conflictIndices: [] };
  }
  if (nb === null) {
    return { value: [...na] as BoolTriple, conflictIndices: [] };
  }
  const value: BoolTriple = [
    na[0] || nb[0],
    na[1] || nb[1],
    na[2] || nb[2],
  ];
  const conflictIndices: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    if (na[i] !== nb[i]) conflictIndices.push(i);
  }
  return { value, conflictIndices };
}

export const mergeSupSide = mergeBoolSide;

export interface PlaqueMergeOutcome {
  value: PlaqueQuad;
  conflictIndices: number[];
}

/**
 * Merge two per-site 4-site plaque arrays ([M, B, D, L]) under "positive wins":
 * - Both null -> null (stays unexamined).
 * - One null -> take the examined site.
 * - Both examined -> logical OR, reporting differing indices.
 */
export function mergePlaqueQuad(
  a?: readonly BoolSiteValue[] | null,
  b?: readonly BoolSiteValue[] | null,
): PlaqueMergeOutcome {
  const na = normalizePlaque(a);
  const nb = normalizePlaque(b);
  const value: PlaqueQuad = [null, null, null, null];
  const conflictIndices: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const va = na[i];
    const vb = nb[i];
    if (va === null && vb === null) {
      value[i] = null;
    } else if (va === null) {
      value[i] = vb;
    } else if (vb === null) {
      value[i] = va;
    } else {
      value[i] = va || vb;
      if (va !== vb) conflictIndices.push(i);
    }
  }
  return { value, conflictIndices };
}
