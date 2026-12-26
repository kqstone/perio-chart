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
   * Buccal KTW (mucogingival junction) smooth polyline segments.
   *
   * Depth `d` is measured in mm from the CEJ (0) with apical positive; blank GM
   * counts as 0. KTW is recorded at a single buccal central site per tooth, so
   * each recorded tooth builds 3 buccal control knots in screen order
   * (`siteDisplayOrder`, distal->center->mesial on right quadrants):
   * - Exact central anchor: `dMid = GMmid + KTW` (must be passed through).
   * - Converged side knots: `dSide = max(GMside, dMid + 0.5 * (GMside - GMmid))`,
   *   absorbing half the GM difference to avoid zig-zags while clamping implied
   *   side KTW >= 0 (never coronal to GM).
   *
   * Consecutive knots are interpolated with Fritsch-Carlson / PCHIP monotone
   * cubic Hermite splines (C¹ smooth, exact at every knot, zero overshoot,
   * reflection-symmetric for right-quadrant mirroring) and densely sampled.
   * Every sample is floor-clamped to `d >= GMinterp` (linear interpolation of
   * neighboring knots' GM) so the curve never crosses coronal to the GM line.
   *
   * Adjacent recorded teeth connect segment-end to segment-start. Unrecorded,
   * missing, bridge, or removable teeth break the line. Never drawn on
   * lingual/palatal. No numeric labels on the chart.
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

interface KtwKnot {
  x: number;
  gm: number;
  d: number;
  cejPxY: number;
  apicalDir: 1 | -1;
}

/**
 * One-sided three-point shape-preserving endpoint slope for PCHIP.
 * Strictly symmetric under horizontal reflection and prevents overshoot.
 */
function computePchipEndpointSlope(h0: number, h1: number, d0: number, d1: number): number {
  let m = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
  if (Math.sign(m) !== Math.sign(d0)) {
    m = 0;
  } else if (Math.abs(m) > Math.abs(3 * d0)) {
    m = 3 * d0;
  }
  return m;
}

/**
 * Computes Fritsch-Butland / PCHIP monotone cubic Hermite slopes at each knot.
 * - Guarantees exact interpolation at every knot (including central KTW anchors).
 * - Preserves local monotonicity (no ringing/overshoot; flat spans stay flat).
 * - Symmetric under horizontal mirroring (preserves right-quadrant site flip).
 */
function computePchipSlopes(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  if (n < 2) return new Array(n).fill(0);
  const h: number[] = [];
  const delta: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    h.push(dx);
    delta.push(dx > 0 ? (ys[i + 1] - ys[i]) / dx : 0);
  }
  if (n === 2) return [delta[0], delta[0]];

  const m = new Array<number>(n).fill(0);
  m[0] = computePchipEndpointSlope(h[0], h[1], delta[0], delta[1]);
  m[n - 1] = computePchipEndpointSlope(h[n - 2], h[n - 3], delta[n - 2], delta[n - 3]);
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] === 0 || delta[i] === 0 || Math.sign(delta[i - 1]) !== Math.sign(delta[i])) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }
  return m;
}

/**
 * Samples a smooth PCHIP curve through KTW knots into polyline points.
 * Every sampled depth is floor-clamped against the linear GM interpolation
 * between its bracketing knots (`d = Math.max(gmInterp, dSpline)`), ensuring
 * the rendered KTW curve is never coronal to the GM line anywhere along a span.
 * Knot endpoints are emitted directly so every knot (especially central
 * `dMid = GMmid + KTW`) is preserved exactly without smoothing loss.
 */
function sampleSmoothKtwSegment(knots: KtwKnot[]): DepthPoint[] {
  const n = knots.length;
  if (n < 2) return [];
  const xs = knots.map((k) => k.x);
  const ds = knots.map((k) => k.d);
  const slopes = computePchipSlopes(xs, ds);

  const points: DepthPoint[] = [];
  for (let i = 0; i < n - 1; i++) {
    const k0 = knots[i];
    const k1 = knots[i + 1];
    const h = k1.x - k0.x;
    const subSteps = Math.max(4, Math.ceil(h / 4));

    if (i === 0) {
      points.push({
        x: Number(k0.x.toFixed(2)),
        y: Number((k0.cejPxY + k0.apicalDir * Math.max(k0.gm, k0.d) * DEPTH_PX_PER_MM).toFixed(2)),
      });
    }

    for (let s = 1; s < subSteps; s++) {
      const t = s / subSteps;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      const dSpline = h00 * k0.d + h10 * h * slopes[i] + h01 * k1.d + h11 * h * slopes[i + 1];
      const gmInterp = k0.gm + (k1.gm - k0.gm) * t;
      // Never allow the smooth curve to cross coronal to the linearly interpolated GM line.
      const dClamped = Math.max(gmInterp, dSpline);
      const x = k0.x + h * t;
      const cejPxY = k0.cejPxY + (k1.cejPxY - k0.cejPxY) * t;
      const apicalDir = k0.apicalDir;
      points.push({
        x: Number(x.toFixed(2)),
        y: Number((cejPxY + apicalDir * dClamped * DEPTH_PX_PER_MM).toFixed(2)),
      });
    }

    points.push({
      x: Number(k1.x.toFixed(2)),
      y: Number((k1.cejPxY + k1.apicalDir * Math.max(k1.gm, k1.d) * DEPTH_PX_PER_MM).toFixed(2)),
    });
  }
  return points;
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
  let currentKtwKnots: KtwKnot[] = [];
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
    // Each recorded tooth contributes 3 buccal knots in screen order, so a lone
    // tooth already produces a smooth 3-knot segment.
    if (currentKtwKnots.length > 1) {
      ktwSegments.push(sampleSmoothKtwSegment(currentKtwKnots));
    }
    currentKtwKnots = [];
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
        const apicalDir: 1 | -1 = spec.cejY > 55 ? -1 : 1;
        const order = siteDisplayOrder(fdi);
        // KTW is recorded at the single buccal central site (order[1] is always 1).
        // Depth d is relative to CEJ (0), apical positive; blank GM counts as 0.
        // - Central anchor is exact: dMid = gmMid + ktw.
        // - Sides absorb half the GM difference from the center and are clamped
        //   at their own GM so implied side KTW = dSide - gmSide >= 0:
        //   dSide = max(gmSide, dMid + 0.5 * (gmSide - gmMid)).
        // Adjacent recorded teeth connect smoothly in screen order (right
        // quadrants mirrored distal -> center -> mesial).
        const gmMid = data.recession_buccal?.[order[1]] ?? 0;
        const dMid = gmMid + ktw;
        order.forEach((i, pos) => {
          const gmSite = data.recession_buccal?.[i] ?? 0;
          const d = pos === 1 ? dMid : Math.max(gmSite, dMid + 0.5 * (gmSite - gmMid));
          currentKtwKnots.push({
            x: xs[pos],
            gm: gmSite,
            d,
            cejPxY,
            apicalDir,
          });
        });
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
