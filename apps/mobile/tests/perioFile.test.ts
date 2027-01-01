import { describe, expect, it } from 'vitest';
import {
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
} from '@kqstone/perio-chart';
import {
  decodeSingleChartPerio,
  encodePerioPackage,
  encodeSingleChartPerio,
} from '@kqstone/perio-chart/package';

describe('mobile single-chart .perio round-trip and guards', () => {
  it('round-trips single chart preserving 0 vs null and unexamined states', () => {
    const chart = createDefaultChartData();
    chart['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [0, null, 6],
      recession_buccal: [-2, 0, 3],
      bleeding_buccal: [false, false, false],
      bleeding_lingual: null,
      suppuration_buccal: null,
      suppuration_lingual: [true, false, false],
      plaque: [true, false, null, null],
      mobility: 0,
      keratinized_tissue_width: 0,
    };
    const normalized = buildChartData(chart, { legacyZeroBlank: false });
    const text = encodeSingleChartPerio(normalized, undefined, { compact: true });
    expect(text.startsWith('@perio 2\n')).toBe(true);
    const dec = decodeSingleChartPerio(text);
    expect(dec.ok).toBe(true);
    expect(dec.chartData).toEqual(normalized);
  });

  it('rejects out-of-bounds values, PII meta keys, and multi-patient @perio-pkg archives', async () => {
    const oob = decodeSingleChartPerio('@perio 2\n16 pd.b=20,4,3');
    expect(oob.ok).toBe(false);
    expect(oob.diagnostics.some((d) => d.dslCode === 'VALUE_OUT_OF_RANGE')).toBe(true);

    const pii = decodeSingleChartPerio('@perio 2\n@meta name=虚拟测试\n16 pd.b=323');
    expect(pii.ok).toBe(false);
    expect(pii.diagnostics.some((d) => d.dslCode === 'PII_FIELD_FORBIDDEN')).toBe(true);

    const pkg = await encodePerioPackage({
      format: 'perio-chart-patient-export',
      schema_version: 4,
      patients: [
        {
          record_no: 'DEMO-M-001',
          name: '虚拟移动端测试',
          gender: 'male',
          birth_date: '1990-01-01',
          charts: [
            {
              export_id: 'c0',
              chart_date: '2026-12-01',
              data: createDefaultChartData(),
              bone_loss_percent: null,
              smoking: 'none',
              systemic: 'none',
            },
          ],
        },
      ],
    });
    const multi = decodeSingleChartPerio(pkg.text);
    expect(multi.ok).toBe(false);
    expect(multi.diagnostics.some((d) => d.code === 'MULTI_PATIENT_PACKAGE')).toBe(true);
  });
});
