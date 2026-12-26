import { getPdSeverityStop } from './pdSeverity';
import { getToothSvgViewBox, TOOTH_SVG_SPECS } from './toothSvgPaths';

export { getPdSeverity, getPdSeverityLevel, getPdSeverityStop, pdSeverityCellStyle } from './pdSeverity';
export type { PdSeverity, PdSeverityLevel } from './pdSeverity';
import type { ChartData, ToothData } from './types';
import { normalizeVisibleItems, type PerioItem } from './visibleItems';
import { createDefaultToothData, isMolar, isRightSideTooth, isUpperMolar, normalizeKtw, normalizePlaque, siteDisplayOrder } from './types';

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

export interface SupDot extends DepthPoint {
  /** True when the same site is also BOP-positive: the yellow diamond is
   * drawn smaller, centered on top of the red BOP circle. */
  coPositiveWithBop: boolean;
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
  /** Positive SUP site diamonds; co-positive with BOP shares the BOP dot center. */
  supDots: SupDot[];
  /** Positive plaque site dot coordinates (vertical center of crown). */
  plaqueDots: DepthPoint[];
  /** Furcation involvement markers with grade 1-4 at root furcation positions. */
  furcationMarkers: FurcationMarker[];
  /**
   * Buccal KTW (mucogingival junction) polyline segments. KTW is a single
   * recorded value per tooth, so each recorded tooth draws a horizontal
   * mesial-to-distal segment (between its mesial/distal site x positions,
   * same endpoints as the PD/GM lines) at KTW mm apical to the central
   * buccal gingival margin (blank GM sits on the CEJ, same as the REC
   * line); adjacent recorded teeth then connect segment-end to
   * segment-start. Unrecorded/missing teeth break the line. Never drawn
   * on lingual/palatal. No numeric labels on the chart.
   */
  ktwSegments: DepthPoint[][];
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
  /** Legacy inverted lingual display (see getToothSideSvg). Defaults false. */
  invertLingual = false,
  /** Entry items to draw markers for; hidden items draw nothing. */
  visibleItems?: readonly PerioItem[] | null,
): QuadrantDepthLines {
  const visible = new Set(normalizeVisibleItems(visibleItems));
  const recSegments: DepthPoint[][] = [];
  const pdSegments: DepthPoint[][] = [];
  const depthFills: DepthFillSegment[] = [];
  const bopDots: DepthPoint[] = [];
  const supDots: SupDot[] = [];
  const plaqueDots: DepthPoint[] = [];
  const furcationMarkers: FurcationMarker[] = [];
  const ktwSegments: DepthPoint[][] = [];
  let currentKtw: DepthPoint[] = [];
  let currentRec: DepthPoint[] = [];
  let currentPd: DepthPoint[] = [];
  let currentPdVals: number[] = [];
  let currentBopVals: boolean[] = [];

  const flushSegment = () => {
    if (currentRec.length > 0) {
      if (visible.has('gm')) recSegments.push(currentRec);
      if (visible.has('pd')) {
        pdSegments.push(currentPd);
        const fill = buildDepthFillSegment(currentRec, currentPd, currentPdVals, currentBopVals);
        if (fill) depthFills.push(fill);
      }
      currentRec = [];
      currentPd = [];
      currentPdVals = [];
      currentBopVals = [];
    }
  };

  const flushKtwSegment = () => {
    // Each recorded tooth contributes its own mesial-to-distal pair, so a
    // lone tooth is already a horizontal segment; no tick special case.
    if (currentKtw.length > 1) {
      ktwSegments.push(currentKtw);
    }
    currentKtw = [];
  };

  teeth.forEach((fdi, colIdx) => {
    const data = chartData[String(fdi)] ?? createDefaultToothData();
    const baseSpec = TOOTH_SVG_SPECS[fdi]?.[side];
    // Inverted lingual display flips cejY (62 <-> 48); every direction in
    // this builder derives from cejY, so lines/dots/markers follow.
    const spec =
      baseSpec && invertLingual && side === 'lingual'
        ? { ...baseSpec, cejY: 110 - baseSpec.cejY }
        : baseSpec;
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
      const supVals = side === 'buccal' ? data.suppuration_buccal : data.suppuration_lingual;
      // xs are screen positions; right quadrants map distal->mesial.
      siteDisplayOrder(fdi).forEach((i, pos) => {
        const showBop = visible.has('bop') && Boolean(bopVals?.[i]);
        const showSup = visible.has('sup') && Boolean(supVals?.[i]);
        if (showBop) {
          bopDots.push({ x: Number(xs[pos].toFixed(2)), y: bopY });
        }
        if (showSup) {
          // Co-positive: same center as the red BOP circle; the renderer
          // draws a smaller yellow diamond overlaid in its middle.
          supDots.push({ x: Number(xs[pos].toFixed(2)), y: bopY, coPositiveWithBop: showBop });
        }
      });

      const ktw = visible.has('ktw') && side === 'buccal'
        ? normalizeKtw(data.keratinized_tissue_width)
        : null;
      if (ktw != null) {
        const apicalDir = spec.cejY > 55 ? -1 : 1;
        // KTW is measured from the gingival margin to the mucogingival
        // junction: point sits KTW mm apical to the central buccal GM
        // (blank GM = CEJ), on the same px/mm scale as PD/GM lines.
        const gmCenter = data.recession_buccal[1] ?? 0;
        const ktwY = Number((cejPxY + apicalDir * (gmCenter + ktw) * DEPTH_PX_PER_MM).toFixed(2));
        // One value per tooth => horizontal mesial-to-distal segment at
        // that level (screen left-to-right; mesial/distal swap on right
        // quadrants but the segment is the same). The polyline then
        // connects this segment's end to the next tooth's start.
        currentKtw.push(
          { x: Number(xs[0].toFixed(2)), y: ktwY },
          { x: Number(xs[2].toFixed(2)), y: ktwY },
        );
      } else {
        flushKtwSegment();
      }

      const plaqueY = Number((cejPxY + coronalDir * 16).toFixed(2));
      const plaque = normalizePlaque(data.plaque);
      if (!visible.has('pi')) {
        // plaque markers hidden
      } else if (side === 'buccal') {
        siteDisplayOrder(fdi).forEach((i, pos) => {
          if (plaque[i]) {
            plaqueDots.push({ x: Number(xs[pos].toFixed(2)), y: plaqueY });
          }
        });
      } else if (plaque[3]) {
        plaqueDots.push({ x: Number(centerX.toFixed(2)), y: plaqueY });
      }

      if (visible.has('furc') && isMolar(fdi) && data.tooth_type !== 'implant') {
        const furcSvgY = spec.cejY > 55 ? 33 : 77;
        const furcY = Number(svgYToPixelY(fdi, furcSvgY).toFixed(2));
        // Triangle apex points coronally: upper arch (cejY > 55, crown down)
        // apex down; lower arch (crown up) apex up.
        const pointing: 'up' | 'down' = spec.cejY > 55 ? 'down' : 'up';
        const furcVals = side === 'buccal' ? data.furcation_buccal : data.furcation_lingual;

        if (isUpperMolar(fdi) && side === 'lingual') {
          const offsets = [-11, 11];
          const furcOrder = isRightSideTooth(fdi) ? [1, 0] : [0, 1];
          offsets.forEach((off, pos) => {
            const grade = furcVals?.[furcOrder[pos]] ?? 0;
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

    if (isExcluded) flushKtwSegment();

    const showPdLine = visible.has('pd');
    const showGmLine = visible.has('gm');
    if (!spec || (!showPdLine && !showGmLine) || !isToothSideRecorded(data, side)) {
      flushSegment();
      return;
    }

    const cejPxY = svgYToPixelY(fdi, spec.cejY);
    // Roots UP when cejY > 55 (upper arch, both sides): apical = negative Y.
    // Roots DOWN when cejY <= 55 (lower arch, both sides): apical = positive Y.
    const apicalDir = spec.cejY > 55 ? -1 : 1;

    const recVals = side === 'buccal' ? data.recession_buccal : data.recession_lingual;
    const pdVals = side === 'buccal' ? data.probing_depth_buccal : data.probing_depth_lingual;

    const gapOffset = midlineGap > 0 && colIdx >= Math.floor(teeth.length / 2) ? midlineGap : 0;
    const centerX = colIdx * TOOTH_COL_WIDTH + TOOTH_COL_WIDTH / 2 + gapOffset;
    const dx = getSiteHalfSpread(fdi);
    const xs = [centerX - dx, centerX, centerX + dx];

    // Push in screen order so the polyline runs left->right; on right
    // quadrants that is distal, center, mesial (data indices 2, 1, 0).
    siteDisplayOrder(fdi).forEach((i, pos) => {
      // Blank (null) sites sit on the CEJ for line continuity; a measured
      // 0 is recorded, so an all-zero side still draws its lines.
      const gm = recVals[i] ?? 0;
      const pd = pdVals[i] ?? 0;
      const gmY = cejPxY + apicalDir * gm * DEPTH_PX_PER_MM;
      const pdY = gmY + apicalDir * pd * DEPTH_PX_PER_MM;
      currentRec.push({ x: Number(xs[pos].toFixed(2)), y: Number(gmY.toFixed(2)) });
      currentPd.push({ x: Number(xs[pos].toFixed(2)), y: Number(pdY.toFixed(2)) });
      currentPdVals.push(pd);
      const sideBop = side === 'buccal' ? data.bleeding_buccal : data.bleeding_lingual;
      currentBopVals.push(visible.has('bop') && Boolean(sideBop?.[i]));
    });
  });

  flushSegment();
  flushKtwSegment();

  return { recSegments, pdSegments, depthFills, bopDots, supDots, plaqueDots, furcationMarkers, ktwSegments };
}
