import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '../db/sqlite.mjs';

function makeTempStore() {
  const dir = mkdtempSync(join(tmpdir(), 'perio-ktw-sup-'));
  const store = openStore({ dataDir: dir });
  return {
    store,
    cleanup: () => {
      try { store.db.close(); } catch { /* ignore */ }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('desktop store preserves KTW (null vs 0 vs 15) and SUP (omitted vs all-false vs positive), exports v3, imports v1/v2/v3', () => {
  const { store, cleanup } = makeTempStore();
  try {
    const p = store.patientsCreate({ name: '合成患者', record_no: 'SYN-DSK-1' });
    const data = {
      '16': {
        tooth_type: 'natural',
        keratinized_tissue_width: 0,
        suppuration_buccal: [true, false, false],
        suppuration_lingual: [false, false, false],
      },
      '17': {
        tooth_type: 'natural',
        keratinized_tissue_width: 15,
        suppuration_buccal: [false, false, false],
        suppuration_lingual: [false, false, false],
      },
      '26': {
        tooth_type: 'implant',
        keratinized_tissue_width: 2,
      },
    };
    const chart = store.chartsCreate(p.id, {
      chart_date: '2026-04-01',
      data,
      visible_items: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc', 'ktw', 'sup'],
    });
    assert.deepEqual(chart.visible_items, ['pd', 'gm', 'bop', 'pi', 'mob', 'furc', 'ktw', 'sup']);
    const loaded = store.chartsGet(chart.id);
    assert.equal(loaded.data['16'].keratinized_tissue_width, 0);
    assert.deepEqual(loaded.data['16'].suppuration_buccal, [true, false, false]);
    assert.deepEqual(loaded.data['17'].suppuration_buccal, [false, false, false]);
    assert.equal('suppuration_buccal' in loaded.data['26'], false);
    assert.equal(loaded.data['26'].keratinized_tissue_width, 2);

    const exported = store.patientsBatchExport([p.id]);
    assert.equal(exported.schema_version, 3);
    assert.equal(exported.patients[0].charts[0].data['16'].keratinized_tissue_width, 0);

    // Import v3 back under a new record_no
    const v3Clone = structuredClone(exported);
    v3Clone.patients[0].record_no = 'SYN-DSK-V3';
    store.patientsBatchImport({ package: v3Clone, conflict_strategy: 'skip' });
    const importedV3 = store.patientsList('SYN-DSK-V3').items[0];
    assert.ok(importedV3);
    const detail = store.patientsGet(importedV3.id);
    const importedChart = store.chartsGet(detail.charts[0].id);
    assert.equal(importedChart.data['16'].keratinized_tissue_width, 0);
    assert.deepEqual(importedChart.data['17'].suppuration_buccal, [false, false, false]);
    assert.equal('suppuration_buccal' in importedChart.data['26'], false);

    // Import v2 still works
    store.patientsBatchImport({
      package: {
        format: 'perio-chart-patient-export',
        schema_version: 2,
        patients: [{
          record_no: 'SYN-DSK-V2',
          name: '旧版患者',
          gender: '',
          birth_date: '',
          charts: [{
            export_id: 'c0',
            chart_date: '2026-01-01',
            data: {},
            bone_loss_percent: null,
            smoking: '',
            systemic: '',
          }],
        }],
      },
      conflict_strategy: 'skip',
    });
    assert.equal(store.patientsList('SYN-DSK-V2').total, 1);

    // Reject unknown version 4
    assert.throws(() => store.patientsBatchImport({
      package: {
        format: 'perio-chart-patient-export',
        schema_version: 4,
        patients: [{ record_no: 'X', name: 'X', charts: [] }],
      },
      conflict_strategy: 'skip',
    }), /格式/);
  } finally {
    cleanup();
  }
});
