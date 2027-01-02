import {
  getAnatomicContourLut,
  getAnatomicLutSafeIndexRange,
  lutIndexToY,
  queryAnatomicContourX,
  type ToothContourLUT,
} from './anatomicContourLut';
import {
  ANATOMIC_CEJ_EXPONENT,
  ANATOMIC_SVG_CENTER_X,
  ANATOMIC_SVG_UNITS_PER_MM,
  ANATOMIC_SVG_VIEW_H,
  ANATOMIC_SVG_VIEW_Y,
  evalCejArcY,
  findOutlineWallX,
  getAnatomicToothSideSvg,
  type AnatomicToothSideSvg,
} from './anatomicToothSvgPaths';
import { getPdSeverityStop } from './pdSeverity';
import {
  TOOTH_COL_WIDTH,
  type DepthFillSegment,
  type DepthFillStop,
  type DepthPoint,
  type FurcationMarker,
  type SupDot,
} from './toothDepthLines';
import {
  createDefaultToothData,
  isMolar,
  isRightSideTooth,
  isUpperMolar,
  normalizeKtw,
  normalizePlaque,
  siteDisplayOrder,
  type ChartData,
  type ToothData,
  type ToothType,
} from './types';
import { normalizeVisibleItems, type PerioItem } from './visibleItems';

/**
 * Default anatomic tooth-chart SVG height (px).
 * At 190px (104 SVG units -> 1.8269 px/unit, uniform 1:1 anatomical aspect ratio,
 * 5.846 px/mm), the 16-tooth upper arch spans ~796px and the lower arch ~781px
 * (97.7% of upper), so the arch width basically matches the 800px equal-width
 * input grid row width instead of leaving ~30px margins on each side.
 */
export const ANATOMIC_DEFAULT_SVG_HEIGHT = 190;
/** Minimum safe half-width in render pixels when clamping extreme out-of-bounds depths (T5). */
export const ANATOMIC_MIN_HALF_WIDTH_PX = 3.0;
const BAC_HALF_SAMPLES = 24;
const JOIN_SAMPLES = 24;
const PD_HALF_SAMPLES = 24;
const PD_CROSS_SAMPLES = 20;
const BRIDGE_SAMPLES = 16;
const MARKER_EDGE_MARGIN_PX = 6;

export interface AnatomicLayoutOptions {
  /** Equal-width input grid total width (px). Defaults to teeth.length * TOOTH_COL_WIDTH + midlineGap. */
  rowWidth?: number;
  /** Tooth-chart SVG height (px). Defaults to ANATOMIC_DEFAULT_SVG_HEIGHT (190). */
  svgHeight?: number;
  /** Input grid midline divider width (px). Defaults to 0. */
  midlineGap?: number;
  /** Legacy inverted lingual display (flips lingual arch vertically). Defaults to false. */
  invertLingual?: boolean;
  /** Optional explicit uniform scale (px per SVG viewBox unit). */
  pxPerSvgUnit?: number;
  /** Horizontal outer padding when auto-fitting inside narrow rowWidth (px). Defaults to 2. */
  paddingX?: number;
  /** Entry items to include in output overlays. Geometry calculation itself is decoupled from visibility. */
  visibleItems?: readonly PerioItem[] | null;
}

export interface AnatomicToothPlacement {
  fdi: number;
  colIndex: number;
  toothType: ToothType;
  /** SVG group transform: xPx = translateX + xSvg * scale, yPx = translateY + ySvg * scale. */
  translateX: number;
  translateY: number;
  scale: number;
  pxPerMm: number;
  /** Tooth center X in anatomic row pixel space (= translateX + 30 * scale). */
  centerX: number;
  /** Outer bounding box X of this tooth in anatomic row pixel space. */
  leftX: number;
  rightX: number;
  /** Corresponding equal-width input grid column coordinates (px) for Decision 1丙. */
  gridLeftX: number;
  gridCenterX: number;
  gridRightX: number;
  /** Central CEJ vertex Y in row pixel space. */
  cejVertexY: number;
  /** Proximal CEJ endpoints in row pixel space (screen left / right). */
  cejLeft: DepthPoint;
  cejRight: DepthPoint;
  /** Proximal contact points in row pixel space (screen left / right), strictly 2.0mm coronal to CEJ. */
  contactLeft: DepthPoint;
  contactRight: DepthPoint;
  /** Apical unit direction (-1 upper, +1 lower; flips with invertLingual on lingual). */
  apicalDir: 1 | -1;
}

export interface AnatomicSeparatorBoundary {
  /** Boundary index from 0 (outer left) to teeth.length (outer right). */
  index: number;
  leftFdi: number | null;
  rightFdi: number | null;
  isMidline: boolean;
  /** X coordinate in the unequal-width anatomic tooth-chart row (px). */
  toothX: number;
  /** X coordinate in the equal-width input grid row (px) for drawing diagonal dashed separators. */
  gridX: number;
}

export interface AnatomicArchLayout {
  side: 'buccal' | 'lingual';
  rowWidth: number;
  svgHeight: number;
  scale: number;
  pxPerMm: number;
  archLeftX: number;
  archRightX: number;
  archWidthPx: number;
  archWidthSvg: number;
  placements: AnatomicToothPlacement[];
  /** N + 1 separator boundaries bridging unequal-width tooth chart and equal-width input grid (Decision 1丙). */
  separators: AnatomicSeparatorBoundary[];
}

export type AnatomicGmJoinKind = 'contact-tip' | 'recession' | 'implant-flat';

export interface AnatomicGmJoinInfo {
  leftFdi: number;
  rightFdi: number;
  kind: AnatomicGmJoinKind;
  points: DepthPoint[];
  /** Pair contact ceiling Y (row px) used for non-coronal-to-contact verification. */
  contactCeilingY: number;
}

export interface AnatomicToothGmGeometry {
  fdi: number;
  toothType: ToothType;
  /** Whether actual GM data was recorded on this side (false for pure-PD implicit GM=0). */
  hasRecordedGm: boolean;
  /** Screen-order GM points: left (L), central (A), right (R). Null when site is unrecorded and no implicit ref. */
  left: DepthPoint | null;
  center: DepthPoint | null;
  right: DepthPoint | null;
  /** Effective GM points used as baseline for PD (falls back to implicit GM=0 CEJ points when GM is null). */
  effectiveLeft: DepthPoint;
  effectiveCenter: DepthPoint;
  effectiveRight: DepthPoint;
  /** Endpoint slopes dy/dx of the BAC arc at left and right (null when degraded/missing). */
  slopeLeft: number | null;
  slopeRight: number | null;
  /** Whether interproximal papilla joins are allowed on left/right (false when central A is missing or side missing). */
  allowLeftJoin: boolean;
  allowRightJoin: boolean;
  /** Sampled single-tooth GM curve points (empty when hasRecordedGm is false or <2 sites). */
  gmCurve: DepthPoint[];
  /** Sampled effective GM reference curve (actual GM if recorded, else CEJ arc for pure PD). */
  effectiveGmCurve: DepthPoint[];
}

export interface AnatomicToothPdGeometry {
  fdi: number;
  hasRecordedPd: boolean;
  /** Screen-order PD points: left, center, right (null if site PD is null). */
  left: DepthPoint | null;
  center: DepthPoint | null;
  right: DepthPoint | null;
  /** Raw PD values in mm in screen order [left, center, right]. */
  pdMm: [number | null, number | null, number | null];
  /** Endpoint slopes dy/dx of the intra-tooth PD arc at left and right. */
  slopeLeft: number | null;
  slopeRight: number | null;
  /** Whether cross-tooth Hermite connection is allowed on left/right. */
  allowLeftJoin: boolean;
  allowRightJoin: boolean;
}

export interface AnatomicCejRenderItem {
  fdi: number;
  toothType: ToothType;
  /** SVG path in tooth-local 0..60 x 0..110 space (null for bridge/removable/missing). */
  localPath: string | null;
  /** Sampled CEJ arc points in unified row pixel space (empty when localPath is null). */
  points: DepthPoint[];
}

export interface AnatomicArchGeometry {
  layout: AnatomicArchLayout;
  /** Per-tooth CEJ arc data in both tooth-local SVG path and unified row pixel coordinates. */
  cejItems: AnatomicCejRenderItem[];
  /** Per-tooth computed GM geometry (in teeth array order). */
  toothGm: AnatomicToothGmGeometry[];
  /** Per-tooth computed PD geometry (in teeth array order). */
  toothPd: AnatomicToothPdGeometry[];
  /** Interproximal GM join diagnostics/segments (for testing & optional inspection). */
  gmJoins: AnatomicGmJoinInfo[];
  /** Solid gingival margin polylines (visible when 'gm' is visible; omits pure-PD teeth and pontics). */
  gmSegments: DepthPoint[][];
  /** Dashed mucosal reference lines across bridge pontics (Decision 6B; visible when 'gm' is visible). */
  bridgeGmSegments: DepthPoint[][];
  /** Probing depth smooth polylines (visible when 'pd' is visible; decoupled from 'gm' visibility). */
  pdSegments: DepthPoint[][];
  /** Synchronized curved severity gradient fill polygons between GM (or implicit GM=0) and PD. */
  depthFills: DepthFillSegment[];
  /** Buccal KTW smooth PCHIP polylines clamped apical to full GM curve. */
  ktwSegments: DepthPoint[][];
  /** Positive BOP dots anchored to CEJ vertically and following B/C contour X (Decision 10B). */
  bopDots: DepthPoint[];
  /** Positive SUP diamonds following B/C contour X (Decision 10B). */
  supDots: SupDot[];
  /** Positive plaque dots following B/C contour X on buccal (Decision 10B), center on lingual. */
  plaqueDots: DepthPoint[];
  /** Molar furcation involvement triangles (excluded on implants). */
  furcationMarkers: FurcationMarker[];
  /** Diagnostic counter: number of PD samples where the non-crossing safety clamp activated. */
  pdNonCrossingClampHits: number;
  /** Diagnostic counter: number of KTW samples clamped against the GM curve. */
  ktwGmClampHits: number;
}

