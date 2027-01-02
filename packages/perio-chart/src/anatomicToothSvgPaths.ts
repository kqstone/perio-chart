import { getToothSideSvg, type ToothSideSvg } from './toothSvgPaths';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  isRightSideTooth,
  type ToothType,
} from './types';

export interface SvgPoint {
  x: number;
  y: number;
}

export interface AnatomicArcHeightPair {
  distal: number;
  mesial: number;
}

export interface AnatomicToothArcSpec {
  buccal: AnatomicArcHeightPair;
  lingual: AnatomicArcHeightPair;
}

export interface AnatomicToothSideSvg {
  fdi: number;
  side: 'buccal' | 'lingual';
  toothType: ToothType;
  /** Closed outer contour path in 0..60 x 0..110 space (lower arch scaled x1.065 around x=30). */
  outline: string;
  /** Paths drawn behind main outline (e.g. palatal root in buccal view). */
  behindPaths: string[];
  /** Non-CEJ detail paths drawn on top of main outline (grooves, ridges, implant threads). */
  frontPaths: string[];
  /**
   * Curved p=2.8 CEJ arc path for natural/crown teeth, flat shoulder line for
   * implants, or null for bridge/removable/missing teeth.
   */
  cejPath: string | null;
  crownTint?: string;
  basePath?: string;
  /** Central CEJ vertex Y in 0..110 SVG space (upper: 62, lower: 48; flipped when invertLingual). */
  cejY: number;
  /** +1 when crown extends downward (+Y), -1 when crown extends upward (-Y). */
  coronalDir: 1 | -1;
  /** Unit direction toward root apex (-coronalDir). */
  apicalDir: 1 | -1;
  /** Horizontal scale around x=30 (1.0 upper arch, 1.065 lower arch). */
  xScale: number;
  /**
   * CEJ arc heights in mm in screen left/right order: full natural arc for natural/crown,
   * half-height virtual calculation arc for implants, 0 for bridge/removable/missing.
   */
  arcHeightLeftMm: number;
  arcHeightRightMm: number;
  /** Central CEJ vertex (30, cejY) in SVG space. */
  cejVertex: SvgPoint;
  /**
   * Proximal CEJ endpoints on the left/right outline walls in SVG space.
   * For implants these represent the calculation-only half-height virtual CEJ arc;
   * the rendered `cejPath` remains the flat abutment-crown junction at `cejY`.
   */
  cejLeft: SvgPoint;
  cejRight: SvgPoint;
  /** Proximal contact points on the left/right outline walls (strictly 2.0mm coronal to cejLeft/cejRight). */
  contactLeft: SvgPoint;
  contactRight: SvgPoint;
  /** Outline bounding box in SVG space. */
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  width: number;
  /** Densely sampled closed outline polygon (homologous source for LUT and tooth-to-tooth layout). */
  outlinePoints: readonly SvgPoint[];
}

export interface AnatomicToothSvgSpec {
  fdi: number;
  buccal: AnatomicToothSideSvg;
  lingual: AnatomicToothSideSvg;
}

export const ANATOMIC_SVG_WIDTH = 60;
export const ANATOMIC_SVG_HEIGHT = 110;
export const ANATOMIC_SVG_VIEW_Y = 3;
export const ANATOMIC_SVG_VIEW_H = 104;
export const ANATOMIC_SVG_CENTER_X = 30;
/** Calibration from 34/35/36 agy specs: 1 mm = 3.2 viewBox units (2.0 mm = 6.4 units). */
export const ANATOMIC_SVG_UNITS_PER_MM = 3.2;
/** Vertical distance from proximal CEJ endpoint to proximal contact point (mm). */
export const ANATOMIC_CONTACT_CEJ_OFFSET_MM = 2.0;
/** Lower arch uniform horizontal widen factor (36 agy spec: lower/upper width ratio ~98%). */
export const ANATOMIC_LOWER_ARCH_X_SCALE = 1.065;
/** CEJ and gingival margin BAC arc exponent (p = 2.8, fine papilla family). */
export const ANATOMIC_CEJ_EXPONENT = 2.8;
/** Calculation-only virtual CEJ arc height ratio for implants relative to same-position natural teeth. */
const IMPLANT_VIRTUAL_CEJ_RATIO = 0.5;

