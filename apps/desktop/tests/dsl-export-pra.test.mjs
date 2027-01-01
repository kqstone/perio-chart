import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../db/sqlite.mjs';
import { MIGRATIONS, LATEST_VERSION } from '../db/migrations.mjs';
import { CHART_SYNC_FIELDS } from '../sync/fields.mjs';

test('migration v11 adds smoking_cigs_per_day and hba1c on upgrade from v10', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perio-mig11-'));
  try {
    const dbPath = join(dir, 'perio-chart.db');
    const raw = new DatabaseSync(dbPath);
    for (const m of MIGRATIONS) {
      if (m.version > 10) break;
      raw.exec('BEGIN');
      m.up(raw);
      raw.exec(`PRAGMA user_version = ${m.version}`);
      raw.exec('COMMIT');
    }
    raw.close();

    assert.equal(LATEST_VERSION, 11);
    const store = openStore({ dataDir: dir });
    try {
      const cols = store.db.prepare('PRAGMA table_info(charts)').all().map((c) => c.name);
      assert.ok(cols.includes('smoking_cigs_per_day'));
      assert.ok(cols.includes('hba1c'));
      assert.ok(CHART_SYNC_FIELDS.includes('smoking_cigs_per_day'));
      assert.ok(CHART_SYNC_FIELDS.includes('hba1c'));
    } finally {
      store.db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop store handles cigs/hba1c, audit dsl_patch, export.perio, and audit_meta whitelist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perio-dsl-pra-'));
  try {
    const store = openStore({ dataDir: dir });
    try {
      const patient = store.patientsCreate({
        name: '虚拟患者甲',
        record_no: 'SIM-D-001',
        gender: 'female',
      });
      const chart = store.chartsCreate(patient.id, {
        chart_date: '2026-12-01',
        smoking_cigs_per_day: 8,
        hba1c: 6.4,
        data: { '16': { probing_depth_buccal: [5, 4, 3] } },
      });
      assert.equal(chart.smoking, 'light');
      assert.equal(chart.smoking_cigs_per_day, 8);
      assert.equal(chart.systemic, 'present');
      assert.equal(chart.hba1c, 6.4);

      assert.throws(() => store.chartsUpdate(chart.id, { smoking_cigs_per_day: 250 }));
      assert.throws(() => store.chartsUpdate(chart.id, { smoking_cigs_per_day: true }));
      assert.throws(() => store.chartsUpdate(chart.id, { hba1c: 2.5 }));
      assert.throws(() => store.chartsUpdate(chart.id, { hba1c: false }));
      assert.throws(() => store.chartsUpdate(chart.id, { smoking: 'none', smoking_cigs_per_day: 5 }));
      assert.throws(() => store.chartsUpdate(chart.id, { systemic: 'none', hba1c: 7.0 }));

      store.chartsUpdate(chart.id, {
        smoking_cigs_per_day: 25,
        hba1c: 7.8,
        data: { '16': { probing_depth_buccal: [6, 4, 5] } },
        audit_source: 'dsl',
      });
      store.auditRecord(chart.id, 'export.perio');

      const chartAudit = store.auditChart(chart.id, 20).items;
      const dslEv = chartAudit.find((e) => e.action === 'chart.dsl_apply');
      assert.ok(dslEv);
      assert.ok(dslEv.metadata.dsl_patch.includes('cigs=25'));
      assert.ok(dslEv.metadata.dsl_patch.includes('hba1c=7.8'));
      assert.ok(!dslEv.metadata.dsl_patch.includes('SIM-D-001'));
      assert.ok(!dslEv.metadata.dsl_patch.includes('虚拟患者甲'));
      assert.equal(
        dslEv.metadata.dsl_patch_sha256,
        createHash('sha256').update(dslEv.metadata.dsl_patch, 'utf8').digest('hex'),
      );
      assert.ok(chartAudit.some((e) => e.action === 'export.perio'));

      const sha = 'b'.repeat(64);
      const pkg = store.patientsBatchExport([patient.id], {
        export_format: 'perio-pkg-v1',
        package_sha256: sha,
        compressed: false,
        pii_encrypted: true,
      });
      assert.equal(pkg.patients[0].charts[0].smoking_cigs_per_day, 25);
      assert.equal(pkg.patients[0].charts[0].hba1c, 7.8);

      assert.throws(() => store.patientsBatchExport([patient.id], { passphrase: 'leak' }));

      const impRes = store.patientsBatchImport({
        package: pkg,
        conflict_strategy: 'rename',
        audit_meta: {
          import_format: 'perio-pkg-v1',
          package_sha256: sha,
          compressed: false,
          pii_encrypted: true,
        },
      });
      assert.equal(impRes.renamed, 1);

      const pAudit = store.auditPatient(patient.id, 20).items;
      const expEv = pAudit.find((e) => e.action === 'patient.export');
      assert.equal(expEv.metadata.export_format, 'perio-pkg-v1');
      assert.equal(expEv.metadata.pii_encrypted, true);
      assert.equal(expEv.metadata.package_sha256, sha);
    } finally {
      store.db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
