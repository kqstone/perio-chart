export interface MobileLayoutMode {
  /** True when viewport width strictly exceeds height (landscape). */
  isLandscape: boolean;
  /** True for short landscape screens such as phones held sideways. */
  isCompactHeight: boolean;
  /**
   * Show compact 48px row labels (PD/GM/KTW/BOP/SUP/PI/FURC/MOB) on wide
   * landscape screens (>= 720px). Portrait and narrow screens hide row labels
   * to preserve 16-tooth column width.
   */
  showLandscapeRowLabels: boolean;
}

export const COMPACT_HEIGHT_THRESHOLD_PX = 520;
export const LANDSCAPE_ROW_LABELS_MIN_WIDTH_PX = 720;

export function computeMobileLayout(width: number, height: number): MobileLayoutMode {
  const safeW = Number.isFinite(width) && width > 0 ? width : 0;
  const safeH = Number.isFinite(height) && height > 0 ? height : 0;
  const isLandscape = safeW > safeH;
  const isCompactHeight = safeH > 0 && safeH < COMPACT_HEIGHT_THRESHOLD_PX;
  const showLandscapeRowLabels = isLandscape && safeW >= LANDSCAPE_ROW_LABELS_MIN_WIDTH_PX;
  return {
    isLandscape,
    isCompactHeight,
    showLandscapeRowLabels,
  };
}