/**
 * Canonical CEJ arc heights (mm) per 35-agy-hydrogen-spec / draw35.py.
 * Indexed by right-quadrant canonical FDI (11-18 upper, 41-48 lower);
 * left-quadrant teeth (21-28, 31-38) mirror horizontally with identical mm values.
 */
export const ANATOMIC_CEJ_ARC_HEIGHTS_MM: Readonly<Record<number, AnatomicToothArcSpec>> = {
  // Upper (Q1 canonical; mirrored to Q2)
  11: { buccal: { distal: 2.4, mesial: 3.0 }, lingual: { distal: 1.8, mesial: 2.3 } },
  12: { buccal: { distal: 2.0, mesial: 2.5 }, lingual: { distal: 1.5, mesial: 1.9 } },
  13: { buccal: { distal: 1.7, mesial: 2.2 }, lingual: { distal: 1.3, mesial: 1.7 } },
  14: { buccal: { distal: 1.1, mesial: 1.4 }, lingual: { distal: 0.8, mesial: 1.1 } },
  15: { buccal: { distal: 0.9, mesial: 1.2 }, lingual: { distal: 0.7, mesial: 0.9 } },
  16: { buccal: { distal: 0.8, mesial: 1.0 }, lingual: { distal: 0.6, mesial: 0.8 } },
  17: { buccal: { distal: 0.6, mesial: 0.8 }, lingual: { distal: 0.4, mesial: 0.6 } },
  18: { buccal: { distal: 0.5, mesial: 0.7 }, lingual: { distal: 0.3, mesial: 0.5 } },
  // Lower (Q4 canonical; mirrored to Q3)
  41: { buccal: { distal: 1.8, mesial: 2.2 }, lingual: { distal: 1.4, mesial: 1.7 } },
  42: { buccal: { distal: 1.6, mesial: 2.0 }, lingual: { distal: 1.2, mesial: 1.5 } },
  43: { buccal: { distal: 1.5, mesial: 1.9 }, lingual: { distal: 1.1, mesial: 1.4 } },
  44: { buccal: { distal: 1.0, mesial: 1.3 }, lingual: { distal: 0.7, mesial: 1.0 } },
  45: { buccal: { distal: 0.8, mesial: 1.1 }, lingual: { distal: 0.6, mesial: 0.8 } },
  46: { buccal: { distal: 0.7, mesial: 0.9 }, lingual: { distal: 0.5, mesial: 0.7 } },
  47: { buccal: { distal: 0.6, mesial: 0.8 }, lingual: { distal: 0.4, mesial: 0.6 } },
  48: { buccal: { distal: 0.5, mesial: 0.7 }, lingual: { distal: 0.3, mesial: 0.5 } },
};

export function toCanonicalFdi(fdi: number): number {
  const quadrant = Math.floor(fdi / 10);
  const num = fdi % 10;
  if (quadrant === 2) return 10 + num;
  if (quadrant === 3) return 40 + num;
  return fdi;
}

export function isLowerArchFdi(fdi: number): boolean {
  const quadrant = Math.floor(fdi / 10);
  return quadrant === 3 || quadrant === 4;
}

export function getAnatomicCejArcHeightsMm(
  fdi: number,
  side: 'buccal' | 'lingual',
): { left: number; right: number; distal: number; mesial: number } {
  const canonical = toCanonicalFdi(fdi);
  const pair = ANATOMIC_CEJ_ARC_HEIGHTS_MM[canonical]?.[side] ?? { distal: 0.6, mesial: 0.8 };
  if (isRightSideTooth(fdi)) {
    return { left: pair.distal, right: pair.mesial, distal: pair.distal, mesial: pair.mesial };
  }
  return { left: pair.mesial, right: pair.distal, distal: pair.distal, mesial: pair.mesial };
}

