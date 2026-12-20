import { getToothSvgViewBox, TOOTH_SVG_SPECS } from './toothSvgPaths';
import type { ChartData, ToothData } from './types';
import { createDefaultToothData, isMolar, isUpperMolar, normalizePlaque } from './types';

export const TOOTH_COL_WIDTH = 50;
export const TOOTH_SVG_HEIGHT = 112;
/**
 * Depth line scale, calibrated to the tooth drawings: CEJ to root apex is
 * ~51 viewBox units, rendered at TOOTH_SVG_HEIGHT/104 px per unit = ~55px,
 * for a ~13mm root => ~4.2px/mm. (Was 3.2, which drew 10mm as 32px and
 * read as roughly 7mm against the root.)
 */
export const DEPTH_PX_PER_MM = 4.2;

export interface DepthPoint {
  x: number;
  y: number;
}

export interface FurcationMarker {
  x: number;
  y: number;
  grade: 1 | 2 | 3 | 4;
  pointing: 'up' | 'down';
}

export interface DepthFillStop {
  offset: number;
  color: string;
  opacity: number;
}

export interface DepthFillSegment {
  points: DepthPoint[];
  stops: DepthFillStop[];
}

export interface QuadrantDepthLines {
  /** Polylines (each array of points is one continuous segment; breaks at unrecorded/missing teeth). */
  recSegments: DepthPoint[][];
  pdSegments: DepthPoint[][];
  /** Semi-transparent gradient fill polygons between REC and PD lines. */
  depthFills: DepthFillSegment[];
  /** Positive BOP site dot coordinates (slightly coronal to CEJ). */
  bopDots: DepthPoint[];
  /** Positive plaque site dot coordinates (vertical center of crown). */
  plaqueDots: DepthPoint[];
  /** Furcation involvement markers with grade 1-3 at root furcation positions. */
  furcationMarkers: FurcationMarker[];
}

/** Returns true if the given tooth side has recorded PD or REC values and is not missing/pontic. */
export function isToothSideRecorded(data: ToothData, side: 'buccal' | 'lingual'): boolean {
  if (data.tooth_type === 'missing' || data.tooth_type === 'bridge' || data.tooth_type === 'removable') {
    return false;
  }
  const pd = side === 'buccal' ? data.probing_depth_buccal : data.probing_depth_lingual;
  const rec = side === 'buccal' ? data.recession_buccal : data.recession_lingual;
  return pd.some((v) => v != null) || rec.some((v) => v != null);
}

function getSiteHalfSpread(fdi: number): number {
  const num = fdi % 10;
  if (num >= 6) return 16;
  if (fdi === 31 || fdi === 32 || fdi === 41 || fdi === 42) return 9;
  return 12;
}

/** Convert an SVG Y coordinate from the tooth's viewBox to pixel Y inside TOOTH_SVG_HEIGHT. */
export function svgYToPixelY(fdi: number, svgY: number): number {
  const parts = getToothSvgViewBox(fdi).split(/\s+/).map(Number);
  const viewY = parts[1] ?? 3;
  const viewH = parts[3] ?? 104;
  return ((svgY - viewY) / viewH) * TOOTH_SVG_HEIGHT;
}

/**
 * PD depth colour scale (aligned with the 2017 AAP/EFP thresholds):
 * PD <= 4 green, except PD = 4 with BOP+ is yellow (residual pocket
 * with inflammation); PD = 5 light red; PD >= 6 dark red.
 */
export function getPdSeverityStop(pd: number, bop = false): { color: string; opacity: number } {
  if (pd < 4 || (pd === 4 && !bop)) return { color: '#4ade80', opacity: 0.28 };
  if (pd === 4) return { color: '#facc15', opacity: 0.32 };
  if (pd === 5) return { color: '#f87171', opacity: 0.32 };
  return { color: '#dc2626', opacity: 0.38 };
}

function buildDepthFillSegment(
  recSeg: DepthPoint[],
  pdSeg: DepthPoint[],
  pdVals: number[],
  bopVals: boolean[],
): DepthFillSegment | null {
  if (recSeg.length < 2 || recSeg.length !== pdSeg.length || recSeg.length !== pdVals.length) {
    return null;
  }
  const xStart = recSeg[0].x;
  const xEnd = recSeg[recSeg.length - 1].x;
  const span = xEnd - xStart;
  if (span <= 0) return null;

  const stops: DepthFillStop[] = [];
  for (let i = 0; i < recSeg.length; i++) {
    const offset = Number(((recSeg[i].x - xStart) / span).toFixed(4));
    stops.push({ offset, ...getPdSeverityStop(pdVals[i], bopVals[i]) });
  }

  return {
    points: [...recSeg, ...[...pdSeg].reverse()],
    stops,
  };
}

/**
 * Builds REC (gingival margin) and PD (probing depth) polyline segments for a quadrant row.
 * - Baseline is each tooth's CEJ (`cejY`).
 * - Positive REC moves apically (towards root); negative REC moves coronally.
 * - PD extends apically from the gingival margin (`REC + PD` from CEJ).
 * - Unrecorded or missing teeth break the line instead of connecting across.
 */
