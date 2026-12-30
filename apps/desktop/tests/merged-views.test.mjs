// Merged-view persistence on desktop: sqlite v9, local CRUD + guards,
// patient export v2 / import v1 compat, and merged_view sync entity
// (push order, pull collisions, conflict copies, unknown entities).
// Run: node --test "apps/desktop/tests/*.test.mjs"
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { openStore } from '../db/sqlite.mjs';
import { MIGRATIONS, currentVersion, LATEST_VERSION } from '../db/migrations.mjs';
import { createIpcHandlers } from '../ipc.mjs';
import { createSyncEngine } from '../sync/engine.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-desktop-merged-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function seedPatientWithCharts(store, recordNo = 'M001', dates = ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01']) {
  const patient = store.patientsCreate({ name: '合并患者', record_no: recordNo });
  const charts = dates.map((d) => store.chartsCreate(patient.id, { chart_date: d, data: {} }));
  return { patient, charts };
}

function markClean(store, table, id) {
  store.db
    .prepare(`UPDATE ${table} SET dirty = 0, dirty_fields = NULL, base_version = 1 WHERE id = ?`)
    .run(id);
}

test('migration v9: merged_views table, outbox rebuilt for merged_view, rows preserved', (t) => {
  const dir = tempDir(t);
  const dbPath = join(dir, 'perio-v2.sqlite');
  const legacy = new DatabaseSync(dbPath);
  for (const m of MIGRATIONS.filter((x) => x.version <= 8)) {
    m.up(legacy);
    legacy.exec(`PRAGMA user_version = ${m.version}`);
  }
  legacy
    .prepare(
      `INSERT INTO sync_outbox (id, mutation_id, owner_id, binding_epoch, entity_type,
         entity_id, op, client_updated_at, status)
       VALUES ('o1', 'mut1', '1', 1, 'chart', 'c1', 'upsert', '2026-01-01', 'pending')`
    )
    .run();
  legacy.close();

  const store = openStore({ dataDir: dir });
  assert.ok(LATEST_VERSION >= 9);
  assert.equal(currentVersion(store.db), LATEST_VERSION);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS c FROM sync_outbox').get().c, 1);
  // New entity type admitted by the rebuilt CHECK constraint.
  store.db
    .prepare(
      `INSERT INTO sync_outbox (id, mutation_id, owner_id, binding_epoch, entity_type,
         entity_id, op, client_updated_at, status)
       VALUES ('o2', 'mut2', '1', 1, 'merged_view', 'mv1', 'upsert', '2026-01-01', 'pending')`
    )
    .run();
  const cols = new Set(store.db.prepare('PRAGMA table_info(merged_views)').all().map((c) => c.name));
  for (const col of ['source_ids_json', 'display_date', 'strategy', 'resolutions_json', 'conflict_of_id', 'dirty_fields', 'base_version']) {
    assert.ok(cols.has(col), `missing merged_views.${col}`);
  }
});

