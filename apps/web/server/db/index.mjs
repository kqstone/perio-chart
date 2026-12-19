// Shared repository over the sqlite/postgres adapters. Every patient and
// chart operation takes ownerId and filters on it in SQL; in single-user
// mode (AUTH_MODE=none) ownerId is the fixed local user 0. Return shapes
// match the pre-multi-user API exactly.
import { config } from '../config.mjs';
import { sampleChartData } from './seed-data.mjs';

let adapter = null;
let initPromise = null;

export async function initDb(overrides = {}) {
  if (initPromise && !overrides.force) return initPromise;
  initPromise = (async () => {
    const driver = overrides.driver || config.driver;
    if (driver === 'postgres') {
      const { createPostgresAdapter } = await import('./postgres.mjs');
      adapter = await createPostgresAdapter({
        databaseUrl: overrides.databaseUrl || config.databaseUrl,
      });
    } else {
      const { createSqliteAdapter } = await import('./sqlite.mjs');
      adapter = createSqliteAdapter({ dataDir: overrides.dataDir ?? config.dataDir });
    }
    await adapter.init();
    await seedSettings();
    if (config.authMode === 'none') await seedDemoData();
    return adapter;
  })();
  return initPromise;
}

export async function closeDb() {
  if (adapter) await adapter.close();
  adapter = null;
  initPromise = null;
}

async function db() {
  if (!adapter) await initDb();
  return adapter;
}

function generateRecordNo(idOrSeq) {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `P${datePart}-${String(idOrSeq).padStart(3, '0')}`;
}

const SMOKING_VALUES = new Set(['', 'none', 'light', 'heavy']);
const SYSTEMIC_VALUES = new Set(['', 'none', 'present']);

function normalizePraInputs({ bone_loss_percent, smoking, systemic }, fallback) {
  let bone = fallback.bone_loss_percent ?? null;
  if (bone_loss_percent !== undefined) {
    if (bone_loss_percent === null || bone_loss_percent === '') bone = null;
    else {
      bone = Number(bone_loss_percent);
      if (!Number.isFinite(bone) || bone < 0 || bone > 100) {
        throw new Error('最大骨吸收百分比须在 0–100 之间');
      }
    }
  }
  const nextSmoking = smoking === undefined ? fallback.smoking ?? '' : String(smoking);
  if (!SMOKING_VALUES.has(nextSmoking)) throw new Error('吸烟状态不合法');
  const nextSystemic = systemic === undefined ? fallback.systemic ?? '' : String(systemic);
  if (!SYSTEMIC_VALUES.has(nextSystemic)) throw new Error('全身因素不合法');
  return { bone_loss_percent: bone, smoking: nextSmoking, systemic: nextSystemic };
}

async function seedSettings() {
  const a = await db();
  const defaults = [
    ['require_approval', config.requireApprovalDefault ? 'true' : 'false'],
    ['allow_register', config.allowRegisterDefault ? 'true' : 'false'],
  ];
  for (const [key, value] of defaults) {
    const existing = await a.one('SELECT key FROM settings WHERE key = ?', [key]);
    if (!existing) await a.run('INSERT INTO settings (key, value) VALUES (?, ?)', [key, value]);
  }
}

async function seedDemoData() {
  const a = await db();
  const row = await a.one('SELECT COUNT(*) AS count FROM patients');
  if (Number(row.count) !== 0) return;
  const today = new Date().toISOString().slice(0, 10);
  const prevDate = new Date(Date.now() - 90 * 86400 * 1000).toISOString().slice(0, 10);
  const res = await a.run(
    'INSERT INTO patients (owner_id, record_no, name, gender, birth_date) VALUES (0, ?, ?, ?, ?)',
    ['P20260001', '张伟', 'male', '1984-05-12'],
    { returningId: true }
  );
  const patientId = res.lastId;
  for (const date of [prevDate, today]) {
    await a.run(
      `INSERT INTO charts (owner_id, patient_id, chart_date, data_json) VALUES (0, ?, ?, ${a.jsonParam})`,
      [patientId, date, JSON.stringify(sampleChartData)]
    );
  }
}

