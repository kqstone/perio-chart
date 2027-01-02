import {
  ANATOMIC_SVG_CENTER_X,
  findOutlineWallX,
  getAnatomicToothSideSvg,
  type AnatomicToothSideSvg,
} from './anatomicToothSvgPaths';
import type { ToothType } from './types';

export const ANATOMIC_LUT_SAMPLE_COUNT = 128;
/** Default minimum safe half-width in SVG units (at ~1.69 px/u => ~3.7 px >= 3 px). */
export const ANATOMIC_LUT_MIN_HALF_WIDTH_SVG = 2.2;

export interface ToothContourLUT {
  fdi: number;
  side: 'buccal' | 'lingual';
  toothType: ToothType;
  /** Tooth center X in SVG space (30). */
  centerX: number;
  /** Central CEJ vertex Y in SVG space. */
  cejY: number;
  /** Unit direction toward root apex (-1 upper, +1 lower; flips on invertLingual). */
  apicalDir: 1 | -1;
  /** Full outline Y span in SVG space. */
  yMin: number;
  yMax: number;
  /** Furthest crown-side Y where both left and right half-widths >= minHalfWidthSvg. */
  yCrownLimit: number;
  /** Furthest apex-side Y where both left and right half-widths >= minHalfWidthSvg. */
  yApexSafeLimit: number;
  /** Ordered safe Y range [safeMinY, safeMaxY] for out-of-bounds clamping. */
  safeMinY: number;
  safeMaxY: number;
  /** Half-width threshold (SVG units) used to compute safe limits. */
  minHalfWidthSvg: number;
  /** Number of uniform scanlines N across [yMin, yMax]. */
  sampleCount: number;
  /** Left outer envelope X (SVG space) at each scanline k = 0..sampleCount-1. */
  leftX: Float32Array;
  /** Right outer envelope X (SVG space) at each scanline k = 0..sampleCount-1. */
  rightX: Float32Array;
  /** Half-widths at cejY (SVG units). */
  cejHalfLeft: number;
  cejHalfRight: number;
}

/** Map LUT sample index k in [0, sampleCount - 1] to SVG Y coordinate. */
export function lutIndexToY(lut: ToothContourLUT, k: number): number {
  if (lut.sampleCount <= 1) return lut.yMin;
  return lut.yMin + ((lut.yMax - lut.yMin) * k) / (lut.sampleCount - 1);
}

/**
 * Homologously extract an asymmetric left/right outer-envelope contour LUT directly
 * from an AnatomicToothSideSvg outline polygon.
 *
 * - Asymmetric: left and right walls are extracted independently.
 * - Buccal/lingual separated: upper molar buccal captures the outermost two-root envelope
 *   spanning the furcation notch; palatal captures the single wide palatal root.
 * - Prosthetic aware: implants use the tapered screw fixture outline; crowns use the
 *   natural outline; bridges/removables use their crown/pontic outline.
 * - Safe truncation: crown and apex limits prevent half-width collapse to 0 near tips.
 */
export function extractAnatomicContourLut(
  spec: AnatomicToothSideSvg,
  sampleCount = ANATOMIC_LUT_SAMPLE_COUNT,
  minHalfWidthSvg = ANATOMIC_LUT_MIN_HALF_WIDTH_SVG,
): ToothContourLUT {
  const n = Math.max(8, sampleCount);
  const centerX = ANATOMIC_SVG_CENTER_X;
  const poly = spec.outlinePoints;

  // Inset yMin/yMax by a tiny epsilon so extreme vertices intersect cleanly.
  const eps = 0.05;
  const yMin = spec.yMin + eps;
  const yMax = Math.max(yMin + 0.1, spec.yMax - eps);
  const dy = (yMax - yMin) / (n - 1);

  const leftX = new Float32Array(n);
  const rightX = new Float32Array(n);

  const fallbackLeft = spec.cejLeft.x;
  const fallbackRight = spec.cejRight.x;

  // First pass: raw scanline intersections (outer envelope: min X on left, max X on right).
  const hasHit = new Uint8Array(n);
  for (let k = 0; k < n; k += 1) {
    const y = yMin + dy * k;
    const lx = findOutlineWallX(poly, y, 'left');
    const rx = findOutlineWallX(poly, y, 'right');
    if (lx !== null && rx !== null && rx > lx) {
      leftX[k] = lx;
      rightX[k] = rx;
      hasHit[k] = 1;
    }
  }

  // Fill any unhit endpoint scanlines from nearest valid neighbor so arrays never hold NaN/0.
  let firstValid = -1;
  for (let k = 0; k < n; k += 1) {
    if (hasHit[k]) {
      firstValid = k;
      break;
    }
  }
  if (firstValid === -1) {
    leftX.fill(fallbackLeft);
    rightX.fill(fallbackRight);
  } else {
    for (let k = 0; k < firstValid; k += 1) {
      leftX[k] = leftX[firstValid];
      rightX[k] = rightX[firstValid];
    }
    let lastValid = firstValid;
    for (let k = firstValid + 1; k < n; k += 1) {
      if (hasHit[k]) {
        // Interpolate any tiny internal gap if one existed
        if (k - lastValid > 1) {
          for (let j = lastValid + 1; j < k; j += 1) {
            const t = (j - lastValid) / (k - lastValid);
            leftX[j] = leftX[lastValid] + (leftX[k] - leftX[lastValid]) * t;
            rightX[j] = rightX[lastValid] + (rightX[k] - rightX[lastValid]) * t;
          }
        }
        lastValid = k;
      }
    }
    for (let k = lastValid + 1; k < n; k += 1) {
      leftX[k] = leftX[lastValid];
      rightX[k] = rightX[lastValid];
    }
  }

  // Locate nearest scanline index to cejY to scan outward toward crown & apex for safe limits.
  const cejIdx = Math.max(0, Math.min(n - 1, Math.round((spec.cejY - yMin) / dy)));
  const isSafe = (k: number) =>
    centerX - leftX[k] >= minHalfWidthSvg && rightX[k] - centerX >= minHalfWidthSvg;

  // Scan from cejIdx in +1 (increasing y) and -1 (decreasing y) directions while safe.
  let maxSafeIdx = cejIdx;
  for (let k = cejIdx; k < n; k += 1) {
    if (isSafe(k)) {
      maxSafeIdx = k;
    } else if (k > cejIdx) {
      break;
    }
  }

  let minSafeIdx = cejIdx;
  for (let k = cejIdx; k >= 0; k -= 1) {
    if (isSafe(k)) {
      minSafeIdx = k;
    } else if (k < cejIdx) {
      break;
    }
  }

  const safeMinY = yMin + dy * minSafeIdx;
  const safeMaxY = yMin + dy * maxSafeIdx;
  // Upper (apicalDir = -1): apex is smaller Y (safeMinY), crown is larger Y (safeMaxY).
  // Lower (apicalDir = +1): apex is larger Y (safeMaxY), crown is smaller Y (safeMinY).
  const yApexSafeLimit = spec.apicalDir < 0 ? safeMinY : safeMaxY;
  const yCrownLimit = spec.apicalDir < 0 ? safeMaxY : safeMinY;

  const cejHalfLeft = Math.max(minHalfWidthSvg, centerX - spec.cejLeft.x);
  const cejHalfRight = Math.max(minHalfWidthSvg, spec.cejRight.x - centerX);

  return {
    fdi: spec.fdi,
    side: spec.side,
    toothType: spec.toothType,
    centerX,
    cejY: spec.cejY,
    apicalDir: spec.apicalDir,
    yMin,
    yMax,
    yCrownLimit,
    yApexSafeLimit,
    safeMinY,
    safeMaxY,
    minHalfWidthSvg,
    sampleCount: n,
    leftX,
    rightX,
    cejHalfLeft,
    cejHalfRight,
  };
}