function roundCoord(v: number): number {
  const r = Number(v.toFixed(4));
  return Object.is(r, -0) ? 0 : r;
}

function round4(v: number): number {
  const r = Number(v.toFixed(4));
  return Object.is(r, -0) ? 0 : r;
}

function isMidlinePair(leftFdi: number, rightFdi: number): boolean {
  return (
    (leftFdi === 11 && rightFdi === 21) ||
    (leftFdi === 41 && rightFdi === 31) ||
    (leftFdi === 21 && rightFdi === 11) ||
    (leftFdi === 31 && rightFdi === 41)
  );
}

const adjacentGapCache = new Map<string, number>();

function getAdjacentToothGapSvg(
  prev: AnatomicToothSideSvg,
  next: AnatomicToothSideSvg,
  side: 'buccal' | 'lingual',
  invertLingual: boolean,
): number {
  const effectiveInvert = invertLingual && side === 'lingual';
  const key = `${prev.fdi}:${next.fdi}:${side}:${effectiveInvert ? 1 : 0}`;
  const cached = adjacentGapCache.get(key);
  if (cached !== undefined) return cached;

  const yStart = prev.coronalDir > 0 ? prev.cejY : Math.max(prev.yMin, next.yMin);
  const yEnd = prev.coronalDir > 0 ? Math.min(prev.yMax, next.yMax) : prev.cejY;
  let minGap = Infinity;
  for (let y = yStart; y <= yEnd + 1e-6; y += 0.25) {
    const pr = findOutlineWallX(prev.outlinePoints, y, 'right');
    const nl = findOutlineWallX(next.outlinePoints, y, 'left');
    if (pr !== null && nl !== null) {
      const gap = nl - pr;
      if (gap < minGap) minGap = gap;
    }
  }
  if (!Number.isFinite(minGap)) {
    minGap = next.xMin - prev.xMax;
  }
  adjacentGapCache.set(key, minGap);
  return minGap;
}

/**
 * Compute zero-gap tooth-to-tooth layout in unified row pixel space alongside
 * equal-width input grid separator coordinates (Decision 1丙).
 */
export function layoutAnatomicArchRow(
  teeth: readonly number[],
  chartData: ChartData,
  side: 'buccal' | 'lingual',
  options?: AnatomicLayoutOptions,
): AnatomicArchLayout {
  const midlineGap = options?.midlineGap ?? 0;
  const invertLingual = options?.invertLingual ?? false;
  const svgHeight = options?.svgHeight ?? ANATOMIC_DEFAULT_SVG_HEIGHT;
  const rowWidth = options?.rowWidth ?? teeth.length * TOOTH_COL_WIDTH + midlineGap;
  const paddingX = options?.paddingX ?? 2;

  if (teeth.length === 0) {
    return {
      side,
      rowWidth,
      svgHeight,
      scale: svgHeight / ANATOMIC_SVG_VIEW_H,
      pxPerMm: ANATOMIC_SVG_UNITS_PER_MM * (svgHeight / ANATOMIC_SVG_VIEW_H),
      archLeftX: 0,
      archRightX: 0,
      archWidthPx: 0,
      archWidthSvg: 0,
      placements: [],
      separators: [],
    };
  }

  // Always use natural tooth footprints for spacing so missing/prosthetic changes
  // never shift neighboring teeth horizontally.
  const naturalSpecs: AnatomicToothSideSvg[] = teeth.map(
    (fdi) => getAnatomicToothSideSvg(fdi, side, 'natural', invertLingual)!,
  );
  const actualSpecs: AnatomicToothSideSvg[] = teeth.map((fdi) => {
    const data = chartData[String(fdi)] ?? createDefaultToothData();
    return getAnatomicToothSideSvg(fdi, side, data.tooth_type, invertLingual) ?? naturalSpecs[0];
  });

  // Compute zero-gap offsets in SVG units (matches draw36.py / 35-agy-hydrogen-spec.txt).
  const offsetsSvg: number[] = [0];
  for (let i = 1; i < naturalSpecs.length; i += 1) {
    const minGap = getAdjacentToothGapSvg(naturalSpecs[i - 1], naturalSpecs[i], side, invertLingual);
    offsetsSvg.push(offsetsSvg[i - 1] - minGap);
  }

  let archSvgMinX = Infinity;
  let archSvgMaxX = -Infinity;
  for (let i = 0; i < naturalSpecs.length; i += 1) {
    archSvgMinX = Math.min(archSvgMinX, offsetsSvg[i] + naturalSpecs[i].xMin);
    archSvgMaxX = Math.max(archSvgMaxX, offsetsSvg[i] + naturalSpecs[i].xMax);
  }
  const archWidthSvg = Math.max(1e-3, archSvgMaxX - archSvgMinX);

  const heightScale = svgHeight / ANATOMIC_SVG_VIEW_H;
  const availWidth = Math.max(1, rowWidth - 2 * paddingX);
  const fitScale = availWidth / archWidthSvg;
  const scale = options?.pxPerSvgUnit ?? Math.min(heightScale, fitScale);
  const pxPerMm = ANATOMIC_SVG_UNITS_PER_MM * scale;

  const archWidthPx = archWidthSvg * scale;
  const originX = (rowWidth - archWidthPx) / 2 - archSvgMinX * scale;
  const translateY = (svgHeight - ANATOMIC_SVG_VIEW_H * scale) / 2 - ANATOMIC_SVG_VIEW_Y * scale;

  const toPx = (offsetSvg: number, xSvg: number, ySvg: number): DepthPoint => ({
    x: originX + (offsetSvg + xSvg) * scale,
    y: translateY + ySvg * scale,
  });

  // Detect midline index in teeth array for input grid gap alignment.
  let midlineIndex = -1;
  for (let i = 1; i < teeth.length; i += 1) {
    if (isMidlinePair(teeth[i - 1], teeth[i])) {
      midlineIndex = i;
      break;
    }
  }
  const gapSplitIdx = midlineIndex >= 0 ? midlineIndex : Math.floor(teeth.length / 2);

  const placements: AnatomicToothPlacement[] = teeth.map((fdi, i) => {
    const nat = naturalSpecs[i];
    const spec = actualSpecs[i];
    const off = offsetsSvg[i];
    const translateX = originX + off * scale;
    const gridGap = midlineGap > 0 && i >= gapSplitIdx ? midlineGap : 0;
    const gridLeftX = i * TOOTH_COL_WIDTH + gridGap;
    const gridRightX = gridLeftX + TOOTH_COL_WIDTH;

    return {
      fdi,
      colIndex: i,
      toothType: spec.toothType,
      translateX,
      translateY,
      scale,
      pxPerMm,
      centerX: translateX + ANATOMIC_SVG_CENTER_X * scale,
      leftX: translateX + nat.xMin * scale,
      rightX: translateX + nat.xMax * scale,
      gridLeftX,
      gridCenterX: gridLeftX + TOOTH_COL_WIDTH / 2,
      gridRightX,
      cejVertexY: translateY + spec.cejY * scale,
      cejLeft: toPx(off, spec.cejLeft.x, spec.cejLeft.y),
      cejRight: toPx(off, spec.cejRight.x, spec.cejRight.y),
      contactLeft: toPx(off, spec.contactLeft.x, spec.contactLeft.y),
      contactRight: toPx(off, spec.contactRight.x, spec.contactRight.y),
      apicalDir: spec.apicalDir,
    };
  });

  // N + 1 separator boundaries for Decision 1丙 diagonal dashed lines.
  const separators: AnatomicSeparatorBoundary[] = [];
  for (let k = 0; k <= teeth.length; k += 1) {
    const leftFdi = k > 0 ? teeth[k - 1] : null;
    const rightFdi = k < teeth.length ? teeth[k] : null;
    const isMidline = leftFdi !== null && rightFdi !== null && isMidlinePair(leftFdi, rightFdi);

    let toothX: number;
    if (k === 0) {
      toothX = placements[0].leftX;
    } else if (k === teeth.length) {
      toothX = placements[teeth.length - 1].rightX;
    } else {
      const pL = placements[k - 1];
      const pR = placements[k];
      toothX = 0.5 * (pL.contactRight.x + pR.contactLeft.x);
    }

    let gridX: number;
    if (k === 0) {
      gridX = 0;
    } else if (k === teeth.length) {
      gridX = teeth.length * TOOTH_COL_WIDTH + (midlineGap > 0 && teeth.length > gapSplitIdx ? midlineGap : 0);
    } else if (midlineGap > 0 && k === gapSplitIdx) {
      gridX = k * TOOTH_COL_WIDTH + midlineGap / 2;
    } else if (midlineGap > 0 && k > gapSplitIdx) {
      gridX = k * TOOTH_COL_WIDTH + midlineGap;
    } else {
      gridX = k * TOOTH_COL_WIDTH;
    }

    separators.push({
      index: k,
      leftFdi,
      rightFdi,
      isMidline,
      toothX: roundCoord(toothX),
      gridX: roundCoord(gridX),
    });
  }

  return {
    side,
    rowWidth,
    svgHeight,
    scale,
    pxPerMm,
    archLeftX: originX + archSvgMinX * scale,
    archRightX: originX + archSvgMaxX * scale,
    archWidthPx,
    archWidthSvg,
    placements,
    separators,
  };
}

