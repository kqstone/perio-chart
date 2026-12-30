import { deflateSync } from 'fflate';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BuildChartDataOptions } from '../src/index';
import { PerioChartBoard } from '../src/PerioChartBoard';
import { gmShortcutValue } from '../src/gmEntry';
import { QR_PAYLOAD_PREFIX, decodeChartQrPayload, encodeChartQrPayload } from '../src/chartQrCodec';
import { buildQuadrantDepthLines, isToothSideRecorded } from '../src/toothDepthLines';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
  isBlankTooth,
  isMolar,
  type ChartData,
} from '../src/types';

describe('measured zero vs blank', () => {
  it('defaults PD/GM to blank (null), not 0', () => {
    const tooth = createDefaultToothData();
    expect(tooth.probing_depth_buccal).toEqual([null, null, null]);
    expect(tooth.recession_buccal).toEqual([null, null, null]);
    expect(isBlankTooth(tooth)).toBe(true);
  });

  it('keeps measured 0 and negative GM through JSON save/load roundtrip', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [0, 3, null],
      recession_buccal: [0, -3, null],
    };
    const loaded = buildChartData(JSON.parse(JSON.stringify(chart)) as ChartData);
    expect(loaded['16'].probing_depth_buccal).toEqual([0, 3, null]);
    expect(loaded['16'].recession_buccal).toEqual([0, -3, null]);
    expect(isBlankTooth(loaded['16'])).toBe(false);
  });

  it('migrates legacy charts (0 = blank, no nulls) to null without touching real values', () => {
    const legacy = {
      '16': {
        ...createDefaultToothData(),
        probing_depth_buccal: [5, 0, 3],
        probing_depth_lingual: [0, 0, 0],
        recession_buccal: [2, 0, -1],
        recession_lingual: [0, 0, 0],
      },
    } as unknown as ChartData;
    const loaded = buildChartData(legacy);
    expect(loaded['16'].probing_depth_buccal).toEqual([5, null, 3]);
    expect(loaded['16'].probing_depth_lingual).toEqual([null, null, null]);
    expect(loaded['16'].recession_buccal).toEqual([2, null, -1]);
    expect(loaded['16'].recession_lingual).toEqual([null, null, null]);
  });

  it('forces legacy 0 -> null migration when legacyZeroBlank is true even if nulls are present', () => {
    const mixed: ChartData = {
      '16': {
        ...createDefaultToothData(),
        probing_depth_buccal: [0, 3, null],
        probing_depth_lingual: [4, -0, 2],
        recession_buccal: [0, -2, null],
        recession_lingual: [1, 0, -1],
      },
    };
    const options: BuildChartDataOptions = { legacyZeroBlank: true };
    const loaded = buildChartData(mixed, options);
    expect(loaded['16'].probing_depth_buccal).toEqual([null, 3, null]);
    expect(loaded['16'].probing_depth_lingual).toEqual([4, null, 2]);
    expect(loaded['16'].recession_buccal).toEqual([null, -2, null]);
    expect(loaded['16'].recession_lingual).toEqual([1, null, -1]);
  });

  it('preserves measured 0 on a fully-recorded chart with no nulls when legacyZeroBlank is false', () => {
    const allTeeth = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];
    const fullMouth: ChartData = {};
    for (const fdi of allTeeth) {
      fullMouth[String(fdi)] = {
        ...createDefaultToothData(),
        probing_depth_buccal: [0, 2, 3],
        probing_depth_lingual: [2, 0, 1],
        recession_buccal: [0, -1, 1],
        recession_lingual: [1, 0, -2],
      };
    }

    // Default / empty / undefined options keep 0.3.0 auto-detection (no nulls => migrate 0 -> null).
    const auto = buildChartData(fullMouth);
    expect(auto['16'].probing_depth_buccal).toEqual([null, 2, 3]);
    expect(auto['16'].recession_buccal).toEqual([null, -1, 1]);
    expect(buildChartData(fullMouth, {})['16'].probing_depth_buccal).toEqual([null, 2, 3]);
    expect(buildChartData(fullMouth, { legacyZeroBlank: undefined })['16'].probing_depth_buccal).toEqual([null, 2, 3]);

    // Explicit false preserves every measured 0 across all 32 teeth.
    const explicitNew = buildChartData(fullMouth, { legacyZeroBlank: false });
    for (const fdi of allTeeth) {
      expect(explicitNew[String(fdi)].probing_depth_buccal).toEqual([0, 2, 3]);
      expect(explicitNew[String(fdi)].probing_depth_lingual).toEqual([2, 0, 1]);
      expect(explicitNew[String(fdi)].recession_buccal).toEqual([0, -1, 1]);
      expect(explicitNew[String(fdi)].recession_lingual).toEqual([1, 0, -2]);
    }

    // Explicit false still keeps null as blank when present.
    const withNull = buildChartData({
      '11': {
        ...createDefaultToothData(),
        probing_depth_buccal: [0, null, 3],
        recession_buccal: [null, 0, -1],
      },
    }, { legacyZeroBlank: false });
    expect(withNull['11'].probing_depth_buccal).toEqual([0, null, 3]);
    expect(withNull['11'].recession_buccal).toEqual([null, 0, -1]);
  });

  it('returns 32 default blank teeth for empty input under explicit options', () => {
    const empty = createDefaultChartData();
    expect(buildChartData(undefined, { legacyZeroBlank: true })).toEqual(empty);
    expect(buildChartData(undefined, { legacyZeroBlank: false })).toEqual(empty);
    expect(buildChartData({}, { legacyZeroBlank: true })).toEqual(empty);
    expect(buildChartData({}, { legacyZeroBlank: false })).toEqual(empty);
  });

  it('decodes a fully-recorded v2 QR payload without migrating measured 0s to null', async () => {
    const bytes: number[] = [2, 0]; // version=2, flags=0 (no meta)
    let cur = 0;
    let bits = 0;
    const writeBits = (value: number, width: number) => {
      for (let i = width - 1; i >= 0; i -= 1) {
        cur = (cur << 1) | ((value >>> i) & 1);
        bits += 1;
        if (bits === 8) {
          bytes.push(cur);
          cur = 0;
          bits = 0;
        }
      }
    };
    const allTeeth = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];
    for (const fdi of allTeeth) {
      writeBits(0, 3); // natural
      writeBits(1, 1); // details present
      writeBits(1, 3); // mobility = 0
      writeBits(1, 1); // hasRecession = true
      // PD buccal [0, 3, 2], lingual [2, 0, 1] (v2 encoding: val + 1)
      for (const v of [0, 3, 2, 2, 0, 1]) writeBits(v + 1, 5);
      // GM buccal [0, -2, 1], lingual [1, 0, -1] (v2 encoding: val + 20)
      for (const v of [0, -2, 1, 1, 0, -1]) writeBits(v + 20, 6);
      for (let i = 0; i < 6; i += 1) writeBits(0, 1); // bleeding
      for (let i = 0; i < 4; i += 1) writeBits(0, 1); // plaque
      if (isMolar(fdi)) writeBits(0, 1); // hasFurc = false
    }
    if (bits > 0) bytes.push(cur << (8 - bits));
    const compressed = deflateSync(new Uint8Array(bytes), { level: 9 });
    const payload = `${QR_PAYLOAD_PREFIX}${Buffer.from(compressed).toString('base64')}`;

    const decoded = await decodeChartQrPayload(payload);
    expect(decoded.version).toBe(2);
    for (const fdi of allTeeth) {
      expect(decoded.chartData[String(fdi)].probing_depth_buccal).toEqual([0, 3, 2]);
      expect(decoded.chartData[String(fdi)].probing_depth_lingual).toEqual([2, 0, 1]);
      expect(decoded.chartData[String(fdi)].recession_buccal).toEqual([0, -2, 1]);
      expect(decoded.chartData[String(fdi)].recession_lingual).toEqual([1, 0, -1]);
    }
  });

  it('renders 0 and negative GM in the board inputs, blank stays empty', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [0, 3, null],
      recession_buccal: [0, -3, null],
    };
    const html = renderToString(
      createElement(PerioChartBoard, { chartData: chart, onToothChange: () => undefined }),
    );
    expect(html).toContain('>0</div>');
    expect(html).toContain('>-3</div>');
    expect(html).toContain('></div>');
  });

  it('draws depth lines for an all-zero recorded side, not for blank', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [0, 0, 0],
      recession_buccal: [0, 0, 0],
    };
    expect(isToothSideRecorded(chart['16'], 'buccal')).toBe(true);
    expect(isToothSideRecorded(chart['16'], 'lingual')).toBe(false);
    const lines = buildQuadrantDepthLines(UPPER_TEETH_LEFT_TO_RIGHT, chart, 'buccal');
    expect(lines.recSegments.flat()).toHaveLength(3);
    expect(lines.pdSegments.flat()).toHaveLength(3);
    // GM 0 and PD 0: both lines sit on the CEJ.
    expect(lines.recSegments[0].map((p) => p.y)).toEqual(lines.pdSegments[0].map((p) => p.y));
  });

  it('QR roundtrips blank, measured 0 and negative GM distinctly', async () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [0, 3, null],
      recession_buccal: [0, -3, null],
      recession_lingual: [-19, -13, 19],
    };
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['16'].probing_depth_buccal).toEqual([0, 3, null]);
    expect(decoded.chartData['16'].recession_buccal).toEqual([0, -3, null]);
    expect(decoded.chartData['16'].recession_lingual).toEqual([-19, -13, 19]);
    expect(decoded.chartData['11'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('clamps PD=20 and GM=20 to 19 on encode while decoding legacy 20 values', async () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [20, 19, 0],
      recession_buccal: [20, 19, -19],
    };
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const roundtripped = await decodeChartQrPayload(encoded.payload);
    expect(roundtripped.chartData['16'].probing_depth_buccal).toEqual([19, 19, 0]);
    expect(roundtripped.chartData['16'].recession_buccal).toEqual([19, 19, -19]);

    const bytes: number[] = [2, 0];
    let cur = 0;
    let bits = 0;
    const writeBits = (value: number, width: number) => {
      for (let i = width - 1; i >= 0; i -= 1) {
        cur = (cur << 1) | ((value >>> i) & 1);
        bits += 1;
        if (bits === 8) {
          bytes.push(cur);
          cur = 0;
          bits = 0;
        }
      }
    };
    const allTeeth = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];
    for (const fdi of allTeeth) {
      writeBits(0, 3);
      writeBits(1, 1);
      writeBits(0, 3);
      writeBits(1, 1);
      for (const v of fdi === 16 ? [20, 10, 0, 0, 0, 0] : [2, 2, 2, 2, 2, 2]) {
        writeBits(v + 1, 5);
      }
      for (const v of fdi === 16 ? [20, -19, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0]) {
        writeBits(v + 20, 6);
      }
      for (let i = 0; i < 6; i += 1) writeBits(0, 1);
      for (let i = 0; i < 4; i += 1) writeBits(0, 1);
      if (isMolar(fdi)) writeBits(0, 1);
    }
    if (bits > 0) bytes.push(cur << (8 - bits));
    const compressed = deflateSync(new Uint8Array(bytes), { level: 9 });
    const legacyPayload = `${QR_PAYLOAD_PREFIX}${Buffer.from(compressed).toString('base64')}`;
    const decodedLegacy = await decodeChartQrPayload(legacyPayload);
    expect(decodedLegacy.chartData['16'].probing_depth_buccal).toEqual([20, 10, 0]);
    expect(decodedLegacy.chartData['16'].recession_buccal).toEqual([20, -19, 0]);
  });
});

describe('GM shortcut tiers', () => {
  it('digit = value, Ctrl+digit = 10+digit, Alt+digit = -digit, Alt+Ctrl+digit = -10-digit', () => {
    expect(gmShortcutValue(3, false, false)).toBe(3);
    expect(gmShortcutValue(3, true, false)).toBe(13);
    expect(gmShortcutValue(3, false, true)).toBe(-3);
    expect(gmShortcutValue(3, true, true)).toBe(-13);
    expect(gmShortcutValue(0, false, false)).toBe(0);
    expect(gmShortcutValue(9, true, false)).toBe(19);
    expect(gmShortcutValue(9, true, true)).toBe(-19);
  });
});