test('merged view CRUD, mutual exclusion, delete-source guard, cascade', (t) => {
  const store = openStore({ dataDir: tempDir(t) });
  const { patient, charts } = seedPatientWithCharts(store);
  const [c1, c2, c3] = charts;

  const mv = store.mergedViewsCreate(patient.id, {
    source_ids: [c1.id, c2.id, c2.id],
    strategy: 'latest',
    resolutions: { '16.pd': c2.id },
  });
  assert.deepEqual(mv.source_ids, [c1.id, c2.id]); // deduped, order kept
  assert.equal(mv.display_date, '2026-01-01'); // defaults to earliest source
  assert.equal(mv.conflict_of_id, null);
  assert.equal(store.mergedViewsList(patient.id).items.length, 1);
  assert.equal(store.patientsGet(patient.id).merged_views.length, 1);
  assert.equal(store.mergedViewsGet(mv.id).id, mv.id);

  // Same-source mutual exclusion.
  assert.throws(
    () => store.mergedViewsCreate(patient.id, { source_ids: [c2.id, c3.id] }),
    (err) => err.code === 'MERGED_VIEW_SOURCE_CONFLICT' && err.status === 409
      && err.merged_view_ids.includes(mv.id)
  );
  // Validation: <2 sources, bad strategy, resolution outside sources, foreign chart.
  assert.throws(() => store.mergedViewsCreate(patient.id, { source_ids: [c3.id] }), /至少需要 2/);
  assert.throws(
    () => store.mergedViewsCreate(patient.id, { source_ids: [c3.id, charts[3].id], strategy: 'nope' }),
    /合并策略/
  );
  assert.throws(
    () => store.mergedViewsUpdate(mv.id, { resolutions: { k: c3.id } }),
    /非来源/
  );
  const other = seedPatientWithCharts(store, 'M002', ['2026-01-05', '2026-02-05']);
  assert.throws(
    () => store.mergedViewsCreate(patient.id, { source_ids: [c3.id, other.charts[0].id] }),
    /不属于该患者/
  );

  // Editing excludes itself; stale resolutions are pruned on source change.
  const updated = store.mergedViewsUpdate(mv.id, {
    sourceIds: [c1.id, c3.id],
    displayDate: '2026-03-01',
    expected_version: mv.version,
  });
  assert.deepEqual(updated.source_ids, [c1.id, c3.id]);
  assert.deepEqual(updated.resolutions, {});
  assert.throws(
    () => store.mergedViewsUpdate(mv.id, { strategy: 'worst', expected_version: 99 }),
    (err) => err.code === 'VERSION_CONFLICT'
  );

  // Delete-source guard (409 + merged_view_ids), freed after unmerge.
  assert.throws(
    () => store.chartsDelete(c1.id),
    (err) => err.code === 'CHART_IN_MERGED_VIEW' && err.status === 409
      && err.merged_view_ids.includes(mv.id)
  );
  assert.deepEqual(store.mergedViewsDelete(mv.id), { deleted: true });
  assert.equal(store.mergedViewsList(patient.id).items.length, 0);
  store.chartsDelete(c1.id);

  // Patient deletion cascades to merged views (no 409).
  const mv2 = store.mergedViewsCreate(patient.id, { source_ids: [c2.id, c3.id] });
  store.patientsDelete(patient.id);
  const tomb = store.db.prepare('SELECT deleted_at, dirty FROM merged_views WHERE id = ?').get(mv2.id);
  assert.ok(tomb.deleted_at);
  assert.equal(tomb.dirty, 1);
});

test('conflict copies are non-active: not listed, do not occupy sources, not counted', (t) => {
  const store = openStore({ dataDir: tempDir(t) });
  const { user } = store.authCreateUser('alice', 'password-123');
  const { patient, charts } = seedPatientWithCharts(store);
  const [c1, c2] = charts;
  const ts = new Date().toISOString();
  store.db
    .prepare(
      `INSERT INTO merged_views (id, owner_id, patient_id, source_ids_json, display_date,
         strategy, resolutions_json, conflict_of_id, dirty, created_at, updated_at)
       VALUES ('copy-1', ?, ?, ?, '2026-01-01', 'worst', '{}', 'winner-1', 0, ?, ?)`
    )
    .run(String(user.id), patient.id, JSON.stringify([c1.id, c2.id]), ts, ts);

  assert.equal(store.mergedViewsList(patient.id).items.length, 0);
  assert.throws(() => store.mergedViewsGet('copy-1'), /未找到/);
  // Sources of a conflict copy are free to merge.
  const mv = store.mergedViewsCreate(patient.id, { source_ids: [c1.id, c2.id] });
  assert.ok(mv.id);
  const counts = store.sync.countsForOwner(user.id);
  assert.equal(counts.mergedViews, 1);
  assert.equal(counts.dirtyMergedViews, 1);
  // Export contains only the active view.
  const pkg = store.patientsBatchExport([patient.id]);
  assert.equal(pkg.patients[0].merged_views.length, 1);
});

