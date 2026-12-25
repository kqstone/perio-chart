import { normalizeKtw, normalizeSuppurationTriple } from './types';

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

export interface SupSideMergeOutcome {
  value: [boolean, boolean, boolean] | undefined;
  conflictIndices: number[];
}

/**
 * Merge two SUP 3-site arrays under the "positive wins" rule:
 * - Both undefined -> undefined (stays unexamined).
 * - One undefined -> copy the recorded side.
 * - Both defined -> per-site logical OR (`a || b`), reporting differing indices.
 */
export function mergeSupSide(
  a?: readonly boolean[] | null,
  b?: readonly boolean[] | null,
): SupSideMergeOutcome {
  const na = a == null ? undefined : normalizeSuppurationTriple(a);
  const nb = b == null ? undefined : normalizeSuppurationTriple(b);
  if (na === undefined && nb === undefined) {
    return { value: undefined, conflictIndices: [] };
  }
  if (na === undefined) {
    return { value: [...nb!] as [boolean, boolean, boolean], conflictIndices: [] };
  }
  if (nb === undefined) {
    return { value: [...na] as [boolean, boolean, boolean], conflictIndices: [] };
  }
  const value: [boolean, boolean, boolean] = [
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
