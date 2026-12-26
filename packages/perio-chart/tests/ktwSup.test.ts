import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { deflateSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  ALL_PERIO_ITEMS,
  DEFAULT_PERIO_ITEMS,
  PERIO_MESSAGES,
  PerioChartBoard,
  QR_PAYLOAD_PREFIX,
  UPPER_TEETH_LEFT_TO_RIGHT,
  LOWER_TEETH_LEFT_TO_RIGHT,
  autoRevealDataItems,
  buildChartData,
  buildQuadrantDepthLines,
  calcAttachedGingiva,
  computeKtwStats,
  computeSupStats,
  createDefaultChartData,
  createDefaultToothData,
  decodeChartQrPayload,
  encodeChartQrPayload,
  hasKtwData,
  hasSupData,
  isBlankTooth,
  isMolar,
  mergeChartFillEmpty,
  mergeKtwValue,
  mergeSupSide,
  normalizeKtw,
} from '../src';
import { getArchRowSpecs } from '../src/boardRows';

describe('KTW & SUP core data model', () => {
  it('distinguishes null vs 0 for KTW and null vs all-false for SUP/BOP and null vs false for PI', () => {
    const empty = createDefaultChartData();
    expect(empty['16'].keratinized_tissue_width).toBeNull();
    expect(empty['16'].suppuration_buccal).toBeNull();
    expect(empty['16'].suppuration_lingual).toBeNull();
    expect(empty['16'].bleeding_buccal).toBeNull();
    expect(empty['16'].bleeding_lingual).toBeNull();
    expect(empty['16'].plaque).toEqual([null, null, null, null]);
    expect(hasKtwData(empty)).toBe(false);
    expect(hasSupData(empty)).toBe(false);
    expect(isBlankTooth(empty['16'])).toBe(true);

    const ktwZero = createDefaultToothData();
    ktwZero.keratinized_tissue_width = 0;
    expect(isBlankTooth(ktwZero)).toBe(false);
    expect(hasKtwData({ '16': ktwZero })).toBe(true);

    const supAllNeg = createDefaultToothData();
    supAllNeg.suppuration_buccal = [false, false, false];
    supAllNeg.suppuration_lingual = [false, false, false];
    expect(isBlankTooth(supAllNeg)).toBe(false);
    expect(hasSupData({ '16': supAllNeg })).toBe(true);
  });

  it('normalizes KTW bounds and rejects out-of-range / non-integer values', () => {
    expect(normalizeKtw(0)).toBe(0);
    expect(normalizeKtw(15)).toBe(15);
    expect(normalizeKtw(null)).toBeNull();
    expect(normalizeKtw(undefined)).toBeNull();
    expect(normalizeKtw(-1)).toBeNull();
    expect(normalizeKtw(16)).toBeNull();
    expect(normalizeKtw(2.5)).toBeNull();
    expect(normalizeKtw(Number.NaN)).toBeNull();
  });

  it('clears KTW/SUP on missing teeth while preserving them on implants (clearing FURC only)', () => {
    const raw = createDefaultChartData();
    raw['16'] = {
      ...createDefaultToothData(),
      tooth_type: 'missing',
      keratinized_tissue_width: 3,
      suppuration_buccal: [true, false, false],
      suppuration_lingual: [false, true, false],
    };
    raw['26'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      furcation_buccal: [2],
      furcation_lingual: [1, 2],
      keratinized_tissue_width: 1,
      suppuration_buccal: [false, true, false],
      suppuration_lingual: [false, false, false],
    };

    const built = buildChartData(raw, { legacyZeroBlank: false });
    expect(built['16'].keratinized_tissue_width).toBeNull();
    expect(built['16'].suppuration_buccal).toBeNull();
    expect(built['16'].suppuration_lingual).toBeNull();

    expect(built['26'].furcation_buccal).toBeNull();
    expect(built['26'].furcation_lingual).toBeNull();
    expect(built['26'].keratinized_tissue_width).toBe(1);
    expect(built['26'].suppuration_buccal).toEqual([false, true, false]);
    expect(built['26'].suppuration_lingual).toEqual([false, false, false]);
  });

  it('computes derived attached gingiva AG = max(0, KTW - central buccal PD)', () => {
    const t = createDefaultToothData();
    t.keratinized_tissue_width = 5;
    t.probing_depth_buccal = [3, 3, 4];
    expect(calcAttachedGingiva(t)).toBe(2);

    t.keratinized_tissue_width = 2;
    t.probing_depth_buccal = [3, 5, 3];
    expect(calcAttachedGingiva(t)).toBe(0);

    t.keratinized_tissue_width = 0;
    t.probing_depth_buccal = [2, 2, 2];
    expect(calcAttachedGingiva(t)).toBe(0);

    t.probing_depth_buccal = [2, null, 2];
    expect(calcAttachedGingiva(t)).toBeNull();
  });

  it('never overwrites KTW=0 in mergeChartFillEmpty and ORs SUP sites', () => {
    const cur = createDefaultChartData();
    cur['16'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 0,
      suppuration_buccal: [false, true, false],
    };
    const inc = createDefaultChartData();
    inc['16'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 4,
      suppuration_buccal: [true, false, false],
      suppuration_lingual: [false, false, true],
    };
    const merged = mergeChartFillEmpty(cur, inc);
    expect(merged['16'].keratinized_tissue_width).toBe(0);
    expect(merged['16'].suppuration_buccal).toEqual([true, true, false]);
    expect(merged['16'].suppuration_lingual).toEqual([false, false, true]);
  });
});

