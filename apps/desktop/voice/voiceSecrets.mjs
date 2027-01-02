// Electron-free encrypted storage for desktop voice credentials and channel mode.
// Plaintext API keys are encrypted via OS safeStorage (injected `cipher`) and
// NEVER logged or returned across IPC boundaries.

const API_KEY_NAME = 'dashscope_api_key';
const VALID_CHANNEL_MODES = new Set(['direct', 'server_relay']);

function nowIso() {
  return new Date().toISOString();
}

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function assertCipherAvailable(cipher) {
  if (
    !cipher ||
    typeof cipher.isEncryptionAvailable !== 'function' ||
    typeof cipher.encryptString !== 'function' ||
    typeof cipher.decryptString !== 'function' ||
    !cipher.isEncryptionAvailable()
  ) {
    throw makeError('VOICE_SECRET_UNAVAILABLE', '系统安全存储不可用，无法安全保存语音 API Key');
  }
}

function channelModeKey(localUserId) {
  return `voice_channel_mode:${String(localUserId)}`;
}

export function createVoiceSecrets(db, cipher) {
  function requireUserId(localUserId) {
    const id = localUserId === null || localUserId === undefined ? '' : String(localUserId).trim();
    if (!id) throw makeError('UNAUTHORIZED', '未登录本地账号');
    return id;
  }

  function hasApiKey(localUserId) {
    const id = requireUserId(localUserId);
    const row = db
      .prepare('SELECT 1 AS ok FROM voice_secrets WHERE local_user_id = ? AND key_name = ?')
      .get(id, API_KEY_NAME);
    return Boolean(row);
  }

  function setApiKey(localUserId, apiKey) {
    const id = requireUserId(localUserId);
    const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmed) {
      db.prepare('DELETE FROM voice_secrets WHERE local_user_id = ? AND key_name = ?').run(
        id,
        API_KEY_NAME,
      );
      return { cloudKeySet: false };
    }
    assertCipherAvailable(cipher);
    const encrypted = cipher.encryptString(trimmed);
    const ciphertext = Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted);
    db.prepare(
      `INSERT INTO voice_secrets (local_user_id, key_name, ciphertext, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(local_user_id, key_name) DO UPDATE SET
         ciphertext = excluded.ciphertext,
         updated_at = excluded.updated_at`,
    ).run(id, API_KEY_NAME, ciphertext, nowIso());
    return { cloudKeySet: true };
  }

  // Main-process internal helper ONLY. Never expose return value via IPC.
  function getApiKeyInternal(localUserId) {
    const id = requireUserId(localUserId);
    const row = db
      .prepare('SELECT ciphertext FROM voice_secrets WHERE local_user_id = ? AND key_name = ?')
      .get(id, API_KEY_NAME);
    if (!row) return '';
    assertCipherAvailable(cipher);
    try {
      const buf = Buffer.isBuffer(row.ciphertext) ? row.ciphertext : Buffer.from(row.ciphertext);
      const plain = cipher.decryptString(buf);
      return typeof plain === 'string' ? plain.trim() : '';
    } catch {
      // Remove unreadable ciphertext so user can re-enter cleanly.
      db.prepare('DELETE FROM voice_secrets WHERE local_user_id = ? AND key_name = ?').run(
        id,
        API_KEY_NAME,
      );
      return '';
    }
  }

  function getChannelMode(localUserId) {
    const id = requireUserId(localUserId);
    const row = db
      .prepare('SELECT value FROM sync_meta WHERE key = ?')
      .get(channelModeKey(id));
    const val = row?.value;
    return VALID_CHANNEL_MODES.has(val) ? val : 'direct';
  }

  function setChannelMode(localUserId, mode) {
    const id = requireUserId(localUserId);
    if (!VALID_CHANNEL_MODES.has(mode)) {
      throw makeError('INVALID_CHANNEL_MODE', '语音通道只允许 direct 或 server_relay');
    }
    db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(
      channelModeKey(id),
      mode,
    );
    return mode;
  }

  function clearUserVoiceData(localUserId) {
    const id = requireUserId(localUserId);
    db.prepare('DELETE FROM voice_secrets WHERE local_user_id = ?').run(id);
    db.prepare('DELETE FROM sync_meta WHERE key = ?').run(channelModeKey(id));
  }

  return {
    hasApiKey,
    setApiKey,
    getApiKeyInternal,
    getChannelMode,
    setChannelMode,
    clearUserVoiceData,
  };
}
