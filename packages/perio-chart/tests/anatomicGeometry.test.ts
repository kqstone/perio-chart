import { describe, expect, it } from 'vitest';
import {
  ANATOMIC_MIN_HALF_WIDTH_PX,
  buildAnatomicArchGeometry,
  evalBacY,
  type AnatomicArchGeometry,
  type AnatomicToothPlacement,
} from '../src/anatomicGeometry';
import {
  ANATOMIC_CEJ_EXPONENT,
  ANATOMIC_SVG_UNITS_PER_MM,
  findOutlineWallX,
  getAnatomicToothSideSvg,
} from '../src/anatomicToothSvgPaths';
import { buildQuadrantDepthLines, type DepthPoint } from '../src/toothDepthLines';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  createDefaultChartData,
  createDefaultToothData,
  type ChartData,
  type ChartDisplayMode,
  type ToothType,
} from '../src/types';

/** Evaluate an X-monotone polyline at x (returns null outside its span). */
function evalPolyAtX(poly: readonly DepthPoint[], x: number): number | null {
  if (poly.length === 0) return null;
  if (x < poly[0].x - 1e-4 || x > poly[poly.length - 1].x + 1e-4) return null;
  if (x <= poly[0].x) return poly[0].y;
  if (x >= poly[poly.length - 1].x) return poly[poly.length - 1].y;
  for (let i = 0; i < poly.length - 1; i += 1) {
    const a = poly[i];
    const b = poly[i + 1];
    if (x >= a.x - 1e-6 && x <= b.x + 1e-6) {
      const dx = b.x - a.x;
      return dx <= 1e-9 ? 0.5 * (a.y + b.y) : a.y + ((b.y - a.y) * (x - a.x)) / dx;
    }
  }
  return null;
}

/** Compute horizontal distance (px) from a point to the true sampled Bezier outline wall. */
function outlineErrorPx(
  pt: DepthPoint,
  pl: AnatomicToothPlacement,
  side: 'buccal' | 'lingual',
  wallSide: 'left' | 'right',
  invertLingual = false,
): number {
  const spec = getAnatomicToothSideSvg(pl.fdi, side, pl.toothType, invertLingual)!;
  const ySvg = (pt.y - pl.translateY) / pl.scale;
  const trueXSvg = findOutlineWallX(spec.outlinePoints, ySvg, wallSide);
  if (trueXSvg === null) return Infinity;
  const trueXPx = pl.translateX + trueXSvg * pl.scale;
  return Math.abs(pt.x - trueXPx);
}

function assertAllFinite(geom: AnatomicArchGeometry): void {
  const checkPts = (pts: readonly DepthPoint[]) => {
    for (const p of pts) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  };
  for (const seg of geom.gmSegments) checkPts(seg);
  for (const seg of geom.bridgeGmSegments) checkPts(seg);
  for (const seg of geom.pdSegments) checkPts(seg);
  for (const seg of geom.ktwSegments) checkPts(seg);
  for (const fill of geom.depthFills) checkPts(fill.points);
  checkPts(geom.bopDots);
  checkPts(geom.supDots);
  checkPts(geom.plaqueDots);
  for (const m of geom.furcationMarkers) {
    expect(Number.isFinite(m.x)).toBe(true);
    expect(Number.isFinite(m.y)).toBe(true);
  }
}

