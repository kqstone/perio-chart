import { describe, expect, it } from 'vitest';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  createDefaultChartData,
} from '@kqstone/perio-chart';
import { planImportBatch, type ImportSourceFile } from '../src/importCompat';
import { validatePatientExportPackage } from '../src/mergedViewPersistence';
import type { PatientExportPackage } from '../src/api';

const ALL_TEETH = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];

/** Build a synthetic, de-identified periochart.flat.v3 payload (all strings). */
function makeSyntheticFlatV3(overrides: Record<string, string> = {}): Record<string, string> {
  const flat: Record<string, string> = {
    schema: 'periochart.flat.v3',
    date: '2026-08-15',
    date_saved: '2026-08-16',
    patient_id: 'SYN-0001',
    patient_last_name: 'Test',
    patient_first_name: 'Alpha',
    patient_dob: '1990-05-20',
    clinician: '',
    initial_exam: '',
    reevaluation: '',
  };

  for (const fdi of ALL_TEETH) {
    const nn = String(fdi);
    const upper = Math.floor(fdi / 10) === 1 || Math.floor(fdi / 10) === 2;
    const lingual = upper ? ['mp', 'p', 'dp'] : ['ml', 'l', 'dl'];
    flat[`tooth_${nn}`] = '1';
    flat[`implant_${nn}`] = '0';
    flat[`crown_${nn}`] = '0';
    flat[`crown_recorded_${nn}`] = '0';
    flat[`root_remnant_${nn}`] = '0';
    flat[`root_remnant_recorded_${nn}`] = '0';
    flat[`mobility_${nn}`] = '';
    flat[`note_${nn}`] = '';
    for (const s of ['mb', 'b', 'db', ...lingual]) {
      flat[`pd_${nn}_${s}`] = '';
      flat[`gm_${nn}_${s}`] = '';
      flat[`bop_${nn}_${s}`] = '';
      flat[`pi_${nn}_${s}`] = '';
    }
    if ([16, 17, 18, 26, 27, 28].includes(fdi)) {
      flat[`furcation_${nn}_b`] = '';
      flat[`furcation_${nn}_mp`] = '';
      flat[`furcation_${nn}_dp`] = '';
    } else if ([36, 37, 38, 46, 47, 48].includes(fdi)) {
      flat[`furcation_${nn}_b`] = '';
      flat[`furcation_${nn}_l`] = '';
    }
  }

  return { ...flat, ...overrides };
}

function asJsonFile(name: string, payload: unknown): ImportSourceFile {
  return { name, text: JSON.stringify(payload) };
}

function makeOwnV1(
  recordNo: string,
  chartDate: string,
  pdBuccal16: [number | null, number | null, number | null] = [3, 2, 4],
  name = 'Synthetic User',
): PatientExportPackage {
  const data = createDefaultChartData();
  data['16'].probing_depth_buccal = pdBuccal16;
  return {
    format: 'perio-chart-patient-export',
    schema_version: 1,
    patients: [
      {
        record_no: recordNo,
        name,
        gender: 'female',
        birth_date: '1988-03-11',
        charts: [
          {
            chart_date: chartDate,
            data,
            bone_loss_percent: null,
            smoking: '',
            systemic: '',
          },
        ],
      },
    ],
  };
}

function makeOwnV2(params: {
  recordNo: string;
  charts: Array<{
    export_id: string;
    chart_date: string;
    pdBuccal16: [number | null, number | null, number | null];
  }>;
  merged_views?: PatientExportPackage['patients'][number]['merged_views'];
  name?: string;
}): PatientExportPackage {
  return {
    format: 'perio-chart-patient-export',
    schema_version: 2,
    patients: [
      {
        record_no: params.recordNo,
        name: params.name ?? 'Synthetic V2',
        gender: 'male',
        birth_date: '1985-07-02',
        charts: params.charts.map((c) => {
          const data = createDefaultChartData();
          data['16'].probing_depth_buccal = c.pdBuccal16;
          return {
            export_id: c.export_id,
            chart_date: c.chart_date,
            data,
            bone_loss_percent: null,
            smoking: '',
            systemic: '',
          };
        }),
        ...(params.merged_views ? { merged_views: params.merged_views } : {}),
      },
    ],
  };
}