/**
 * O(1) linear-interpolated outer contour X lookup in SVG space.
 * Clamps ySvg to [safeMinY, safeMaxY] and optionally enforces a caller-specified
 * minimum half-width (e.g. to guarantee >= 3px in render space even at smaller scales).
 */
export function queryAnatomicContourX(
  lut: ToothContourLUT,
  side: 'left' | 'right',
  ySvg: number,
  minHalfWidthSvg?: number,
): number {
  const clampedY = Math.max(lut.safeMinY, Math.min(lut.safeMaxY, ySvg));
  const span = lut.yMax - lut.yMin;
  const rawIdx = span > 1e-9 ? ((clampedY - lut.yMin) / span) * (lut.sampleCount - 1) : 0;
  const clampedIdx = Math.max(0, Math.min(lut.sampleCount - 1, rawIdx));
  const i0 = Math.floor(clampedIdx);
  const i1 = Math.min(lut.sampleCount - 1, i0 + 1);
  const t = clampedIdx - i0;
  const arr = side === 'left' ? lut.leftX : lut.rightX;
  let x = arr[i0] + (arr[i1] - arr[i0]) * t;

  if (minHalfWidthSvg !== undefined && minHalfWidthSvg > 0) {
    const maxAllowed = side === 'left' ? lut.cejHalfLeft : lut.cejHalfRight;
    const reqHalf = Math.min(minHalfWidthSvg, maxAllowed);
    if (side === 'left') {
      x = Math.min(x, lut.centerX - reqHalf);
    } else {
      x = Math.max(x, lut.centerX + reqHalf);
    }
  }
  return x;
}

/** Return the ordered LUT sample index range [startIdx, endIdx] covering [safeMinY, safeMaxY]. */
export function getAnatomicLutSafeIndexRange(lut: ToothContourLUT): {
  startIdx: number;
  endIdx: number;
} {
  const span = lut.yMax - lut.yMin;
  if (span <= 1e-9) return { startIdx: 0, endIdx: lut.sampleCount - 1 };
  const startIdx = Math.max(
    0,
    Math.ceil(((lut.safeMinY - lut.yMin) / span) * (lut.sampleCount - 1)),
  );
  const endIdx = Math.min(
    lut.sampleCount - 1,
    Math.floor(((lut.safeMaxY - lut.yMin) / span) * (lut.sampleCount - 1)),
  );
  return startIdx <= endIdx ? { startIdx, endIdx } : { startIdx: 0, endIdx: lut.sampleCount - 1 };
}

const lutCache = new Map<string, ToothContourLUT>();

export function getAnatomicContourLut(
  fdi: number,
  side: 'buccal' | 'lingual',
  toothType: ToothType = 'natural',
  invertLingual = false,
): ToothContourLUT | undefined {
  const effectiveInvert = invertLingual && side === 'lingual';
  const key = `${fdi}:${side}:${toothType}:${effectiveInvert ? 1 : 0}`;
  const cached = lutCache.get(key);
  if (cached) return cached;
  const spec = getAnatomicToothSideSvg(fdi, side, toothType, effectiveInvert);
  if (!spec) return undefined;
  const lut = extractAnatomicContourLut(spec);
  lutCache.set(key, lut);
  return lut;
}