describe('Anatomic geometry engine (T1-T12 + finalized decisions)', () => {
  it('exports ChartDisplayMode type with classic and anatomic variants', () => {
    const modes: ChartDisplayMode[] = ['classic', 'anatomic'];
    expect(modes).toEqual(['classic', 'anatomic']);
  });

  it('full arch width basically matches the equal-width input grid row width', () => {
    const chart = createDefaultChartData();
    for (const teeth of [UPPER_TEETH_LEFT_TO_RIGHT, LOWER_TEETH_LEFT_TO_RIGHT]) {
      for (const side of ['buccal', 'lingual'] as const) {
        const { layout } = buildAnatomicArchGeometry(teeth, chart, side);
        // 16 teeth * 50px grid = 800px; arch fills >=97% of it, never overflows.
        expect(layout.rowWidth).toBe(800);
        expect(layout.archWidthPx).toBeGreaterThanOrEqual(0.97 * layout.rowWidth);
        expect(layout.archWidthPx).toBeLessThanOrEqual(layout.rowWidth);
        expect(layout.archLeftX).toBeGreaterThanOrEqual(0);
        expect(layout.archRightX).toBeLessThanOrEqual(layout.rowWidth);
      }
    }
  });

  it('T1: healthy upper 16-11 (-2,-1,-2 / 2,1,2) lands B/C on contacts with sharp papilla, <0.05px contour error, zero crossing', () => {
    const chart = createDefaultChartData();
    const teeth = [16, 15, 14, 13, 12, 11];
    for (const fdi of teeth) {
      chart[String(fdi)] = {
        ...createDefaultToothData(),
        recession_buccal: [-2, -1, -2],
        probing_depth_buccal: [2, 1, 2],
      };
    }

    const geom = buildAnatomicArchGeometry(teeth, chart, 'buccal');
    assertAllFinite(geom);
    expect(geom.gmSegments).toHaveLength(1);
    expect(geom.pdSegments).toHaveLength(1);
    expect(geom.depthFills).toHaveLength(1);
    expect(geom.pdNonCrossingClampHits).toBe(0);

    // Every tooth B/C lands on exact contact point & outline (< 0.05px), and PD proximal on root outline (< 0.05px)
    for (let i = 0; i < teeth.length; i += 1) {
      const pl = geom.layout.placements[i];
      const gm = geom.toothGm[i];
      const pd = geom.toothPd[i];

      expect(gm.left).not.toBeNull();
      expect(gm.right).not.toBeNull();
      expect(Math.hypot(gm.left!.x - pl.contactLeft.x, gm.left!.y - pl.contactLeft.y)).toBeLessThan(0.05);
      expect(Math.hypot(gm.right!.x - pl.contactRight.x, gm.right!.y - pl.contactRight.y)).toBeLessThan(0.05);
      expect(outlineErrorPx(gm.left!, pl, 'buccal', 'left')).toBeLessThan(0.05);
      expect(outlineErrorPx(gm.right!, pl, 'buccal', 'right')).toBeLessThan(0.05);

      expect(pd.left).not.toBeNull();
      expect(pd.right).not.toBeNull();
      expect(outlineErrorPx(pd.left!, pl, 'buccal', 'left')).toBeLessThan(0.05);
      expect(outlineErrorPx(pd.right!, pl, 'buccal', 'right')).toBeLessThan(0.05);
    }

    // All 5 healthy interproximal joins are pointed contact-tips with zero bridge segment
    expect(geom.gmJoins).toHaveLength(5);
    for (const join of geom.gmJoins) {
      expect(join.kind).toBe('contact-tip');
      expect(join.points).toHaveLength(0);
    }

    // PD strictly apical to GM everywhere
    const gmSeg = geom.gmSegments[0];
    const pdSeg = geom.pdSegments[0];
    for (const p of pdSeg) {
      const gmY = evalPolyAtX(gmSeg, p.x);
      if (gmY !== null) {
        expect(-1 * (p.y - gmY)).toBeGreaterThanOrEqual(-1e-4);
      }
    }
  });

  it('T2: narrow lower anteriors 42-41-31-32 healthy (-2,-1,-2) press outline <0.05px and never escape crown/canvas', () => {
    const chart = createDefaultChartData();
    const teeth = [42, 41, 31, 32];
    for (const fdi of teeth) {
      chart[String(fdi)] = {
        ...createDefaultToothData(),
        recession_buccal: [-2, -1, -2],
        probing_depth_buccal: [2, 1, 2],
      };
    }

    const geom = buildAnatomicArchGeometry(teeth, chart, 'buccal');
    assertAllFinite(geom);
    expect(geom.gmSegments).toHaveLength(1);
    for (let i = 0; i < teeth.length; i += 1) {
      const pl = geom.layout.placements[i];
      const gm = geom.toothGm[i];
      expect(outlineErrorPx(gm.left!, pl, 'buccal', 'left')).toBeLessThan(0.05);
      expect(outlineErrorPx(gm.right!, pl, 'buccal', 'right')).toBeLessThan(0.05);
      expect(Math.hypot(gm.left!.x - pl.contactLeft.x, gm.left!.y - pl.contactLeft.y)).toBeLessThan(0.05);
      expect(Math.hypot(gm.right!.x - pl.contactRight.x, gm.right!.y - pl.contactRight.y)).toBeLessThan(0.05);
    }
    for (const p of geom.gmSegments[0]) {
      expect(p.y).toBeGreaterThan(0);
      expect(p.y).toBeLessThan(geom.layout.svgHeight);
    }
  });

  it('T3: unilateral & bilateral recession keeps healthy side unaffected and never rises coronal to contact point', () => {
    const chart = createDefaultChartData();
    // Upper right 16..11 (stored [M, mid, D], screen left=D, right=M):
    // 14: healthy M (-2), mid 0, recessed D (+6) -> screen left +6, mid 0, screen right -2
    // 13: severely recessed D (+3), mid +3, M (+2)
    // 12: severely recessed D (+2), mid +2, M (0)
    // 11: healthy (-2, -1, -2)
    const teeth = [14, 13, 12, 11];
    chart['14'] = { ...createDefaultToothData(), recession_buccal: [-2, 0, 6], probing_depth_buccal: [2, 2, 3] };
    chart['13'] = { ...createDefaultToothData(), recession_buccal: [2, 3, 3], probing_depth_buccal: [4, 2, 3] };
    chart['12'] = { ...createDefaultToothData(), recession_buccal: [0, 2, 2], probing_depth_buccal: [3, 2, 4] };
    chart['11'] = { ...createDefaultToothData(), recession_buccal: [-2, -1, -2], probing_depth_buccal: [2, 1, 2] };

    const geom = buildAnatomicArchGeometry(teeth, chart, 'buccal');
    assertAllFinite(geom);

    // 14's healthy mesial half (screen right) stays strictly coronal to its central A (no reverse drag from +6 distal)
    const gm14 = geom.toothGm[0];
    expect(gm14.right!.y).toBeGreaterThan(gm14.center!.y); // upper: larger y = more coronal
    const rightHalf = gm14.gmCurve.filter((p) => p.x >= gm14.center!.x);
    for (const p of rightHalf) {
      expect(p.y).toBeGreaterThanOrEqual(gm14.center!.y - 1e-4);
    }

    // All recession joins must NEVER rise coronal to the contact ceiling (upper: y <= contactCeilingY)
    expect(geom.gmJoins).toHaveLength(3);
    for (const join of geom.gmJoins) {
      expect(join.kind).toBe('recession');
      for (const pt of join.points) {
        // Upper apicalDir = -1: not coronal to contact means apicalDir * (y - contactCeilingY) >= 0 (y <= contactCeilingY)
        // For unilateral recession (14-13 or 12-11), also never coronal to max(p0.y, p1.y)
        const leftIdx = teeth.indexOf(join.leftFdi);
        const rightIdx = teeth.indexOf(join.rightFdi);
        const maxEndpointY = Math.max(
          geom.toothGm[leftIdx].right!.y,
          geom.toothGm[rightIdx].left!.y,
        );
        const allowedMaxY = Math.max(join.contactCeilingY, maxEndpointY);
        expect(pt.y).toBeLessThanOrEqual(allowedMaxY + 1e-4);
      }
    }

    // Specifically for bilateral recession 13-12 (both recessed > -2): strictly apical to BOTH contact points!
    const join13_12 = geom.gmJoins[1];
    const cp13M = geom.layout.placements[1].contactRight.y;
    const cp12D = geom.layout.placements[2].contactLeft.y;
    const lowerContactY = Math.min(cp13M, cp12D);
    for (const pt of join13_12.points) {
      expect(pt.y).toBeLessThanOrEqual(lowerContactY + 1e-4);
    }
  });

  it('T4: severe gingival hyperplasia (GM -6 and -19) produces no NaN, preserves min half-width, keeps BOP/SUP/PI inside canvas', () => {
    const chart = createDefaultChartData();
    chart['11'] = {
      ...createDefaultToothData(),
      recession_buccal: [-6, -5, -6],
      probing_depth_buccal: [3, 2, 3],
      bleeding_buccal: [true, true, true],
      suppuration_buccal: [true, false, true],
      plaque: [true, true, true, true],
    };
    chart['21'] = {
      ...createDefaultToothData(),
      recession_buccal: [-19, -19, -19],
      probing_depth_buccal: [2, 2, 2],
      bleeding_buccal: [true, true, true],
      plaque: [true, true, true, true],
    };

    const geom = buildAnatomicArchGeometry([11, 21], chart, 'buccal');
    assertAllFinite(geom);
    for (let i = 0; i < 2; i += 1) {
      const pl = geom.layout.placements[i];
      const gm = geom.toothGm[i];
      expect(pl.centerX - gm.left!.x).toBeGreaterThanOrEqual(ANATOMIC_MIN_HALF_WIDTH_PX - 1e-3);
      expect(gm.right!.x - pl.centerX).toBeGreaterThanOrEqual(ANATOMIC_MIN_HALF_WIDTH_PX - 1e-3);
    }
    for (const dot of [...geom.bopDots, ...geom.supDots, ...geom.plaqueDots]) {
      expect(dot.y).toBeGreaterThanOrEqual(0);
      expect(dot.y).toBeLessThanOrEqual(geom.layout.svgHeight);
    }
  });

  it('T5: extreme deep pockets past root apex (PD 15 and 19) safely truncate contour with |x-x0| >= 3px and no NaN', () => {
    const chart = createDefaultChartData();
    chart['14'] = {
      ...createDefaultToothData(),
      recession_buccal: [4, 4, 4],
      probing_depth_buccal: [15, 12, 14],
    };
    chart['13'] = {
      ...createDefaultToothData(),
      recession_buccal: [4, 4, 4],
      probing_depth_buccal: [19, 19, 19],
    };

    const geom = buildAnatomicArchGeometry([14, 13], chart, 'buccal');
    assertAllFinite(geom);
    for (let i = 0; i < 2; i += 1) {
      const pl = geom.layout.placements[i];
      const pd = geom.toothPd[i];
      expect(pl.centerX - pd.left!.x).toBeGreaterThanOrEqual(ANATOMIC_MIN_HALF_WIDTH_PX - 1e-3);
      expect(pd.right!.x - pl.centerX).toBeGreaterThanOrEqual(ANATOMIC_MIN_HALF_WIDTH_PX - 1e-3);
    }
    // PD strictly apical to GM everywhere
    const gmSeg = geom.gmSegments[0];
    for (const p of geom.pdSegments[0]) {
      const gmY = evalPolyAtX(gmSeg, p.x);
      if (gmY !== null) {
        expect(-1 * (p.y - gmY)).toBeGreaterThanOrEqual(-1e-4);
      }
    }
  });

  it('T6: isolated 8mm proximal deep pocket has zero cross-tooth Hermite overshoot (Fritsch-Carlson)', () => {
    const chart = createDefaultChartData();
    // 15 (left on screen) PD=(2,2,2), 14 (right on screen) stored [M=2, mid=2, D=8] -> screen left (D) = 8!
    chart['15'] = {
      ...createDefaultToothData(),
      recession_buccal: [-2, -1, -2],
      probing_depth_buccal: [2, 2, 2],
    };
    chart['14'] = {
      ...createDefaultToothData(),
      recession_buccal: [-2, -1, -2],
      probing_depth_buccal: [2, 2, 8],
    };

    const geom = buildAnatomicArchGeometry([15, 14], chart, 'buccal');
    assertAllFinite(geom);
    const pLeft = geom.toothPd[0].right!;
    const pRight = geom.toothPd[1].left!;
    const minY = Math.min(pLeft.y, pRight.y);
    const maxY = Math.max(pLeft.y, pRight.y);

    // Every PD sample in the interproximal gap (pLeft.x, pRight.x) must stay strictly within [minY, maxY]
    const gapPts = geom.pdSegments[0].filter((p) => p.x >= pLeft.x - 1e-4 && p.x <= pRight.x + 1e-4);
    expect(gapPts.length).toBeGreaterThan(5);
    for (const p of gapPts) {
      expect(p.y).toBeGreaterThanOrEqual(minY - 1e-3);
      expect(p.y).toBeLessThanOrEqual(maxY + 1e-3);
    }
  });

  it('T7: zero depth (0,0,0) and asymmetric (8,0,0) never cross GM and depthFills never flip', () => {
    const chart = createDefaultChartData();
    chart['14'] = {
      ...createDefaultToothData(),
      recession_buccal: [-1, 0, -1],
      probing_depth_buccal: [0, 0, 0],
    };
    chart['13'] = {
      ...createDefaultToothData(),
      recession_buccal: [-1, 0, -1],
      probing_depth_buccal: [8, 0, 0],
    };

    const geom = buildAnatomicArchGeometry([14, 13], chart, 'buccal');
    assertAllFinite(geom);
    expect(geom.depthFills).toHaveLength(1);
    const fill = geom.depthFills[0];
    const half = fill.points.length / 2;
    expect(Number.isInteger(half)).toBe(true);
    for (let k = 0; k < half; k += 1) {
      const upperPt = fill.points[k];
      const lowerPt = fill.points[fill.points.length - 1 - k];
      expect(upperPt.x).toBeCloseTo(lowerPt.x, 3);
      // Upper arch apicalDir = -1 -> lower (PD) must have y <= upper (GM)
      expect(-1 * (lowerPt.y - upperPt.y)).toBeGreaterThanOrEqual(-1e-4);
    }
  });

  it('T8: multi-root molar 16 buccal takes dual-root outer envelope vs 16 palatal single wide root, both <0.05px error', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      recession_buccal: [3, 3, 3],
      probing_depth_buccal: [5, 5, 5],
      recession_lingual: [3, 3, 3],
      probing_depth_lingual: [5, 5, 5],
    };

    const gBuccal = buildAnatomicArchGeometry([16], chart, 'buccal');
    const gLingual = buildAnatomicArchGeometry([16], chart, 'lingual');

    const pdB = gBuccal.toothPd[0];
    const pdL = gLingual.toothPd[0];
    const plB = gBuccal.layout.placements[0];
    const plL = gLingual.layout.placements[0];

    expect(outlineErrorPx(pdB.left!, plB, 'buccal', 'left')).toBeLessThan(0.05);
    expect(outlineErrorPx(pdB.right!, plB, 'buccal', 'right')).toBeLessThan(0.05);
    expect(outlineErrorPx(pdL.left!, plL, 'lingual', 'left')).toBeLessThan(0.05);
    expect(outlineErrorPx(pdL.right!, plL, 'lingual', 'right')).toBeLessThan(0.05);

    const spanBuccal = pdB.right!.x - pdB.left!.x;
    const spanLingual = pdL.right!.x - pdL.left!.x;
    expect(spanBuccal - spanLingual).toBeGreaterThan(5.0);
  });

  it('T9: four-quadrant mirroring (16 vs 26) and invertLingual vertical reflection', () => {
    const chart = createDefaultChartData();
    chart['16'] = { ...createDefaultToothData(), recession_buccal: [-2, -1, -2], probing_depth_buccal: [2, 1, 2] };
    chart['26'] = { ...createDefaultToothData(), recession_buccal: [-2, -1, -2], probing_depth_buccal: [2, 1, 2] };

    const g16 = buildAnatomicArchGeometry([16], chart, 'buccal');
    const g26 = buildAnatomicArchGeometry([26], chart, 'buccal');
    // On 16 (right quadrant), mesial (larger arcH -> larger y on upper) is on screen RIGHT
    expect(g16.layout.placements[0].cejRight.y).toBeGreaterThan(g16.layout.placements[0].cejLeft.y);
    // On 26 (left quadrant), mesial (larger arcH -> larger y on upper) is on screen LEFT
    expect(g26.layout.placements[0].cejLeft.y).toBeGreaterThan(g26.layout.placements[0].cejRight.y);
    expect(g16.layout.placements[0].cejRight.y).toBeCloseTo(g26.layout.placements[0].cejLeft.y, 4);

    // invertLingual reflects Y symmetrically around svgHeight / 2
    chart['16'].recession_lingual = [-2, -1, -2];
    chart['16'].probing_depth_lingual = [2, 1, 2];
    const gLinNormal = buildAnatomicArchGeometry([16], chart, 'lingual', { invertLingual: false });
    const gLinFlip = buildAnatomicArchGeometry([16], chart, 'lingual', { invertLingual: true });
    const H = gLinNormal.layout.svgHeight;
    expect(gLinNormal.layout.placements[0].cejVertexY + gLinFlip.layout.placements[0].cejVertexY).toBeCloseTo(H, 2);
    expect(gLinNormal.toothGm[0].center!.y + gLinFlip.toothGm[0].center!.y).toBeCloseTo(H, 2);
    expect(gLinNormal.toothPd[0].center!.y + gLinFlip.toothPd[0].center!.y).toBeCloseTo(H, 2);
  });

  it('T10 (Decision 8A): pure PD (GM all null) draws no GM line, renders PD & depthFills from implicit GM=0 CEJ arc', () => {
    const chart = createDefaultChartData();
    chart['14'] = { ...createDefaultToothData(), probing_depth_buccal: [3, 2, 4] };
    chart['13'] = { ...createDefaultToothData(), probing_depth_buccal: [4, 2, 3] };

    const geom = buildAnatomicArchGeometry([14, 13], chart, 'buccal');
    assertAllFinite(geom);
    expect(geom.gmSegments).toHaveLength(0);
    expect(geom.pdSegments).toHaveLength(1);
    expect(geom.depthFills).toHaveLength(1);
    // Central PD point is strictly 2mm apical to CEJ vertex
    const pl14 = geom.layout.placements[0];
    expect(geom.toothPd[0].center!.y).toBeCloseTo(pl14.cejVertexY - 2 * pl14.pxPerMm, 3);
  });

  it('T11 (Decision 6B + implant virtual half-height CEJ): prosthetics mix — bridge dashed GM / broken PD, implant half-height CEJ normal join, missing/removable breaks', () => {
    const chart = createDefaultChartData();
    chart['16'] = { ...createDefaultToothData(), tooth_type: 'natural', recession_buccal: [-2, -1, -2], probing_depth_buccal: [2, 2, 2] };
    chart['15'] = { ...createDefaultToothData(), tooth_type: 'bridge', recession_buccal: [0, 0, 0], probing_depth_buccal: [5, 5, 5] };
    chart['14'] = { ...createDefaultToothData(), tooth_type: 'implant', recession_buccal: [-1, 0, -1], probing_depth_buccal: [3, 2, 3], furcation_buccal: [2] };
    chart['13'] = { ...createDefaultToothData(), tooth_type: 'natural', recession_buccal: [-1, 0, -1], probing_depth_buccal: [2, 1, 2] };
    chart['12'] = { ...createDefaultToothData(), tooth_type: 'missing', recession_buccal: [0, 0, 0], probing_depth_buccal: [4, 4, 4] };
    chart['11'] = { ...createDefaultToothData(), tooth_type: 'removable', recession_buccal: [0, 0, 0], probing_depth_buccal: [4, 4, 4] };

    const geom = buildAnatomicArchGeometry([16, 15, 14, 13, 12, 11], chart, 'buccal');
    assertAllFinite(geom);

    // Bridge (15) has null CEJ, breaks PD into [16] and [14,13], and produces 1 dashed bridgeGmSegment
    expect(geom.cejItems[1].localPath).toBeNull();
    expect(geom.pdSegments).toHaveLength(2);
    expect(geom.depthFills).toHaveLength(2);
    expect(geom.bridgeGmSegments).toHaveLength(1);
    expect(geom.bridgeGmSegments[0][0].x).toBeCloseTo(geom.toothGm[0].right!.x, 2);
    expect(geom.bridgeGmSegments[0][geom.bridgeGmSegments[0].length - 1].x).toBeCloseTo(geom.toothGm[2].left!.x, 2);

    // Implant (14): rendered cejPath stays flat at cejY, calculation uses half-height virtual CEJ (0.55/0.7mm),
    // PD on implant fixture outline (<0.05px), no furcation, normal recession join (no longer implant-flat)
    const pl14 = geom.layout.placements[2];
    const spec14 = getAnatomicToothSideSvg(14, 'buccal', 'implant')!;
    expect(geom.cejItems[2].localPath).toBe(spec14.cejPath);
    expect(geom.cejItems[2].points.every((p) => Math.abs(p.y - pl14.cejVertexY) < 1e-3)).toBe(true);
    expect(pl14.cejLeft.y).toBeCloseTo(pl14.cejVertexY + 0.55 * pl14.pxPerMm, 3);
    expect(pl14.cejRight.y).toBeCloseTo(pl14.cejVertexY + 0.7 * pl14.pxPerMm, 3);
    expect(outlineErrorPx(geom.toothPd[2].left!, pl14, 'buccal', 'left')).toBeLessThan(0.05);
    expect(outlineErrorPx(geom.toothPd[2].right!, pl14, 'buccal', 'right')).toBeLessThan(0.05);
    expect(geom.furcationMarkers).toHaveLength(0);
    const impJoin = geom.gmJoins.find((j) => j.leftFdi === 14 && j.rightFdi === 13);
    expect(impJoin?.kind).toBe('recession');
  });

  it('implant virtual half-height CEJ drives GM, pure-PD implicit GM=0, KTW, markers, and normal joins while leaving classic unchanged', () => {
    // 1. Healthy upper anterior implants 11-21 flanked by natural 12, 22 (-2, -1, -2 / 2, 1, 2)
    const chartHealthy = createDefaultChartData();
    const teethFront = [12, 11, 21, 22];
    for (const fdi of teethFront) {
      chartHealthy[String(fdi)] = {
        ...createDefaultToothData(),
        tooth_type: fdi === 11 || fdi === 21 ? 'implant' : 'natural',
        recession_buccal: [-2, -1, -2],
        probing_depth_buccal: [2, 1, 2],
        keratinized_tissue_width: 3,
        bleeding_buccal: [true, true, true],
        suppuration_buccal: [false, true, false],
        plaque: [true, true, true, true],
      };
    }

    const chartAllNat = createDefaultChartData();
    for (const fdi of teethFront) {
      chartAllNat[String(fdi)] = {
        ...chartHealthy[String(fdi)],
        tooth_type: 'natural',
      };
    }

    const allItems = ['pd', 'gm', 'bop', 'sup', 'pi', 'ktw', 'furc'] as const;
    const gFront = buildAnatomicArchGeometry(teethFront, chartHealthy, 'buccal', { visibleItems: allItems });
    const gNat = buildAnatomicArchGeometry(teethFront, chartAllNat, 'buccal', { visibleItems: allItems });
    assertAllFinite(gFront);

    // No implant-flat joins anywhere.
    expect(gFront.gmJoins).toHaveLength(3);
    for (const j of gFront.gmJoins) {
      expect(j.kind).toBe('contact-tip');
      expect(j.points).toHaveLength(0);
    }

    // 11 implant central GM peak matches natural 11; mesial contact tip is at 1.5 + 2.0 = 3.5mm
    // (exact midpoint between flat 2.0mm and natural 5.0mm).
    const pl11 = gFront.layout.placements[1];
    const pl11Nat = gNat.layout.placements[1];
    expect(pl11.cejVertexY).toBeCloseTo(pl11Nat.cejVertexY, 4);
    expect(gFront.toothGm[1].center!.y).toBeCloseTo(gNat.toothGm[1].center!.y, 4);
    expect(gFront.toothGm[1].right!.y).toBeCloseTo(pl11.cejVertexY + 3.5 * pl11.pxPerMm, 2);
    expect(gFront.toothGm[1].left!.y).toBeCloseTo(pl11.cejVertexY + 3.2 * pl11.pxPerMm, 2);

    // Implant single-tooth GM curve follows p=2.8 arc through (L, A, R).
    const gm11Curve = gFront.toothGm[1].gmCurve;
    const midRightX = 0.5 * (gFront.toothGm[1].center!.x + gFront.toothGm[1].right!.x);
    const yMidRight = evalPolyAtX(gm11Curve, midRightX)!;
    const expectedRatio = Math.pow(0.5, ANATOMIC_CEJ_EXPONENT);
    const actualRatio =
      (yMidRight - gFront.toothGm[1].center!.y) /
      (gFront.toothGm[1].right!.y - gFront.toothGm[1].center!.y);
    expect(actualRatio).toBeCloseTo(expectedRatio, 2);

    // BOP & PI markers on implant follow virtual CEJ arc vertically (proximal markers coronal to center).
    const imp11Bop = gFront.bopDots.slice(3, 6);
    expect(imp11Bop).toHaveLength(3);
    expect(imp11Bop[0].y).toBeGreaterThan(imp11Bop[1].y);
    expect(imp11Bop[2].y).toBeGreaterThan(imp11Bop[0].y);
    const imp11Pi = gFront.plaqueDots.slice(3, 6);
    expect(imp11Pi).toHaveLength(3);
    expect(imp11Pi[0].y).toBeGreaterThan(imp11Pi[1].y);
    expect(imp11Pi[2].y).toBeGreaterThan(imp11Pi[0].y);

    // KTW curve on implant starts at exact center anchor, derives side knots from virtual CEJ GM,
    // and stays strictly apical to GM.
    expect(gFront.ktwSegments).toHaveLength(1);
    const ktwCenterY = evalPolyAtX(gFront.ktwSegments[0], pl11.centerX)!;
    expect(ktwCenterY).toBeCloseTo(gFront.toothGm[1].center!.y - 3 * pl11.pxPerMm, 2);
    const ktw11RightY = evalPolyAtX(gFront.ktwSegments[0], gFront.toothGm[1].right!.x)!;
    const expectedKtw11RightY =
      ktwCenterY + 0.5 * (gFront.toothGm[1].right!.y - gFront.toothGm[1].center!.y);
    expect(ktw11RightY).toBeCloseTo(expectedKtw11RightY, 1);
    for (const p of gFront.ktwSegments[0]) {
      const gmY = evalPolyAtX(gFront.gmSegments[0], p.x);
      if (gmY !== null) expect(-1 * (p.y - gmY)).toBeGreaterThanOrEqual(-1e-4);
    }

    // Recessed implant-implant pair (11-21) uses normal 'recession' join, never 'implant-flat'.
    const chartRec = createDefaultChartData();
    chartRec['11'] = { ...createDefaultToothData(), tooth_type: 'implant', recession_buccal: [1, 2, 1], probing_depth_buccal: [3, 2, 3] };
    chartRec['21'] = { ...createDefaultToothData(), tooth_type: 'implant', recession_buccal: [1, 2, 1], probing_depth_buccal: [3, 2, 3] };
    const gRec = buildAnatomicArchGeometry([11, 21], chartRec, 'buccal');
    expect(gRec.gmJoins).toHaveLength(1);
    expect(gRec.gmJoins[0].kind).toBe('recession');

    // 2. Pure-PD (implicit GM=0) on implant 16 uses virtual half-height 0.4/0.5mm arc.
    const chartPurePd = createDefaultChartData();
    chartPurePd['16'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      probing_depth_buccal: [3, 2, 3],
    };
    const gPure = buildAnatomicArchGeometry([16], chartPurePd, 'buccal');
    const pl16 = gPure.layout.placements[0];
    expect(gPure.gmSegments).toHaveLength(0);
    expect(gPure.pdSegments).toHaveLength(1);
    expect(gPure.depthFills).toHaveLength(1);
    // Implicit GM=0 effective endpoints reflect half-height virtual CEJ (0.4mm distal left, 0.5mm mesial right).
    expect(gPure.toothGm[0].effectiveLeft.y).toBeCloseTo(pl16.cejVertexY + 0.4 * pl16.pxPerMm, 3);
    expect(gPure.toothGm[0].effectiveRight.y).toBeCloseTo(pl16.cejVertexY + 0.5 * pl16.pxPerMm, 3);
    // PD proximal endpoints offset apically by 3mm from the virtual CEJ arc (not flat cejY).
    expect(gPure.toothPd[0].left!.y).toBeCloseTo(pl16.cejVertexY + (0.4 - 3) * pl16.pxPerMm, 3);
    expect(gPure.toothPd[0].center!.y).toBeCloseTo(pl16.cejVertexY - 2 * pl16.pxPerMm, 3);
    expect(gPure.toothPd[0].right!.y).toBeCloseTo(pl16.cejVertexY + (0.5 - 3) * pl16.pxPerMm, 3);
    // Depth fill upper boundary curves with the virtual arc (p=2.8) evaluated at PD's narrower fixture X.
    const fill16 = gPure.depthFills[0];
    const upper16 = fill16.points.slice(0, fill16.points.length / 2);
    const fillMidY = evalPolyAtX(upper16, pl16.centerX)!;
    expect(fillMidY).toBeCloseTo(pl16.cejVertexY, 2);
    const { effectiveLeft, effectiveCenter, effectiveRight } = gPure.toothGm[0];
    expect(upper16[0].y).toBeCloseTo(
      evalBacY(upper16[0].x, effectiveLeft, effectiveCenter, effectiveRight),
      2,
    );
    expect(upper16[upper16.length - 1].y).toBeCloseTo(
      evalBacY(upper16[upper16.length - 1].x, effectiveLeft, effectiveCenter, effectiveRight),
      2,
    );
    // Proximal upper fill endpoints are strictly coronal to the central vertex (curved, not flat).
    expect(upper16[0].y).toBeGreaterThan(pl16.cejVertexY + 0.1 * pl16.pxPerMm);
    expect(upper16[upper16.length - 1].y).toBeGreaterThan(pl16.cejVertexY + 0.1 * pl16.pxPerMm);
    // Verify ANATOMIC_SVG_UNITS_PER_MM consistency
    expect(pl16.pxPerMm).toBeCloseTo(ANATOMIC_SVG_UNITS_PER_MM * pl16.scale, 6);

    // 3. Classic mode has zero difference between implant and natural tooth (except furcation, already excluded).
    const classicImp = buildQuadrantDepthLines(teethFront, chartHealthy, 'buccal', 0, false, allItems);
    const classicNat = buildQuadrantDepthLines(teethFront, chartAllNat, 'buccal', 0, false, allItems);
    expect(classicImp).toEqual(classicNat);
  });

  it('T12 (visibleItems decoupling, KTW full-curve clamp, Decision 10B contour-aligned markers)', () => {
    const chart = createDefaultChartData();
    chart['14'] = {
      ...createDefaultToothData(),
      recession_buccal: [-2, -1, -2],
      probing_depth_buccal: [3, 2, 3],
      keratinized_tissue_width: 0,
      bleeding_buccal: [true, false, true],
      suppuration_buccal: [true, true, false],
      plaque: [true, true, true, true],
    };
    chart['13'] = {
      ...createDefaultToothData(),
      recession_buccal: [-2, 1, -2],
      probing_depth_buccal: [3, 2, 3],
      keratinized_tissue_width: 1,
    };

    const gAll = buildAnatomicArchGeometry([14, 13], chart, 'buccal', {
      visibleItems: ['pd', 'gm', 'bop', 'sup', 'pi', 'ktw', 'furc'],
    });
    const gPdOnly = buildAnatomicArchGeometry([14, 13], chart, 'buccal', {
      visibleItems: ['pd', 'bop'],
    });

    // Hiding GM must not change PD paths by even 1 bit
    expect(gPdOnly.gmSegments).toHaveLength(0);
    expect(gPdOnly.pdSegments).toEqual(gAll.pdSegments);
    expect(gPdOnly.depthFills).toEqual(gAll.depthFills);

    // KTW must stay strictly apical to full GM curve everywhere (including papilla region)
    expect(gAll.ktwSegments).toHaveLength(1);
    const gmSeg = gAll.gmSegments[0];
    for (const p of gAll.ktwSegments[0]) {
      const gmY = evalPolyAtX(gmSeg, p.x);
      if (gmY !== null) {
        expect(-1 * (p.y - gmY)).toBeGreaterThanOrEqual(-1e-4);
      }
    }

    // Decision 10B: BOP/SUP/PI X follow B/C contour, proximal markers pulled
    // 5px toward the centre so neighbouring teeth's markers separate
    const gm14 = gAll.toothGm[0];
    expect(gAll.bopDots).toHaveLength(2);
    expect(gAll.bopDots[0].x).toBeCloseTo(gm14.left!.x + 5, 2);
    expect(gAll.bopDots[1].x).toBeCloseTo(gm14.right!.x - 5, 2);
    expect(gAll.supDots).toHaveLength(2);
    expect(gAll.supDots[0].x).toBeCloseTo(gm14.center!.x, 2);
    expect(gAll.supDots[1].x).toBeCloseTo(gm14.right!.x - 5, 2);
    expect(gAll.supDots[1].coPositiveWithBop).toBe(true);
    expect(gAll.plaqueDots[0].x).toBeCloseTo(gm14.left!.x + 5, 2);
    expect(gAll.plaqueDots[1].x).toBeCloseTo(gm14.center!.x, 2);
    expect(gAll.plaqueDots[2].x).toBeCloseTo(gm14.right!.x - 5, 2);
  });

  it('Decision 1丙 & 9A & degradation: separator boundaries, reverse arc, missing central A, single tooth', () => {
    const chart = createDefaultChartData();
    // 1丙: 16-tooth full upper arch produces 17 monotone separator boundaries with aligned midline
    const gFull = buildAnatomicArchGeometry(UPPER_TEETH_LEFT_TO_RIGHT, chart, 'buccal', { midlineGap: 1 });
    expect(gFull.layout.separators).toHaveLength(17);
    for (let i = 1; i < gFull.layout.separators.length; i += 1) {
      expect(gFull.layout.separators[i].toothX).toBeGreaterThan(gFull.layout.separators[i - 1].toothX);
      expect(gFull.layout.separators[i].gridX).toBeGreaterThan(gFull.layout.separators[i - 1].gridX);
    }
    const midSep = gFull.layout.separators.find((s) => s.isMidline)!;
    expect(midSep.leftFdi).toBe(11);
    expect(midSep.rightFdi).toBe(21);
    expect(Math.abs(midSep.toothX - midSep.gridX)).toBeLessThan(0.5);

    // 9A: data-first reverse arc when proximal GM is much more apical than central GM
    chart['14'] = {
      ...createDefaultToothData(),
      recession_buccal: [5, -1, 5],
      probing_depth_buccal: [2, 2, 2],
    };
    const gRev = buildAnatomicArchGeometry([14], chart, 'buccal');
    const gm14 = gRev.toothGm[0];
    // Upper: apical = smaller Y, so proximal (+5) is smaller Y than center (-1), and curve passes strictly through L, A, R
    expect(gm14.left!.y).toBeLessThan(gm14.center!.y);
    expect(gm14.right!.y).toBeLessThan(gm14.center!.y);
    expect(gRev.gmSegments[0][0].y).toBeCloseTo(gm14.left!.y, 2);
    expect(gRev.gmSegments[0][gRev.gmSegments[0].length - 1].y).toBeCloseTo(gm14.right!.y, 2);

    // Missing central A -> B-C linear degradation and no interproximal papilla joins
    const chartDeg = createDefaultChartData();
    chartDeg['15'] = { ...createDefaultToothData(), recession_buccal: [-2, -1, -2], probing_depth_buccal: [2, 1, 2] };
    chartDeg['14'] = { ...createDefaultToothData(), recession_buccal: [2, null, 2], probing_depth_buccal: [3, null, 3] };
    chartDeg['13'] = { ...createDefaultToothData(), recession_buccal: [-2, -1, -2], probing_depth_buccal: [2, 1, 2] };
    const gDeg = buildAnatomicArchGeometry([15, 14, 13], chartDeg, 'buccal');
    expect(gDeg.toothGm[1].allowLeftJoin).toBe(false);
    expect(gDeg.toothGm[1].allowRightJoin).toBe(false);
    expect(gDeg.gmJoins).toHaveLength(0);
    expect(gDeg.gmSegments).toHaveLength(3);
    expect(gDeg.pdSegments).toHaveLength(3);
  });

  it('1000-case seeded random stress test: 100% non-crossing PD/KTW, non-flipping depthFills, zero NaN', () => {
    // Deterministic xorshift32 PRNG
    let seed = 0x517cc1b7;
    const rand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 0x100000000;
    };
    const randInt = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

    const toothTypes: ToothType[] = [
      'natural', 'natural', 'natural', 'natural', 'natural',
      'crown', 'implant', 'bridge', 'missing', 'removable',
    ];

    let nonFiniteCount = 0;
    let pdCrossCount = 0;
    let fillFlipCount = 0;
    let ktwCrossCount = 0;
    let totalPdPointsChecked = 0;
    let totalKtwPointsChecked = 0;

    const checkFinite = (pts: readonly DepthPoint[]) => {
      for (const p of pts) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) nonFiniteCount += 1;
      }
    };

    for (let trial = 0; trial < 1000; trial += 1) {
      const isUpper = trial % 2 === 0;
      const side: 'buccal' | 'lingual' = trial % 4 < 2 ? 'buccal' : 'lingual';
      const invertLingual = side === 'lingual' && trial % 8 >= 4;
      const fullArch = isUpper ? UPPER_TEETH_LEFT_TO_RIGHT : LOWER_TEETH_LEFT_TO_RIGHT;
      // Pick a 4-tooth window across the arch to test all tooth types & junctions fast
      const start = trial % (fullArch.length - 3);
      const teeth = fullArch.slice(start, start + 4);
      const chart: ChartData = {};

      for (const fdi of teeth) {
        const toothType = toothTypes[randInt(0, toothTypes.length - 1)];
        const purePd = rand() < 0.15;
        const gmVal = () => (purePd || rand() < 0.08 ? null : randInt(-8, 10));
        const pdVal = () => (rand() < 0.08 ? null : randInt(0, 16));
        const gmTriple: [number | null, number | null, number | null] = [gmVal(), gmVal(), gmVal()];
        const pdTriple: [number | null, number | null, number | null] = [pdVal(), pdVal(), pdVal()];
        const ktw = side === 'buccal' && rand() < 0.5 ? randInt(0, 10) : null;

        chart[String(fdi)] = {
          ...createDefaultToothData(),
          tooth_type: toothType,
          recession_buccal: side === 'buccal' ? gmTriple : [null, null, null],
          recession_lingual: side === 'lingual' ? gmTriple : [null, null, null],
          probing_depth_buccal: side === 'buccal' ? pdTriple : [null, null, null],
          probing_depth_lingual: side === 'lingual' ? pdTriple : [null, null, null],
          keratinized_tissue_width: ktw,
        };
      }

      const geom = buildAnatomicArchGeometry(teeth, chart, side, {
        invertLingual,
        visibleItems: ['pd', 'gm', 'bop', 'sup', 'pi', 'ktw', 'furc'],
      });
      for (const seg of geom.gmSegments) checkFinite(seg);
      for (const seg of geom.bridgeGmSegments) checkFinite(seg);
      for (const seg of geom.pdSegments) checkFinite(seg);
      for (const seg of geom.ktwSegments) checkFinite(seg);
      for (const fill of geom.depthFills) checkFinite(fill.points);
      checkFinite(geom.bopDots);
      checkFinite(geom.supDots);
      checkFinite(geom.plaqueDots);

      const apicalDir = geom.layout.placements[0].apicalDir;

      // 100% PD non-crossing against GM segments
      for (const pdSeg of geom.pdSegments) {
        for (const p of pdSeg) {
          totalPdPointsChecked += 1;
          for (const gmSeg of geom.gmSegments) {
            const gmY = evalPolyAtX(gmSeg, p.x);
            if (gmY !== null && apicalDir * (p.y - gmY) < -1e-6) {
              pdCrossCount += 1;
            }
          }
        }
      }

      // 100% depthFills non-flipping
      for (const fill of geom.depthFills) {
        const half = fill.points.length / 2;
        for (let k = 0; k < half; k += 1) {
          const u = fill.points[k];
          const l = fill.points[fill.points.length - 1 - k];
          if (apicalDir * (l.y - u.y) < -1e-6) {
            fillFlipCount += 1;
          }
        }
      }

      // 100% KTW non-crossing against GM segments
      for (const ktwSeg of geom.ktwSegments) {
        for (const p of ktwSeg) {
          totalKtwPointsChecked += 1;
          for (const gmSeg of geom.gmSegments) {
            const gmY = evalPolyAtX(gmSeg, p.x);
            if (gmY !== null && apicalDir * (p.y - gmY) < -1e-6) {
              ktwCrossCount += 1;
            }
          }
        }
      }
    }

    expect(totalPdPointsChecked).toBeGreaterThan(50_000);
    expect(totalKtwPointsChecked).toBeGreaterThan(10_000);
    expect(nonFiniteCount).toBe(0);
    expect(pdCrossCount).toBe(0);
    expect(fillFlipCount).toBe(0);
    expect(ktwCrossCount).toBe(0);
  });
});
