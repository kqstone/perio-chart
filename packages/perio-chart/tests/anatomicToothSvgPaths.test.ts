import { describe, expect, it } from 'vitest';
import {
  ANATOMIC_CEJ_ARC_HEIGHTS_MM,
  ANATOMIC_CONTACT_CEJ_OFFSET_MM,
  ANATOMIC_LOWER_ARCH_X_SCALE,
  ANATOMIC_SVG_UNITS_PER_MM,
  ANATOMIC_TOOTH_SVG_SPECS,
  evalCejArcY,
  findOutlineWallX,
  getAnatomicCejArcHeightsMm,
  getAnatomicToothSideSvg,
  sampleSvgPath,
} from '../src/anatomicToothSvgPaths';
import {
  extractAnatomicContourLut,
  getAnatomicContourLut,
  queryAnatomicContourX,
} from '../src/anatomicContourLut';
import { layoutAnatomicArchRow } from '../src/anatomicGeometry';
import { TOOTH_SVG_SPECS } from '../src/toothSvgPaths';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  createDefaultChartData,
  type ToothType,
} from '../src/types';

const ALL_32_FDI = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];

describe('Anatomic tooth SVG specs (35/36 agy specification)', () => {
  it('defines all 32 FDI teeth for both buccal and lingual sides without mutating classic specs', () => {
    expect(Object.keys(ANATOMIC_TOOTH_SVG_SPECS)).toHaveLength(32);
    for (const fdi of ALL_32_FDI) {
      const spec = ANATOMIC_TOOTH_SVG_SPECS[fdi];
      expect(spec).toBeDefined();
      for (const side of ['buccal', 'lingual'] as const) {
        const s = spec[side];
        const classic = TOOTH_SVG_SPECS[fdi][side];
        expect(s.cejY).toBe(classic.cejY);
        expect(s.cejPath).not.toBeNull();
        if (fdi < 30) {
          // Upper arch keeps classic outline byte-identical
          expect(s.outline).toBe(classic.outline);
          expect(s.xScale).toBe(1);
        } else {
          // Lower arch applies uniform horizontal widen 1.065 around x=30
          expect(s.xScale).toBe(ANATOMIC_LOWER_ARCH_X_SCALE);
        }
      }
    }
  });

  it('satisfies exact 2.0mm (6.4u) contact-to-proximal-CEJ vertical offset and endpoints on outline walls', () => {
    const expectedOffset = ANATOMIC_CONTACT_CEJ_OFFSET_MM * ANATOMIC_SVG_UNITS_PER_MM; // 6.4
    for (const fdi of ALL_32_FDI) {
      for (const side of ['buccal', 'lingual'] as const) {
        const s = ANATOMIC_TOOTH_SVG_SPECS[fdi][side];
        // Vertical distance strictly 2.0mm = 6.4 SVG units
        expect(Math.abs(s.contactLeft.y - s.cejLeft.y)).toBeCloseTo(expectedOffset, 4);
        expect(Math.abs(s.contactRight.y - s.cejRight.y)).toBeCloseTo(expectedOffset, 4);
        // Contact points lie strictly coronal to proximal CEJ
        expect(s.coronalDir * (s.contactLeft.y - s.cejLeft.y)).toBeCloseTo(expectedOffset, 4);
        expect(s.coronalDir * (s.contactRight.y - s.cejRight.y)).toBeCloseTo(expectedOffset, 4);

        // Endpoints lie strictly on outline walls (< 0.01 SVG units)
        const wallCejL = findOutlineWallX(s.outlinePoints, s.cejLeft.y, 'left');
        const wallCejR = findOutlineWallX(s.outlinePoints, s.cejRight.y, 'right');
        const wallCpL = findOutlineWallX(s.outlinePoints, s.contactLeft.y, 'left');
        const wallCpR = findOutlineWallX(s.outlinePoints, s.contactRight.y, 'right');
        expect(wallCejL).not.toBeNull();
        expect(wallCejR).not.toBeNull();
        expect(wallCpL).not.toBeNull();
        expect(wallCpR).not.toBeNull();
        expect(Math.abs(s.cejLeft.x - wallCejL!)).toBeLessThan(0.01);
        expect(Math.abs(s.cejRight.x - wallCejR!)).toBeLessThan(0.01);
        expect(Math.abs(s.contactLeft.x - wallCpL!)).toBeLessThan(0.01);
        expect(Math.abs(s.contactRight.x - wallCpR!)).toBeLessThan(0.01);
      }
    }
  });

  it('produces single rootward-convex p=2.8 CEJ arcs with zero S-inflection across all 32 teeth', () => {
    for (const fdi of ALL_32_FDI) {
      for (const side of ['buccal', 'lingual'] as const) {
        const s = ANATOMIC_TOOTH_SVG_SPECS[fdi][side];
        const pts = sampleSvgPath(s.cejPath!, 24);
        expect(pts.length).toBeGreaterThan(20);
        // Check deviation from analytical p=2.8 curve is < 0.02 SVG units everywhere
        for (const p of pts) {
          const expectedY = evalCejArcY(p.x, s.cejLeft, s.cejVertex, s.cejRight);
          expect(Math.abs(p.y - expectedY)).toBeLessThan(0.02);
        }
        // Check convexity: second difference in coronalDir * y is non-negative (no S-inflection)
        for (let k = 1; k < pts.length - 1; k += 1) {
          const prev = pts[k - 1];
          const cur = pts[k];
          const next = pts[k + 1];
          if (cur.x > prev.x + 1e-4 && next.x > cur.x + 1e-4) {
            const slope1 = (cur.y - prev.y) / (cur.x - prev.x);
            const slope2 = (next.y - cur.y) / (next.x - cur.x);
            // For coronalDir=+1 (upper), y curves upward (convex downward: slope increases -> slope2 >= slope1)
            // For coronalDir=-1 (lower), y curves downward (slope decreases -> slope2 <= slope1)
            expect(s.coronalDir * (slope2 - slope1)).toBeGreaterThanOrEqual(-1e-3);
          }
        }
      }
    }
  });

  it('enforces anatomical arc-height invariants (M > D, anterior > posterior, lingual < buccal, mirror symmetry)', () => {
    const upperCanonical = [11, 12, 13, 14, 15, 16, 17, 18];
    const lowerCanonical = [41, 42, 43, 44, 45, 46, 47, 48];
    for (const seq of [upperCanonical, lowerCanonical]) {
      for (let i = 0; i < seq.length; i += 1) {
        const fdi = seq[i];
        const entry = ANATOMIC_CEJ_ARC_HEIGHTS_MM[fdi];
        expect(entry.buccal.mesial).toBeGreaterThan(entry.buccal.distal);
        expect(entry.lingual.mesial).toBeGreaterThan(entry.lingual.distal);
        expect(entry.lingual.mesial).toBeLessThan(entry.buccal.mesial);
        expect(entry.lingual.distal).toBeLessThan(entry.buccal.distal);
        expect(entry.lingual.distal).toBeGreaterThan(0);
        if (i > 0) {
          const prev = ANATOMIC_CEJ_ARC_HEIGHTS_MM[seq[i - 1]];
          expect(entry.buccal.mesial).toBeLessThanOrEqual(prev.buccal.mesial);
          expect(entry.buccal.distal).toBeLessThanOrEqual(prev.buccal.distal);
        }
      }
    }
    // Left-right quadrant mirror symmetry
    for (let num = 1; num <= 8; num += 1) {
      for (const [rightFdi, leftFdi] of [[10 + num, 20 + num], [40 + num, 30 + num]]) {
        for (const side of ['buccal', 'lingual'] as const) {
          const rArc = getAnatomicCejArcHeightsMm(rightFdi, side);
          const lArc = getAnatomicCejArcHeightsMm(leftFdi, side);
          expect(lArc.left).toBe(rArc.right);
          expect(lArc.right).toBe(rArc.left);
        }
      }
    }
  });

  it('meets draw36 arch width ratio (lower/upper in 97.5%-98.5%) and zero-gap contact layout', () => {
    const chart = createDefaultChartData();
    const upperB = layoutAnatomicArchRow(UPPER_TEETH_LEFT_TO_RIGHT, chart, 'buccal');
    const upperL = layoutAnatomicArchRow(UPPER_TEETH_LEFT_TO_RIGHT, chart, 'lingual');
    const lowerB = layoutAnatomicArchRow(LOWER_TEETH_LEFT_TO_RIGHT, chart, 'buccal');
    const lowerL = layoutAnatomicArchRow(LOWER_TEETH_LEFT_TO_RIGHT, chart, 'lingual');

    const ratioB = lowerB.archWidthSvg / upperB.archWidthSvg;
    const ratioL = lowerL.archWidthSvg / upperL.archWidthSvg;
    expect(ratioB).toBeGreaterThanOrEqual(0.975);
    expect(ratioB).toBeLessThanOrEqual(0.985);
    expect(ratioL).toBeGreaterThanOrEqual(0.975);
    expect(ratioL).toBeLessThanOrEqual(0.985);
    expect(Math.abs(lowerB.archWidthSvg - lowerL.archWidthSvg)).toBeLessThanOrEqual(1.0);

    // Zero overlap and zero minimum horizontal gap in crown region for all 4 rows
    for (const [teeth, layout, side] of [
      [UPPER_TEETH_LEFT_TO_RIGHT, upperB, 'buccal'],
      [UPPER_TEETH_LEFT_TO_RIGHT, upperL, 'lingual'],
      [LOWER_TEETH_LEFT_TO_RIGHT, lowerB, 'buccal'],
      [LOWER_TEETH_LEFT_TO_RIGHT, lowerL, 'lingual'],
    ] as const) {
      for (let i = 0; i < teeth.length - 1; i += 1) {
        const pL = layout.placements[i];
        const pR = layout.placements[i + 1];
        const sL = getAnatomicToothSideSvg(teeth[i], side)!;
        const sR = getAnatomicToothSideSvg(teeth[i + 1], side)!;
        const offL = (pL.translateX - layout.placements[0].translateX) / layout.scale;
        const offR = (pR.translateX - layout.placements[0].translateX) / layout.scale;
        const y0 = sL.coronalDir > 0 ? sL.cejY : Math.max(sL.yMin, sR.yMin);
        const y1 = sL.coronalDir > 0 ? Math.min(sL.yMax, sR.yMax) : sL.cejY;
        let minGap = Infinity;
        for (let y = y0; y <= y1; y += 0.25) {
          const rx = findOutlineWallX(sL.outlinePoints, y, 'right');
          const lx = findOutlineWallX(sR.outlinePoints, y, 'left');
          if (rx !== null && lx !== null) {
            minGap = Math.min(minGap, (lx + offR) - (rx + offL));
          }
        }
        expect(Math.abs(minGap)).toBeLessThan(0.05);
      }
    }
  });

  it('handles all prosthetic variants cleanly (implant flat shoulder SVG + half-height virtual CEJ, bridge/removable/missing null CEJ)', () => {
    const types: ToothType[] = ['natural', 'crown', 'implant', 'bridge', 'removable', 'missing'];
    for (const t of types) {
      const s16 = getAnatomicToothSideSvg(16, 'buccal', t)!;
      const s46 = getAnatomicToothSideSvg(46, 'buccal', t)!;
      const nat16 = getAnatomicToothSideSvg(16, 'buccal', 'natural')!;
      expect(s16.outline).toMatch(/^M\s+.*Z$/);
      expect(s46.outline).toMatch(/^M\s+.*Z$/);
      if (t === 'natural' || t === 'crown') {
        expect(s16.cejPath).toMatch(/^M\s+.*C\s+/);
      } else if (t === 'implant') {
        // Rendered abutment-crown junction line remains strictly flat at cejY with exact wall endpoints.
        const flatL = findOutlineWallX(s16.outlinePoints, s16.cejY, 'left')!;
        const flatR = findOutlineWallX(s16.outlinePoints, s16.cejY, 'right')!;
        const fmt = (v: number) => {
          const r = Number(v.toFixed(3));
          return Object.is(r, -0) ? '0' : String(r);
        };
        expect(s16.cejPath).toBe(`M ${fmt(flatL)} ${fmt(s16.cejY)} L ${fmt(flatR)} ${fmt(s16.cejY)}`);
        // Calculation-only virtual CEJ arc is half of the natural tooth (16 buccal: 0.8/1.0 -> 0.4/0.5).
        expect(s16.cejY).toBe(nat16.cejY);
        expect(s16.arcHeightLeftMm).toBeCloseTo(0.4, 6);
        expect(s16.arcHeightRightMm).toBeCloseTo(0.5, 6);
      } else {
        expect(s16.cejPath).toBeNull();
      }
    }
  });

  it('gives every implant tooth across all 32 FDI positions half-height virtual CEJ while keeping SVG paths flat and unchanged', () => {
    const fmt = (v: number) => {
      const r = Number(v.toFixed(3));
      return Object.is(r, -0) ? '0' : String(r);
    };
    const expectedOffset = ANATOMIC_CONTACT_CEJ_OFFSET_MM * ANATOMIC_SVG_UNITS_PER_MM;

    for (const fdi of ALL_32_FDI) {
      for (const side of ['buccal', 'lingual'] as const) {
        const nat = getAnatomicToothSideSvg(fdi, side, 'natural')!;
        const imp = getAnatomicToothSideSvg(fdi, side, 'implant')!;

        // Central CEJ vertex stays identical to the natural tooth.
        expect(imp.cejY).toBe(nat.cejY);
        expect(imp.cejVertex).toEqual(nat.cejVertex);

        // Half-height virtual arc (screen left/right order preserved, including mirroring).
        expect(imp.arcHeightLeftMm).toBeCloseTo(nat.arcHeightLeftMm * 0.5, 6);
        expect(imp.arcHeightRightMm).toBeCloseTo(nat.arcHeightRightMm * 0.5, 6);
        expect(imp.cejLeft.y).toBeCloseTo(
          imp.cejY + imp.coronalDir * imp.arcHeightLeftMm * ANATOMIC_SVG_UNITS_PER_MM,
          4,
        );
        expect(imp.cejRight.y).toBeCloseTo(
          imp.cejY + imp.coronalDir * imp.arcHeightRightMm * ANATOMIC_SVG_UNITS_PER_MM,
          4,
        );

        // Contact points lie strictly 2.0mm coronal to the virtual proximal CEJ points.
        expect(imp.coronalDir * (imp.contactLeft.y - imp.cejLeft.y)).toBeCloseTo(expectedOffset, 4);
        expect(imp.coronalDir * (imp.contactRight.y - imp.cejRight.y)).toBeCloseTo(expectedOffset, 4);

        // Rendered CEJ path stays strictly horizontal at y = cejY matching outline crossings at cejY.
        const flatL = findOutlineWallX(imp.outlinePoints, imp.cejY, 'left')!;
        const flatR = findOutlineWallX(imp.outlinePoints, imp.cejY, 'right')!;
        expect(imp.cejPath).toBe(`M ${fmt(flatL)} ${fmt(imp.cejY)} L ${fmt(flatR)} ${fmt(imp.cejY)}`);
      }
    }

    // Explicit worked examples from spec:
    // 11 buccal: distal 2.4 / mesial 3.0 -> 1.2 / 1.5 (right quadrant: left=distal, right=mesial)
    const imp11B = getAnatomicToothSideSvg(11, 'buccal', 'implant')!;
    expect(imp11B.arcHeightLeftMm).toBeCloseTo(1.2, 6);
    expect(imp11B.arcHeightRightMm).toBeCloseTo(1.5, 6);
    // 21 buccal mirrored: left=mesial 1.5, right=distal 1.2
    const imp21B = getAnatomicToothSideSvg(21, 'buccal', 'implant')!;
    expect(imp21B.arcHeightLeftMm).toBeCloseTo(1.5, 6);
    expect(imp21B.arcHeightRightMm).toBeCloseTo(1.2, 6);
    // 16 buccal: distal 0.8 / mesial 1.0 -> 0.4 / 0.5
    const imp16B = getAnatomicToothSideSvg(16, 'buccal', 'implant')!;
    expect(imp16B.arcHeightLeftMm).toBeCloseTo(0.4, 6);
    expect(imp16B.arcHeightRightMm).toBeCloseTo(0.5, 6);
  });
});