/**
 * Signed-residual polyline intersection solver for proximal GM points B / C.
 * Solves F(y) = y - (y_CEJ(x_outline(y)) + apicalDir * gmMm * S) = 0 along the LUT
 * outer contour, refines brackets with secant/bisection (< 0.005px error), selects the
 * root nearest CEJ on multi-solution bulbous crowns, and falls back safely to crown/apex
 * limit endpoints without NaN or zero-division when GM exceeds contour span.
 */
export function solveGmProximalPointSvg(
  spec: AnatomicToothSideSvg,
  lut: ToothContourLUT,
  side: 'left' | 'right',
  gmMm: number,
  minHalfWidthSvg: number,
): DepthPoint {
  const offsetSvg = spec.apicalDir * gmMm * ANATOMIC_SVG_UNITS_PER_MM;
  const proxCej = side === 'left' ? spec.cejLeft : spec.cejRight;
  const yRef = proxCej.y + offsetSvg;

  const evalTargetY = (xSvg: number): number => {
    if (spec.toothType === 'implant') {
      return spec.cejY + offsetSvg;
    }
    return evalCejArcY(xSvg, spec.cejLeft, spec.cejVertex, spec.cejRight) + offsetSvg;
  };

  const residualAtY = (ySvg: number): number => {
    const xSvg = queryAnatomicContourX(lut, side, ySvg);
    return ySvg - evalTargetY(xSvg);
  };

  const { startIdx, endIdx } = getAnatomicLutSafeIndexRange(lut);
  const roots: number[] = [];

  let prevY = lutIndexToY(lut, startIdx);
  let prevF = residualAtY(prevY);

  if (Math.abs(prevF) < 1e-7) {
    roots.push(prevY);
  }

  for (let k = startIdx + 1; k <= endIdx; k += 1) {
    const curY = lutIndexToY(lut, k);
    const curF = residualAtY(curY);

    if (Math.abs(curF) < 1e-7) {
      roots.push(curY);
    } else if (prevF * curF < 0) {
      // Bracketed zero crossing -> refine via hybrid secant/bisection to < 1e-5 SVG units.
      let a = prevY;
      let fa = prevF;
      let b = curY;
      let fb = curF;
      for (let iter = 0; iter < 8; iter += 1) {
        const denom = fa - fb;
        let mid = Math.abs(denom) > 1e-12 ? a + (fa * (b - a)) / denom : 0.5 * (a + b);
        if (mid <= Math.min(a, b) || mid >= Math.max(a, b)) {
          mid = 0.5 * (a + b);
        }
        const fm = residualAtY(mid);
        if (Math.abs(fm) < 1e-6) {
          a = b = mid;
          break;
        }
        if (fa * fm <= 0) {
          b = mid;
          fb = fm;
        } else {
          a = mid;
          fa = fm;
        }
      }
      roots.push(0.5 * (a + b));
    }

    prevY = curY;
    prevF = curF;
  }

  if (roots.length > 0) {
    let bestY = roots[0];
    let bestDist = Math.abs(bestY - yRef);
    for (let i = 1; i < roots.length; i += 1) {
      const dist = Math.abs(roots[i] - yRef);
      if (dist < bestDist) {
        bestDist = dist;
        bestY = roots[i];
      }
    }
    const xSolved = queryAnatomicContourX(lut, side, bestY, minHalfWidthSvg);
    return { x: xSolved, y: bestY };
  }

  // No root within safe LUT span (extreme hyperplasia or severe recession beyond apex):
  // lock x to the appropriate safe crown/apex limit endpoint while preserving exact depth reading.
  const towardApex = spec.apicalDir * (yRef - spec.cejY) > 0;
  const yEdge = towardApex ? lut.yApexSafeLimit : lut.yCrownLimit;
  const xEdge = queryAnatomicContourX(lut, side, yEdge, minHalfWidthSvg);
  const yFallback = evalTargetY(xEdge);
  return { x: xEdge, y: yFallback };
}

/** Evaluates a single-tooth p=2.8 BAC arc passing strictly through L, A, R. */
export function evalBacY(
  x: number,
  left: DepthPoint,
  center: DepthPoint,
  right: DepthPoint,
  exponent = ANATOMIC_CEJ_EXPONENT,
): number {
  if (x <= center.x) {
    const span = center.x - left.x;
    if (span <= 1e-6) return left.y;
    const u = Math.min(1, Math.max(0, (center.x - x) / span));
    return center.y + (left.y - center.y) * Math.pow(u, exponent);
  }
  const span = right.x - center.x;
  if (span <= 1e-6) return right.y;
  const u = Math.min(1, Math.max(0, (x - center.x) / span));
  return center.y + (right.y - center.y) * Math.pow(u, exponent);
}

function sampleBacHalf(
  from: DepthPoint,
  to: DepthPoint,
  center: DepthPoint,
  prox: DepthPoint,
  samples: number,
  includeStart: boolean,
): DepthPoint[] {
  const pts: DepthPoint[] = [];
  const startK = includeStart ? 0 : 1;
  const span = Math.abs(prox.x - center.x);
  for (let k = startK; k <= samples; k += 1) {
    const t = k / samples;
    const x = from.x + (to.x - from.x) * t;
    const u = span > 1e-6 ? Math.min(1, Math.max(0, Math.abs(x - center.x) / span)) : 1;
    const y = center.y + (prox.y - center.y) * Math.pow(u, ANATOMIC_CEJ_EXPONENT);
    pts.push({ x, y });
  }
  return pts;
}

/** Sample a smooth cubic Hermite segment between p0 and p1 with slopes m0, m1. */
function sampleCubicHermite(
  p0: DepthPoint,
  m0: number,
  p1: DepthPoint,
  m1: number,
  steps: number,
  includeEndpoints: boolean,
): DepthPoint[] {
  const dx = p1.x - p0.x;
  const pts: DepthPoint[] = [];
  const start = includeEndpoints ? 0 : 1;
  const end = includeEndpoints ? steps : steps - 1;
  for (let k = start; k <= end; k += 1) {
    const u = k / steps;
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    pts.push({
      x: p0.x + dx * u,
      y: h00 * p0.y + h10 * dx * m0 + h01 * p1.y + h11 * dx * m1,
    });
  }
  return pts;
}

/** Fritsch-Carlson monotone clamping of Hermite endpoint slopes against chord slope. */
function clampFritschCarlsonSlopes(
  m0Raw: number,
  m1Raw: number,
  chord: number,
): [number, number] {
  if (Math.abs(chord) < 1e-9) return [0, 0];
  let m0 = m0Raw * chord <= 0 ? 0 : m0Raw;
  let m1 = m1Raw * chord <= 0 ? 0 : m1Raw;
  const alpha = m0 / chord;
  const beta = m1 / chord;
  const r2 = alpha * alpha + beta * beta;
  if (r2 > 9) {
    const tau = 3 / Math.sqrt(r2);
    m0 *= tau;
    m1 *= tau;
  }
  return [m0, m1];
}

/**
 * Interproximal GM connection between two adjacent teeth (left.right -> right.left).
 * - Healthy (-2 on both natural/crown sides): direct sharp contact tip, no bridge arc.
 * - Implant adjacent (Decision 7B): low, flat peri-implant papilla (zero arch rise).
 * - Recession: low, smooth Hermite connection, strictly never coronal to contact point;
 *   unilateral recession preserves sharp tip on the healthy contact side.
 */