test('patient export v2 / import remap (shuffled), v1 compat, bad v2 blocks whole package', (t) => {
  const store = openStore({ dataDir: tempDir(t) });
  const { patient, charts } = seedPatientWithCharts(store);
  const [c1, c2, c3] = charts;
  store.mergedViewsCreate(patient.id, {
    source_ids: [c1.id, c3.id],
    display_date: '2026-03-01',
    strategy: 'earliest',
    resolutions: { k: c3.id },
  });

  const pkg = store.patientsBatchExport([patient.id]);
  assert.equal(pkg.schema_version, 4);
  assert.deepEqual(pkg.patients[0].charts.map((c) => c.export_id), ['c0', 'c1', 'c2', 'c3']);
  assert.deepEqual(pkg.patients[0].merged_views, [{
    source_refs: ['c0', 'c2'],
    display_date: '2026-03-01',
    strategy: 'earliest',
    resolutions: { k: 'c2' },
  }]);
  assert.ok(!JSON.stringify(pkg).includes(patient.id));
  assert.ok(!JSON.stringify(pkg).includes(c1.id));

  // Shuffle charts array: export_id refs must still land correctly.
  pkg.patients[0].charts.reverse();
  const renamed = store.patientsBatchImport({ package: pkg, conflict_strategy: 'rename' });
  assert.equal(renamed.merged_views, 1);
  const imported = store.patientsList('M001-导入', 20, 0).items[0];
  const detail = store.patientsGet(imported.id);
  assert.equal(detail.merged_views.length, 1);
  const byDate = new Map(detail.charts.map((c) => [c.chart_date, c.id]));
  assert.deepEqual(detail.merged_views[0].source_ids, [byDate.get('2026-01-01'), byDate.get('2026-03-01')]);
  assert.deepEqual(detail.merged_views[0].resolutions, { k: byDate.get('2026-03-01') });

  // Re-import same package again (rename) does not collide.
  assert.equal(store.patientsBatchImport({ package: pkg, conflict_strategy: 'rename' }).merged_views, 1);

  // v1 package: charts only.
  const v1 = {
    format: 'perio-chart-patient-export',
    schema_version: 1,
    patients: [{
      record_no: 'V101', name: '旧版', gender: '', birth_date: '',
      charts: [{ chart_date: '2025-01-01', data: {}, bone_loss_percent: null, smoking: '', systemic: '' }],
    }],
  };
  const v1Res = store.patientsBatchImport({ package: v1 });
  assert.equal(v1Res.imported, 1);
  assert.equal(v1Res.merged_views, 0);

  // Bad v2 refs block the whole package, nothing written.
  const bad = structuredClone(pkg);
  bad.patients[0].record_no = 'BAD1';
  bad.patients[0].merged_views[0].source_refs = ['c0', 'missing'];
  assert.throws(() => store.patientsBatchImport({ package: bad }), /来源引用不完整/);
  assert.equal(store.patientsList('BAD1', 20, 0).total, 0);

  // Overwrite replaces merged views too.
  const ow = store.patientsBatchImport({
    package: { ...pkg, patients: [pkg.patients[0]] },
    conflict_strategy: 'overwrite',
  });
  assert.equal(ow.overwritten, 1);
  assert.equal(store.patientsGet(patient.id).merged_views.length, 1);
  const active = store.db
    .prepare('SELECT COUNT(*) AS c FROM merged_views WHERE patient_id = ? AND deleted_at IS NULL')
    .get(patient.id).c;
  assert.equal(active, 1);
  void c2;
});

test('IPC handlers expose mergedViews* behind login guard', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const handlers = createIpcHandlers(store, {});
  assert.throws(() => handlers['perio:mergedViewsList']({}, 'x'));
  await handlers['perio:authCreateUser']({}, 'alice', 'password-123');
  const { patient, charts } = seedPatientWithCharts(store);
  const mv = handlers['perio:mergedViewsCreate']({}, patient.id, {
    source_ids: [charts[0].id, charts[1].id],
  });
  assert.equal(handlers['perio:mergedViewsList']({}, patient.id).items[0].id, mv.id);
  assert.equal(handlers['perio:mergedViewsGet']({}, mv.id).id, mv.id);
  assert.equal(
    handlers['perio:mergedViewsUpdate']({}, mv.id, { strategy: 'latest' }).strategy,
    'latest'
  );
  assert.deepEqual(handlers['perio:mergedViewsDelete']({}, mv.id), { deleted: true });
});

// --- sync ------------------------------------------------------------

const SERVER_ORIGIN = 'http://127.0.0.1:8000';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setupBoundEngine(store, fetchImpl, { state = 'active', lastSeq = 0 } = {}) {
  const { user } = store.authCreateUser('alice', 'password-123');
  const localUserId = String(user.id);
  store.sync.upsertBinding(localUserId, {
    server_origin: SERVER_ORIGIN,
    server_user_id: 'srv-1',
    server_account_label: 'alice',
    device_id: 'dev-1',
    last_seq: lastSeq,
    state,
    binding_epoch: 1,
  });
  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth: {
      getAccessToken: async () => 'tok',
      status: () => ({ loginInProgress: false, hasLocalPassword: true, pendingRebind: null }),
    },
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 2,
    clearInterval: () => {},
  });
  return { engine, localUserId };
}