describe('importCompat format detection and error isolation', () => {
  it('detects formats by content regardless of file extension', () => {
    const plan = planImportBatch([
      asJsonFile('legacy.txt', makeOwnV1('R-100', '2026-01-10')),
      asJsonFile('external.dat', makeSyntheticFlatV3({ patient_id: 'EXT-200' })),
      asJsonFile('current.bak', makeOwnV2({
        recordNo: 'R-300',
        charts: [{ export_id: 'c1', chart_date: '2026-02-01', pdBuccal16: [2, 2, 3] }],
      })),
    ]);

    expect(plan.files.map((f) => f.format)).toEqual([
      'perio-chart-v1',
      'periochart.flat.v3',
      'perio-chart-v2',
    ]);
    expect(plan.failedFiles).toHaveLength(0);
    expect(plan.summary.patientCount).toBe(3);
    expect(plan.summary.chartCount).toBe(3);
    expect(plan.package).not.toBeNull();
    expect(validatePatientExportPackage(plan.package)).toBeNull();
    // Every chart in output v2 package must have a unique non-empty export_id (<=64 chars).
    for (const p of plan.package?.patients ?? []) {
      const ids = p.charts.map((c) => c.export_id);
      expect(ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 64)).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('isolates bad JSON, unknown format, and read errors without failing the batch', () => {
    const plan = planImportBatch([
      { name: 'broken.json', text: '{not-valid-json' },
      asJsonFile('unknown.json', { schema: 'other.tool.v9', value: 1 }),
      { name: 'unreadable.json', text: '', readError: '权限不足' },
      asJsonFile('good.json', makeOwnV1('R-OK', '2026-03-01')),
    ]);

    expect(plan.failedFiles).toHaveLength(3);
    expect(plan.failedFiles[0].error).toContain('JSON');
    expect(plan.failedFiles[1].error).toContain('无法识别');
    expect(plan.failedFiles[2].error).toContain('权限不足');
    expect(plan.summary.succeededFiles).toBe(1);
    expect(plan.summary.patientCount).toBe(1);
    expect(plan.package?.patients[0].record_no).toBe('R-OK');
  });

  it('returns null package when all files fail', () => {
    const plan = planImportBatch([asJsonFile('bad.json', { foo: 'bar' })]);
    expect(plan.package).toBeNull();
    expect(plan.failedFiles).toHaveLength(1);
    expect(plan.summary.patientCount).toBe(0);
  });
});

describe('importCompat flat.v3 mapping rules', () => {
  it('maps metadata, date_saved fallback, and emits external record_no warning', () => {
    const plan = planImportBatch([
      asJsonFile(
        'flat-fallback.json',
        makeSyntheticFlatV3({
          date: '',
          date_saved: '2026-09-01',
          patient_id: 'EXT-901',
          patient_last_name: '林',
          patient_first_name: '测试',
          patient_dob: '1992-04-05',
        }),
      ),
    ]);

    const patient = plan.package?.patients[0];
    expect(patient?.record_no).toBe('EXT-901');
    expect(patient?.name).toBe('林测试');
    expect(patient?.birth_date).toBe('1992-04-05');
    expect(patient?.gender).toBe('');
    expect(patient?.charts[0].chart_date).toBe('2026-09-01');
    expect(plan.warnings.some((w) => w.code === 'external_record_no')).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'date_saved_fallback')).toBe(true);
  });

  it('fails flat.v3 when both date and date_saved are missing or invalid', () => {
    const plan = planImportBatch([
      asJsonFile('no-date.json', makeSyntheticFlatV3({ date: '', date_saved: '' })),
    ]);
    expect(plan.failedFiles).toHaveLength(1);
    expect(plan.package).toBeNull();
  });

  it('converts PD=0 to null, negates GM (preserving 0), and keeps right-side anatomical order', () => {
    const plan = planImportBatch([
      asJsonFile(
        'flat-sites.json',
        makeSyntheticFlatV3({
          // Right upper molar 16 — must NOT be mirrored!
          pd_16_mb: '0',
          pd_16_b: '3',
          pd_16_db: '5',
          pd_16_mp: '2',
          pd_16_p: '0',
          pd_16_dp: '6',
          gm_16_mb: '-2',
          gm_16_b: '0',
          gm_16_db: '-4',
          gm_16_mp: '',
          gm_16_p: '1',
          gm_16_dp: '-3',
          bop_16_mb: '1',
          bop_16_b: '0',
          bop_16_db: '',
          bop_16_mp: '0',
          bop_16_p: '1',
          bop_16_dp: '1',
          // Right lower molar 46 — must NOT be mirrored!
          pd_46_mb: '4',
          pd_46_b: '2',
          pd_46_db: '7',
          pd_46_ml: '1',
          pd_46_l: '3',
          pd_46_dl: '5',
        }),
      ),
    ]);

    const t16 = plan.package?.patients[0].charts[0].data['16'];
    expect(t16?.probing_depth_buccal).toEqual([null, 3, 5]);
    expect(t16?.probing_depth_lingual).toEqual([2, null, 6]);
    expect(t16?.recession_buccal).toEqual([2, 0, 4]);
    expect(t16?.recession_lingual).toEqual([null, -1, 3]);
    expect(t16?.bleeding_buccal).toEqual([true, false, false]);
    expect(t16?.bleeding_lingual).toEqual([false, true, true]);

    const t46 = plan.package?.patients[0].charts[0].data['46'];
    expect(t46?.probing_depth_buccal).toEqual([4, 2, 7]);
    expect(t46?.probing_depth_lingual).toEqual([1, 3, 5]);

    expect(plan.warnings.some((w) => w.code === 'pd_zero_to_null')).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'gm_sign_negated')).toBe(true);
  });

  it('reduces 6-site PI to 4-site plaque for both upper (mp/p/dp) and lower (ml/l/dl) teeth', () => {
    const plan = planImportBatch([
      asJsonFile(
        'flat-pi.json',
        makeSyntheticFlatV3({
          // Upper 16: mesial from mp only, buccal false, distal from db only, lingual from p=1
          pi_16_mb: '0',
          pi_16_mp: '1',
          pi_16_b: '0',
          pi_16_db: '1',
          pi_16_dp: '0',
          pi_16_p: '1',
          // Lower 36: mesial from mb only, buccal=1, distal from dl only, lingual=0
          pi_36_mb: '1',
          pi_36_ml: '0',
          pi_36_b: '1',
          pi_36_db: '0',
          pi_36_dl: '1',
          pi_36_l: '0',
        }),
      ),
    ]);

    const data = plan.package?.patients[0].charts[0].data;
    expect(data?.['16'].plaque).toEqual([true, false, true, true]);
    expect(data?.['36'].plaque).toEqual([true, true, true, false]);
  });

  it('handles missing teeth, implant priority, crown_recorded, root_remnant, mobility/furcation zeros, and extra furcation reduction', () => {
    const plan = planImportBatch([
      asJsonFile(
        'flat-teeth.json',
        makeSyntheticFlatV3({
          // Missing tooth 18 with raw values -> all cleared + warning
          tooth_18: '0',
          pd_18_mb: '4',
          gm_18_b: '-2',
          bop_18_db: '1',
          pi_18_mb: '1',
          mobility_18: '2',
          furcation_18_b: '1',
          // Implant + crown on 26 -> implant wins, furcation cleared + warnings
          implant_26: '1',
          crown_26: '1',
          crown_recorded_26: '1',
          furcation_26_b: '2',
          furcation_26_mp: '1',
          // Recorded crown on 11
          crown_11: '1',
          crown_recorded_11: '1',
          // Unrecorded crown on 21 -> stays natural + warning
          crown_21: '1',
          crown_recorded_21: '0',
          // Root remnant on 14 -> stays natural + warning
          root_remnant_14: '1',
          root_remnant_recorded_14: '1',
          // Natural upper molar 16 with explicit 0 mobility/furcation + extra furcation key
          mobility_16: '0',
          furcation_16_b: '0',
          furcation_16_mp: '1',
          furcation_16_dp: '0',
          furcation_16_ml: '3',
          // Natural lower molar 46 with explicit 0s
          mobility_46: '0',
          furcation_46_b: '0',
          furcation_46_l: '0',
        }),
      ),
    ]);

    const data = plan.package?.patients[0].charts[0].data;
    expect(data?.['18'].tooth_type).toBe('missing');
    expect(data?.['18'].probing_depth_buccal).toEqual([null, null, null]);
    expect(data?.['18'].recession_buccal).toEqual([null, null, null]);
    expect(data?.['18'].bleeding_buccal).toEqual([false, false, false]);
    expect(data?.['18'].plaque).toEqual([false, false, false, false]);
    expect(data?.['18'].mobility).toBeNull();
    expect(data?.['18'].furcation_buccal).toBeNull();
    expect(data?.['18'].furcation_lingual).toBeNull();

    expect(data?.['26'].tooth_type).toBe('implant');
    expect(data?.['26'].furcation_buccal).toBeNull();
    expect(data?.['26'].furcation_lingual).toBeNull();
    expect(plan.warnings.some((w) => w.code === 'tooth_type_priority')).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'implant_furcation_cleared')).toBe(true);

    expect(data?.['11'].tooth_type).toBe('crown');
    expect(data?.['21'].tooth_type).toBe('natural');
    expect(data?.['14'].tooth_type).toBe('natural');
    expect(plan.warnings.some((w) => w.code === 'root_remnant_unmapped')).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'crown_unrecorded')).toBe(true);

    expect(data?.['16'].mobility).toBe(0);
    expect(data?.['16'].furcation_buccal).toEqual([0]);
    // Extra furcation_16_ml=3 reduced into lingual mesial entrance (max of 1 and 3).
    expect(data?.['16'].furcation_lingual).toEqual([3, 0]);
    expect(plan.warnings.some((w) => w.code === 'furcation_reduced')).toBe(true);

    expect(data?.['46'].mobility).toBe(0);
    expect(data?.['46'].furcation_buccal).toEqual([0]);
    expect(data?.['46'].furcation_lingual).toEqual([0]);
  });

  it('retains non-empty note_NN and unmapped meta/custom fields in warnings and unmapped map', () => {
    const plan = planImportBatch([
      asJsonFile(
        'flat-unmapped.json',
        makeSyntheticFlatV3({
          note_16: '合成备注文本',
          clinician: 'Dr. Synthetic',
          initial_exam: '1',
          reevaluation: '0',
          custom_ext_flag: 'xyz',
        }),
      ),
    ]);

    const fileReport = plan.files[0];
    expect(fileReport.unmapped).toEqual({
      note_16: '合成备注文本',
      clinician: 'Dr. Synthetic',
      initial_exam: '1',
      reevaluation: '0',
      custom_ext_flag: 'xyz',
    });
    expect(plan.warnings.some((w) => w.code === 'unmapped_note' && w.message.includes('合成备注文本'))).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'unmapped_field' && w.message.includes('clinician'))).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'unmapped_field' && w.message.includes('initial_exam'))).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'unmapped_field' && w.message.includes('reevaluation'))).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'unmapped_field' && w.message.includes('custom_ext_flag'))).toBe(true);
  });
});