function fmtNum(v: number): string {
  const rounded = Number(v.toFixed(3));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** Scale an SVG path horizontally around centerX while keeping Y identical. */
export function scaleSvgPathX(
  d: string,
  scaleX: number,
  centerX = ANATOMIC_SVG_CENTER_X,
): string {
  if (Math.abs(scaleX - 1) < 1e-9) return d;
  return d
    .replace(/([MLCZ])\s*([^MLCZ]*)/gi, (_, cmd: string, args: string) => {
      const upper = cmd.toUpperCase();
      if (upper === 'Z') return 'Z';
      const nums = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
      const pairs: string[] = [];
      for (let i = 0; i < nums.length; i += 2) {
        const x = centerX + (nums[i] - centerX) * scaleX;
        const y = nums[i + 1];
        pairs.push(`${fmtNum(x)} ${fmtNum(y)}`);
      }
      return `${upper} ${pairs.join(', ')} `;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

/** Flip an SVG path vertically around y = height / 2. */
export function flipSvgPathY(d: string, height = ANATOMIC_SVG_HEIGHT): string {
  return d
    .replace(/([MLCZ])\s*([^MLCZ]*)/gi, (_, cmd: string, args: string) => {
      const upper = cmd.toUpperCase();
      if (upper === 'Z') return 'Z';
      const nums = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
      const pairs: string[] = [];
      for (let i = 0; i < nums.length; i += 2) {
        const x = nums[i];
        const y = height - nums[i + 1];
        pairs.push(`${fmtNum(x)} ${fmtNum(y)}`);
      }
      return `${upper} ${pairs.join(', ')} `;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function evalCubic(
  p0: SvgPoint,
  p1: SvgPoint,
  p2: SvgPoint,
  p3: SvgPoint,
  t: number,
): SvgPoint {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return {
    x: u2 * u * p0.x + 3 * u2 * t * p1.x + 3 * u * t2 * p2.x + t2 * t * p3.x,
    y: u2 * u * p0.y + 3 * u2 * t * p1.y + 3 * u * t2 * p2.y + t2 * t * p3.y,
  };
}

/**
 * Sample an SVG path (M/L/C/Z commands) into a dense sequence of points.
 * Default 48 subdivisions per cubic Bezier yields chord error < 0.005 SVG units.
 */
export function sampleSvgPath(d: string, samplesPerCubic = 48): SvgPoint[] {
  const tokens = d.replace(/,/g, ' ').trim().split(/\s+/).filter(Boolean);
  const pts: SvgPoint[] = [];
  let i = 0;
  let cur: SvgPoint = { x: 0, y: 0 };
  while (i < tokens.length) {
    const cmd = tokens[i];
    if (cmd === 'M' || cmd === 'L') {
      cur = { x: Number(tokens[i + 1]), y: Number(tokens[i + 2]) };
      pts.push(cur);
      i += 3;
    } else if (cmd === 'C') {
      const p1 = { x: Number(tokens[i + 1]), y: Number(tokens[i + 2]) };
      const p2 = { x: Number(tokens[i + 3]), y: Number(tokens[i + 4]) };
      const p3 = { x: Number(tokens[i + 5]), y: Number(tokens[i + 6]) };
      for (let k = 1; k <= samplesPerCubic; k += 1) {
        pts.push(evalCubic(cur, p1, p2, p3, k / samplesPerCubic));
      }
      cur = p3;
      i += 7;
    } else if (cmd === 'Z' || cmd === 'z') {
      i += 1;
    } else {
      i += 1;
    }
  }
  return pts;
}

/**
 * Intersect a horizontal scanline at y with a closed polygon and return the
 * outermost left (min X) or right (max X) crossing. Automatically spans multi-root
 * furcation notches by taking min/max across all edge intersections.
 */
export function findOutlineWallX(
  poly: readonly SvgPoint[],
  y: number,
  side: 'left' | 'right',
): number | null {
  const n = poly.length;
  if (n < 2) return null;
  let best = side === 'left' ? Infinity : -Infinity;
  let found = false;

  for (let i = 0; i < n; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const da = a.y - y;
    const db = b.y - y;
    if ((da <= 0 && db > 0) || (da > 0 && db <= 0) || (da === 0 && db === 0)) {
      if (a.y === b.y) {
        if (Math.abs(da) < 1e-9) {
          found = true;
          if (side === 'left') {
            best = Math.min(best, a.x, b.x);
          } else {
            best = Math.max(best, a.x, b.x);
          }
        }
      } else {
        const t = (y - a.y) / (b.y - a.y);
        const x = a.x + (b.x - a.x) * t;
        found = true;
        if (side === 'left') {
          if (x < best) best = x;
        } else if (x > best) {
          best = x;
        }
      }
    }
  }
  return found ? best : null;
}

/**
 * Evaluates a single-arc p=2.8 CEJ curve at arbitrary x in SVG space.
 * Outside [cejLeft.x, cejRight.x], saturates constant at the proximal CEJ Y
 * so wider crown walls (e.g. at contact points) retain the exact proximal CEJ baseline.
 */
export function evalCejArcY(
  x: number,
  cejLeft: SvgPoint,
  cejVertex: SvgPoint,
  cejRight: SvgPoint,
  exponent = ANATOMIC_CEJ_EXPONENT,
): number {
  if (x <= cejVertex.x) {
    const span = cejVertex.x - cejLeft.x;
    if (span <= 1e-6) return cejLeft.y;
    const u = Math.min(1, Math.max(0, (cejVertex.x - x) / span));
    return cejVertex.y + (cejLeft.y - cejVertex.y) * Math.pow(u, exponent);
  }
  const span = cejRight.x - cejVertex.x;
  if (span <= 1e-6) return cejRight.y;
  const u = Math.min(1, Math.max(0, (x - cejVertex.x) / span));
  return cejVertex.y + (cejRight.y - cejVertex.y) * Math.pow(u, exponent);
}

/**
 * Build a 4-segment cubic Bezier SVG path (2 Hermite cubics per half-arc, split at u=0.5)
 * matching y(u) = yVertex + (yEnd - yVertex) * u^2.8 to < 0.009 SVG units while preserving
 * exact C1 horizontal tangent at vertex, exact endpoint tangents, and strict convexity
 * (zero S-inflection anywhere).
 */
export function buildCejArcSvgPath(
  cejLeft: SvgPoint,
  cejVertex: SvgPoint,
  cejRight: SvgPoint,
  exponent = ANATOMIC_CEJ_EXPONENT,
): string {
  const halfCubic = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    m0: number,
    m1: number,
  ): string => {
    const dx = x1 - x0;
    const c1x = x0 + dx / 3;
    const c1y = y0 + (m0 * dx) / 3;
    const c2x = x1 - dx / 3;
    const c2y = y1 - (m1 * dx) / 3;
    return `C ${fmtNum(c1x)} ${fmtNum(c1y)}, ${fmtNum(c2x)} ${fmtNum(c2y)}, ${fmtNum(x1)} ${fmtNum(y1)}`;
  };

  const p = exponent;
  const halfVal = Math.pow(0.5, p);
  const halfDeriv = p * Math.pow(0.5, p - 1);

  // Left half: cejLeft (u=1) -> midLeft (u=0.5) -> cejVertex (u=0)
  const wL = cejVertex.x - cejLeft.x;
  const hL = cejLeft.y - cejVertex.y;
  const midLx = cejVertex.x - 0.5 * wL;
  const midLy = cejVertex.y + hL * halfVal;
  // dy/dx on left half: since u = (vx - x)/wL, du/dx = -1/wL, dy/dx = -hL * p * u^(p-1) / wL
  const mLeftEnd = wL > 1e-6 ? (-hL * p) / wL : 0;
  const mLeftMid = wL > 1e-6 ? (-hL * halfDeriv) / wL : 0;

  // Right half: cejVertex (u=0) -> midRight (u=0.5) -> cejRight (u=1)
  const wR = cejRight.x - cejVertex.x;
  const hR = cejRight.y - cejVertex.y;
  const midRx = cejVertex.x + 0.5 * wR;
  const midRy = cejVertex.y + hR * halfVal;
  // dy/dx on right half: u = (x - vx)/wR, du/dx = +1/wR, dy/dx = +hR * p * u^(p-1) / wR
  const mRightMid = wR > 1e-6 ? (hR * halfDeriv) / wR : 0;
  const mRightEnd = wR > 1e-6 ? (hR * p) / wR : 0;

  return [
    `M ${fmtNum(cejLeft.x)} ${fmtNum(cejLeft.y)}`,
    halfCubic(cejLeft.x, cejLeft.y, midLx, midLy, mLeftEnd, mLeftMid),
    halfCubic(midLx, midLy, cejVertex.x, cejVertex.y, mLeftMid, 0),
    halfCubic(cejVertex.x, cejVertex.y, midRx, midRy, 0, mRightMid),
    halfCubic(midRx, midRy, cejRight.x, cejRight.y, mRightMid, mRightEnd),
  ].join(' ');
}

function isClassicFlatCejPath(d: string, cejY: number): boolean {
  const m = d.trim().match(/^M\s+([\d.-]+)\s+([\d.-]+)\s+L\s+([\d.-]+)\s+([\d.-]+)$/);
  if (!m) return false;
  return Math.abs(Number(m[2]) - cejY) < 0.5 && Math.abs(Number(m[4]) - cejY) < 0.5;
}

function buildAnatomicSide(
  fdi: number,
  side: 'buccal' | 'lingual',
  toothType: ToothType,
  invertLingual: boolean,
): AnatomicToothSideSvg | undefined {
  const classic: ToothSideSvg | undefined = getToothSideSvg(fdi, side, toothType, invertLingual);
  if (!classic) return undefined;

  const xScale = isLowerArchFdi(fdi) ? ANATOMIC_LOWER_ARCH_X_SCALE : 1;
  const outline = scaleSvgPathX(classic.outline, xScale);
  const behindPaths = classic.behindPaths.map((p) => scaleSvgPathX(p, xScale));
  const rawFrontPaths = classic.frontPaths.map((p) => scaleSvgPathX(p, xScale));
  const frontPaths = rawFrontPaths.filter((p) => !isClassicFlatCejPath(p, classic.cejY));
  const crownTint = classic.crownTint ? scaleSvgPathX(classic.crownTint, xScale) : undefined;
  const basePath = classic.basePath ? scaleSvgPathX(classic.basePath, xScale) : undefined;

  const cejY = classic.cejY;
  const coronalDir: 1 | -1 = cejY > 55 ? 1 : -1;
  const apicalDir: 1 | -1 = coronalDir === 1 ? -1 : 1;

  const outlinePoints = sampleSvgPath(outline, 48);
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const pt of outlinePoints) {
    if (pt.x < xMin) xMin = pt.x;
    if (pt.x > xMax) xMax = pt.x;
    if (pt.y < yMin) yMin = pt.y;
    if (pt.y > yMax) yMax = pt.y;
  }

  const hasCurvedCej = toothType === 'natural' || toothType === 'crown';
  const hasFlatCej = toothType === 'implant';
  const naturalArcMm = hasCurvedCej || hasFlatCej ? getAnatomicCejArcHeightsMm(fdi, side) : null;
  const arcMm = hasCurvedCej && naturalArcMm
    ? naturalArcMm
    : hasFlatCej && naturalArcMm
      ? {
          left: naturalArcMm.left * IMPLANT_VIRTUAL_CEJ_RATIO,
          right: naturalArcMm.right * IMPLANT_VIRTUAL_CEJ_RATIO,
          distal: naturalArcMm.distal * IMPLANT_VIRTUAL_CEJ_RATIO,
          mesial: naturalArcMm.mesial * IMPLANT_VIRTUAL_CEJ_RATIO,
        }
      : { left: 0, right: 0, distal: 0, mesial: 0 };

  const yCejL = cejY + coronalDir * arcMm.left * ANATOMIC_SVG_UNITS_PER_MM;
  const yCejR = cejY + coronalDir * arcMm.right * ANATOMIC_SVG_UNITS_PER_MM;
  const contactOffset = ANATOMIC_CONTACT_CEJ_OFFSET_MM * ANATOMIC_SVG_UNITS_PER_MM;
  const yCpL = yCejL + coronalDir * contactOffset;
  const yCpR = yCejR + coronalDir * contactOffset;

  const xCejL = findOutlineWallX(outlinePoints, yCejL, 'left') ?? xMin;
  const xCejR = findOutlineWallX(outlinePoints, yCejR, 'right') ?? xMax;
  const xCpL = findOutlineWallX(outlinePoints, yCpL, 'left') ?? xCejL;
  const xCpR = findOutlineWallX(outlinePoints, yCpR, 'right') ?? xCejR;

  const cejVertex: SvgPoint = { x: ANATOMIC_SVG_CENTER_X, y: cejY };
  const cejLeft: SvgPoint = { x: xCejL, y: yCejL };
  const cejRight: SvgPoint = { x: xCejR, y: yCejR };
  const contactLeft: SvgPoint = { x: xCpL, y: yCpL };
  const contactRight: SvgPoint = { x: xCpR, y: yCpR };

  let cejPath: string | null = null;
  if (hasCurvedCej) {
    cejPath = buildCejArcSvgPath(cejLeft, cejVertex, cejRight, ANATOMIC_CEJ_EXPONENT);
  } else if (hasFlatCej) {
    // Keep the visible implant abutment-crown junction strictly flat at cejY;
    // the half-height virtual CEJ arc (cejLeft/cejVertex/cejRight) is calculation-only.
    const flatLeftX = findOutlineWallX(outlinePoints, cejY, 'left') ?? xMin;
    const flatRightX = findOutlineWallX(outlinePoints, cejY, 'right') ?? xMax;
    cejPath = `M ${fmtNum(flatLeftX)} ${fmtNum(cejY)} L ${fmtNum(flatRightX)} ${fmtNum(cejY)}`;
  }

  return {
    fdi,
    side,
    toothType,
    outline,
    behindPaths,
    frontPaths,
    cejPath,
    ...(crownTint ? { crownTint } : {}),
    ...(basePath ? { basePath } : {}),
    cejY,
    coronalDir,
    apicalDir,
    xScale,
    arcHeightLeftMm: arcMm.left,
    arcHeightRightMm: arcMm.right,
    cejVertex,
    cejLeft,
    cejRight,
    contactLeft,
    contactRight,
    xMin,
    xMax,
    yMin,
    yMax,
    width: xMax - xMin,
    outlinePoints,
  };
}

const anatomicSideCache = new Map<string, AnatomicToothSideSvg>();

export function getAnatomicToothSideSvg(
  fdi: number,
  side: 'buccal' | 'lingual',
  toothType: ToothType = 'natural',
  invertLingual = false,
): AnatomicToothSideSvg | undefined {
  const effectiveInvert = invertLingual && side === 'lingual';
  const key = `${fdi}:${side}:${toothType}:${effectiveInvert ? 1 : 0}`;
  const cached = anatomicSideCache.get(key);
  if (cached) return cached;
  const built = buildAnatomicSide(fdi, side, toothType, effectiveInvert);
  if (built) anatomicSideCache.set(key, built);
  return built;
}

const ALL_32_FDI = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];

export const ANATOMIC_TOOTH_SVG_SPECS: Readonly<Record<number, AnatomicToothSvgSpec>> = Object.fromEntries(
  ALL_32_FDI.map((fdi) => {
    const buccal = getAnatomicToothSideSvg(fdi, 'buccal', 'natural', false)!;
    const lingual = getAnatomicToothSideSvg(fdi, 'lingual', 'natural', false)!;
    return [fdi, { fdi, buccal, lingual }];
  }),
);