test('sync push: merged_view patch + dependency order', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const pushes = [];
  const { engine } = setupBoundEngine(store, async (url, init = {}) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/v1/sync/push') {
      const body = JSON.parse(init.body);
      pushes.push(body);
      return jsonResponse({
        results: body.mutations.map((m, i) => ({
          mutation_id: m.mutation_id, status: 'applied', new_version: 2, assigned_seq: i + 1,
        })),
      });
    }
    return jsonResponse({ events: [], next_seq: 0, has_more: false });
  });
  const { patient, charts } = seedPatientWithCharts(store);
  const [c1, c2, c3, c4] = charts;
  markClean(store, 'patients', patient.id);
  for (const c of charts) markClean(store, 'charts', c.id);

  const mvOld = store.mergedViewsCreate(patient.id, { source_ids: [c3.id, c4.id] });
  markClean(store, 'merged_views', mvOld.id);
  store.mergedViewsDelete(mvOld.id);
  const mvNew = store.mergedViewsCreate(patient.id, {
    source_ids: [c1.id, c2.id], strategy: 'latest', resolutions: { k: c1.id },
  });
  const cNew = store.chartsCreate(patient.id, { chart_date: '2026-05-01', data: {} });
  const cDel = store.chartsCreate(patient.id, { chart_date: '2026-06-01', data: {} });
  markClean(store, 'charts', cDel.id);
  store.chartsDelete(cDel.id);

  await engine.syncNow();
  assert.equal(pushes.length, 1);
  const order = pushes[0].mutations.map((m) => `${m.entity_type}:${m.op}`);
  assert.deepEqual(order, [
    'chart:upsert',
    'merged_view:delete',
    'merged_view:upsert',
    'chart:delete',
  ]);
  const mvMutation = pushes[0].mutations.find((m) => m.entity_id === mvNew.id);
  assert.deepEqual(mvMutation.patch, {
    patient_id: patient.id,
    source_ids: [c1.id, c2.id],
    display_date: '2026-01-01',
    strategy: 'latest',
    resolutions: { k: c1.id },
  });
  assert.ok(cNew.id);
  const row = store.db.prepare('SELECT dirty, base_version FROM merged_views WHERE id = ?').get(mvNew.id);
  assert.equal(row.dirty, 0);
  assert.equal(row.base_version, 2);
});

test('sync pull: unknown entity ignored, newer remote view wins collision, loser is conflict copy', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  let pullEvents = [];
  const { engine, localUserId } = setupBoundEngine(store, async () =>
    jsonResponse({ events: pullEvents, next_seq: 10, has_more: false }));
  const { patient, charts } = seedPatientWithCharts(store);
  const [c1, c2, c3] = charts;
  markClean(store, 'patients', patient.id);
  for (const c of charts) markClean(store, 'charts', c.id);

  const local = store.mergedViewsCreate(patient.id, { source_ids: [c1.id, c2.id] });
  store.db.prepare("UPDATE merged_views SET updated_at = '2026-01-10T00:00:00.000Z' WHERE id = ?").run(local.id);
  // Queued outbox for the local view: must be cancelled, not wedge.
  store.db
    .prepare(
      `INSERT INTO sync_outbox (id, mutation_id, owner_id, binding_epoch, entity_type,
         entity_id, op, client_updated_at, status)
       VALUES ('o-mv', 'mut-mv', ?, 1, 'merged_view', ?, 'upsert', '2026-01-10', 'pending')`
    )
    .run(localUserId, local.id);

  pullEvents = [
    { seq: 8, entity_type: 'future_thing', entity_id: 'x1', op: 'upsert', entity_version: 1, changed_fields: {} },
    {
      seq: 9, entity_type: 'merged_view', entity_id: 'remote-mv-1', op: 'upsert', entity_version: 1,
      changed_fields: {
        patient_id: patient.id, source_ids: [c2.id, c3.id], display_date: '2026-02-01',
        strategy: 'worst', resolutions: {}, updated_at: '2026-02-10T00:00:00.000Z',
      },
      created_at: '2026-02-10T00:00:00.000Z',
    },
  ];
  await engine.pullNow({ force: true });

  const items = store.mergedViewsList(patient.id).items;
  assert.deepEqual(items.map((i) => i.id), ['remote-mv-1']);
  const loser = store.db.prepare('SELECT conflict_of_id, dirty FROM merged_views WHERE id = ?').get(local.id);
  assert.equal(loser.conflict_of_id, 'remote-mv-1');
  assert.equal(loser.dirty, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS c FROM sync_outbox').get().c, 0);
  const conflicts = engine.listConflicts({});
  assert.ok(conflicts.some((c) => c.entity_type === 'merged_view' && c.copy_entity_id === local.id));
  assert.equal(store.sync.getBinding(localUserId).last_seq, 10);
});

