/**
 * PD severity colour scale — single source of truth shared by the
 * tooth-chart depth fill and the PD entry-cell text colour.
 *
 * Aligned with the 2017 AAP/EFP thresholds:
 * - PD <= 4 with BOP- : safe (green); PD = 4 without bleeding is a
 *   closed pocket, not a residual one.
 * - PD = 4 with BOP+  : warning (yellow), residual pocket with
 *   inflammation.
 * - PD = 5            : light red.
 * - PD >= 6           : deep red.
 */
export type PdSeverityLevel = 'safe' | 'warning' | 'light' | 'deep';

export interface PdSeverity {
  level: PdSeverityLevel;
  /** Tooth-chart depth-fill colour. */
  fillColor: string;
  /** Tooth-chart depth-fill opacity. */
  fillOpacity: number;
  /** Entry-cell text colour (readable shade of the fill colour). */
  textColor: string;
  /** Entry-cell background tint. */
  backgroundColor: string;
  /** Entry-cell border colour. */
  borderColor: string;
}

const PD_SEVERITY: Record<PdSeverityLevel, PdSeverity> = {
  safe: {
    level: 'safe',
    fillColor: '#4ade80',
    fillOpacity: 0.28,
    textColor: '#15803d',
    backgroundColor: '#f0fdf4',
    borderColor: '#86efac',
  },
  warning: {
    level: 'warning',
    fillColor: '#facc15',
    fillOpacity: 0.32,
    textColor: '#a16207',
    backgroundColor: '#fefce8',
    borderColor: '#fde047',
  },
  light: {
    level: 'light',
    fillColor: '#f87171',
    fillOpacity: 0.32,
    textColor: '#dc2626',
    backgroundColor: '#fef2f2',
    borderColor: '#fca5a5',
  },
  deep: {
    level: 'deep',
    fillColor: '#dc2626',
    fillOpacity: 0.38,
    textColor: '#991b1b',
    backgroundColor: '#fee2e2',
    borderColor: '#f87171',
  },
};

export function getPdSeverityLevel(pd: number, bop = false): PdSeverityLevel {
  if (pd < 4 || (pd === 4 && !bop)) return 'safe';
  if (pd === 4) return 'warning';
  if (pd === 5) return 'light';
  return 'deep';
}

export function getPdSeverity(pd: number, bop = false): PdSeverity {
  return PD_SEVERITY[getPdSeverityLevel(pd, bop)];
}

/** Gradient stop for the tooth-chart depth fill. */
export function getPdSeverityStop(pd: number, bop = false): { color: string; opacity: number } {
  const severity = getPdSeverity(pd, bop);
  return { color: severity.fillColor, opacity: severity.fillOpacity };
}

/**
 * CSS custom properties for a PD entry cell, consumed by the
 * `.pd-severity` rule in PerioChart.css so cell colours always match
 * the tooth-chart fill scale above.
 */
export function pdSeverityCellStyle(
  pd: number,
  bop = false,
): Record<'--pd-text' | '--pd-bg' | '--pd-border', string> {
  const severity = getPdSeverity(pd, bop);
  return {
    '--pd-text': severity.textColor,
    '--pd-bg': severity.backgroundColor,
    '--pd-border': severity.borderColor,
  };
}
