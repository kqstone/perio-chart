// Desktop multi-user local auth. Several accounts can live in the
// local_user table (username unique); startup shows the user list and
// each user only sees their own patients/charts/audit (owner_id). The
// password is optional: NULL salt/hash means "no password" and clicking
// the user logs straight in. A set password is stored as a scrypt hash
// with a per-user random salt, never in plaintext. The session is
// memory-only in the main process: closing the app requires picking a
// user again, and nothing about the session is persisted.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_USERNAME_LENGTH = 64;

// scrypt work factors (OWASP-recommended interactive-login ballpark).
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return {
    salt: salt.toString('base64'),
    hash: `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${hash.toString('base64')}`,
  };
}

export function verifyPassword(password, saltB64, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 5 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  if (!expected.length) return false;
  let actual;
  try {
    actual = scryptSync(password, Buffer.from(String(saltB64 || ''), 'base64'),
      expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Fixed dummy credential so a login attempt against a missing user costs
// the same scrypt work as a real one (no timing oracle).
const DUMMY = hashPassword(randomBytes(24).toString('base64'));

function validateUsername(username) {
  const name = String(username ?? '').trim();
  if (!name) throw new Error('请输入用户名');
  if (name.length > MAX_USERNAME_LENGTH) {
    throw new Error(`用户名不能超过 ${MAX_USERNAME_LENGTH} 个字符`);
  }
  return name;
}

// Empty password is allowed (click-to-login). A non-empty one must be
// long enough; returns '' for "no password".
function validateOptionalPassword(password) {
  const value = String(password ?? '');
  if (value && value.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`密码至少 ${MIN_PASSWORD_LENGTH} 位，或留空表示无密码`);
  }
  return value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Auth state bound to one open database. `getDbPath` is only used to tell
 * the user where the database file lives for the controlled password
 * reset path. Options exist for tests: loginDelayMs shrinks the failure
 * backoff.
 */
export function createDesktopAuth(
  db,
  { getDbPath = () => '', loginDelayMs = 300, isSyncBound = () => false } = {}
) {
  let sessionUser = null; // { id, username } while logged in, else null
  let failedAttempts = 0;

  function userById(id) {
    return db.prepare('SELECT * FROM local_user WHERE id = ?').get(id) || null;
  }

  function userByName(username) {
    return (
      db
        .prepare('SELECT * FROM local_user WHERE username = ? COLLATE NOCASE')
        .get(username) || null
    );
  }

  function userCount() {
    return Number(db.prepare('SELECT COUNT(*) AS c FROM local_user').get().c);
  }

  function publicUser(row) {
    return {
      id: String(row.id),
      username: row.username,
      email: '',
      is_admin: false,
      is_active: true,
      approval_status: 'approved',
      has_password: !!row.password_hash,
    };
  }

  function listEntry(row) {
    return {
      id: String(row.id),
      username: row.username,
      hasPassword: !!row.password_hash,
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at ?? null,
    };
  }

  // Exponential-ish delay after each failure, capped, to slow guessing.
  async function failureDelay() {
    failedAttempts += 1;
    const ms = Math.min(3000, loginDelayMs * 2 ** (failedAttempts - 1));
    if (ms > 0) await sleep(ms);
  }

  function requireAuth() {
    if (!sessionUser) {
      const err = new Error('未登录');
      err.code = 'UNAUTHORIZED';
      throw err;
    }
    return sessionUser;
  }

  function startSession(row) {
    failedAttempts = 0;
    sessionUser = { id: row.id, username: row.username };
    db.prepare('UPDATE local_user SET last_login_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      row.id
    );
    return { user: publicUser(row) };
  }

  function hasPassword(userId) {
    if (userId === null || userId === undefined) return false;
    const row = userById(Number(userId));
    return Boolean(row && row.password_hash);
  }

  function requirePasswordSet() {
    const session = requireAuth();
    const row = userById(session.id);
    if (!row || !row.password_hash) {
      const err = new Error('请先设置本地密码后再登录服务器');
      err.code = 'LOCAL_PASSWORD_REQUIRED';
      throw err;
    }
    return true;
  }

  return {
    hasUser() {
      return userCount() > 0;
    },

    userCount,

    hasPassword,

    requirePasswordSet,

    listUsers() {
      return db
        .prepare('SELECT * FROM local_user ORDER BY COALESCE(last_login_at, created_at) DESC, id')
        .all()
        .map(listEntry);
    },

    currentUser() {
      return sessionUser;
    },

    status() {
      const row = sessionUser ? userById(sessionUser.id) : null;
      return {
        hasUser: userCount() > 0,
        users: this.listUsers(),
        authenticated: sessionUser !== null && row !== null,
        user: row ? publicUser(row) : null,
        dbPath: getDbPath(),
      };
    },

    /** Gate for every business IPC handler: throws unless logged in. */
    requireAuth,

    /**
     * Create a user (password optional) and log in as them. Open before
     * login so the startup screen can add users; data isolation means a
     * fresh user starts empty. Returns isFirst so the store can hand the
     * ownerless legacy data to the first user ever created.
     */
    createUser(username, password) {
      const name = validateUsername(username);
      const value = validateOptionalPassword(password);
      if (userByName(name)) throw new Error(`用户名「${name}」已存在`);
      const cred = value ? hashPassword(value) : { salt: null, hash: null };
      const ts = new Date().toISOString();
      let info;
      try {
        info = db
          .prepare(
            `INSERT INTO local_user (username, password_salt, password_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(name, cred.salt, cred.hash, ts, ts);
      } catch {
        throw new Error(`用户名「${name}」已存在`);
      }
      const row = userById(Number(info.lastInsertRowid));
      return { ...startSession(row), isFirst: userCount() === 1 };
    },

    // Back-compat alias (first-run registration == create first user).
    register(username, password) {
      return this.createUser(username, password);
    },

    /** Log in by user id (list click) or username. No-password users
     *  log in with an empty/absent password. */
    async login(idOrUsername, password) {
      const key = String(idOrUsername ?? '').trim();
      const value = String(password ?? '');
      const row = /^\d+$/.test(key) ? userById(Number(key)) : userByName(key);
      if (row && !row.password_hash) {
        return startSession(row);
      }
      // Always run scrypt (against the dummy when the user is missing)
      // so timing reveals nothing.
      const ok = verifyPassword(
        value,
        row ? row.password_salt : DUMMY.salt,
        row ? row.password_hash : DUMMY.hash
      );
      if (!row || !ok) {
        await failureDelay();
        throw new Error('密码不正确');
      }
      return startSession(row);
    },

    logout() {
      sessionUser = null;
      return { ok: true };
    },

    /** Verify the current user's password (empty-password users pass
     *  with an empty value). Used before password change / deletion. */
    async verifyCurrent(password) {
      const session = requireAuth();
      const row = userById(session.id);
      if (!row) throw new Error('未登录');
      if (!row.password_hash) return true;
      if (!verifyPassword(String(password ?? ''), row.password_salt, row.password_hash)) {
        await failureDelay();
        throw new Error('当前密码不正确');
      }
      failedAttempts = 0;
      return true;
    },

    /** Set/change/clear the current user's password. Empty new password
     *  clears it back to click-to-login (blocked while sync-bound). */
    async changePassword(currentPassword, newPassword) {
      const session = requireAuth();
      const value = validateOptionalPassword(newPassword);
      await this.verifyCurrent(currentPassword);
      if (!value && isSyncBound(String(session.id))) {
        const err = new Error('当前账号已绑定服务器同步，请先解绑后再清空本地密码');
        err.code = 'PASSWORD_CLEAR_BLOCKED_SYNC_BOUND';
        throw err;
      }
      const cred = value ? hashPassword(value) : { salt: null, hash: null };
      db.prepare(
        'UPDATE local_user SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?'
      ).run(cred.salt, cred.hash, new Date().toISOString(), session.id);
      failedAttempts = 0;
      return { ok: true, hasPassword: !!value };
    },

    /** Remove the current user row and end the session. The store
     *  soft-deletes the user's data first and refuses to delete the
     *  last remaining user. */
    removeCurrentUser() {
      const session = requireAuth();
      db.prepare('DELETE FROM local_user WHERE id = ?').run(session.id);
      sessionUser = null;
      return { ok: true };
    },
  };
}