export function connectAnatomicGmPair(
  leftPlacement: AnatomicToothPlacement,
  leftGm: AnatomicToothGmGeometry,
  rightPlacement: AnatomicToothPlacement,
  rightGm: AnatomicToothGmGeometry,
): AnatomicGmJoinInfo | null {
  if (!leftGm.hasRecordedGm || !rightGm.hasRecordedGm) return null;
  if (!leftGm.allowRightJoin || !rightGm.allowLeftJoin) return null;
  const p0 = leftGm.right;
  const p1 = rightGm.left;
  if (!p0 || !p1) return null;

  const apicalDir = leftPlacement.apicalDir;
  const pxPerMm = leftPlacement.pxPerMm;
  const a0 = apicalDir * p0.y;
  const a1 = apicalDir * p1.y;
  const aCpL = apicalDir * leftPlacement.contactRight.y;
  const aCpR = apicalDir * rightPlacement.contactLeft.y;
  // More apical of the two adjacent contact points (strict ceiling for bilateral recession).
  const aContactStrict = Math.max(aCpL, aCpR);
  const contactCeilingY = apicalDir * aContactStrict;

  const contactEps = 0.02 * pxPerMm;
  const leftAtContact = a0 <= aCpL + contactEps;
  const rightAtContact = a1 <= aCpR + contactEps;
  const dx = p1.x - p0.x;

  // Decision 7B: implant adjacent -> flat/low peri-implant papilla.
  const isImplantPair =
    leftPlacement.toothType === 'implant' || rightPlacement.toothType === 'implant';
  if (isImplantPair) {
    if (dx <= 1e-4) {
      return {
        leftFdi: leftPlacement.fdi,
        rightFdi: rightPlacement.fdi,
        kind: 'implant-flat',
        points: Math.hypot(dx, p1.y - p0.y) <= 1e-3 ? [] : [p1],
        contactCeilingY,
      };
    }
    const chordA = (a1 - a0) / dx;
    const rawMa0 = leftPlacement.toothType === 'implant' ? 0 : 0.25 * apicalDir * (leftGm.slopeRight ?? 0);
    const rawMa1 = rightPlacement.toothType === 'implant' ? 0 : 0.25 * apicalDir * (rightGm.slopeLeft ?? 0);
    const [ma0, ma1] = clampFritschCarlsonSlopes(rawMa0, rawMa1, chordA);
    const pts = sampleCubicHermite(p0, apicalDir * ma0, p1, apicalDir * ma1, JOIN_SAMPLES, false);
    return {
      leftFdi: leftPlacement.fdi,
      rightFdi: rightPlacement.fdi,
      kind: 'implant-flat',
      points: pts,
      contactCeilingY,
    };
  }

  // Healthy (-2 on both sides): sharp papilla at contact, zero bridge curve.
  if (leftAtContact && rightAtContact) {
    return {
      leftFdi: leftPlacement.fdi,
      rightFdi: rightPlacement.fdi,
      kind: 'contact-tip',
      points: [],
      contactCeilingY,
    };
  }

  if (dx <= 1e-4) {
    return {
      leftFdi: leftPlacement.fdi,
      rightFdi: rightPlacement.fdi,
      kind: 'recession',
      points: [],
      contactCeilingY,
    };
  }

  // Recession: low smooth Hermite join, never coronal to contact point.
  const distToContact = Math.max(0, Math.min(a0, a1) - aContactStrict);
  const cap =
    leftAtContact || rightAtContact
      ? 0
      : Math.min(0.25 * pxPerMm, 0.2 * dx, 0.5 * distToContact);

  let ma0 = apicalDir * (leftGm.slopeRight ?? 0);
  let ma1 = apicalDir * (rightGm.slopeLeft ?? 0);
  if (leftAtContact) ma0 = Math.max(ma0, 0);
  if (rightAtContact) ma1 = Math.min(ma1, 0);

  const chordA = (a1 - a0) / dx;
  const aCeil = Math.min(a0, a1) - cap;

  if (cap <= 1e-9) {
    // At least one side at contact or near contact -> strictly monotone between a0 and a1
    // (preserves contact-side tip and guarantees zero coronal overshoot above contact).
    [ma0, ma1] = clampFritschCarlsonSlopes(ma0, ma1, chordA);
  } else {
    // Bilateral recession: limit coronal arch rise to <= cap (matching draw30.py) and
    // verify the entire curve stays >= aCeil (>= aContactStrict).
    const rise = ((ma1 - ma0) * dx) / 8;
    if (rise > cap && rise > 0) {
      const s = cap / rise;
      ma0 *= s;
      ma1 *= s;
    }
    const minSampleA = (scaleFactor: number): number => {
      const sm0 = ma0 * scaleFactor;
      const sm1 = ma1 * scaleFactor;
      let minA = Math.min(a0, a1);
      for (let k = 1; k < JOIN_SAMPLES; k += 1) {
        const u = k / JOIN_SAMPLES;
        const u2 = u * u;
        const u3 = u2 * u;
        const a =
          (2 * u3 - 3 * u2 + 1) * a0 +
          (u3 - 2 * u2 + u) * dx * sm0 +
          (-2 * u3 + 3 * u2) * a1 +
          (u3 - u2) * dx * sm1;
        if (a < minA) minA = a;
      }
      return minA;
    };
    if (minSampleA(1) < aCeil) {
      let lo = 0;
      let hi = 1;
      for (let iter = 0; iter < 8; iter += 1) {
        const mid = 0.5 * (lo + hi);
        if (minSampleA(mid) >= aCeil) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      ma0 *= lo;
      ma1 *= lo;
    }
  }

  const pts = sampleCubicHermite(p0, apicalDir * ma0, p1, apicalDir * ma1, JOIN_SAMPLES, false).map(
    (pt) => {
      const a = apicalDir * pt.y;
      if (a < aCeil) {
        return { x: pt.x, y: apicalDir * aCeil };
      }
      return pt;
    },
  );

  return {
    leftFdi: leftPlacement.fdi,
    rightFdi: rightPlacement.fdi,
    kind: 'recession',
    points: pts,
    contactCeilingY,
  };
}

/** Binary-search evaluation of an X-monotone polyline at x (returns null outside its X span). */
function evalPolylineY(poly: readonly DepthPoint[], x: number, eps = 1e-4): number | null {
  const n = poly.length;
  if (n === 0) return null;
  if (x < poly[0].x - eps || x > poly[n - 1].x + eps) return null;
  if (n === 1 || x <= poly[0].x) return poly[0].y;
  if (x >= poly[n - 1].x) return poly[n - 1].y;

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (poly[mid].x <= x) lo = mid;
    else hi = mid;
  }
  const p0 = poly[lo];
  const p1 = poly[hi];
  const dx = p1.x - p0.x;
  if (dx <= 1e-9) return 0.5 * (p0.y + p1.y);
  return p0.y + ((p1.y - p0.y) * (x - p0.x)) / dx;
}

/** Evaluates a list of disjoint X-monotone polylines at x. */
function evalSegmentListY(segments: readonly (readonly DepthPoint[])[], x: number): number | null {
  for (const seg of segments) {
    const y = evalPolylineY(seg, x);
    if (y !== null) return y;
  }
  return null;
}

/**
 * Compute single-tooth GM geometry (3-point residual intersection + BAC p=2.8 arc +
 * degradation when central or proximal sites are missing + implicit GM=0 baseline for pure PD).
 */
export function computeAnatomicToothGm(
  placement: AnatomicToothPlacement,
  spec: AnatomicToothSideSvg,
  lut: ToothContourLUT,
  data: ToothData,
  side: 'buccal' | 'lingual',
): AnatomicToothGmGeometry {
  const isExcluded =
    data.tooth_type === 'missing' ||
    data.tooth_type === 'bridge' ||
    data.tooth_type === 'removable';

  const toPx = (xSvg: number, ySvg: number): DepthPoint => ({
    x: placement.translateX + xSvg * placement.scale,
    y: placement.translateY + ySvg * placement.scale,
  });

  const effectiveCenterDefault: DepthPoint = { x: placement.centerX, y: placement.cejVertexY };
  const effectiveLeftDefault = placement.cejLeft;
  const effectiveRightDefault = placement.cejRight;

  // Default CEJ reference curve for implicit GM=0 (pure PD, Decision 8A).
  const cejRefCurve =
    spec.toothType === 'implant'
      ? [effectiveLeftDefault, effectiveCenterDefault, effectiveRightDefault]
      : [
          ...sampleBacHalf(
            effectiveLeftDefault,
            effectiveCenterDefault,
            effectiveCenterDefault,
            effectiveLeftDefault,
            BAC_HALF_SAMPLES,
            true,
          ),
          ...sampleBacHalf(
            effectiveCenterDefault,
            effectiveRightDefault,
            effectiveCenterDefault,
            effectiveRightDefault,
            BAC_HALF_SAMPLES,
            false,
          ),
        ];

  if (isExcluded) {
    return {
      fdi: placement.fdi,
      toothType: data.tooth_type,
      hasRecordedGm: false,
      left: null,
      center: null,
      right: null,
      effectiveLeft: effectiveLeftDefault,
      effectiveCenter: effectiveCenterDefault,
      effectiveRight: effectiveRightDefault,
      slopeLeft: null,
      slopeRight: null,
      allowLeftJoin: false,
      allowRightJoin: false,
      gmCurve: [],
      effectiveGmCurve: cejRefCurve,
    };
  }

  const recVals = side === 'buccal' ? data.recession_buccal : data.recession_lingual;
  const order = siteDisplayOrder(placement.fdi);
  const gmLeftMm = recVals[order[0]];
  const gmMidMm = recVals[order[1]];
  const gmRightMm = recVals[order[2]];

  const hasRecordedGm = gmLeftMm != null || gmMidMm != null || gmRightMm != null;
  const minHalfWidthSvg = ANATOMIC_MIN_HALF_WIDTH_PX / Math.max(placement.scale, 1e-3);

  const left: DepthPoint | null =
    gmLeftMm != null
      ? (() => {
          const pt = solveGmProximalPointSvg(spec, lut, 'left', gmLeftMm, minHalfWidthSvg);
          return toPx(pt.x, pt.y);
        })()
      : null;

  const center: DepthPoint | null =
    gmMidMm != null
      ? {
          x: placement.centerX,
          y: placement.cejVertexY + placement.apicalDir * gmMidMm * placement.pxPerMm,
        }
      : null;

  const right: DepthPoint | null =
    gmRightMm != null
      ? (() => {
          const pt = solveGmProximalPointSvg(spec, lut, 'right', gmRightMm, minHalfWidthSvg);
          return toPx(pt.x, pt.y);
        })()
      : null;

  const effectiveLeft = left ?? effectiveLeftDefault;
  const effectiveCenter = center ?? effectiveCenterDefault;
  const effectiveRight = right ?? effectiveRightDefault;

  // Build actual GM curve according to degradation matrix (v2 Section 9 / v3 Section 4.9).
  let gmCurve: DepthPoint[] = [];
  let slopeLeft: number | null = null;
  let slopeRight: number | null = null;
  let allowLeftJoin = false;
  let allowRightJoin = false;

  if (hasRecordedGm) {
    if (left && center && right) {
      // Full 3-point BAC p=2.8 arc (honors Decision 9A: faithful reverse arc if data contradicts convexity).
      gmCurve = [
        ...sampleBacHalf(left, center, center, left, BAC_HALF_SAMPLES, true),
        ...sampleBacHalf(center, right, center, right, BAC_HALF_SAMPLES, false),
      ];
      const wL = center.x - left.x;
      const wR = right.x - center.x;
      slopeLeft = wL > 1e-6 ? (-ANATOMIC_CEJ_EXPONENT * (left.y - center.y)) / wL : 0;
      slopeRight = wR > 1e-6 ? (ANATOMIC_CEJ_EXPONENT * (right.y - center.y)) / wR : 0;
      allowLeftJoin = true;
      allowRightJoin = true;
    } else if (!center && left && right) {
      // Missing central A -> linear B-C degradation, NO papilla tips on either side.
      const steps = 16;
      for (let k = 0; k <= steps; k += 1) {
        const t = k / steps;
        gmCurve.push({
          x: left.x + (right.x - left.x) * t,
          y: left.y + (right.y - left.y) * t,
        });
      }
      allowLeftJoin = false;
      allowRightJoin = false;
    } else if (center && left && !right) {
      // Missing right proximal -> intact left half-arc, right free end.
      gmCurve = sampleBacHalf(left, center, center, left, BAC_HALF_SAMPLES, true);
      const wL = center.x - left.x;
      slopeLeft = wL > 1e-6 ? (-ANATOMIC_CEJ_EXPONENT * (left.y - center.y)) / wL : 0;
      allowLeftJoin = true;
      allowRightJoin = false;
    } else if (center && right && !left) {
      // Missing left proximal -> intact right half-arc, left free end.
      gmCurve = sampleBacHalf(center, right, center, right, BAC_HALF_SAMPLES, true);
      const wR = right.x - center.x;
      slopeRight = wR > 1e-6 ? (ANATOMIC_CEJ_EXPONENT * (right.y - center.y)) / wR : 0;
      allowLeftJoin = false;
      allowRightJoin = true;
    }
  }

  // Effective GM curve for PD reference: tracks recorded GM curve where present,
  // falling back to implicit GM=0 CEJ arc on unrecorded sites.
  let effectiveGmCurve: DepthPoint[];
  if (gmCurve.length >= 2 && left && center && right) {
    effectiveGmCurve = gmCurve;
  } else if (gmCurve.length >= 2 && !center && left && right) {
    effectiveGmCurve = gmCurve;
  } else {
    effectiveGmCurve = [
      ...sampleBacHalf(
        effectiveLeft,
        effectiveCenter,
        effectiveCenter,
        effectiveLeft,
        BAC_HALF_SAMPLES,
        true,
      ),
      ...sampleBacHalf(
        effectiveCenter,
        effectiveRight,
        effectiveCenter,
        effectiveRight,
        BAC_HALF_SAMPLES,
        false,
      ),
    ];
  }

  return {
    fdi: placement.fdi,
    toothType: data.tooth_type,
    hasRecordedGm,
    left,
    center,
    right,
    effectiveLeft,
    effectiveCenter:
      !center && left && right
        ? { x: placement.centerX, y: 0.5 * (left.y + right.y) }
        : effectiveCenter,
    effectiveRight,
    slopeLeft,
    slopeRight,
    allowLeftJoin,
    allowRightJoin,
    gmCurve,
    effectiveGmCurve,
  };
}

