import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PerioChartBoard } from '../src/PerioChartBoard';
import { gmShortcutValue } from '../src/gmEntry';
import { decodeChartQrPayload, encodeChartQrPayload } from '../src/chartQrCodec';
import { buildQuadrantDepthLines, isToothSideRecorded } from '../src/toothDepthLines';
import {
  UPPER_TEETH_LEFT_TO_RIGHT,
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
  isBlankTooth,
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
    expect(html).toContain('value="0"');
    expect(html).toContain('value="-3"');
    expect(html).toContain('value=""');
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
      recession_lingual: [-19, -13, 20],
    };
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(2);
    expect(decoded.chartData['16'].probing_depth_buccal).toEqual([0, 3, null]);
    expect(decoded.chartData['16'].recession_buccal).toEqual([0, -3, null]);
    expect(decoded.chartData['16'].recession_lingual).toEqual([-19, -13, 20]);
    expect(decoded.chartData['11'].probing_depth_buccal).toEqual([null, null, null]);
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
