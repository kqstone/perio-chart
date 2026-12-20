// Desktop single-user local auth. Exactly one account lives in the
// local_user table (singleton row, see migration v3); the first launch
// registers it, every later launch logs in. The session is memory-only
// in the main process: closing the app requires logging in again, and
// nothing about the session is persisted. Passwords are stored as
// scrypt hashes with a per-user random salt, never in plaintext.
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

// Fixed dummy credential so a login attempt for a wrong/absent username
// costs the same scrypt work as a real one (no timing oracle for whether
// the username exists).
const DUMMY = hashPassword(randomBytes(24).toString('base64'));

function validateUsername(username) {
  const name = String(username ?? '').trim();
  if (!name) throw new Error('请输入用户名');
  if (name.length > MAX_USERNAME_LENGTH) {
    throw new Error(`用户名不能超过 ${MAX_USERNAME_LENGTH} 个字符`);
  }
  return name;
}

function validatePassword(password) {
  const value = String(password ?? '');
  if (value.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`密码至少 ${MIN_PASSWORD_LENGTH} 位`);
  }
  return value;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Auth state bound to one open database. `getDbPath` is only used to tell
 * the user where the database file lives for the controlled password
 * reset path (delete the local_user row with filesystem access).
 * Options exist for tests: loginDelayMs shrinks the failure backoff.
 */
export function createDesktopAuth(db, { getDbPath = () => '', loginDelayMs = 300 } = {}) {
  let sessionUser = null; // { username } while logged in, else null
  let failedAttempts = 0;

  function userRow() {
    return db.prepare('SELECT * FROM local_user WHERE id = 1').get() || null;
  }

  function publicUser(row) {
    return {
      id: 'local',
      username: row.username,
      email: '',
      is_admin: false,
      is_active: true,
      approval_status: 'approved',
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

  return {
    hasUser() {
      return userRow() !== null;
    },

    currentUser() {
      return sessionUser;
    },

    status() {
      const row = userRow();
      return {
        hasUser: row !== null,
        authenticated: sessionUser !== null,
        user: sessionUser && row ? publicUser(row) : null,
        dbPath: getDbPath(),
      };
    },

    /** Gate for every business IPC handler: throws unless logged in. */
    requireAuth,

    register(username, password) {
      const name = validateUsername(username);
      const value = validatePassword(password);
      if (userRow()) throw new Error('本机已注册账号，请直接登录');
      const { salt, hash } = hashPassword(value);
      const ts = new Date().toISOString();
      try {
        db.prepare(
          `INSERT INTO local_user (id, username, password_salt, password_hash, created_at, updated_at)
           VALUES (1, ?, ?, ?, ?, ?)`
        ).run(name, salt, hash, ts, ts);
      } catch {
        // Singleton PK/CHECK constraint: a second account can never land,
        // even if two registrations race.
        throw new Error('本机已注册账号，请直接登录');
      }
      failedAttempts = 0;
      sessionUser = { username: name };
      return { user: publicUser(userRow()) };
    },

    async login(username, password) {
      const name = String(username ?? '').trim();
      const value = String(password ?? '');
      const row = userRow();
      const matches = row !== null && row.username === name;
      // Always run scrypt (against the dummy when the username is wrong
      // or no account exists) so timing reveals nothing.
      const ok = verifyPassword(
        value,
        matches ? row.password_salt : DUMMY.salt,
        matches ? row.password_hash : DUMMY.hash
      );
      if (!matches || !ok) {
        await failureDelay();
        throw new Error('用户名或密码不正确');
      }
      failedAttempts = 0;
      sessionUser = { username: row.username };
      return { user: publicUser(row) };
    },

    logout() {
      sessionUser = null;
      return { ok: true };
    },

    async changePassword(currentPassword, newPassword) {
      requireAuth();
      const value = validatePassword(newPassword);
      const row = userRow();
      if (!row || !verifyPassword(String(currentPassword ?? ''), row.password_salt, row.password_hash)) {
        await failureDelay();
        throw new Error('当前密码不正确');
      }
      const { salt, hash } = hashPassword(value);
      db.prepare(
        'UPDATE local_user SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = 1'
      ).run(salt, hash, new Date().toISOString());
      failedAttempts = 0;
      return { ok: true };
    },
  };
}
