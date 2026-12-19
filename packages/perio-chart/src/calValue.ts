/**
 * Derived clinical attachment level for print: CAL = PD + GM.
 * GM (stored in recession_*) is positive when the margin is apical to the
 * CEJ and negative when coronal, so the signed sum is the CAL.
 * In this data model 0 renders blank (not recorded) for both PD and GM,
 * so a 0/null/undefined on either side leaves CAL blank instead of
 * treating the missing side as a measured zero.
 */
export function computeCalValue(
  pd: number | null | undefined,
  gm: number | null | undefined,
): number | null {
  if (pd == null || gm == null || pd === 0 || gm === 0) return null;
  if (!Number.isFinite(pd) || !Number.isFinite(gm)) return null;
  return pd + gm;
}