test('sync pull: chart delete converts referencing merged view to conflict copy; copy events stay non-active', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  let pullEvents = [];
  const { engine } = setupBoundEngine(store, async () =>
    jsonResponse({ events: pullEvents, next_seq: 20, has_more: false }));
  const { patient, charts } = seedPatientWithCharts(store);
  const [c1, c2] = charts;
  markClean(store, 'patients', patient.id);
  for (const c of charts) markClean(store, 'charts', c.id);
  const mv = store.mergedViewsCreate(patient.id, { source_ids: [c1.id, c2.id] });
  markClean(store, 'merged_views', mv.id);

  // Conflict-copy event for the same sources must not displace the active view.
  pullEvents = [{
    seq: 11, entity_type: 'merged_view', entity_id: 'copy-mv-1', op: 'upsert', entity_version: 1,
    is_conflict_copy: true, conflict_of_id: mv.id,
    changed_fields: {
      patient_id: patient.id, source_ids: [c1.id, c2.id], display_date: '2026-01-01',
      strategy: 'earliest', resolutions: {}, conflict_of_id: mv.id,
      updated_at: '2026-03-01T00:00:00.000Z',
    },
    created_at: '2026-03-01T00:00:00.000Z',
  }];
  await engine.pullNow({ force: true });
  assert.deepEqual(store.mergedViewsList(patient.id).items.map((i) => i.id), [mv.id]);

  // Source chart deleted remotely: view becomes conflict copy, list empty.
  pullEvents = [{
    seq: 12, entity_type: 'chart', entity_id: c1.id, op: 'delete', entity_version: 2,
    changed_fields: {}, created_at: '2026-03-02T00:00:00.000Z',
  }];
  await engine.pullNow({ force: true });
  assert.equal(store.mergedViewsList(patient.id).items.length, 0);
  const row = store.db.prepare('SELECT conflict_of_id FROM merged_views WHERE id = ?').get(mv.id);
  assert.ok(row.conflict_of_id);
  assert.ok(engine.listConflicts({}).some((c) => c.resolution === 'source_deleted'));
});

test('sync push rejected merged_view collision becomes conflict copy, queue not wedged', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { engine } = setupBoundEngine(store, async (url, init = {}) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/v1/sync/push') {
      const body = JSON.parse(init.body);
      return jsonResponse({
        results: body.mutations.map((m) => ({
          mutation_id: m.mutation_id, status: 'rejected',
          error_code: 'MERGED_VIEW_SOURCE_CONFLICT', message: '来源已被占用',
        })),
      });
    }
    return jsonResponse({ events: [], next_seq: 0, has_more: false });
  });
  const { patient, charts } = seedPatientWithCharts(store);
  const [c1, c2] = charts;
  markClean(store, 'patients', patient.id);
  for (const c of charts) markClean(store, 'charts', c.id);
  const mv = store.mergedViewsCreate(patient.id, { source_ids: [c1.id, c2.id] });

  const status = await engine.syncNow();
  assert.equal(status.failedPermanentCount, 0);
  assert.equal(status.pendingCount, 0);
  assert.equal(store.mergedViewsList(patient.id).items.length, 0);
  const row = store.db.prepare('SELECT conflict_of_id, dirty FROM merged_views WHERE id = ?').get(mv.id);
  assert.ok(row.conflict_of_id);
  assert.equal(row.dirty, 0);
});