describe('Homologous contour LUT extraction', () => {
  it('matches the true sampled Bezier outline within 0.03 SVG units across natural and implant teeth', () => {
    for (const fdi of [16, 13, 11, 26, 46, 41, 31]) {
      for (const side of ['buccal', 'lingual'] as const) {
        for (const toothType of ['natural', 'implant'] as const) {
          const spec = getAnatomicToothSideSvg(fdi, side, toothType)!;
          const lut = extractAnatomicContourLut(spec);
          // Test 10 interior scanlines within safe range
          for (let k = 1; k < 10; k += 1) {
            const y = lut.safeMinY + ((lut.safeMaxY - lut.safeMinY) * k) / 10;
            const lutL = queryAnatomicContourX(lut, 'left', y);
            const lutR = queryAnatomicContourX(lut, 'right', y);
            const trueL = findOutlineWallX(spec.outlinePoints, y, 'left')!;
            const trueR = findOutlineWallX(spec.outlinePoints, y, 'right')!;
            expect(Math.abs(lutL - trueL)).toBeLessThan(0.03);
            expect(Math.abs(lutR - trueR)).toBeLessThan(0.03);
          }
        }
      }
    }
  });

  it('extracts distinct buccal dual-root outer envelope vs palatal single wide root for 16', () => {
    const lutB = getAnatomicContourLut(16, 'buccal', 'natural')!;
    const lutL = getAnatomicContourLut(16, 'lingual', 'natural')!;
    // At furcation depth y = 39 (upper root region)
    const widthB = queryAnatomicContourX(lutB, 'right', 39) - queryAnatomicContourX(lutB, 'left', 39);
    const widthL = queryAnatomicContourX(lutL, 'right', 39) - queryAnatomicContourX(lutL, 'left', 39);
    expect(widthB - widthL).toBeGreaterThan(5.0);
  });

  it('safely truncates out-of-bounds queries past apex and crown without NaN or zero-width collapse', () => {
    const lut = getAnatomicContourLut(41, 'buccal', 'natural')!;
    for (const extremeY of [-100, 0, 5, 105, 250]) {
      const lx = queryAnatomicContourX(lut, 'left', extremeY);
      const rx = queryAnatomicContourX(lut, 'right', extremeY);
      expect(Number.isFinite(lx)).toBe(true);
      expect(Number.isFinite(rx)).toBe(true);
      expect(lut.centerX - lx).toBeGreaterThanOrEqual(lut.minHalfWidthSvg - 1e-6);
      expect(rx - lut.centerX).toBeGreaterThanOrEqual(lut.minHalfWidthSvg - 1e-6);
    }
  });
});
