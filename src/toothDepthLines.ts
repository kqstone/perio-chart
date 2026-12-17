import { getToothSvgViewBox, TOOTH_SVG_SPECS } from './toothSvgPaths';
import type { ChartData, ToothData } from './types';
import { createDefaultToothData, isMolar, isUpperMolar, normalizePlaque } from './types';

export const TOOTH_COL_WIDTH = 50;
export const TOOTH_SVG_HEIGHT = 112;
export const DEPTH_PX_PER_MM = 3.2;

export interface DepthPoint {
  x: number;
  y: number;
}

export interface FurcationMarker {
  x: number;
  y: number;
  grade: 1 | 2 | 3;
  pointing: 'up' | 'down';
}

export interface QuadrantDepthLines {
  /** Polylines (each array of points is one continuous segment; breaks at unrecorded/missing teeth). */
  recSegments: DepthPoint[][];
  pdSegments: DepthPoint[][];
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
  return pd.some((v) => v !== 0) || rec.some((v) => v !== 0);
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
  const bopDots: DepthPoint[] = [];
  const plaqueDots: DepthPoint[] = [];
  const furcationMarkers: FurcationMarker[] = [];
  let currentRec: DepthPoint[] = [];
  let currentPd: DepthPoint[] = [];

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
            if (grade >= 1 && grade <= 3) {
              furcationMarkers.push({
                x: Number((centerX + off).toFixed(2)),
                y: furcY,
                grade: grade as 1 | 2 | 3,
                pointing,
              });
            }
          });
        } else {
          const grade = furcVals?.[0] ?? 0;
          if (grade >= 1 && grade <= 3) {
            furcationMarkers.push({
              x: Number(centerX.toFixed(2)),
              y: furcY,
              grade: grade as 1 | 2 | 3,
              pointing,
            });
          }
        }
      }
    }

    if (!spec || !isToothSideRecorded(data, side)) {
      if (currentRec.length > 0) {
        recSegments.push(currentRec);
        currentRec = [];
      }
      if (currentPd.length > 0) {
        pdSegments.push(currentPd);
        currentPd = [];
      }
      return;
    }

    const cejPxY = svgYToPixelY(fdi, spec.cejY);
    // Roots UP when cejY > 55 (upper buccal & lower lingual): apical = negative Y.
    // Roots DOWN when cejY <= 55 (upper lingual & lower buccal): apical = positive Y.
    const apicalDir = spec.cejY > 55 ? -1 : 1;

    const recVals = side === 'buccal' ? data.recession_buccal : data.recession_lingual;
    const pdVals = side === 'buccal' ? data.probing_depth_buccal : data.probing_depth_lingual;

    const centerX = colIdx * TOOTH_COL_WIDTH + TOOTH_COL_WIDTH / 2;
    const dx = getSiteHalfSpread(fdi);
    const xs = [centerX - dx, centerX, centerX + dx];

    for (let i = 0; i < 3; i++) {
      const gmY = cejPxY + apicalDir * recVals[i] * DEPTH_PX_PER_MM;
      const pdY = gmY + apicalDir * pdVals[i] * DEPTH_PX_PER_MM;
      currentRec.push({ x: Number(xs[i].toFixed(2)), y: Number(gmY.toFixed(2)) });
      currentPd.push({ x: Number(xs[i].toFixed(2)), y: Number(pdY.toFixed(2)) });
    }
  });

  if (currentRec.length > 0) recSegments.push(currentRec);
  if (currentPd.length > 0) pdSegments.push(currentPd);

  return { recSegments, pdSegments, bopDots, plaqueDots, furcationMarkers };
}