test('sync snapshot via 410: merged views applied, conflict copy + unknown ignored', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const patientId = '11111111-1111-4111-8111-111111111111';
  const chartA = '22222222-2222-4222-8222-222222222222';
  const chartB = '33333333-3333-4333-8333-333333333333';
  let pullCount = 0;
  const { engine } = setupBoundEngine(store, async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/v1/sync/pull') {
      pullCount += 1;
      if (pullCount === 1) {
        return jsonResponse({ detail: { code: 'CURSOR_EXPIRED', message: 'expired' } }, 410);
      }
      return jsonResponse({ events: [], next_seq: 5, has_more: false });
    }
    if (pathname === '/api/v1/sync/snapshot') {
      return jsonResponse({
        snapshot_seq: 5,
        has_more: false,
        next_cursor: null,
        items: [
          { entity_type: 'patient', entity_id: patientId, version: 1, server_seq: 1, row: { id: patientId, record_no: 'S001', name: '快照', gender: '', birth_date: '', phone: '', id_card: '', updated_at: '2026-01-01T00:00:00.000Z' } },
          { entity_type: 'chart', entity_id: chartA, version: 1, server_seq: 2, row: { id: chartA, patient_id: patientId, chart_date: '2026-01-01', data: {}, bone_loss_percent: null, smoking: '', systemic: '', visible_items: null, updated_at: '2026-01-01T00:00:00.000Z' } },
          { entity_type: 'chart', entity_id: chartB, version: 1, server_seq: 3, row: { id: chartB, patient_id: patientId, chart_date: '2026-02-01', data: {}, bone_loss_percent: null, smoking: '', systemic: '', visible_items: null, updated_at: '2026-01-01T00:00:00.000Z' } },
          { entity_type: 'merged_view', entity_id: 'snap-mv-1', version: 1, server_seq: 4, row: { id: 'snap-mv-1', patient_id: patientId, source_ids: [chartA, chartB], display_date: '2026-01-01', strategy: 'latest', resolutions: {}, conflict_of_id: null, updated_at: '2026-01-02T00:00:00.000Z' } },
          { entity_type: 'merged_view', entity_id: 'snap-copy-1', version: 1, server_seq: 5, is_conflict_copy: true, conflict_of_id: 'snap-mv-1', row: { id: 'snap-copy-1', patient_id: patientId, source_ids: [chartA, chartB], display_date: '2026-01-01', strategy: 'worst', resolutions: {}, conflict_of_id: 'snap-mv-1', updated_at: '2026-01-03T00:00:00.000Z' } },
          { entity_type: 'future_thing', entity_id: 'zz', version: 1, row: { id: 'zz' } },
        ],
      });
    }
    return jsonResponse({ results: [] });
  });

  await engine.pullNow({ force: true });
  const items = store.mergedViewsList(patientId).items;
  assert.deepEqual(items.map((i) => i.id), ['snap-mv-1']);
  assert.deepEqual(items[0].source_ids, [chartA, chartB]);
  assert.equal(store.sync.countsForOwner(store.currentOwnerId()).mergedViews, 1);
});

test('sync preflight counts include merged_views', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { engine } = setupBoundEngine(store, async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/v1/sync/preflight') {
      return jsonResponse({
        current_seq: 7,
        counts: { patients: 1, charts: 2, merged_views: 1, app_settings: 0 },
        items: [
          { entity_type: 'patient', entity_id: 'srv-p1', record_no: 'X001' },
          { entity_type: 'merged_view', entity_id: 'srv-mv1' },
          { entity_type: 'future_thing', entity_id: 'zz' },
        ],
        next_cursor: null,
        has_more: false,
      });
    }
    return jsonResponse({ events: [], next_seq: 7, has_more: false });
  }, { state: 'initializing' });
  const { patient, charts } = seedPatientWithCharts(store);
  store.mergedViewsCreate(patient.id, { source_ids: [charts[0].id, charts[1].id] });

  await engine.start();
  const preflight = engine.status().preflight;
  assert.ok(preflight);
  assert.equal(preflight.localCounts.merged_views, 1);
  assert.equal(preflight.serverCounts.merged_views, 1);
  assert.equal(preflight.localOnly.merged_views, 1);
  assert.equal(preflight.serverOnly.merged_views, 1);
  engine.stop();
});