// ---- settings -----------------------------------------------------------

export async function getSettings() {
  const a = await db();
  const rows = await a.query('SELECT key, value FROM settings');
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    requireApproval: map.require_approval === 'true',
    allowRegister: map.allow_register !== 'false',
  };
}

export async function updateSettings({ requireApproval, allowRegister }) {
  const a = await db();
  const entries = [];
  if (requireApproval !== undefined) entries.push(['require_approval', requireApproval ? 'true' : 'false']);
  if (allowRegister !== undefined) entries.push(['allow_register', allowRegister ? 'true' : 'false']);
  for (const [key, value] of entries) {
    const res = await a.run('UPDATE settings SET value = ? WHERE key = ?', [value, key]);
    if (res.changes === 0) await a.run('INSERT INTO settings (key, value) VALUES (?, ?)', [key, value]);
  }
  return getSettings();
}

// ---- users & sessions ---------------------------------------------------

export function publicUser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    username: row.username,
    email: row.email,
    is_admin: row.is_admin === true || row.is_admin === 1,
    is_active: row.is_active === true || row.is_active === 1,
    approval_status: row.approval_status,
    approved_at: row.approved_at ?? null,
    created_at: row.created_at,
    last_login_at: row.last_login_at ?? null,
  };
}

export async function countUsers() {
  const a = await db();
  const row = await a.one('SELECT COUNT(*) AS count FROM users');
  return Number(row.count);
}

export async function findUserByUsername(username) {
  const a = await db();
  return a.one('SELECT * FROM users WHERE username = ?', [username]);
}

export async function findUserByEmail(email) {
  const a = await db();
  return a.one('SELECT * FROM users WHERE email = ?', [email]);
}

export async function findUserById(id) {
  const a = await db();
  return a.one('SELECT * FROM users WHERE id = ?', [id]);
}

export async function createUser({ username, email, passwordHash, isAdmin = false, approvalStatus = 'approved' }) {
  const a = await db();
  const res = await a.run(
    `INSERT INTO users (username, email, password_hash, is_admin, is_active, approval_status, approved_at)
     VALUES (?, ?, ?, ?, ?, ?, ${approvalStatus === 'approved' ? a.nowExpr : 'NULL'})`,
    [username, email, passwordHash, isAdmin, true, approvalStatus],
    { returningId: true }
  );
  return findUserById(res.lastId);
}

export async function listUsers(status = '') {
  const a = await db();
  const rows = status
    ? await a.query('SELECT * FROM users WHERE approval_status = ? ORDER BY id ASC', [status])
    : await a.query('SELECT * FROM users ORDER BY id ASC');
  return rows.map(publicUser);
}

export async function setApproval(id, status, approvedBy) {
  const a = await db();
  await a.run(
    `UPDATE users SET approval_status = ?, approved_by = ?,
       approved_at = ${status === 'approved' ? a.nowExpr : 'NULL'}, updated_at = ${a.nowExpr}
     WHERE id = ?`,
    [status, approvedBy ?? null, id]
  );
  return findUserById(id);
}

export async function patchUser(id, { isActive, isAdmin }) {
  const a = await db();
  const sets = [];
  const params = [];
  if (isActive !== undefined) {
    sets.push('is_active = ?');
    params.push(isActive);
  }
  if (isAdmin !== undefined) {
    sets.push('is_admin = ?');
    params.push(isAdmin);
  }
  if (sets.length === 0) return findUserById(id);
  sets.push(`updated_at = ${a.nowExpr}`);
  params.push(id);
  await a.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
  return findUserById(id);
}

export async function setPasswordHash(id, passwordHash) {
  const a = await db();
  await a.run(`UPDATE users SET password_hash = ?, updated_at = ${a.nowExpr} WHERE id = ?`, [
    passwordHash,
    id,
  ]);
}

export async function touchLastLogin(id) {
  const a = await db();
  await a.run(`UPDATE users SET last_login_at = ${a.nowExpr} WHERE id = ?`, [id]);
}