describe('KTW & SUP stats, merge rules, and visual severity', () => {
  it('excludes null KTW from denominator and distinguishes unexamined SUP from 0%', () => {
    const empty = createDefaultChartData();
    const emptyKtw = computeKtwStats(empty);
    expect(emptyKtw.recordedTeeth).toBe(0);
    expect(emptyKtw.mean).toBeNull();
    expect(emptyKtw.min).toBeNull();

    const emptySup = computeSupStats(empty);
    expect(emptySup.hasData).toBe(false);
    expect(emptySup.percent).toBeNull();

    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [3, 3, 3],
      bleeding_buccal: [true, false, false],
      keratinized_tissue_width: 0,
      suppuration_buccal: [false, false, false],
      suppuration_lingual: [false, false, false],
    };
    chart['17'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [2, 2, 2],
      keratinized_tissue_width: 1,
    };
    chart['26'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      probing_depth_buccal: [4, 2, 4],
      keratinized_tissue_width: 2,
    };

    const ktwStats = computeKtwStats(chart);
    expect(ktwStats.recordedTeeth).toBe(3);
    expect(ktwStats.mean).toBe(1);
    expect(ktwStats.min).toBe(0);
    // Decision #4: KTW === 2 is NOT counted in lt2Count!
    expect(ktwStats.lt2Count).toBe(2);
    expect(ktwStats.eq0Count).toBe(1);
    expect(ktwStats.natural.recordedTeeth).toBe(2);
    expect(ktwStats.implant.recordedTeeth).toBe(1);
    expect(ktwStats.agZeroCount).toBe(3);

    const negSupStats = computeSupStats(chart);
    expect(negSupStats.hasData).toBe(true);
    expect(negSupStats.totalSites).toBe(6);
    expect(negSupStats.positiveSites).toBe(0);
    expect(negSupStats.percent).toBe(0);

    chart['16'].suppuration_buccal = [true, true, false];
    const posSupStats = computeSupStats(chart);
    expect(posSupStats.positiveSites).toBe(2);
    expect(posSupStats.coPositiveSites).toBe(1);
    expect(posSupStats.positiveTeeth).toBe(1);
  });

  it('implements KTW min with >=2 review flag and SUP per-site OR', () => {
    expect(mergeKtwValue(null, 0)).toEqual({ value: 0, conflict: false, needsReview: false, diff: null });
    expect(mergeKtwValue(0, 1)).toEqual({ value: 0, conflict: true, needsReview: false, diff: 1 });
    expect(mergeKtwValue(4, 1)).toEqual({ value: 1, conflict: true, needsReview: true, diff: 3 });
    expect(mergeKtwValue(2, 4)).toEqual({ value: 2, conflict: true, needsReview: true, diff: 2 });

    expect(mergeSupSide(undefined, undefined)).toEqual({ value: null, conflictIndices: [] });
    expect(mergeSupSide(null, null)).toEqual({ value: null, conflictIndices: [] });
    expect(mergeSupSide(undefined, [false, true, false])).toEqual({
      value: [false, true, false],
      conflictIndices: [],
    });
    expect(mergeSupSide([true, false, false], [false, false, true])).toEqual({
      value: [true, false, true],
      conflictIndices: [0, 2],
    });
  });

  it('applies Decision #4 strictly: KTW=2 normal, KTW=1 warning, KTW=0 bold zero', () => {
    const chart = createDefaultChartData();
    chart['11'].keratinized_tissue_width = 0;
    chart['12'].keratinized_tissue_width = 1;
    chart['13'].keratinized_tissue_width = 2;
    chart['14'].keratinized_tissue_width = 4;
    chart['16'].bleeding_buccal = [true, false, true];
    chart['16'].suppuration_buccal = [true, true, false];

    const lines = buildQuadrantDepthLines([11, 12, 13, 14, 16], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    // KTW is one value per tooth, so each tooth draws a horizontal
    // mesial-to-distal segment (site x = center +/- 12 for these teeth)
    // at KTW mm apical to the gingival margin (blank GM = CEJ), and
    // adjacent teeth connect segment-end to segment-start in one dashed
    // polyline (no numeric badges). Upper arch apical is -Y at
    // 4.2px/mm, so KTW 0/1/2/4 step up by 4.2/4.2/8.4px between teeth.
    // Tooth 16 unrecorded ends it.
    expect(lines.ktwSegments).toHaveLength(1);
    expect(lines.ktwSegments[0].map((pt) => pt.x)).toEqual([13, 37, 63, 87, 113, 137, 163, 187]);
    const ys = lines.ktwSegments[0].map((pt) => pt.y);
    // Horizontal within each tooth (mesial y === distal y).
    expect(ys[1]).toBe(ys[0]);
    expect(ys[3]).toBe(ys[2]);
    expect(ys[5]).toBe(ys[4]);
    expect(ys[7]).toBe(ys[6]);
    // Connector steps between adjacent teeth.
    expect(ys[2] - ys[1]).toBeCloseTo(-4.2, 5);
    expect(ys[4] - ys[3]).toBeCloseTo(-4.2, 5);
    expect(ys[6] - ys[5]).toBeCloseTo(-8.4, 5);
    // Lingual never draws the KTW line.
    const linLines = buildQuadrantDepthLines([11, 12, 13, 14, 16], chart, 'lingual', 0, false, ALL_PERIO_ITEMS);
    expect(linLines.ktwSegments).toHaveLength(0);
    // Unrecorded tooth breaks the line; an isolated tooth keeps its own
    // mesial-to-distal horizontal segment.
    chart['13'].keratinized_tissue_width = null;
    const broken = buildQuadrantDepthLines([11, 12, 13, 14], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    expect(broken.ktwSegments.map((seg) => seg.map((pt) => pt.x))).toEqual([[13, 37, 63, 87], [163, 187]]);
    expect(broken.ktwSegments[1][0].y).toBe(broken.ktwSegments[1][1].y);
    chart['13'].keratinized_tissue_width = 2;
    // Co-positive BOP + SUP share one center: the yellow diamond overlays
    // the middle of the red BOP circle; SUP-only is flagged as such.
    expect(lines.bopDots).toHaveLength(2);
    expect(lines.supDots).toHaveLength(2);
    expect(lines.supDots[0].coPositiveWithBop).toBe(false);
    expect(lines.supDots[1]).toEqual({ ...lines.bopDots[1], coPositiveWithBop: true });

    const html = renderToString(
      createElement(PerioChartBoard, {
        chartData: chart,
        visibleItems: ALL_PERIO_ITEMS,
        onToothChange: () => undefined,
      }),
    );
    expect(html).toContain('ktw-zero');
    expect(html).toContain('ktw-low');
    expect(html).toContain('depth-line-ktw');
    expect(html).not.toContain('ktw-badge');
    expect(html).toContain('tooth-dot-sup');
    expect(html).toContain('tooth-dot-sup on-bop');
  });

  it('orders SUP adjacent to BOP (both sides) and KTW buccal-only adjacent to GM', () => {
    const upper = getArchRowSpecs(true, false, false, false, ALL_PERIO_ITEMS);
    const upperKeys = upper.map((r) => r.key);
    expect(upperKeys.indexOf('top-ktw')).toBe(upperKeys.indexOf('top-rec') + 1);
    expect(upperKeys.indexOf('top-sup')).toBe(upperKeys.indexOf('top-bop') + 1);
    expect(upperKeys.indexOf('bottom-sup')).toBe(upperKeys.indexOf('bottom-bop') + 1);
    expect(upperKeys).not.toContain('bottom-ktw');

    const lower = getArchRowSpecs(false, false, false, false, ALL_PERIO_ITEMS);
    const lowerKeys = lower.map((r) => r.key);
    expect(lowerKeys).not.toContain('top-ktw');
    expect(lowerKeys.indexOf('bottom-ktw')).toBe(lowerKeys.indexOf('bottom-rec') - 1);
    expect(lowerKeys.indexOf('bottom-sup')).toBe(lowerKeys.indexOf('bottom-bop') - 1);
    expect(lowerKeys.indexOf('top-sup')).toBe(lowerKeys.indexOf('top-bop') - 1);
  });

  it('keeps zh and en i18n keys aligned', () => {
    expect(Object.keys(PERIO_MESSAGES.zh).sort()).toEqual(Object.keys(PERIO_MESSAGES.en).sort());
  });
});

describe('PC1 v4 QR codec (KTW/SUP/BOP/PI)', () => {
  it('always emits version 4 even when chart has no KTW/SUP/BOP/PI data', async () => {
    const chart = createDefaultChartData();
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['16'].keratinized_tissue_width).toBeNull();
    expect(decoded.chartData['16'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['16'].bleeding_buccal).toBeNull();
    expect(decoded.chartData['16'].plaque).toEqual([null, null, null, null]);
    expect(decoded.summary.supExamined).toBe(false);
    expect(decoded.summary.bopExamined).toBe(false);
    expect(decoded.summary.piExamined).toBe(false);
    expect(decoded.summary.ktwRecordedTeeth).toBe(0);
  });

  it('roundtrips KTW (0, 1, 2, 15, null) and SUP (null vs all-false vs positive)', async () => {
    const chart = createDefaultChartData();
    chart['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
    chart['16'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 0,
      suppuration_buccal: [true, false, true],
      suppuration_lingual: [false, false, false],
    };
    chart['17'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 15,
      suppuration_buccal: [false, false, false],
      suppuration_lingual: [false, false, false],
    };
    chart['26'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      keratinized_tissue_width: 2,
      suppuration_buccal: [false, true, false],
      suppuration_lingual: [true, false, false],
    };
    chart['11'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 1,
    };

    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['18'].keratinized_tissue_width).toBeNull();
    expect(decoded.chartData['18'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['16'].keratinized_tissue_width).toBe(0);
    expect(decoded.chartData['16'].suppuration_buccal).toEqual([true, false, true]);
    expect(decoded.chartData['16'].suppuration_lingual).toEqual([false, false, false]);
    expect(decoded.chartData['17'].keratinized_tissue_width).toBe(15);
    expect(decoded.chartData['17'].suppuration_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['26'].tooth_type).toBe('implant');
    expect(decoded.chartData['26'].keratinized_tissue_width).toBe(2);
    expect(decoded.chartData['26'].suppuration_buccal).toEqual([false, true, false]);
    expect(decoded.chartData['26'].suppuration_lingual).toEqual([true, false, false]);
    expect(decoded.chartData['11'].keratinized_tissue_width).toBe(1);
    expect(decoded.chartData['11'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['12'].keratinized_tissue_width).toBeNull();
    expect(decoded.summary.ktwRecordedTeeth).toBe(4);
    expect(decoded.summary.ktwLt2Teeth).toBe(2);
    expect(decoded.summary.supExamined).toBe(true);
    expect(decoded.summary.supPositiveSites).toBe(4);
  });

  it('compactly encodes full-mouth all-negative SUP distinct from unexamined', async () => {
    const chart = createDefaultChartData();
    for (const fdi of [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT]) {
      chart[String(fdi)].suppuration_buccal = [false, false, false];
      chart[String(fdi)].suppuration_lingual = [false, false, false];
    }
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['11'].suppuration_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['11'].suppuration_lingual).toEqual([false, false, false]);
    expect(decoded.summary.supExamined).toBe(true);
    expect(decoded.summary.supPositiveSites).toBe(0);
    expect(encoded.qrCharLength).toBeLessThan(80);
  });

  it('still decodes v2 payloads with KTW=null, SUP=null, and legacy BOP/PI false arrays', async () => {
    const bytes: number[] = [2, 0];
    let cur = 0;
    let bits = 0;
    const writeBits = (val: number, width: number) => {
      for (let i = width - 1; i >= 0; i -= 1) {
        cur = (cur << 1) | ((val >>> i) & 1);
        bits += 1;
        if (bits === 8) {
          bytes.push(cur);
          cur = 0;
          bits = 0;
        }
      }
    };
    for (const fdi of [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT]) {
      writeBits(0, 3); // natural
      writeBits(0, 1); // no details
      void isMolar(fdi);
    }
    if (bits > 0) bytes.push(cur << (8 - bits));
    const compressed = deflateSync(new Uint8Array(bytes), { level: 9 });
    const payload = `${QR_PAYLOAD_PREFIX}${Buffer.from(compressed).toString('base64')}`;
    const decoded = await decodeChartQrPayload(payload);
    expect(decoded.version).toBe(2);
    expect(decoded.chartData['16'].keratinized_tissue_width).toBeNull();
    expect(decoded.chartData['16'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['16'].plaque).toEqual([false, false, false, false]);
  });

  it('rejects future unknown versions with upgrade message', async () => {
    const compressed = deflateSync(new Uint8Array([5, 0]), { level: 9 });
    const payload = `${QR_PAYLOAD_PREFIX}${Buffer.from(compressed).toString('base64')}`;
    await expect(decodeChartQrPayload(payload)).rejects.toThrow('请升级');
  });

  it('auto-reveals ktw/sup via autoRevealDataItems after decoding v4', async () => {
    const chart = createDefaultChartData();
    chart['16'].keratinized_tissue_width = 0;
    expect(autoRevealDataItems(DEFAULT_PERIO_ITEMS, chart)).toContain('ktw');
    expect(autoRevealDataItems(DEFAULT_PERIO_ITEMS, chart)).not.toContain('sup');
  });
});