/** Compute single-tooth PD 3-point positions on root outer contour (with safe apex truncation). */
export function computeAnatomicToothPd(
  placement: AnatomicToothPlacement,
  lut: ToothContourLUT,
  gm: AnatomicToothGmGeometry,
  data: ToothData,
  side: 'buccal' | 'lingual',
): AnatomicToothPdGeometry {
  const isExcluded =
    data.tooth_type === 'missing' ||
    data.tooth_type === 'bridge' ||
    data.tooth_type === 'removable';

  if (isExcluded) {
    return {
      fdi: placement.fdi,
      hasRecordedPd: false,
      left: null,
      center: null,
      right: null,
      pdMm: [null, null, null],
      slopeLeft: null,
      slopeRight: null,
      allowLeftJoin: false,
      allowRightJoin: false,
    };
  }

  const pdVals = side === 'buccal' ? data.probing_depth_buccal : data.probing_depth_lingual;
  const order = siteDisplayOrder(placement.fdi);
  const pdL = pdVals[order[0]];
  const pdM = pdVals[order[1]];
  const pdR = pdVals[order[2]];
  const hasRecordedPd = pdL != null || pdM != null || pdR != null;

  if (!hasRecordedPd) {
    return {
      fdi: placement.fdi,
      hasRecordedPd: false,
      left: null,
      center: null,
      right: null,
      pdMm: [null, null, null],
      slopeLeft: null,
      slopeRight: null,
      allowLeftJoin: false,
      allowRightJoin: false,
    };
  }

  const minHalfWidthSvg = ANATOMIC_MIN_HALF_WIDTH_PX / Math.max(placement.scale, 1e-3);

  const solveProxPd = (
    sideDir: 'left' | 'right',
    gmBase: DepthPoint,
    pdMm: number,
  ): DepthPoint => {
    const safePd = Math.max(0, pdMm);
    const yPx = gmBase.y + placement.apicalDir * safePd * placement.pxPerMm;
    const ySvg = (yPx - placement.translateY) / placement.scale;
    const xSvg = queryAnatomicContourX(lut, sideDir, ySvg, minHalfWidthSvg);
    return {
      x: placement.translateX + xSvg * placement.scale,
      y: yPx,
    };
  };

  const left = pdL != null ? solveProxPd('left', gm.effectiveLeft, pdL) : null;
  const center =
    pdM != null
      ? {
          x: placement.centerX,
          y: gm.effectiveCenter.y + placement.apicalDir * Math.max(0, pdM) * placement.pxPerMm,
        }
      : null;
  const right = pdR != null ? solveProxPd('right', gm.effectiveRight, pdR) : null;

  // Endpoint slopes dy/dx from parametric GM-arc offset (draw30.py):
  // y(u) = A.y + ((proxGm.y - A.y) + apicalDir * (pdProx - pdMid) * pxPerMm) * u^2.8 + apicalDir * pdMid * pxPerMm
  // dy/dx|_{u=1} = 2.8 * ((proxGm.y - A.y) + apicalDir * (pdProx - pdMid) * pxPerMm) / (proxPd.x - A.x)
  let slopeLeft: number | null = null;
  let slopeRight: number | null = null;
  let allowLeftJoin = false;
  let allowRightJoin = false;

  if (center && left && pdM != null && pdL != null) {
    const dxL = left.x - center.x; // negative
    const deltaY =
      gm.effectiveLeft.y -
      gm.effectiveCenter.y +
      placement.apicalDir * (Math.max(0, pdL) - Math.max(0, pdM)) * placement.pxPerMm;
    slopeLeft = Math.abs(dxL) > 1e-6 ? (ANATOMIC_CEJ_EXPONENT * deltaY) / dxL : 0;
    allowLeftJoin = true;
  }
  if (center && right && pdM != null && pdR != null) {
    const dxR = right.x - center.x; // positive
    const deltaY =
      gm.effectiveRight.y -
      gm.effectiveCenter.y +
      placement.apicalDir * (Math.max(0, pdR) - Math.max(0, pdM)) * placement.pxPerMm;
    slopeRight = Math.abs(dxR) > 1e-6 ? (ANATOMIC_CEJ_EXPONENT * deltaY) / dxR : 0;
    allowRightJoin = true;
  }

  return {
    fdi: placement.fdi,
    hasRecordedPd,
    left,
    center,
    right,
    pdMm: [pdL, pdM, pdR],
    slopeLeft,
    slopeRight,
    allowLeftJoin,
    allowRightJoin,
  };
}

/**
 * Cross-tooth PD smooth connection using Fritsch-Carlson monotone-limited Hermite
 * (zero overshoot on isolated deep pockets, clamped against GM non-crossing invariant).
 */
export function connectAnatomicPdPair(
  leftPlacement: AnatomicToothPlacement,
  leftPd: AnatomicToothPdGeometry,
  rightPd: AnatomicToothPdGeometry,
  evalGmBoundY: (x: number) => number | null,
): { points: DepthPoint[]; clampHits: number } | null {
  if (!leftPd.allowRightJoin || !rightPd.allowLeftJoin) return null;
  const p0 = leftPd.right;
  const p1 = rightPd.left;
  if (!p0 || !p1) return null;

  const dx = p1.x - p0.x;
  if (dx <= 1e-4) return { points: [], clampHits: 0 };

  const chord = (p1.y - p0.y) / dx;
  const [m0, m1] = clampFritschCarlsonSlopes(
    leftPd.slopeRight ?? 0,
    rightPd.slopeLeft ?? 0,
    chord,
  );
  const apicalDir = leftPlacement.apicalDir;
  let clampHits = 0;

  const points = sampleCubicHermite(p0, m0, p1, m1, PD_CROSS_SAMPLES, false).map((pt) => {
    const gmY = evalGmBoundY(pt.x);
    if (gmY !== null && apicalDir * (pt.y - gmY) < 0) {
      clampHits += 1;
      return { x: pt.x, y: gmY };
    }
    return pt;
  });

  return { points, clampHits };
}

function computePchipEndpointSlope(h0: number, h1: number, d0: number, d1: number): number {
  let m = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
  if (Math.sign(m) !== Math.sign(d0)) {
    m = 0;
  } else if (Math.abs(m) > Math.abs(3 * d0)) {
    m = 3 * d0;
  }
  return m;
}