export async function countActiveAdmins() {
  const a = await db();
  const row = await a.one(
    'SELECT COUNT(*) AS count FROM users WHERE is_admin = ? AND is_active = ?',
    [true, true]
  );
  return Number(row.count);
}

export async function createSession({ tokenHash, userId, expiresAt, userAgent }) {
  const a = await db();
  await a.run(
    'INSERT INTO sessions (token_hash, user_id, expires_at, user_agent) VALUES (?, ?, ?, ?)',
    [tokenHash, userId, expiresAt, userAgent || '']
  );
}

export async function findSessionUser(tokenHash) {
  const a = await db();
  const row = await a.one(
    `SELECT u.*, s.expires_at AS session_expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [tokenHash]
  );
  if (!row) return null;
  if (new Date(`${row.session_expires_at.replace(' ', 'T')}Z`).getTime() < Date.now()) {
    await deleteSession(tokenHash);
    return null;
  }
  return row;
}

export async function deleteSession(tokenHash) {
  const a = await db();
  await a.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
}

export async function deleteUserSessions(userId, exceptTokenHash = null) {
  const a = await db();
  if (exceptTokenHash) {
    await a.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', [userId, exceptTokenHash]);
  } else {
    await a.run('DELETE FROM sessions WHERE user_id = ?', [userId]);
  }
}

// ---- patients & charts (owner-scoped) -----------------------------------

export async function listPatients(ownerId, query = '', { limit = null, offset = 0 } = {}) {
  const a = await db();
  const q = String(query || '').trim();
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const search = q
    ? `AND (p.name ${a.likeOp} ? ESCAPE '\\' OR p.record_no ${a.likeOp} ? ESCAPE '\\')`
    : '';
  const params = q ? [ownerId, like, like] : [ownerId];

  const totalRow = await a.one(
    `SELECT COUNT(*) AS count FROM patients p WHERE p.owner_id = ? ${search}`,
    params
  );
  const total = Number(totalRow.count);

  const pageOffset = Math.max(0, Number(offset) || 0);
  const limitClause = limit == null ? '' : 'LIMIT ? OFFSET ?';
  const pageParams =
    limit == null
      ? [...params, pageOffset]
      : [...params, Math.max(1, Math.min(100, Number(limit) || 20)), pageOffset];
  const offsetClause = limit == null ? 'OFFSET ?' : '';
  // sqlite needs LIMIT before OFFSET; postgres allows bare OFFSET.
  const tail =
    limit == null
      ? a.driver === 'sqlite'
        ? 'LIMIT -1 OFFSET ?'
        : offsetClause
      : limitClause;

  const items = await a.query(
    `SELECT
       p.id, p.record_no, p.name, p.gender, p.birth_date,
       p.created_at, p.updated_at,
       COUNT(c.id) AS chart_count,
       MAX(c.chart_date) AS last_chart_date
     FROM patients p
     LEFT JOIN charts c ON c.patient_id = p.id AND c.owner_id = p.owner_id
     WHERE p.owner_id = ? ${search}
     GROUP BY p.id, p.record_no, p.name, p.gender, p.birth_date, p.created_at, p.updated_at
     ORDER BY COALESCE(MAX(c.updated_at), p.updated_at) DESC, p.id DESC
     ${tail}`,
    pageParams
  );
  const normalized = items.map((item) => ({
    ...item,
    id: Number(item.id),
    chart_count: Number(item.chart_count),
  }));
  return { items: normalized, total, hasMore: pageOffset + normalized.length < total };
}

export async function getPatient(ownerId, id) {
  const a = await db();
  const patient = await a.one(
    `SELECT id, record_no, name, gender, birth_date, created_at, updated_at
     FROM patients WHERE id = ? AND owner_id = ?`,
    [id, ownerId]
  );
  if (!patient) return null;
  const charts = await a.query(
    `SELECT id, patient_id, chart_date, bone_loss_percent, smoking, systemic, created_at, updated_at
     FROM charts
     WHERE patient_id = ? AND owner_id = ?
     ORDER BY chart_date DESC, id DESC`,
    [id, ownerId]
  );
  return {
    ...patient,
    id: Number(patient.id),
    charts: charts.map((c) => ({
      ...c,
      id: Number(c.id),
      patient_id: Number(c.patient_id),
      bone_loss_percent: c.bone_loss_percent == null ? null : Number(c.bone_loss_percent),
    })),
  };
}

export async function createPatient(ownerId, { name, gender = '', birth_date = '', record_no = '' }) {
  const a = await db();
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('患者姓名不能为空');

  let finalRecordNo = String(record_no || '').trim();
  if (!finalRecordNo) {
    const maxRow = await a.one(
      'SELECT COALESCE(MAX(id), 0) AS max_id FROM patients WHERE owner_id = ?',
      [ownerId]
    );
    finalRecordNo = generateRecordNo(Number(maxRow.max_id) + 1);
  }
  const existing = await a.one(
    'SELECT id FROM patients WHERE owner_id = ? AND record_no = ?',
    [ownerId, finalRecordNo]
  );
  if (existing) throw new Error(`病历号 "${finalRecordNo}" 已存在`);

  const res = await a.run(
    `INSERT INTO patients (owner_id, record_no, name, gender, birth_date, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ${a.nowExpr}, ${a.nowExpr})`,
    [ownerId, finalRecordNo, cleanName, gender || '', birth_date || ''],
    { returningId: true }
  );
  return getPatient(ownerId, res.lastId);
}

export async function updatePatient(ownerId, id, { name, gender, birth_date, record_no }) {
  const a = await db();
  const existing = await a.one(
    'SELECT id, record_no, name, gender, birth_date FROM patients WHERE id = ? AND owner_id = ?',
    [id, ownerId]
  );
  if (!existing) return null;

  const nextName = name !== undefined ? String(name).trim() : existing.name;
  if (!nextName) throw new Error('患者姓名不能为空');
  const nextRecordNo = record_no !== undefined ? String(record_no).trim() : existing.record_no;
  if (!nextRecordNo) throw new Error('病历号不能为空');

  if (nextRecordNo !== existing.record_no) {
    const dup = await a.one(
      'SELECT id FROM patients WHERE owner_id = ? AND record_no = ? AND id != ?',
      [ownerId, nextRecordNo, id]
    );
    if (dup) throw new Error(`病历号 "${nextRecordNo}" 已存在`);
  }

  await a.run(
    `UPDATE patients
     SET record_no = ?, name = ?, gender = ?, birth_date = ?, updated_at = ${a.nowExpr}
     WHERE id = ? AND owner_id = ?`,
    [
      nextRecordNo,
      nextName,
      gender !== undefined ? gender : existing.gender,
      birth_date !== undefined ? birth_date : existing.birth_date,
      id,
      ownerId,
    ]
  );
  return getPatient(ownerId, id);
}

export async function deletePatient(ownerId, id) {
  const a = await db();
  const res = await a.run('DELETE FROM patients WHERE id = ? AND owner_id = ?', [id, ownerId]);
  return res.changes > 0;
}

export async function getChart(ownerId, id) {
  const a = await db();
  const row = await a.one(
    `SELECT c.id, c.patient_id, c.chart_date, c.data_json, c.bone_loss_percent, c.smoking, c.systemic,
            c.created_at, c.updated_at,
            p.name AS patient_name, p.record_no AS patient_record_no
     FROM charts c
     JOIN patients p ON p.id = c.patient_id AND p.owner_id = c.owner_id
     WHERE c.id = ? AND c.owner_id = ?`,
    [id, ownerId]
  );
  if (!row) return null;
  return {
    id: Number(row.id),
    patient_id: Number(row.patient_id),
    patient_name: row.patient_name,
    patient_record_no: row.patient_record_no,
    chart_date: row.chart_date,
    bone_loss_percent: row.bone_loss_percent == null ? null : Number(row.bone_loss_percent),
    smoking: row.smoking,
    systemic: row.systemic,
    data: typeof row.data_json === 'string' ? JSON.parse(row.data_json) : row.data_json,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function createChart(
  ownerId,
  { patient_id, chart_date, data = {}, copy_from_chart_id, bone_loss_percent, smoking, systemic }
) {
  const a = await db();
  const patient = await a.one('SELECT id FROM patients WHERE id = ? AND owner_id = ?', [
    patient_id,
    ownerId,
  ]);
  if (!patient) throw new Error('患者不存在');

  let finalData = data;
  if (copy_from_chart_id != null) {
    const source = await a.one(
      'SELECT data_json FROM charts WHERE id = ? AND patient_id = ? AND owner_id = ?',
      [copy_from_chart_id, patient_id, ownerId]
    );
    if (source) {
      finalData = typeof source.data_json === 'string' ? JSON.parse(source.data_json) : source.data_json;
    }
  }

  const latest = await a.one(
    `SELECT bone_loss_percent, smoking, systemic FROM charts
     WHERE patient_id = ? AND owner_id = ? ORDER BY chart_date DESC, id DESC LIMIT 1`,
    [patient_id, ownerId]
  );
  const pra = normalizePraInputs(
    { bone_loss_percent, smoking, systemic },
    latest ?? { bone_loss_percent: null, smoking: '', systemic: '' }
  );

  const res = await a.run(
    `INSERT INTO charts (owner_id, patient_id, chart_date, data_json, bone_loss_percent, smoking, systemic, created_at, updated_at)
     VALUES (?, ?, ?, ${a.jsonParam}, ?, ?, ?, ${a.nowExpr}, ${a.nowExpr})`,
    [
      ownerId,
      patient_id,
      chart_date || new Date().toISOString().slice(0, 10),
      JSON.stringify(finalData || {}),
      pra.bone_loss_percent,
      pra.smoking,
      pra.systemic,
    ],
    { returningId: true }
  );
  await a.run(`UPDATE patients SET updated_at = ${a.nowExpr} WHERE id = ? AND owner_id = ?`, [
    patient_id,
    ownerId,
  ]);
  return getChart(ownerId, res.lastId);
}

export async function updateChart(ownerId, id, { chart_date, data, bone_loss_percent, smoking, systemic }) {
  const a = await db();
  const existing = await a.one(
    `SELECT id, patient_id, chart_date, data_json, bone_loss_percent, smoking, systemic
     FROM charts WHERE id = ? AND owner_id = ?`,
    [id, ownerId]
  );
  if (!existing) return null;

  const nextDate = chart_date ?? existing.chart_date;
  const nextDataJson =
    data !== undefined
      ? JSON.stringify(data)
      : typeof existing.data_json === 'string'
        ? existing.data_json
        : JSON.stringify(existing.data_json);
  const pra = normalizePraInputs({ bone_loss_percent, smoking, systemic }, existing);

  await a.run(
    `UPDATE charts
     SET chart_date = ?, data_json = ${a.jsonParam}, bone_loss_percent = ?, smoking = ?, systemic = ?,
         updated_at = ${a.nowExpr}
     WHERE id = ? AND owner_id = ?`,
    [nextDate, nextDataJson, pra.bone_loss_percent, pra.smoking, pra.systemic, id, ownerId]
  );
  await a.run(`UPDATE patients SET updated_at = ${a.nowExpr} WHERE id = ? AND owner_id = ?`, [
    existing.patient_id,
    ownerId,
  ]);
  return getChart(ownerId, id);
}

export async function deleteChart(ownerId, id) {
  const a = await db();
  const existing = await a.one('SELECT patient_id FROM charts WHERE id = ? AND owner_id = ?', [
    id,
    ownerId,
  ]);
  if (!existing) return false;
  const res = await a.run('DELETE FROM charts WHERE id = ? AND owner_id = ?', [id, ownerId]);
  if (res.changes > 0) {
    await a.run(`UPDATE patients SET updated_at = ${a.nowExpr} WHERE id = ? AND owner_id = ?`, [
      existing.patient_id,
      ownerId,
    ]);
  }
  return res.changes > 0;
}