describe('importCompat multi-file clustering, dedup, and v2 merged_views remapping', () => {
  it('clusters multiple flat.v3 files for the same patient, deduplicates identical same-day charts, and keeps different same-day charts', () => {
    const base = makeSyntheticFlatV3({
      patient_id: 'SYN-MULTI',
      date: '2026-05-01',
      pd_16_mb: '3',
    });
    const exactDuplicate = makeSyntheticFlatV3({
      patient_id: 'SYN-MULTI',
      date: '2026-05-01',
      pd_16_mb: '3',
    });
    const sameDayDifferent = makeSyntheticFlatV3({
      patient_id: 'SYN-MULTI',
      date: '2026-05-01',
      pd_16_mb: '5',
    });
    const anotherDay = makeSyntheticFlatV3({
      patient_id: 'SYN-MULTI',
      date: '2026-06-15',
      pd_16_mb: '2',
    });

    const plan = planImportBatch([
      asJsonFile('a.json', base),
      asJsonFile('b.json', exactDuplicate),
      asJsonFile('c.json', sameDayDifferent),
      asJsonFile('d.json', anotherDay),
    ]);

    expect(plan.summary.patientCount).toBe(1);
    expect(plan.summary.chartCount).toBe(3);
    expect(plan.summary.deduplicatedChartCount).toBe(1);
    expect(plan.summary.sameDayCoexistCount).toBe(1);
    expect(plan.warnings.some((w) => w.code === 'duplicate_chart_deduped')).toBe(true);
    expect(plan.warnings.some((w) => w.code === 'same_day_coexist')).toBe(true);
  });

  it('warns when clustering flat.v3 and own package with the same record_no', () => {
    const plan = planImportBatch([
      asJsonFile('own.json', makeOwnV1('SHARED-1', '2026-01-01')),
      asJsonFile('flat.json', makeSyntheticFlatV3({ patient_id: 'SHARED-1', date: '2026-02-01' })),
    ]);
    expect(plan.summary.patientCount).toBe(1);
    expect(plan.summary.chartCount).toBe(2);
    expect(plan.warnings.some((w) => w.code === 'cross_format_merge')).toBe(true);
  });

  it('remaps colliding v2 export_ids and updates merged_views source_refs and resolutions', () => {
    const pkgA = makeOwnV2({
      recordNo: 'V2-MERGE',
      charts: [
        { export_id: 'c1', chart_date: '2026-01-10', pdBuccal16: [3, 2, 2] },
        { export_id: 'c2', chart_date: '2026-01-11', pdBuccal16: [4, 2, 2] },
      ],
      merged_views: [
        {
          source_refs: ['c1', 'c2'],
          display_date: '2026-01-11',
          strategy: 'worst',
          resolutions: { '16.pd.buccal.0': 'c2' },
        },
      ],
    });
    const pkgB = makeOwnV2({
      recordNo: 'V2-MERGE',
      charts: [
        { export_id: 'c1', chart_date: '2026-03-10', pdBuccal16: [5, 2, 2] },
        { export_id: 'c2', chart_date: '2026-03-11', pdBuccal16: [6, 3, 2] },
      ],
      merged_views: [
        {
          source_refs: ['c1', 'c2'],
          display_date: '2026-03-11',
          strategy: 'latest',
          resolutions: { '16.pd.buccal.0': 'c1' },
        },
      ],
    });

    const plan = planImportBatch([
      asJsonFile('v2-a.json', pkgA),
      asJsonFile('v2-b.json', pkgB),
    ]);

    expect(plan.package).not.toBeNull();
    expect(validatePatientExportPackage(plan.package)).toBeNull();
    const patient = plan.package?.patients[0];
    expect(patient?.charts).toHaveLength(4);
    expect(patient?.charts.map((c) => c.export_id)).toEqual(['c1', 'c2', 'c1-2', 'c2-2']);
    expect(patient?.merged_views).toEqual([
      {
        source_refs: ['c1', 'c2'],
        display_date: '2026-01-11',
        strategy: 'worst',
        resolutions: { '16.pd.buccal.0': 'c2' },
      },
      {
        source_refs: ['c1-2', 'c2-2'],
        display_date: '2026-03-11',
        strategy: 'latest',
        resolutions: { '16.pd.buccal.0': 'c1-2' },
      },
    ]);
    expect(plan.warnings.some((w) => w.code === 'export_id_remapped')).toBe(true);
  });

  it('keeps independent copy when deduplicating a chart would let two v2 merged_views share one source', () => {
    const pkgA = makeOwnV2({
      recordNo: 'V2-EXCLUSIVITY',
      charts: [
        { export_id: 'c1', chart_date: '2026-04-01', pdBuccal16: [3, 3, 3] },
        { export_id: 'c2', chart_date: '2026-04-02', pdBuccal16: [4, 3, 3] },
      ],
      merged_views: [
        {
          source_refs: ['c1', 'c2'],
          display_date: '2026-04-02',
          strategy: 'worst',
          resolutions: {},
        },
      ],
    });
    const pkgB = makeOwnV2({
      recordNo: 'V2-EXCLUSIVITY',
      charts: [
        { export_id: 'c1', chart_date: '2026-04-01', pdBuccal16: [3, 3, 3] },
        { export_id: 'c3', chart_date: '2026-04-03', pdBuccal16: [5, 3, 3] },
      ],
      merged_views: [
        {
          source_refs: ['c1', 'c3'],
          display_date: '2026-04-03',
          strategy: 'earliest',
          resolutions: { '16.pd.buccal.0': 'c1' },
        },
      ],
    });

    const plan = planImportBatch([
      asJsonFile('excl-a.json', pkgA),
      asJsonFile('excl-b.json', pkgB),
    ]);

    expect(plan.package).not.toBeNull();
    expect(validatePatientExportPackage(plan.package)).toBeNull();
    const patient = plan.package?.patients[0];
    expect(patient?.charts).toHaveLength(4);
    expect(patient?.merged_views?.[0].source_refs).toEqual(['c1', 'c2']);
    expect(patient?.merged_views?.[1].source_refs).toEqual(['c1-2', 'c3']);
    expect(patient?.merged_views?.[1].resolutions).toEqual({ '16.pd.buccal.0': 'c1-2' });
    expect(plan.warnings.some((w) => w.code === 'dedup_skipped_for_merged_view')).toBe(true);
  });
});