function computePchipSlopes(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  if (n < 2) return new Array(n).fill(0);
  const h: number[] = [];
  const delta: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const dx = xs[i + 1] - xs[i];
    h.push(dx);
    delta.push(dx > 1e-9 ? (ys[i + 1] - ys[i]) / dx : 0);
  }
  if (n === 2) return [delta[0], delta[0]];

  const m = new Array<number>(n).fill(0);
  m[0] = computePchipEndpointSlope(h[0], h[1], delta[0], delta[1]);
  m[n - 1] = computePchipEndpointSlope(h[n - 2], h[n - 3], delta[n - 2], delta[n - 3]);
  for (let i = 1; i < n - 1; i += 1) {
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

function roundApicalBound(v: number, apicalDir: 1 | -1): number {
  const scaled = v * 10000;
  const rounded = apicalDir > 0 ? Math.ceil(scaled) / 10000 : Math.floor(scaled) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundSegment(pts: readonly DepthPoint[]): DepthPoint[] {
  return pts.map((p) => ({ x: roundCoord(p.x), y: roundCoord(p.y) }));
}

function roundSegmentClampedApical(
  pts: readonly DepthPoint[],
  apicalDir: 1 | -1,
  boundSegments: readonly (readonly DepthPoint[])[],
): DepthPoint[] {
  return pts.map((p) => {
    const rx = roundCoord(p.x);
    let ry = roundCoord(p.y);
    const boundY = evalSegmentListY(boundSegments, rx);
    if (boundY !== null && apicalDir * (ry - boundY) < 0) {
      ry = roundApicalBound(boundY, apicalDir);
    }
    return { x: rx, y: ry };
  });
}

/**
 * Main pure geometric engine entry point for anatomic mode.
 * Computes unified row layout, separator boundaries, CEJ arcs, GM curves (with
 * healthy contact tips, recession connections, implant flattening, and bridge dashed
 * mucosal lines), PD curves (parametric GM-arc offset + cross-tooth Fritsch-Carlson
 * Hermite + non-crossing clamp), synchronized curved depthFills, KTW full-curve clamp,
 * contour-aligned BOP/SUP/PI markers (Decision 10B), and furcation markers.
 *
 * All geometry is computed completely independently of `visibleItems`; visibility
 * filtering is applied only to the returned overlay arrays.
 */
export function buildAnatomicArchGeometry(
  teeth: readonly number[],
  chartData: ChartData,
  side: 'buccal' | 'lingual',
  options?: AnatomicLayoutOptions,
): AnatomicArchGeometry {
  const invertLingual = options?.invertLingual ?? false;
  const visible = new Set(normalizeVisibleItems(options?.visibleItems));
  const layout = layoutAnatomicArchRow(teeth, chartData, side, options);
  const n = teeth.length;

  const specs: AnatomicToothSideSvg[] = [];
  const luts: ToothContourLUT[] = [];
  const dataList: ToothData[] = [];

  for (let i = 0; i < n; i += 1) {
    const fdi = teeth[i];
    const data = chartData[String(fdi)] ?? createDefaultToothData();
    dataList.push(data);
    const spec =
      getAnatomicToothSideSvg(fdi, side, data.tooth_type, invertLingual) ??
      getAnatomicToothSideSvg(fdi, side, 'natural', invertLingual)!;
    specs.push(spec);
    const lut =
      getAnatomicContourLut(fdi, side, data.tooth_type, invertLingual) ??
      getAnatomicContourLut(fdi, side, 'natural', invertLingual)!;
    luts.push(lut);
  }

  // 1. CEJ render items (independent per tooth)
  const cejItems: AnatomicCejRenderItem[] = layout.placements.map((pl, i) => {
    const spec = specs[i];
    if (!spec.cejPath) {
      return { fdi: pl.fdi, toothType: pl.toothType, localPath: null, points: [] };
    }
    const pts: DepthPoint[] = [];
    if (spec.toothType === 'implant') {
      pts.push({ x: roundCoord(pl.cejLeft.x), y: roundCoord(pl.cejLeft.y) });
      pts.push({ x: roundCoord(pl.cejRight.x), y: roundCoord(pl.cejRight.y) });
    } else {
      const cejV = { x: pl.centerX, y: pl.cejVertexY };
      const raw = [
        ...sampleBacHalf(pl.cejLeft, cejV, cejV, pl.cejLeft, 16, true),
        ...sampleBacHalf(cejV, pl.cejRight, cejV, pl.cejRight, 16, false),
      ];
      for (const p of raw) pts.push({ x: roundCoord(p.x), y: roundCoord(p.y) });
    }
    return {
      fdi: pl.fdi,
      toothType: pl.toothType,
      localPath: spec.cejPath,
      points: pts,
    };
  });

  // 2. Per-tooth GM geometry
  const toothGm: AnatomicToothGmGeometry[] = layout.placements.map((pl, i) =>
    computeAnatomicToothGm(pl, specs[i], luts[i], dataList[i], side),
  );

  // 3. Assemble continuous GM solid polylines + interproximal joins + effective GM envelope
  const rawGmSegments: DepthPoint[][] = [];
  const gmJoins: AnatomicGmJoinInfo[] = [];
  const effectiveGmSegments: DepthPoint[][] = [];

  let curGmSeg: DepthPoint[] = [];
  let curEffSeg: DepthPoint[] = [];

  const flushGm = () => {
    if (curGmSeg.length >= 2) rawGmSegments.push(curGmSeg);
    curGmSeg = [];
  };
  const flushEff = () => {
    if (curEffSeg.length >= 2) effectiveGmSegments.push(curEffSeg);
    curEffSeg = [];
  };

  for (let i = 0; i < n; i += 1) {
    const gm = toothGm[i];
    const data = dataList[i];
    const isExcluded =
      data.tooth_type === 'missing' ||
      data.tooth_type === 'bridge' ||
      data.tooth_type === 'removable';

    // Actual GM solid segments
    if (!gm.hasRecordedGm || gm.gmCurve.length < 2) {
      flushGm();
    } else {
      if (curGmSeg.length > 0 && i > 0) {
        const join = connectAnatomicGmPair(
          layout.placements[i - 1],
          toothGm[i - 1],
          layout.placements[i],
          gm,
        );
        if (join) {
          gmJoins.push(join);
          for (const pt of join.points) curGmSeg.push(pt);
          // Avoid duplicate start point if contact points coincide
          const last = curGmSeg[curGmSeg.length - 1];
          const first = gm.gmCurve[0];
          const startIdx = Math.hypot(first.x - last.x, first.y - last.y) < 1e-3 ? 1 : 0;
          for (let k = startIdx; k < gm.gmCurve.length; k += 1) curGmSeg.push(gm.gmCurve[k]);
        } else {
          flushGm();
          curGmSeg = [...gm.gmCurve];
        }
      } else {
        curGmSeg = [...gm.gmCurve];
      }
    }

    // Effective GM segments (actual GM when recorded, else implicit GM=0 CEJ arc for non-excluded teeth)
    if (isExcluded) {
      flushEff();
    } else {
      if (curEffSeg.length > 0 && i > 0) {
        // Use actual join if both teeth had recorded GM and joined, otherwise linear bridge between effective endpoints
        const prevGm = toothGm[i - 1];
        const join =
          prevGm.hasRecordedGm && gm.hasRecordedGm
            ? gmJoins.find(
                (j) =>
                  j.leftFdi === layout.placements[i - 1].fdi &&
                  j.rightFdi === layout.placements[i].fdi,
              )
            : undefined;
        if (join) {
          for (const pt of join.points) curEffSeg.push(pt);
        } else {
          const p0 = curEffSeg[curEffSeg.length - 1];
          const p1 = gm.effectiveGmCurve[0];
          if (p1.x > p0.x + 1e-3) {
            curEffSeg.push({ x: 0.5 * (p0.x + p1.x), y: 0.5 * (p0.y + p1.y) });
          }
        }
        const last = curEffSeg[curEffSeg.length - 1];
        const first = gm.effectiveGmCurve[0];
        const startIdx = Math.hypot(first.x - last.x, first.y - last.y) < 1e-3 ? 1 : 0;
        for (let k = startIdx; k < gm.effectiveGmCurve.length; k += 1) {
          curEffSeg.push(gm.effectiveGmCurve[k]);
        }
      } else {
        curEffSeg = [...gm.effectiveGmCurve];
      }
    }
  }
  flushGm();
  flushEff();

  // 4. Bridge pontic dashed mucosal reference lines (Decision 6B)
  const rawBridgeGmSegments: DepthPoint[][] = [];
  let idx = 0;
  while (idx < n) {
    if (dataList[idx].tooth_type === 'bridge') {
      const start = idx;
      while (idx < n && dataList[idx].tooth_type === 'bridge') idx += 1;
      const end = idx - 1;
      const leftAbutment = start > 0 ? toothGm[start - 1] : null;
      const rightAbutment = end < n - 1 ? toothGm[end + 1] : null;
      const pL = leftAbutment?.hasRecordedGm ? leftAbutment.right : null;
      const pR = rightAbutment?.hasRecordedGm ? rightAbutment.left : null;

      if (pL && pR && pR.x > pL.x) {
        // Gentle flat-tangent cubic Hermite mucosal reference line across pontic(s)
        rawBridgeGmSegments.push(sampleCubicHermite(pL, 0, pR, 0, BRIDGE_SAMPLES, true));
      } else if (pL && !pR) {
        const farX = layout.placements[end].contactRight.x;
        if (farX > pL.x) {
          rawBridgeGmSegments.push([pL, { x: farX, y: pL.y }]);
        }
      } else if (!pL && pR) {
        const farX = layout.placements[start].contactLeft.x;
        if (pR.x > farX) {
          rawBridgeGmSegments.push([{ x: farX, y: pR.y }, pR]);
        }
      }
    } else {
      idx += 1;
    }
  }

  // 5. Per-tooth PD geometry + intra-tooth parametric GM-arc offset + cross-tooth FC Hermite + depthFills
  const toothPd: AnatomicToothPdGeometry[] = layout.placements.map((pl, i) =>
    computeAnatomicToothPd(pl, luts[i], toothGm[i], dataList[i], side),
  );

  const evalEffectiveGmY = (x: number): number | null => evalSegmentListY(effectiveGmSegments, x);
  const evalActualGmY = (x: number): number | null => evalSegmentListY(rawGmSegments, x);
  const evalStrictGmY = (x: number, apicalDir: 1 | -1): number | null => {
    const eff = evalEffectiveGmY(x);
    const act = evalActualGmY(x);
    if (eff !== null && act !== null) {
      return apicalDir > 0 ? Math.max(eff, act) : Math.min(eff, act);
    }
    return act ?? eff;
  };

  const rawPdSegments: DepthPoint[][] = [];
  const rawDepthFills: DepthFillSegment[] = [];
  let pdNonCrossingClampHits = 0;

  interface ActivePdRun {
    pdPts: DepthPoint[];
    siteStops: Array<{ x: number; pdMm: number; bop: boolean }>;
  }
  let curPdRun: ActivePdRun | null = null;
  let prevPdToothIdx = -1;

  const flushPdRun = () => {
    if (!curPdRun || curPdRun.pdPts.length < 2) {
      curPdRun = null;
      prevPdToothIdx = -1;
      return;
    }
    const pdPts = curPdRun.pdPts;
    rawPdSegments.push(pdPts);

    // Build synchronized curved depthFill polygon between effective GM and PD
    const xStart = pdPts[0].x;
    const xEnd = pdPts[pdPts.length - 1].x;
    const span = xEnd - xStart;
    if (span > 1e-4 && curPdRun.siteStops.length > 0) {
      const upperBoundary: DepthPoint[] = [];
      for (const p of pdPts) {
        const gmY = evalEffectiveGmY(p.x) ?? p.y;
        upperBoundary.push({ x: roundCoord(p.x), y: roundCoord(gmY) });
      }
      const lowerBoundary: DepthPoint[] = [];
      for (let k = pdPts.length - 1; k >= 0; k -= 1) {
        lowerBoundary.push({ x: roundCoord(pdPts[k].x), y: roundCoord(pdPts[k].y) });
      }
      const stops: DepthFillStop[] = curPdRun.siteStops.map((s) => ({
        offset: round4(Math.max(0, Math.min(1, (s.x - xStart) / span))),
        ...getPdSeverityStop(s.pdMm, s.bop),
      }));
      rawDepthFills.push({
        points: [...upperBoundary, ...lowerBoundary],
        stops,
      });
    }

    curPdRun = null;
    prevPdToothIdx = -1;
  };

  for (let i = 0; i < n; i += 1) {
    const pl = layout.placements[i];
    const gm = toothGm[i];
    const pd = toothPd[i];
    const data = dataList[i];

    if (!pd.hasRecordedPd) {
      flushPdRun();
      continue;
    }

    const order = siteDisplayOrder(pl.fdi);
    const sideBop = side === 'buccal' ? data.bleeding_buccal : data.bleeding_lingual;
    const bopVisible = visible.has('bop');
    const bopAt = (pos: 0 | 1 | 2) => bopVisible && Boolean(sideBop?.[order[pos]]);
    const apicalDir = pl.apicalDir;

    // Sample intra-tooth PD curve with parametric GM-arc offset + non-crossing safety clamp.
    const toothPts: DepthPoint[] = [];
    const toothSites: Array<{ x: number; pdMm: number; bop: boolean }> = [];

    const clampPoint = (x: number, yRaw: number): DepthPoint => {
      const gmY = evalStrictGmY(x, apicalDir);
      if (gmY !== null && apicalDir * (yRaw - gmY) < 0) {
        pdNonCrossingClampHits += 1;
        return { x, y: gmY };
      }
      return { x, y: yRaw };
    };

    const sampleParametricHalf = (
      sideDir: 'left' | 'right',
      proxGm: DepthPoint,
      proxPd: DepthPoint,
      pdMidMm: number,
      pdProxMm: number,
      includeCenter: boolean,
    ): DepthPoint[] => {
      const pts: DepthPoint[] = [];
      const dMid = Math.max(0, pdMidMm);
      const dProx = Math.max(0, pdProxMm);
      for (let k = 0; k <= PD_HALF_SAMPLES; k += 1) {
        const u = k / PD_HALF_SAMPLES;
        const x = gm.effectiveCenter.x + u * (proxPd.x - gm.effectiveCenter.x);
        const xGm = gm.effectiveCenter.x + u * (proxGm.x - gm.effectiveCenter.x);
        const yGmParam = evalBacY(xGm, gm.effectiveLeft, gm.effectiveCenter, gm.effectiveRight);
        const dMm = dMid + (dProx - dMid) * Math.pow(u, ANATOMIC_CEJ_EXPONENT);
        const yRaw = yGmParam + apicalDir * dMm * pl.pxPerMm;
        pts.push(clampPoint(x, yRaw));
      }
      if (sideDir === 'left') {
        pts.reverse();
        if (!includeCenter) pts.pop();
      } else if (!includeCenter) {
        pts.shift();
      }
      return pts;
    };

    if (pd.left && pd.center && pd.right && pd.pdMm[0] != null && pd.pdMm[1] != null && pd.pdMm[2] != null) {
      toothPts.push(
        ...sampleParametricHalf('left', gm.effectiveLeft, pd.left, pd.pdMm[1], pd.pdMm[0], true),
        ...sampleParametricHalf('right', gm.effectiveRight, pd.right, pd.pdMm[1], pd.pdMm[2], false),
      );
      toothSites.push(
        { x: pd.left.x, pdMm: Math.max(0, pd.pdMm[0]), bop: bopAt(0) },
        { x: pd.center.x, pdMm: Math.max(0, pd.pdMm[1]), bop: bopAt(1) },
        { x: pd.right.x, pdMm: Math.max(0, pd.pdMm[2]), bop: bopAt(2) },
      );
    } else if (!pd.center && pd.left && pd.right && pd.pdMm[0] != null && pd.pdMm[2] != null) {
      // Missing central PD -> linear degradation, no cross-tooth extrapolation.
      const steps = 16;
      for (let k = 0; k <= steps; k += 1) {
        const t = k / steps;
        const x = pd.left.x + (pd.right.x - pd.left.x) * t;
        const yRaw = pd.left.y + (pd.right.y - pd.left.y) * t;
        toothPts.push(clampPoint(x, yRaw));
      }
      toothSites.push(
        { x: pd.left.x, pdMm: Math.max(0, pd.pdMm[0]), bop: bopAt(0) },
        { x: pd.right.x, pdMm: Math.max(0, pd.pdMm[2]), bop: bopAt(2) },
      );
    } else if (pd.center && pd.left && !pd.right && pd.pdMm[0] != null && pd.pdMm[1] != null) {
      toothPts.push(
        ...sampleParametricHalf('left', gm.effectiveLeft, pd.left, pd.pdMm[1], pd.pdMm[0], true),
      );
      toothSites.push(
        { x: pd.left.x, pdMm: Math.max(0, pd.pdMm[0]), bop: bopAt(0) },
        { x: pd.center.x, pdMm: Math.max(0, pd.pdMm[1]), bop: bopAt(1) },
      );
    } else if (pd.center && pd.right && !pd.left && pd.pdMm[1] != null && pd.pdMm[2] != null) {
      toothPts.push(
        ...sampleParametricHalf('right', gm.effectiveRight, pd.right, pd.pdMm[1], pd.pdMm[2], true),
      );
      toothSites.push(
        { x: pd.center.x, pdMm: Math.max(0, pd.pdMm[1]), bop: bopAt(1) },
        { x: pd.right.x, pdMm: Math.max(0, pd.pdMm[2]), bop: bopAt(2) },
      );
    }

    if (toothPts.length < 2) {
      flushPdRun();
      continue;
    }

    if (curPdRun && prevPdToothIdx === i - 1) {
      const join = connectAnatomicPdPair(
        layout.placements[i - 1],
        toothPd[i - 1],
        pd,
        (x) => evalStrictGmY(x, apicalDir),
      );
      if (join) {
        pdNonCrossingClampHits += join.clampHits;
        curPdRun.pdPts.push(...join.points, ...toothPts);
        curPdRun.siteStops.push(...toothSites);
      } else {
        flushPdRun();
        curPdRun = { pdPts: [...toothPts], siteStops: [...toothSites] };
      }
    } else {
      flushPdRun();
      curPdRun = { pdPts: [...toothPts], siteStops: [...toothSites] };
    }
    prevPdToothIdx = i;
  }
  flushPdRun();

  // 6. KTW buccal smooth curve (anchored at new A, clamped apical to full GM curve)
  const rawKtwSegments: DepthPoint[][] = [];
  let ktwGmClampHits = 0;

  interface AnatomicKtwKnot {
    x: number;
    yKtw: number;
    yGmSite: number;
    apicalDir: 1 | -1;
  }
  let curKtwKnots: AnatomicKtwKnot[] = [];

  const flushKtw = () => {
    if (curKtwKnots.length > 1) {
      const xs = curKtwKnots.map((k) => k.x);
      const ys = curKtwKnots.map((k) => k.yKtw);
      const slopes = computePchipSlopes(xs, ys);
      const apicalDir = curKtwKnots[0].apicalDir;
      const pts: DepthPoint[] = [];

      const clampToGm = (x: number, yVal: number, linearGmY: number): DepthPoint => {
        const curveGmY = evalActualGmY(x) ?? evalEffectiveGmY(x) ?? linearGmY;
        // Clamp apical to BOTH linear knot GM and actual/effective full GM curve (including papillae)
        const strictBoundY =
          apicalDir > 0 ? Math.max(curveGmY, linearGmY) : Math.min(curveGmY, linearGmY);
        if (apicalDir * (yVal - strictBoundY) < 0) {
          ktwGmClampHits += 1;
          return { x, y: strictBoundY };
        }
        return { x, y: yVal };
      };

      for (let k = 0; k < curKtwKnots.length - 1; k += 1) {
        const k0 = curKtwKnots[k];
        const k1 = curKtwKnots[k + 1];
        const h = k1.x - k0.x;
        const subSteps = Math.max(4, Math.ceil(Math.abs(h) / 3));
        if (k === 0) {
          pts.push(clampToGm(k0.x, k0.yKtw, k0.yGmSite));
        }
        for (let s = 1; s < subSteps; s += 1) {
          const t = s / subSteps;
          const t2 = t * t;
          const t3 = t2 * t;
          const h00 = 2 * t3 - 3 * t2 + 1;
          const h10 = t3 - 2 * t2 + t;
          const h01 = -2 * t3 + 3 * t2;
          const h11 = t3 - t2;
          const x = k0.x + h * t;
          const ySpline = h00 * k0.yKtw + h10 * h * slopes[k] + h01 * k1.yKtw + h11 * h * slopes[k + 1];
          const linGm = k0.yGmSite + (k1.yGmSite - k0.yGmSite) * t;
          pts.push(clampToGm(x, ySpline, linGm));
        }
        pts.push(clampToGm(k1.x, k1.yKtw, k1.yGmSite));
      }
      rawKtwSegments.push(pts);
    }
    curKtwKnots = [];
  };

  if (side === 'buccal') {
    for (let i = 0; i < n; i += 1) {
      const data = dataList[i];
      const pl = layout.placements[i];
      const gm = toothGm[i];
      const isExcluded =
        data.tooth_type === 'missing' ||
        data.tooth_type === 'bridge' ||
        data.tooth_type === 'removable';
      const ktw = isExcluded ? null : normalizeKtw(data.keratinized_tissue_width);
      if (ktw == null) {
        flushKtw();
        continue;
      }

      const apicalDir = pl.apicalDir;
      const yGmMid = gm.effectiveCenter.y;
      const yKtwMid = yGmMid + apicalDir * ktw * pl.pxPerMm;

      const makeSideKnot = (ptGm: DepthPoint): AnatomicKtwKnot => {
        const yRaw = yKtwMid + 0.5 * (ptGm.y - yGmMid);
        const yClamped = apicalDir > 0 ? Math.max(ptGm.y, yRaw) : Math.min(ptGm.y, yRaw);
        return { x: ptGm.x, yKtw: yClamped, yGmSite: ptGm.y, apicalDir };
      };

      curKtwKnots.push(
        makeSideKnot(gm.effectiveLeft),
        { x: gm.effectiveCenter.x, yKtw: yKtwMid, yGmSite: yGmMid, apicalDir },
        makeSideKnot(gm.effectiveRight),
      );
    }
    flushKtw();
  }

  // 7. BOP / SUP / PI / Furcation markers (Decision 10B: X follows B/C contour, Y anchored to CEJ + clamped in canvas)
  const rawBopDots: DepthPoint[] = [];
  const rawSupDots: SupDot[] = [];
  const rawPlaqueDots: DepthPoint[] = [];
  const rawFurcationMarkers: FurcationMarker[] = [];

  const clampCanvasY = (y: number): number =>
    Math.max(MARKER_EDGE_MARGIN_PX, Math.min(layout.svgHeight - MARKER_EDGE_MARGIN_PX, y));

  for (let i = 0; i < n; i += 1) {
    const data = dataList[i];
    const pl = layout.placements[i];
    const spec = specs[i];
    const gm = toothGm[i];
    const isExcluded =
      data.tooth_type === 'missing' ||
      data.tooth_type === 'bridge' ||
      data.tooth_type === 'removable';
    if (isExcluded) continue;

    const coronalDir = spec.coronalDir;
    // Proximal markers sit on the contour at the contact point, so the two
    // neighbouring teeth's markers nearly touch; pull them slightly toward
    // the tooth centre to separate the pair (centre marker unchanged).
    const markerPullPx = 5;
    const xs: [number, number, number] = [
      Math.min(gm.effectiveLeft.x + markerPullPx, pl.centerX),
      pl.centerX,
      Math.max(gm.effectiveRight.x - markerPullPx, pl.centerX),
    ];

    const evalLocalCejPxY = (xPx: number): number => {
      if (spec.toothType === 'implant') return pl.cejVertexY;
      const xSvg = (xPx - pl.translateX) / pl.scale;
      const ySvg = evalCejArcY(xSvg, spec.cejLeft, spec.cejVertex, spec.cejRight);
      return pl.translateY + ySvg * pl.scale;
    };

    const bopOffsetPx = 1.6 * pl.pxPerMm;
    const piOffsetPx = 3.8 * pl.pxPerMm;

    const bopVals = side === 'buccal' ? data.bleeding_buccal : data.bleeding_lingual;
    const supVals = side === 'buccal' ? data.suppuration_buccal : data.suppuration_lingual;
    const order = siteDisplayOrder(pl.fdi);

    order.forEach((siteIdx, pos) => {
      const x = xs[pos];
      const bopY = roundCoord(clampCanvasY(evalLocalCejPxY(x) + coronalDir * bopOffsetPx));
      const hasBop = Boolean(bopVals?.[siteIdx]);
      const hasSup = Boolean(supVals?.[siteIdx]);
      if (hasBop) {
        rawBopDots.push({ x: roundCoord(x), y: bopY });
      }
      if (hasSup) {
        rawSupDots.push({
          x: roundCoord(x),
          y: bopY,
          coPositiveWithBop: visible.has('bop') && hasBop,
        });
      }
    });

    const plaque = normalizePlaque(data.plaque);
    if (side === 'buccal') {
      order.forEach((siteIdx, pos) => {
        if (plaque[siteIdx]) {
          const x = xs[pos];
          const piY = roundCoord(clampCanvasY(evalLocalCejPxY(x) + coronalDir * piOffsetPx));
          rawPlaqueDots.push({ x: roundCoord(x), y: piY });
        }
      });
    } else if (plaque[3]) {
      const piY = roundCoord(clampCanvasY(evalLocalCejPxY(pl.centerX) + coronalDir * piOffsetPx));
      rawPlaqueDots.push({ x: roundCoord(pl.centerX), y: piY });
    }

    if (isMolar(pl.fdi) && data.tooth_type !== 'implant') {
      const furcSvgY = spec.cejY > 55 ? 33 : 77;
      const furcY = roundCoord(pl.translateY + furcSvgY * pl.scale);
      const pointing: 'up' | 'down' = spec.cejY > 55 ? 'down' : 'up';
      const furcVals = side === 'buccal' ? data.furcation_buccal : data.furcation_lingual;

      if (isUpperMolar(pl.fdi) && side === 'lingual') {
        const offsets = [-11 * pl.scale, 11 * pl.scale];
        const furcOrder = isRightSideTooth(pl.fdi) ? [1, 0] : [0, 1];
        offsets.forEach((off, pos) => {
          const grade = furcVals?.[furcOrder[pos]] ?? 0;
          if (grade >= 1 && grade <= 4) {
            rawFurcationMarkers.push({
              x: roundCoord(pl.centerX + off),
              y: furcY,
              grade: grade as 1 | 2 | 3 | 4,
              pointing,
            });
          }
        });
      } else {
        const grade = furcVals?.[0] ?? 0;
        if (grade >= 1 && grade <= 4) {
          rawFurcationMarkers.push({
            x: roundCoord(pl.centerX),
            y: furcY,
            grade: grade as 1 | 2 | 3 | 4,
            pointing,
          });
        }
      }
    }
  }

  // 8. Round polylines and enforce post-rounding non-crossing invariant against rounded GM segments.
  const roundedGmSegments = rawGmSegments.map(roundSegment);
  const roundedBridgeGmSegments = rawBridgeGmSegments.map(roundSegment);
  const rowApicalDir: 1 | -1 = layout.placements[0]?.apicalDir ?? -1;
  const roundedPdSegments = rawPdSegments.map((seg) =>
    roundSegmentClampedApical(seg, rowApicalDir, roundedGmSegments),
  );
  const roundedKtwSegments = rawKtwSegments.map((seg) =>
    roundSegmentClampedApical(seg, rowApicalDir, roundedGmSegments),
  );

  // Re-sync depthFills lower boundary with post-rounded PD points so fills never twist even at 1e-6.
  const syncedDepthFills: DepthFillSegment[] = rawDepthFills.map((fill) => {
    const half = fill.points.length / 2;
    const pts = fill.points.map((p) => ({ ...p }));
    for (let k = 0; k < half; k += 1) {
      const u = pts[k];
      const l = pts[pts.length - 1 - k];
      if (rowApicalDir * (l.y - u.y) < 0) {
        l.y = roundApicalBound(u.y, rowApicalDir);
      }
    }
    return { points: pts, stops: fill.stops };
  });

  // Apply visibleItems filtering ONLY at the output boundary (v2 Section 8.2 / T12).
  return {
    layout,
    cejItems,
    toothGm,
    toothPd,
    gmJoins,
    gmSegments: visible.has('gm') ? roundedGmSegments : [],
    bridgeGmSegments: visible.has('gm') ? roundedBridgeGmSegments : [],
    pdSegments: visible.has('pd') ? roundedPdSegments : [],
    depthFills: visible.has('pd') ? syncedDepthFills : [],
    ktwSegments: visible.has('ktw') ? roundedKtwSegments : [],
    bopDots: visible.has('bop') ? rawBopDots : [],
    supDots: visible.has('sup') ? rawSupDots : [],
    plaqueDots: visible.has('pi') ? rawPlaqueDots : [],
    furcationMarkers: visible.has('furc') ? rawFurcationMarkers : [],
    pdNonCrossingClampHits,
    ktwGmClampHits,
  };
}
