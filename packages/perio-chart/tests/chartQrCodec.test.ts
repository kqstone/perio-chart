import { describe, expect, it, vi } from 'vitest';
import {
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
  type ChartData,
} from '../src/types';
import {
  QR_PAYLOAD_PREFIX,
  decodeChartQrPayload,
  encodeChartQrPayload,
} from '../src/chartQrCodec';

function createRichSampleChart(): ChartData {
  const chart = createDefaultChartData();
  chart['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
  chart['28'] = { ...createDefaultToothData(), tooth_type: 'missing' };
  chart['38'] = { ...createDefaultToothData(), tooth_type: 'missing' };
  chart['48'] = { ...createDefaultToothData(), tooth_type: 'missing' };

  chart['16'] = {
    tooth_type: 'natural',
    mobility: 2,
    probing_depth_buccal: [7, 4, 6],
    bleeding_buccal: [true, true, true],
    recession_buccal: [2, 1, 2],
    probing_depth_lingual: [7, 5, 6],
    bleeding_lingual: [true, true, true],
    recession_lingual: [2, 1, 1],
    furcation_buccal: [2],
    furcation_lingual: [2, 1],
    plaque: [true, true, true, true],
  };

  chart['26'] = {
    tooth_type: 'crown',
    mobility: 0,
    probing_depth_buccal: [3, 2, 4],
    bleeding_buccal: [false, false, true],
    recession_buccal: [-2, 0, 1],
    probing_depth_lingual: [4, 3, 5],
    bleeding_lingual: [true, false, false],
    recession_lingual: [-10, 0, 20],
    furcation_buccal: [1],
    furcation_lingual: [0, 3],
    plaque: [true, false, true, false],
  };

  chart['36'] = {
    tooth_type: 'implant',
    mobility: null,
    probing_depth_buccal: [20, 12, 5],
    bleeding_buccal: [true, false, false],
    recession_buccal: [0, 0, 0],
    probing_depth_lingual: [4, 3, 4],
    bleeding_lingual: [false, true, false],
    recession_lingual: [1, 0, 1],
    furcation_buccal: null,
    furcation_lingual: null,
    plaque: [false, true, false, true],
  };

  chart['46'] = {
    tooth_type: 'bridge',
    mobility: 1,
    probing_depth_buccal: [5, 3, 5],
    bleeding_buccal: [true, false, true],
    recession_buccal: [1, 0, 1],
    probing_depth_lingual: [5, 4, 5],
    bleeding_lingual: [true, true, true],
    recession_lingual: [1, 1, 1],
    furcation_buccal: [1],
    furcation_lingual: [2],
    plaque: [true, false, true, true],
  };

  chart['11'] = {
    ...createDefaultToothData(),
    tooth_type: 'removable',
    mobility: 3,
    probing_depth_buccal: [4, 3, 4],
    bleeding_buccal: [true, false, true],
    recession_buccal: [2, 1, 2],
    plaque: [true, false, true, true],
  };

  // Fill remaining natural teeth with realistic exam values to verify full-mouth QR size
  for (const fdi of [
    17, 15, 14, 13, 12, 21, 22, 23, 24, 25, 27, 47, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 37,
  ]) {
    chart[String(fdi)] = {
      tooth_type: 'natural',
      mobility: fdi % 2 === 0 ? 1 : 0,
      probing_depth_buccal: [4, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [false, true, false],
      recession_lingual: [1, 0, 0],
      furcation_buccal: fdi === 17 || fdi === 27 || fdi === 37 || fdi === 47 ? [1] : null,
      furcation_lingual: fdi === 17 || fdi === 27 ? [1, 0] : fdi === 37 || fdi === 47 ? [1] : null,
      plaque: [true, false, true, true],
    };
  }

  return buildChartData(chart);
}

describe('chartQrCodec', () => {
  it('roundtrips blank furcation entrances without turning them into 0', async () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [5, 3, 5],
      furcation_lingual: [2, null],
    };
    chart['26'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [3, 2, 3],
      mobility: 0,
      furcation_buccal: [0],
      furcation_lingual: [0, null],
    };
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.chartData['16'].furcation_lingual).toEqual([2, null]);
    expect(decoded.chartData['16'].furcation_buccal).toBeNull();
    expect(decoded.chartData['26'].mobility).toBe(0);
    expect(decoded.chartData['26'].furcation_buccal).toEqual([0]);
    expect(decoded.chartData['26'].furcation_lingual).toEqual([0, null]);
  });

  it('roundtrips a default blank chart compactly', async () => {
    const empty = createDefaultChartData();
    const encoded = await encodeChartQrPayload({
      chartData: empty,
      includeMeta: false,
    });

    expect(encoded.payload.startsWith(QR_PAYLOAD_PREFIX)).toBe(true);
    expect(encoded.qrCharLength).toBeLessThan(80);

    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.hasMeta).toBe(false);
    expect(decoded.meta).toBeUndefined();
    expect(decoded.chartData).toEqual(empty);
    expect(decoded.summary).toEqual({
      recordedTeeth: 0,
      missingTeeth: 0,
      pd4PlusSites: 0,
      bopSites: 0,
      bopExamined: false,
      piExamined: false,
      piPositiveSites: 0,
      ktwRecordedTeeth: 0,
      ktwLt2Teeth: 0,
      supExamined: false,
      supPositiveSites: 0,
    });
  });

  it('losslessly roundtrips a full 32-tooth chart with metadata in standard QR size', async () => {
    const sample = createRichSampleChart();
    const meta = {
      patient_name: '张伟 (示例患者)',
      chart_date: '2026-12-17',
      notes: '初诊牙周检查记录（中度牙周炎，局部重度）',
    };

    const encoded = await encodeChartQrPayload({
      chartData: sample,
      meta,
      includeMeta: true,
    });

    expect(encoded.rawJsonBytes).toBeGreaterThan(5000);
    expect(encoded.qrCharLength).toBeLessThan(450);

    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.hasMeta).toBe(true);
    expect(decoded.meta).toEqual(meta);
    expect(decoded.chartData).toEqual(sample);
    expect(decoded.summary.missingTeeth).toBe(4);
    expect(decoded.summary.recordedTeeth).toBe(28);
    expect(decoded.summary.pd4PlusSites).toBeGreaterThan(0);
    expect(decoded.summary.bopSites).toBeGreaterThan(0);
  });

  it('encodes chart-only mode without metadata when includeMeta is false', async () => {
    const sample = createRichSampleChart();
    const encoded = await encodeChartQrPayload({
      chartData: sample,
      meta: { patient_name: '不应该出现', chart_date: '2026-01-01', notes: 'notes' },
      includeMeta: false,
    });

    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.hasMeta).toBe(false);
    expect(decoded.meta).toBeUndefined();
    expect(decoded.chartData).toEqual(sample);
  });

  it('cross-roundtrips between CompressionStream and fflate fallback', async () => {
    const sample = createRichSampleChart();
    const encodedNative = await encodeChartQrPayload({ chartData: sample, includeMeta: false });

    vi.stubGlobal('CompressionStream', undefined);
    vi.stubGlobal('DecompressionStream', undefined);
    try {
      const decodedFallback = await decodeChartQrPayload(encodedNative.payload);
      expect(decodedFallback.chartData).toEqual(sample);

      const encodedFallback = await encodeChartQrPayload({ chartData: sample, includeMeta: false });
      vi.unstubAllGlobals();
      const decodedNative = await decodeChartQrPayload(encodedFallback.payload);
      expect(decodedNative.chartData).toEqual(sample);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects invalid or corrupted QR payloads with clear errors', async () => {
    await expect(decodeChartQrPayload('https://example.com')).rejects.toThrow('PC1:');
    await expect(decodeChartQrPayload('PC1:')).rejects.toThrow('为空');
    await expect(decodeChartQrPayload('PC1:!!!invalid!!!')).rejects.toThrow('Base64');
    await expect(decodeChartQrPayload('PC1:AAAA')).rejects.toThrow('解压失败');
  });
});
