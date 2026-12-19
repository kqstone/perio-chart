/**
 * Derived clinical attachment level for print: CAL = PD + GM.
 * GM (stored in recession_*) is positive when the margin is apical to the
 * CEJ and negative when coronal, so the signed sum is the CAL.
 * Blank is null: a measured 0 on either side participates normally,
 * only a null/undefined side leaves CAL blank.
 */
export function computeCalValue(
  pd: number | null | undefined,
  gm: number | null | undefined,
): number | null {
  if (pd == null || gm == null) return null;
  if (!Number.isFinite(pd) || !Number.isFinite(gm)) return null;
  return pd + gm;
}
