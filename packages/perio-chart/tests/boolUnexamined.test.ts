import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { deflateSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  ALL_PERIO_ITEMS,
  LOWER_TEETH_LEFT_TO_RIGHT,
  PerioChartBoard,
  QR_PAYLOAD_PREFIX,
  UPPER_TEETH_LEFT_TO_RIGHT,
  buildChartData,
  computeBopStats,
  computePiStats,
  computeSupStats,
  createDefaultChartData,
  createDefaultToothData,
  decodeChartQrPayload,
  encodeChartQrPayload,
  hasBopData,
  hasPiData,
  hasSupData,
  isBlankTooth,
  mergeBoolSide,
  mergeChartFillEmpty,
  mergePlaqueQuad,
} from '../src';

describe('BOP/SUP single-side & PI per-site unexamined states', () => {
  it('defaults to explicit null states and treats examined all-negative as non-blank', () => {
    const chart = createDefaultChartData();
    const t = chart['16'];
    expect(t.bleeding_buccal).toBeNull();
    expect(t.bleeding_lingual).toBeNull();
    expect(t.suppuration_buccal).toBeNull();
    expect(t.suppuration_lingual).toBeNull();
    expect(t.plaque).toEqual([null, null, null, null]);
    expect(hasBopData(chart)).toBe(false);
    expect(hasSupData(chart)).toBe(false);
    expect(hasPiData(chart)).toBe(false);
    expect(isBlankTooth(t)).toBe(true);

    const bopBuccalOnly = createDefaultToothData();
    bopBuccalOnly.bleeding_buccal = [false, false, false];
    expect(bopBuccalOnly.bleeding_lingual).toBeNull();
    expect(isBlankTooth(bopBuccalOnly)).toBe(false);
    expect(hasBopData({ '16': bopBuccalOnly })).toBe(true);

    const piOneNeg = createDefaultToothData();
    piOneNeg.plaque = [false, null, null, null];
    expect(isBlankTooth(piOneNeg)).toBe(false);
    expect(hasPiData({ '16': piOneNeg })).toBe(true);
  });

  it('normalizes undefined to null without deleting keys and preserves existing false arrays', () => {
    const raw = {
      '16': {
        ...createDefaultToothData(),
        bleeding_buccal: [false, false, false] as [boolean, boolean, boolean],
        bleeding_lingual: undefined,
        suppuration_buccal: undefined,
        suppuration_lingual: null,
        plaque: [null, false, true, null] as [boolean | null, boolean | null, boolean | null, boolean | null],
      },
      '18': {
        ...createDefaultToothData(),
        tooth_type: 'missing' as const,
        bleeding_buccal: [true, true, true] as [boolean, boolean, boolean],
        suppuration_buccal: [true, false, false] as [boolean, boolean, boolean],
        plaque: [true, true, true, true] as [boolean, boolean, boolean, boolean],
      },
    };
    const built = buildChartData(raw, { legacyZeroBlank: false });
    expect('bleeding_lingual' in built['16']).toBe(true);
    expect('suppuration_buccal' in built['16']).toBe(true);
    expect(built['16'].bleeding_buccal).toEqual([false, false, false]);
    expect(built['16'].bleeding_lingual).toBeNull();
    expect(built['16'].suppuration_buccal).toBeNull();
    expect(built['16'].suppuration_lingual).toBeNull();
    expect(built['16'].plaque).toEqual([null, false, true, null]);

    expect(built['18'].bleeding_buccal).toBeNull();
    expect(built['18'].suppuration_buccal).toBeNull();
    expect(built['18'].plaque).toEqual([null, null, null, null]);
  });

  it('computes BOP, SUP, and PI denominators strictly from examined sides/sites', () => {
    const empty = createDefaultChartData();
    expect(computeBopStats(empty)).toMatchObject({ hasData: false, percent: null, totalSites: 0 });
    expect(computeSupStats(empty)).toMatchObject({ hasData: false, percent: null, totalSites: 0 });
    expect(computePiStats(empty)).toMatchObject({ hasData: false, percent: null, totalSites: 0 });

    const chart = createDefaultChartData();
    // Only buccal side of 16 examined for BOP (3 sites, 1 positive)
    chart['16'].bleeding_buccal = [true, false, false];
    // Only lingual side of 16 examined for SUP (3 sites, all negative)
    chart['16'].suppuration_lingual = [false, false, false];
    // Only 2 of 4 PI sites examined on 16 (1 positive, 1 negative)
    chart['16'].plaque = [true, null, false, null];

    const bop = computeBopStats(chart);
    expect(bop.hasData).toBe(true);
    expect(bop.totalSites).toBe(3);
    expect(bop.positiveSites).toBe(1);
    expect(bop.buccalTotalSites).toBe(3);
    expect(bop.lingualTotalSites).toBe(0);
    expect(bop.percent).toBe(33.3);

    const sup = computeSupStats(chart);
    expect(sup.hasData).toBe(true);
    expect(sup.totalSites).toBe(3);
    expect(sup.positiveSites).toBe(0);
    expect(sup.percent).toBe(0);
    expect(sup.buccalTotalSites).toBe(0);
    expect(sup.lingualTotalSites).toBe(3);

    const pi = computePiStats(chart);
    expect(pi.hasData).toBe(true);
    expect(pi.totalSites).toBe(2);
    expect(pi.positiveSites).toBe(1);
    expect(pi.percent).toBe(50);
    expect(pi.buccalTotalSites).toBe(2);
    expect(pi.lingualTotalSites).toBe(0);
  });

  it('merges BOP/SUP strictly per-side and PI strictly per-site', () => {
    expect(mergeBoolSide(null, null)).toEqual({ value: null, conflictIndices: [] });
    expect(mergeBoolSide(null, [false, false, false])).toEqual({
      value: [false, false, false],
      conflictIndices: [],
    });
    expect(mergeBoolSide([true, false, false], [false, true, false])).toEqual({
      value: [true, true, false],
      conflictIndices: [0, 1],
    });

    expect(mergePlaqueQuad([null, false, true, null], [true, null, false, false])).toEqual({
      value: [true, false, true, false],
      conflictIndices: [2],
    });

    const cur = createDefaultChartData();
    cur['16'].bleeding_buccal = [false, false, false];
    cur['16'].plaque = [null, false, true, null];
    const inc = createDefaultChartData();
    inc['16'].bleeding_buccal = [true, false, false];
    inc['16'].bleeding_lingual = [false, true, false];
    inc['16'].plaque = [true, false, false, null];

    const merged = mergeChartFillEmpty(cur, inc);
    expect(merged['16'].bleeding_buccal).toEqual([true, false, false]);
    expect(merged['16'].bleeding_lingual).toEqual([false, true, false]);
    expect(merged['16'].plaque).toEqual([true, false, true, null]);
  });

  it('renders unexamined vs examined vs active classes on BOP, SUP, and PI dots', () => {
    const chart = createDefaultChartData();
    chart['16'].bleeding_buccal = [true, false, false]; // active + examined
    // lingual remains null -> unexamined
    chart['16'].plaque = [true, false, null, null]; // active + examined + unexamined

    const html = renderToString(
      createElement(PerioChartBoard, {
        chartData: chart,
        visibleItems: ALL_PERIO_ITEMS,
        onToothChange: () => undefined,
      }),
    );
    expect(html).toContain('bleed-dot examined active');
    expect(html).toContain('bleed-dot examined');
    expect(html).toContain('bleed-dot unexamined');
    expect(html).toContain('plaque-dot examined active');
    expect(html).toContain('plaque-dot examined');
    expect(html).toContain('plaque-dot unexamined');
    expect(html).toContain('sup-dot unexamined');
  });

  it('roundtrips mixed single-side BOP/SUP and per-site PI through PC1 v4', async () => {
    const chart = createDefaultChartData();
    chart['16'].bleeding_buccal = [true, false, false];
    // 16 bleeding_lingual stays null
    chart['16'].suppuration_lingual = [false, false, false];
    // 16 suppuration_buccal stays null
    chart['16'].plaque = [true, null, false, null];
    chart['26'].bleeding_buccal = [false, false, false];
    chart['26'].bleeding_lingual = [false, false, false];
    chart['26'].plaque = [false, false, false, true];

    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['16'].bleeding_buccal).toEqual([true, false, false]);
    expect(decoded.chartData['16'].bleeding_lingual).toBeNull();
    expect(decoded.chartData['16'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['16'].suppuration_lingual).toEqual([false, false, false]);
    expect(decoded.chartData['16'].plaque).toEqual([true, null, false, null]);
    expect(decoded.chartData['26'].bleeding_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['26'].bleeding_lingual).toEqual([false, false, false]);
    expect(decoded.chartData['26'].plaque).toEqual([false, false, false, true]);
    expect(decoded.chartData['11'].bleeding_buccal).toBeNull();
    expect(decoded.chartData['11'].plaque).toEqual([null, null, null, null]);
    expect(decoded.summary.bopExamined).toBe(true);
    expect(decoded.summary.bopSites).toBe(1);
    expect(decoded.summary.piExamined).toBe(true);
    expect(decoded.summary.piPositiveSites).toBe(2);
    expect(decoded.summary.supExamined).toBe(true);
    expect(decoded.summary.supPositiveSites).toBe(0);
  });

  it('compactly encodes full-mouth all-negative BOP and PI distinct from unexamined', async () => {
    const chart = createDefaultChartData();
    for (const fdi of [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT]) {
      chart[String(fdi)].bleeding_buccal = [false, false, false];
      chart[String(fdi)].bleeding_lingual = [false, false, false];
      chart[String(fdi)].plaque = [false, false, false, false];
    }
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['11'].bleeding_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['11'].bleeding_lingual).toEqual([false, false, false]);
    expect(decoded.chartData['11'].plaque).toEqual([false, false, false, false]);
    expect(decoded.summary.bopExamined).toBe(true);
    expect(decoded.summary.bopSites).toBe(0);
    expect(decoded.summary.piExamined).toBe(true);
    expect(decoded.summary.piPositiveSites).toBe(0);
    expect(encoded.qrCharLength).toBeLessThan(80);
  });

  it('keeps legacy v3 BOP/PI false-array semantics when decoding v3', async () => {
    const bytes: number[] = [3, 0];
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
      void fdi;
    }
    if (bits > 0) bytes.push(cur << (8 - bits));
    const compressed = deflateSync(new Uint8Array(bytes), { level: 9 });
    const payload = `${QR_PAYLOAD_PREFIX}${Buffer.from(compressed).toString('base64')}`;
    const decoded = await decodeChartQrPayload(payload);
    expect(decoded.version).toBe(3);
    expect(decoded.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['16'].bleeding_lingual).toEqual([false, false, false]);
    expect(decoded.chartData['16'].plaque).toEqual([false, false, false, false]);
    expect(decoded.chartData['16'].suppuration_buccal).toBeNull();
  });
});