export function buildQuadrantDepthLines(
  teeth: number[],
  chartData: ChartData,
  side: 'buccal' | 'lingual',
  midlineGap = 0,
): QuadrantDepthLines {
  const recSegments: DepthPoint[][] = [];
  const pdSegments: DepthPoint[][] = [];
  const depthFills: DepthFillSegment[] = [];
  const bopDots: DepthPoint[] = [];
  const plaqueDots: DepthPoint[] = [];
  const furcationMarkers: FurcationMarker[] = [];
  let currentRec: DepthPoint[] = [];
  let currentPd: DepthPoint[] = [];
  let currentPdVals: number[] = [];
  let currentBopVals: boolean[] = [];

  const flushSegment = () => {
    if (currentRec.length > 0) {
      recSegments.push(currentRec);
      pdSegments.push(currentPd);
      const fill = buildDepthFillSegment(currentRec, currentPd, currentPdVals, currentBopVals);
      if (fill) depthFills.push(fill);
      currentRec = [];
      currentPd = [];
      currentPdVals = [];
      currentBopVals = [];
    }
  };

  teeth.forEach((fdi, colIdx) => {
    const data = chartData[String(fdi)] ?? createDefaultToothData();
    const spec = TOOTH_SVG_SPECS[fdi]?.[side];
    const isExcluded =
      !spec ||
      data.tooth_type === 'missing' ||
      data.tooth_type === 'bridge' ||
      data.tooth_type === 'removable';

    if (!isExcluded && spec) {
      const cejPxY = svgYToPixelY(fdi, spec.cejY);
      const coronalDir = spec.cejY > 55 ? 1 : -1;
      const gapOffset = midlineGap > 0 && colIdx >= Math.floor(teeth.length / 2) ? midlineGap : 0;
      const centerX = colIdx * TOOTH_COL_WIDTH + TOOTH_COL_WIDTH / 2 + gapOffset;
      const dx = getSiteHalfSpread(fdi);
      const xs = [centerX - dx, centerX, centerX + dx];

      const bopY = Number((cejPxY + coronalDir * 7).toFixed(2));
      const bopVals = side === 'buccal' ? data.bleeding_buccal : data.bleeding_lingual;
      for (let i = 0; i < 3; i++) {
        if (bopVals[i]) {
          bopDots.push({ x: Number(xs[i].toFixed(2)), y: bopY });
        }
      }

      const plaqueY = Number((cejPxY + coronalDir * 16).toFixed(2));
      const plaque = normalizePlaque(data.plaque);
      if (side === 'buccal') {
        for (let i = 0; i < 3; i++) {
          if (plaque[i]) {
            plaqueDots.push({ x: Number(xs[i].toFixed(2)), y: plaqueY });
          }
        }
      } else if (plaque[3]) {
        plaqueDots.push({ x: Number(centerX.toFixed(2)), y: plaqueY });
      }

      if (isMolar(fdi)) {
        const furcSvgY = spec.cejY > 55 ? 33 : 77;
        const furcY = Number(svgYToPixelY(fdi, furcSvgY).toFixed(2));
        const pointing: 'up' | 'down' = spec.cejY > 55 ? 'up' : 'down';
        const furcVals = side === 'buccal' ? data.furcation_buccal : data.furcation_lingual;

        if (isUpperMolar(fdi) && side === 'lingual') {
          const offsets = [-11, 11];
          offsets.forEach((off, idx) => {
            const grade = furcVals?.[idx] ?? 0;
            if (grade >= 1 && grade <= 4) {
              furcationMarkers.push({
                x: Number((centerX + off).toFixed(2)),
                y: furcY,
                grade: grade as 1 | 2 | 3 | 4,
                pointing,
              });
            }
          });
        } else {
          const grade = furcVals?.[0] ?? 0;
          if (grade >= 1 && grade <= 4) {
            furcationMarkers.push({
              x: Number(centerX.toFixed(2)),
              y: furcY,
              grade: grade as 1 | 2 | 3 | 4,
              pointing,
            });
          }
        }
      }
    }

    if (!spec || !isToothSideRecorded(data, side)) {
      flushSegment();
      return;
    }

    const cejPxY = svgYToPixelY(fdi, spec.cejY);
    // Roots UP when cejY > 55 (upper buccal & lower lingual): apical = negative Y.
    // Roots DOWN when cejY <= 55 (upper lingual & lower buccal): apical = positive Y.
    const apicalDir = spec.cejY > 55 ? -1 : 1;

    const recVals = side === 'buccal' ? data.recession_buccal : data.recession_lingual;
    const pdVals = side === 'buccal' ? data.probing_depth_buccal : data.probing_depth_lingual;

    const gapOffset = midlineGap > 0 && colIdx >= Math.floor(teeth.length / 2) ? midlineGap : 0;
    const centerX = colIdx * TOOTH_COL_WIDTH + TOOTH_COL_WIDTH / 2 + gapOffset;
    const dx = getSiteHalfSpread(fdi);
    const xs = [centerX - dx, centerX, centerX + dx];

    for (let i = 0; i < 3; i++) {
      // Blank (null) sites sit on the CEJ for line continuity; a measured
      // 0 is recorded, so an all-zero side still draws its lines.
      const gm = recVals[i] ?? 0;
      const pd = pdVals[i] ?? 0;
      const gmY = cejPxY + apicalDir * gm * DEPTH_PX_PER_MM;
      const pdY = gmY + apicalDir * pd * DEPTH_PX_PER_MM;
      currentRec.push({ x: Number(xs[i].toFixed(2)), y: Number(gmY.toFixed(2)) });
      currentPd.push({ x: Number(xs[i].toFixed(2)), y: Number(pdY.toFixed(2)) });
      currentPdVals.push(pd);
      currentBopVals.push(Boolean((side === 'buccal' ? data.bleeding_buccal : data.bleeding_lingual)[i]));
    }
  });

  flushSegment();

  return { recSegments, pdSegments, depthFills, bopDots, plaqueDots, furcationMarkers };
}
