import { describe, expect, it } from 'vitest';
import {
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
} from '@kqstone/perio-chart';
import {
  encodePerioPackage,
  encodeSingleChartPerio,
  sha256HexText,
} from '@kqstone/perio-chart/package';
import type { PatientExportPackage } from '../src/api';
import { planImportBatchAsync } from '../src/importCompat';

function makeRichChart() {
  const data = createDefaultChartData();
  data['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
  data['26'] = {
    ...createDefaultToothData(),
    tooth_type: 'implant',
    probing_depth_buccal: [0, null, 19],
    probing_depth_lingual: [4, 3, 5],
    recession_buccal: [-19, 0, 19],
    recession_lingual: [0, null, 1],
    bleeding_buccal: [false, false, false],
    bleeding_lingual: null,
    suppuration_buccal: null,
    suppuration_lingual: [true, false, false],
    plaque: [true, false, null, null],
    mobility: 0,
    keratinized_tissue_width: 0,
  };
  data['16'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [6, 4, 7],
    probing_depth_lingual: [5, 3, 6],
    recession_buccal: [2, 0, 1],
    recession_lingual: [0, 0, 1],
    bleeding_buccal: [true, false, true],
    bleeding_lingual: [false, false, false],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [true, true, false, false],
    mobility: 2,
    furcation_buccal: [2],
    furcation_lingual: [1, null],
    keratinized_tissue_width: 3,
  };
  return buildChartData(data, { legacyZeroBlank: false });
}

describe('web .perio export/import lossless round-trip & legacy JSON compatibility', () => {
  it('round-trips full v4 package with cigs, hba1c, unexamined states, visible_items, and merged views', async () => {
    const c0 = makeRichChart();
    const c1 = createDefaultChartData();
    c1['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };

    const pkg: PatientExportPackage = {
      format: 'perio-chart-patient-export',
      schema_version: 4,
      exported_at: '2027-01-01T00:00:00.000Z',
      patients: [
        {
          record_no: 'DEMO-W-001',
          name: '虚拟病例一',
          gender: 'female',
          birth_date: '1988-06-15',
          phone: '000-0000-1001',
          id_card: '000000198806150001',
          charts: [
            {
              export_id: 'c0',
              chart_date: '2026-04-01',
              data: c0,
              bone_loss_percent: 33.5,
              smoking: 'light',
              smoking_cigs_per_day: 9,
              systemic: 'present',
              hba1c: 6.7,
              visible_items: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc', 'ktw', 'sup'],
            },
            {
              export_id: 'c1',
              chart_date: '2026-10-01',
              data: buildChartData(c1, { legacyZeroBlank: false }),
              bone_loss_percent: 0,
              smoking: 'none',
              smoking_cigs_per_day: 0,
              systemic: 'none',
              hba1c: null,
              visible_items: null,
            },
          ],
          merged_views: [
            {
              source_refs: ['c0', 'c1'],
              display_date: '2026-04-01',
              strategy: 'worst',
              resolutions: {
                '16.pd.buccal.0': 'c0',
                'pra.smoking_cigs_per_day': 'c0',
                'pra.hba1c': 'c0',
              },
            },
          ],
        },
      ],
    };

    // Plaintext round-trip
    const encoded = await encodePerioPackage(pkg, {
      compact: true,
      exportedAt: '2027-01-01T00:00:00.000Z',
    });
    const plan = await planImportBatchAsync([
      { name: 'export.perio', text: encoded.text, bytes: encoded.bytes },
    ]);
    expect(plan.failedFiles).toEqual([]);
    expect(plan.requiresPassphrase).toBe(false);
    expect(plan.package?.patients).toEqual(pkg.patients);
    expect(plan.auditMeta).toMatchObject({
      import_format: 'perio-pkg-v1',
      package_sha256: encoded.sha256,
      compressed: false,
      pii_encrypted: false,
    });

    // Encrypted round-trip + wrong passphrase rejection (zero partial import)
    const encSecret = await encodePerioPackage(pkg, {
      passphrase: 'demo-only-password',
      kdfIterations: 10_000,
    });
    const badPlan = await planImportBatchAsync(
      [{ name: 'secret.perio', text: encSecret.text, bytes: encSecret.bytes }],
      { passphrase: 'incorrect-password' },
    );
    expect(badPlan.package).toBeNull();
    expect(badPlan.requiresPassphrase).toBe(true);
    expect(badPlan.failedFiles).toHaveLength(1);

    const okPlan = await planImportBatchAsync(
      [{ name: 'secret.perio', text: encSecret.text, bytes: encSecret.bytes }],
      { passphrase: 'demo-only-password' },
    );
    expect(okPlan.failedFiles).toEqual([]);
    expect(okPlan.requiresPassphrase).toBe(false);
    expect(okPlan.package?.patients).toEqual(pkg.patients);
    expect(okPlan.auditMeta?.pii_encrypted).toBe(true);

    // Checksum tamper rejection
    const tampered = encoded.text.replace('cigs=9', 'cigs=8');
    const tamperedPlan = await planImportBatchAsync([{ name: 'bad.perio', text: tampered }]);
    expect(tamperedPlan.package).toBeNull();
    expect(tamperedPlan.failedFiles[0].error).toContain('SHA-256');
  });

  it('converts legacy JSON v1, v2, v3, v4, and flat.v3 golden fixtures losslessly through .perio', async () => {
    const rich = makeRichChart();
    const legacyFixtures: Array<{ name: string; json: Record<string, unknown> }> = [
      {
        name: 'legacy-v1.json',
        json: {
          format: 'perio-chart-patient-export',
          schema_version: 1,
          patients: [
            {
              record_no: 'SIM-V1-001',
              name: '虚拟V1',
              gender: 'male',
              birth_date: '1980-01-01',
              charts: [
                {
                  chart_date: '2025-01-10',
                  data: rich,
                  bone_loss_percent: 25,
                  smoking: 'light',
                  systemic: 'none',
                },
              ],
            },
          ],
        },
      },
      {
        name: 'legacy-v2.json',
        json: {
          format: 'perio-chart-patient-export',
          schema_version: 2,
          patients: [
            {
              record_no: 'SIM-V2-001',
              name: '虚拟V2',
              gender: 'female',
              birth_date: '1985-02-02',
              charts: [
                { export_id: 'a', chart_date: '2025-02-01', data: rich, bone_loss_percent: 20, smoking: 'none', systemic: 'none' },
                { export_id: 'b', chart_date: '2025-05-01', data: rich, bone_loss_percent: 25, smoking: 'heavy', systemic: 'present' },
              ],
              merged_views: [
                { source_refs: ['a', 'b'], display_date: '2025-02-01', strategy: 'latest', resolutions: { 'pra.smoking': 'a' } },
              ],
            },
          ],
        },
      },
      {
        name: 'legacy-v3.json',
        json: {
          format: 'perio-chart-patient-export',
          schema_version: 3,
          patients: [
            {
              record_no: 'SIM-V3-001',
              name: '虚拟V3',
              gender: 'male',
              birth_date: '1990-03-03',
              charts: [
                { export_id: 'v3c0', chart_date: '2025-08-01', data: rich, bone_loss_percent: 15, smoking: 'none', systemic: 'none', visible_items: ['pd', 'gm', 'ktw', 'sup'] },
              ],
            },
          ],
        },
      },
      {
        name: 'legacy-v4.json',
        json: {
          format: 'perio-chart-patient-export',
          schema_version: 4,
          patients: [
            {
              record_no: 'SIM-V4-001',
              name: '虚拟V4',
              gender: 'female',
              birth_date: '1995-04-04',
              charts: [
                { export_id: 'v4c0', chart_date: '2026-01-01', data: rich, bone_loss_percent: 40, smoking: 'heavy', smoking_cigs_per_day: 20, systemic: 'present', hba1c: 7.4, visible_items: null },
              ],
            },
          ],
        },
      },
      {
        name: 'legacy-flat-v3.json',
        json: {
          schema: 'periochart.flat.v3',
          date: '2026-02-15',
          patient_id: 'SIM-FLAT-001',
          patient_last_name: '虚拟',
          patient_first_name: 'Flat',
          patient_dob: '1978-07-08',
          tooth_18: '0',
          pd_16_mb: '6',
          pd_16_b: '0',
          pd_16_db: '5',
          gm_16_mb: '-2',
          bop_16_mb: '1',
          pi_16_mb: '1',
          mobility_16: '1',
          note_16: '仅用于兼容性警告',
        },
      },
    ];

    for (const fx of legacyFixtures) {
      const fromJson = await planImportBatchAsync([
        { name: fx.name, text: JSON.stringify(fx.json) },
      ]);
      expect(fromJson.failedFiles, fx.name).toEqual([]);
      expect(fromJson.package, fx.name).not.toBeNull();

      const perio = await encodePerioPackage(fromJson.package!, {
        exportedAt: fromJson.package!.exported_at,
      });
      const fromPerio = await planImportBatchAsync([
        { name: `${fx.name}.perio`, text: perio.text, bytes: perio.bytes },
      ]);
      expect(fromPerio.failedFiles, fx.name).toEqual([]);
      expect(
        fromPerio.package?.patients.map((p) => ({ ...p, merged_views: p.merged_views ?? [] })),
        fx.name,
      ).toEqual(
        fromJson.package!.patients.map((p) => ({
          ...p,
          charts: p.charts.map((c) => ({
            ...c,
            data: buildChartData(c.data, { legacyZeroBlank: false }),
            smoking_cigs_per_day: c.smoking_cigs_per_day ?? null,
            hba1c: c.hba1c ?? null,
            visible_items: c.visible_items ?? null,
          })),
          merged_views: p.merged_views ?? [],
        })),
      );
    }
  });

  it('supports mixed .perio + .perio.gz + JSON dedup and single-chart @perio 2 patient completion', async () => {
    const chart = makeRichChart();
    const basePkg: PatientExportPackage = {
      format: 'perio-chart-patient-export',
      schema_version: 4,
      exported_at: '2027-01-01T00:00:00.000Z',
      patients: [
        {
          record_no: 'DEMO-MIX-001',
          name: '虚拟混导',
          gender: 'male',
          birth_date: '1982-08-08',
          charts: [
            {
              export_id: 'm1',
              chart_date: '2026-06-01',
              data: chart,
              bone_loss_percent: 20,
              smoking: 'none',
              smoking_cigs_per_day: 0,
              systemic: 'none',
              hba1c: null,
              visible_items: null,
            },
          ],
        },
      ],
    };
    const gz = await encodePerioPackage(basePkg, { compress: true });
    const mixed = await planImportBatchAsync([
      { name: 'a.perio.gz', text: '', bytes: gz.bytes },
      { name: 'b.json', text: JSON.stringify(basePkg) },
    ]);
    expect(mixed.failedFiles).toEqual([]);
    expect(mixed.summary.deduplicatedChartCount).toBe(1);
    expect(mixed.summary.chartCount).toBe(1);
    expect(mixed.auditMeta?.import_format).toBe('mixed');

    const singleText = encodeSingleChartPerio(chart, {
      date: '2026-11-11',
      cigs: 10,
      hba1c: 6.9,
    });
    const draftPlan = await planImportBatchAsync([{ name: 'single.perio', text: singleText }]);
    expect(draftPlan.package).toBeNull();
    expect(draftPlan.singleChartDrafts).toHaveLength(1);

    const completedPlan = await planImportBatchAsync(
      [{ name: 'single.perio', text: singleText }],
      { singleChartPatients: { 'single.perio': { record_no: 'DEMO-S-001', name: '虚拟单表' } } },
    );
    expect(completedPlan.failedFiles).toEqual([]);
    expect(completedPlan.package?.patients[0].charts[0]).toMatchObject({
      chart_date: '2026-11-11',
      smoking: 'light',
      smoking_cigs_per_day: 10,
      systemic: 'present',
      hba1c: 6.9,
    });

    // Sanity check SHA helper consistency
    const expectedSha = await sha256HexText(gz.text.slice(0, gz.text.indexOf('@end ')));
    expect(gz.sha256).toBe(expectedSha);
  });
});
