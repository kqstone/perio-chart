// Electron-free OAuth 2.1 + PKCE loopback auth manager and single-flight
// token refresher for desktop sync. Implements docs/desktop-sync-contract.md
// sections 5 and 8 without persisting plaintext tokens or logging secrets.
import {
  createHash,
  randomBytes as nodeRandomBytes,
  randomUUID as nodeRandomUUID,
  timingSafeEqual,
} from 'node:crypto';
import http from 'node:http';
import { hostname } from 'node:os';

export const OAUTH_CLIENT_ID = 'perio-chart-desktop';
export const OAUTH_SCOPE = 'sync:read sync:write';
export const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
export const ACCESS_TOKEN_LEEWAY_MS = 60 * 1000;
export const PENDING_REBIND_TTL_MS = 5 * 60 * 1000;
export const MAX_CALLBACK_QUERY_LENGTH = 2048;

const CALLBACK_PATH = '/callback';
const CALLBACK_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";
const CALLBACK_BASE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
  'Content-Security-Policy': CALLBACK_CSP,
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Type': 'text/html; charset=utf-8',
  Connection: 'close',
});

function makeError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function callbackHtml(title, heading, body) {
  return (
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<title>${escapeHtml(title)}</title>` +
    '<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;' +
    'background:#f5f7fa;color:#1f2937;margin:0;padding:24px;display:flex;min-height:100vh;' +
    'align-items:center;justify-content:center;box-sizing:border-box}' +
    '.card{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:28px;' +
    'max-width:420px;width:100%;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,.06)}' +
    'h1{font-size:18px;margin:0 0 10px}p{font-size:14px;line-height:1.5;color:#4b5563;margin:0}' +
    '</style></head><body><div class="card">' +
    `<h1>${escapeHtml(heading)}</h1><p>${escapeHtml(body)}</p>` +
    '</div></body></html>'
  );
}

function sendCallbackHtml(res, statusCode, title, heading, body, onDone) {
  const html = callbackHtml(title, heading, body);
  res.writeHead(statusCode, CALLBACK_BASE_HEADERS);
  res.end(html, () => {
    if (onDone) onDone();
  });
}

function safeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function computeCodeChallenge(verifier) {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

function buildAuthorizeUrl({ serverOrigin, redirectUri, codeChallenge, state, scope }) {
  const params = [
    ['response_type', 'code'],
    ['client_id', OAUTH_CLIENT_ID],
    ['redirect_uri', redirectUri],
    ['code_challenge', codeChallenge],
    ['code_challenge_method', 'S256'],
    ['state', state],
    ['scope', scope],
  ];
  const query = params
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return `${serverOrigin}/api/v1/oauth/authorize?${query}`;
}

function mapOAuthErrorMessage(oauthError, description) {
  if (oauthError === 'SYNC_DISABLED') return '桌面同步未启用';
  if (oauthError === 'DEVICE_ID_CONFLICT') {
    return '授权账号与当前绑定不同，请使用换绑入口重新登录';
  }
  if (oauthError === 'access_denied') return '已拒绝或取消登录授权';
  if (oauthError === 'invalid_grant') return '授权已失效或已过期，请重新登录服务器';
  if (oauthError === 'invalid_client') return '桌面客户端标识无效';
  if (oauthError === 'unsupported_grant_type') return '服务端不支持该授权方式';
  if (oauthError === 'invalid_request') return description || '登录请求参数无效';
  return description || '服务器授权失败，请稍后重试';
}

function parseServerErrorPayload(status, payload) {
  if (payload && typeof payload === 'object') {
    // FastAPI detail format (e.g., 503 {"detail": {"code": "SYNC_DISABLED", "message": "..."}})
    const detail = payload.detail;
    if (detail && typeof detail === 'object') {
      const code = String(detail.code || '');
      const msg = typeof detail.message === 'string' && detail.message ? detail.message : '';
      if (code === 'SYNC_DISABLED') {
        return {
          code: 'SYNC_DISABLED',
          oauthError: 'SYNC_DISABLED',
          message: msg || '桌面同步未启用',
          retryable: false,
        };
      }
      if (code) {
        return {
          code,
          oauthError: code,
          message: msg || mapOAuthErrorMessage(code, ''),
          retryable: status >= 500,
        };
      }
    }
    if (typeof detail === 'string' && detail) {
      return {
        code: status >= 500 ? 'SYNC_NETWORK' : 'SYNC_AUTH_ERROR',
        oauthError: '',
        message: detail,
        retryable: status >= 500,
      };
    }

    // Standard OAuth JSON error format: {"error": "...", "error_description": "..."}
    if (typeof payload.error === 'string' && payload.error) {
      const oauthError = payload.error;
      const desc = typeof payload.error_description === 'string' ? payload.error_description : '';
      if (oauthError === 'SYNC_DISABLED') {
        return {
          code: 'SYNC_DISABLED',
          oauthError,
          message: desc || '桌面同步未启用',
          retryable: false,
        };
      }
      if (oauthError === 'DEVICE_ID_CONFLICT') {
        return {
          code: 'DEVICE_ID_CONFLICT',
          oauthError,
          message: mapOAuthErrorMessage('DEVICE_ID_CONFLICT', desc),
          retryable: false,
        };
      }
      return {
        code:
          status >= 500
            ? 'SYNC_NETWORK'
            : oauthError === 'invalid_grant'
              ? 'SYNC_AUTH_EXPIRED'
              : 'SYNC_OAUTH_ERROR',
        oauthError,
        message: mapOAuthErrorMessage(oauthError, desc),
        retryable: status >= 500,
      };
    }
  }

  if (status === 503) {
    return {
      code: 'SYNC_NETWORK',
      oauthError: '',
      message: '同步服务暂不可用，请稍后重试',
      retryable: true,
    };
  }
  if (status >= 500) {
    return {
      code: 'SYNC_NETWORK',
      oauthError: '',
      message: `服务器暂时异常（HTTP ${status}），请稍后重试`,
      retryable: true,
    };
  }
  if (status === 401 || status === 400 || status === 403) {
    return {
      code: 'SYNC_AUTH_EXPIRED',
      oauthError: '',
      message: '授权已失效，请重新登录服务器',
      retryable: false,
    };
  }
  return {
    code: 'SYNC_OAUTH_ERROR',
    oauthError: '',
    message: `服务器请求失败（HTTP ${status}）`,
    retryable: false,
  };
}

function accountLabelFromUser(user) {
  if (!user || typeof user !== 'object') return '';
  return String(user.username || user.email || user.id || '').trim();
}

function encodeFormBody(fields) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, String(v));
  }
  return params.toString();
}

export function createSyncAuth({
  store,
  sync,
  cipher,
  fetchImpl = globalThis.fetch,
  openExternal,
  getCurrentLocalUser,
  requirePasswordSet,
  hasPassword,
  now = () => Date.now(),
  randomBytes = nodeRandomBytes,
  randomUUID = nodeRandomUUID,
  setTimeout: setTimeoutFn = globalThis.setTimeout,
  clearTimeout: clearTimeoutFn = globalThis.clearTimeout,
  loginTimeoutMs = LOGIN_TIMEOUT_MS,
  pendingRebindTtlMs = PENDING_REBIND_TTL_MS,
  accessTokenLeewayMs = ACCESS_TOKEN_LEEWAY_MS,
  appVersion = '0.0.0',
  deviceName = hostname(),
  platform = process.platform,
  onStatusChange,
  onFocusWindow,
} = {}) {
  const syncStore = sync ?? store?.sync ?? store;
  if (!syncStore || typeof syncStore.getBinding !== 'function') {
    throw makeError('INVALID_SYNC_STORE', '缺少有效的 syncStore');
  }
  const resolveLocalUser =
    getCurrentLocalUser ?? (store?.auth?.currentUser ? () => store.auth.currentUser() : null);
  const resolveRequirePassword =
    requirePasswordSet ??
    (store?.auth?.requirePasswordSet ? () => store.auth.requirePasswordSet() : null);
  const resolveHasPassword =
    hasPassword ?? (store?.auth?.hasPassword ? (id) => store.auth.hasPassword(id) : null);

  let activeLogin = null;
  const refreshInFlight = new Map(); // localUserId -> Promise<string>
  const pendingRebinds = new Map(); // localUserId -> { ... }

  function nowMs() {
    const value = now();
    return value instanceof Date ? value.getTime() : Number(value);
  }

  function currentUser() {
    if (typeof resolveLocalUser !== 'function') return null;
    return resolveLocalUser() || null;
  }

  function checkPasswordSet() {
    if (typeof resolveRequirePassword === 'function') {
      resolveRequirePassword();
      return;
    }
    const user = currentUser();
    if (!user) {
      throw makeError('UNAUTHORIZED', '未登录');
    }
    if (typeof resolveHasPassword !== 'function' || !resolveHasPassword(user.id)) {
      throw makeError('LOCAL_PASSWORD_REQUIRED', '请先设置本地密码后再登录服务器');
    }
  }

  function hasLocalPasswordFor(userId) {
    if (userId === null || userId === undefined) return false;
    if (typeof resolveHasPassword === 'function') return Boolean(resolveHasPassword(userId));
    return false;
  }

  function emitStatus() {
    if (typeof onStatusChange === 'function') {
      try {
        onStatusChange(status());
      } catch {
        // Status listener failures must never break auth flows.
      }
    }
  }

  function closeServerGracefully(server) {
    if (!server) return;
    try {
      server.close();
    } catch {
      // Ignore already-closed server.
    }
    try {
      server.closeAllConnections?.();
    } catch {
      // Ignore if unsupported.
    }
  }

  function getActivePendingRebind(localUserId) {
    if (localUserId === null || localUserId === undefined) return null;
    const id = String(localUserId);
    const entry = pendingRebinds.get(id);
    if (!entry) return null;
    if (nowMs() >= entry.expiresAt) {
      pendingRebinds.delete(id);
      if (entry.tokenResponse?.refresh_token) {
        void revokeTokenBestEffort(entry.tokenResponse.refresh_token, entry.serverOrigin);
      }
      return null;
    }
    return entry;
  }

  function publicPendingRebind(entry) {
    if (!entry) return null;
    return {
      currentAccount: entry.currentAccount,
      newAccount: entry.newAccount,
      serverOrigin: entry.serverOrigin,
      expiresAt: new Date(entry.expiresAt).toISOString(),
    };
  }

  async function revokeTokenBestEffort(refreshToken, serverOrigin) {
    if (!refreshToken || !serverOrigin || typeof fetchImpl !== 'function') return false;
    try {
      await fetchImpl(`${serverOrigin}/api/v1/oauth/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: encodeFormBody({
          token: refreshToken,
          token_type_hint: 'refresh_token',
        }),
      });
      return true;
    } catch {
      return false;
    }
  }

  async function postTokenForm(serverOrigin, formFields) {
    if (typeof fetchImpl !== 'function') {
      throw makeError('SYNC_NETWORK', '网络请求不可用', { retryable: true });
    }
    let response;
    try {
      response = await fetchImpl(`${serverOrigin}/api/v1/oauth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: encodeFormBody(formFields),
      });
    } catch {
      throw makeError('SYNC_NETWORK', '网络连接失败，请稍后重试', { retryable: true });
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (!response.ok) {
      const parsed = parseServerErrorPayload(response.status, payload);
      throw makeError(parsed.code, parsed.message, {
        status: response.status,
        oauthError: parsed.oauthError,
        retryable: parsed.retryable,
      });
    }

    if (!payload || typeof payload !== 'object') {
      throw makeError('SYNC_OAUTH_ERROR', '服务器返回了无效的授权响应');
    }
    return payload;
  }

  function assertSameInitiator(initiatorId, loginState) {
    if (loginState.cancelled) {
      throw makeError('SYNC_LOGIN_CANCELLED', '已取消登录');
    }
    const user = currentUser();
    if (!user || String(user.id) !== initiatorId) {
      throw makeError('SYNC_LOGIN_USER_CHANGED', '本地登录用户已切换，已取消本次服务器登录');
    }
    checkPasswordSet();
  }

  function buildSecretObject(tokenData, { deviceId, serverOrigin, fallbackRefreshToken = null }) {
    const expiresInSec = Number(tokenData.expires_in);
    const expiresAtMs =
      nowMs() + (Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec * 1000 : 0);
    const refreshExpiresInSec = Number(tokenData.refresh_expires_in);
    const refreshExpiresAt =
      Number.isFinite(refreshExpiresInSec) && refreshExpiresInSec > 0
        ? new Date(nowMs() + refreshExpiresInSec * 1000).toISOString()
        : null;
    return {
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token || fallbackRefreshToken,
      expires_at: new Date(expiresAtMs).toISOString(),
      refresh_expires_at: refreshExpiresAt,
      scope: tokenData.scope || OAUTH_SCOPE,
      device_id: deviceId,
      server_user_id: String(tokenData.user?.id ?? ''),
      server_origin: serverOrigin,
    };
  }

  function persistNewOrReloginBinding({
    localUserId,
    existingBinding,
    serverOrigin,
    tokenData,
    deviceId,
  }) {
    // Check OS cipher availability before writing sync_bindings so a
    // safeStorage failure never leaves a half-written binding row.
    if (
      !cipher ||
      typeof cipher.isEncryptionAvailable !== 'function' ||
      typeof cipher.encryptString !== 'function' ||
      typeof cipher.decryptString !== 'function' ||
      !cipher.isEncryptionAvailable()
    ) {
      throw makeError('SYNC_SECRET_UNAVAILABLE', '系统安全存储不可用，无法安全保存同步凭据');
    }

    const serverUserId = String(tokenData.user.id);
    const label = accountLabelFromUser(tokenData.user);
    const isNewBinding = !existingBinding || existingBinding.state === 'unbound';
    const secretPayload = buildSecretObject(tokenData, { deviceId, serverOrigin });

    const bindingFields = isNewBinding
      ? {
          server_origin: serverOrigin,
          server_user_id: serverUserId,
          server_account_label: label,
          device_id: deviceId,
          last_seq: 0,
          state: 'initializing',
          binding_epoch: existingBinding ? Number(existingBinding.binding_epoch ?? 0) + 1 : 1,
          last_sync_at: null,
          last_error: null,
        }
      : {
          server_origin: serverOrigin,
          server_user_id: serverUserId,
          server_account_label: label,
          device_id: deviceId,
          // Re-login preserves last_seq and binding_epoch. An auth_expired
          // binding must leave that state or the engine stays a permanent
          // no-op (syncNow/pull only run while active): return to active
          // when it had already synced, otherwise re-run first-bind
          // preflight via initializing.
          ...(existingBinding.state === 'auth_expired'
            ? {
                state:
                  Number(existingBinding.last_seq ?? 0) > 0 || existingBinding.last_sync_at
                    ? 'active'
                    : 'initializing',
              }
            : {}),
          last_error: null,
        };

    const previousSnapshot = existingBinding ? { ...existingBinding } : null;
    syncStore.upsertBinding(localUserId, bindingFields);
    try {
      syncStore.saveSecret(localUserId, secretPayload, cipher);
    } catch (err) {
      // Best-effort rollback so binding and secret stay consistent.
      if (previousSnapshot) {
        try {
          syncStore.upsertBinding(localUserId, {
            server_origin: previousSnapshot.server_origin,
            server_user_id: previousSnapshot.server_user_id,
            server_account_label: previousSnapshot.server_account_label,
            device_id: previousSnapshot.device_id,
            last_seq: previousSnapshot.last_seq,
            state: previousSnapshot.state,
            binding_epoch: previousSnapshot.binding_epoch,
            last_sync_at: previousSnapshot.last_sync_at,
            last_error: previousSnapshot.last_error,
          });
        } catch {
          // Preserve original error.
        }
      } else {
        try {
          syncStore.markUnbound(localUserId);
        } catch {
          // Preserve original error.
        }
      }
      throw err;
    }

    return { isNewBinding };
  }

  function status() {
    const user = currentUser();
    const userId = user ? String(user.id) : null;
    const binding = userId !== null ? syncStore.getBinding(userId) : null;
    const pending = userId !== null ? getActivePendingRebind(userId) : null;
    return {
      bound: Boolean(binding && binding.state !== 'unbound'),
      state: binding?.state ?? 'unbound',
      serverOrigin: binding?.server_origin ?? null,
      serverAccountLabel: binding?.server_account_label ?? null,
      deviceId: binding?.device_id ?? null,
      lastSeq: Number(binding?.last_seq ?? 0),
      lastSyncAt: binding?.last_sync_at ?? null,
      lastError: binding?.last_error ?? null,
      hasLocalPassword: userId !== null ? hasLocalPasswordFor(userId) : false,
      pendingRebind: pending ? { newAccount: pending.newAccount } : null,
      loginInProgress: Boolean(activeLogin),
    };
  }

  function cancelLogin() {
    if (!activeLogin) return { ok: true, cancelled: false };
    const state = activeLogin;
    state.cancelled = true;
    if (state.timer !== null) {
      clearTimeoutFn(state.timer);
      state.timer = null;
    }
    closeServerGracefully(state.server);
    state.server = null;
    if (state.rejectWait) {
      const reject = state.rejectWait;
      state.rejectWait = null;
      state.resolveWait = null;
      reject(makeError('SYNC_LOGIN_CANCELLED', '已取消登录'));
    }
    emitStatus();
    return { ok: true, cancelled: true };
  }

  async function startLogin(options = {}) {
    const intent = options?.intent === undefined ? 'login' : options.intent;
    if (intent !== 'login' && intent !== 'rebind') {
      throw makeError('INVALID_LOGIN_INTENT', '登录意图参数只允许 login 或 rebind');
    }

    const user = currentUser();
    if (!user) {
      throw makeError('UNAUTHORIZED', '未登录');
    }
    checkPasswordSet();

    if (activeLogin) {
      throw makeError('SYNC_LOGIN_IN_PROGRESS', '已有登录流程正在进行中');
    }
    if (typeof openExternal !== 'function') {
      throw makeError('SYNC_OAUTH_ERROR', '无法打开系统浏览器');
    }

    const initiatorId = String(user.id);
    const serverOrigin = syncStore.getServerUrl();
    const codeVerifier = randomBytes(64).toString('base64url');
    const codeChallenge = computeCodeChallenge(codeVerifier);
    const expectedState = randomBytes(32).toString('base64url');

    const loginState = {
      initiatorId,
      server: null,
      timer: null,
      cancelled: false,
      settled: false,
      resolveWait: null,
      rejectWait: null,
    };
    activeLogin = loginState;
    emitStatus();

    let server = null;
    try {
      const callbackPromise = new Promise((resolve, reject) => {
        loginState.resolveWait = resolve;
        loginState.rejectWait = reject;

        const settleReject = (err) => {
          if (loginState.settled) return;
          loginState.settled = true;
          if (loginState.timer !== null) {
            clearTimeoutFn(loginState.timer);
            loginState.timer = null;
          }
          loginState.resolveWait = null;
          loginState.rejectWait = null;
          reject(err);
        };

        const settleResolve = (code) => {
          if (loginState.settled) return;
          loginState.settled = true;
          if (loginState.timer !== null) {
            clearTimeoutFn(loginState.timer);
            loginState.timer = null;
          }
          loginState.resolveWait = null;
          loginState.rejectWait = null;
          resolve(code);
        };

        server = http.createServer((req, res) => {
          const closeNow = () => closeServerGracefully(server);

          if (req.method !== 'GET') {
            sendCallbackHtml(res, 404, '未找到', '页面不存在', '请返回桌面客户端重试。', () => {});
            return;
          }

          let parsed;
          try {
            const addr = server.address();
            const port = addr && typeof addr === 'object' ? addr.port : 0;
            parsed = new URL(req.url || '/', `http://127.0.0.1:${port}`);
          } catch {
            sendCallbackHtml(
              res,
              400,
              '请求无效',
              '回调请求无效',
              '请返回桌面客户端重新登录。',
              closeNow
            );
            settleReject(makeError('SYNC_CALLBACK_INVALID', '回调地址无效'));
            return;
          }

          if (parsed.pathname !== CALLBACK_PATH) {
            sendCallbackHtml(res, 404, '未找到', '页面不存在', '请返回桌面客户端重试。', () => {});
            return;
          }

          if (loginState.settled || loginState.cancelled) {
            sendCallbackHtml(
              res,
              400,
              '请求无效',
              '登录流程已结束',
              '请返回桌面客户端查看状态。',
              closeNow
            );
            return;
          }

          if (parsed.search.length > MAX_CALLBACK_QUERY_LENGTH) {
            sendCallbackHtml(
              res,
              400,
              '请求无效',
              '回调参数过长',
              '请返回桌面客户端重新登录。',
              closeNow
            );
            settleReject(makeError('SYNC_CALLBACK_INVALID', '回调参数过长'));
            return;
          }

          const oauthError = parsed.searchParams.get('error');
          if (oauthError) {
            const desc = parsed.searchParams.get('error_description') || '';
            const msg = mapOAuthErrorMessage(oauthError, desc);
            sendCallbackHtml(res, 400, '授权未完成', '登录未完成', msg, closeNow);
            settleReject(
              makeError(
                oauthError === 'access_denied' ? 'SYNC_LOGIN_DENIED' : 'SYNC_OAUTH_ERROR',
                msg,
                { oauthError }
              )
            );
            return;
          }

          const returnedState = parsed.searchParams.get('state');
          if (!returnedState || !safeEqualStrings(returnedState, expectedState)) {
            sendCallbackHtml(
              res,
              400,
              '校验失败',
              '安全校验失败',
              '回调 state 不匹配，请返回桌面客户端重新发起登录。',
              closeNow
            );
            settleReject(makeError('SYNC_LOGIN_STATE_MISMATCH', '登录回调 state 校验失败'));
            return;
          }

          const code = parsed.searchParams.get('code');
          if (!code) {
            sendCallbackHtml(
              res,
              400,
              '参数缺失',
              '缺少授权码',
              '请返回桌面客户端重新发起登录。',
              closeNow
            );
            settleReject(makeError('SYNC_CALLBACK_INVALID', '回调缺少授权码'));
            return;
          }

          sendCallbackHtml(
            res,
            200,
            '登录成功',
            '登录成功，正在返回桌面端',
            '可关闭本标签页。',
            closeNow
          );
          settleResolve(code);
        });

        loginState.server = server;

        server.on('error', (err) => {
          closeServerGracefully(server);
          settleReject(
            makeError('SYNC_CALLBACK_SERVER_ERROR', `无法启动本地回调服务：${err?.message || err}`)
          );
        });

        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          if (!addr || typeof addr !== 'object' || !addr.port) {
            closeServerGracefully(server);
            settleReject(makeError('SYNC_CALLBACK_SERVER_ERROR', '无法获取本地回调端口'));
            return;
          }
          const redirectUri = `http://127.0.0.1:${addr.port}${CALLBACK_PATH}`;
          loginState.redirectUri = redirectUri;

          loginState.timer = setTimeoutFn(() => {
            closeServerGracefully(server);
            settleReject(makeError('SYNC_LOGIN_TIMEOUT', '登录超时，请重试'));
          }, loginTimeoutMs);

          const authorizeUrl = buildAuthorizeUrl({
            serverOrigin,
            redirectUri,
            codeChallenge,
            state: expectedState,
            scope: OAUTH_SCOPE,
          });

          Promise.resolve(openExternal(authorizeUrl)).catch((err) => {
            closeServerGracefully(server);
            settleReject(
              makeError(
                'SYNC_OPEN_BROWSER_FAILED',
                `无法打开系统浏览器：${err?.message || '未知错误'}`
              )
            );
          });
        });
      });

      const code = await callbackPromise;

      if (typeof onFocusWindow === 'function') {
        try {
          onFocusWindow();
        } catch {
          // Focus helper failures must not abort login.
        }
      }

      // Re-verify initiator user and local password before exchanging code.
      assertSameInitiator(initiatorId, loginState);

      const existingBinding = syncStore.getBinding(initiatorId);
      const isBoundExisting = Boolean(existingBinding && existingBinding.state !== 'unbound');
      const requestedDeviceId =
        intent === 'rebind'
          ? randomUUID()
          : isBoundExisting && existingBinding.device_id
            ? existingBinding.device_id
            : randomUUID();

      let tokenData;
      try {
        tokenData = await postTokenForm(serverOrigin, {
          grant_type: 'authorization_code',
          code,
          redirect_uri: loginState.redirectUri,
          client_id: OAUTH_CLIENT_ID,
          code_verifier: codeVerifier,
          device_id: requestedDeviceId,
          device_name: deviceName,
          platform,
          app_version: appVersion,
        });
      } catch (err) {
        if (err?.code === 'DEVICE_ID_CONFLICT' || err?.oauthError === 'DEVICE_ID_CONFLICT') {
          throw makeError(
            'DEVICE_ID_CONFLICT',
            '授权账号与当前绑定不同，请使用换绑入口重新登录',
            { status: err.status, oauthError: 'DEVICE_ID_CONFLICT', retryable: false }
          );
        }
        throw err;
      }

      if (!tokenData.access_token || !tokenData.refresh_token || !tokenData.user?.id) {
        throw makeError('SYNC_OAUTH_ERROR', '服务器返回的授权信息不完整');
      }

      // Re-verify again after network round-trip; discard and revoke on mismatch.
      try {
        assertSameInitiator(initiatorId, loginState);
      } catch (err) {
        await revokeTokenBestEffort(tokenData.refresh_token, serverOrigin);
        throw err;
      }

      const returnedUserId = String(tokenData.user.id);
      const returnedAccountLabel = accountLabelFromUser(tokenData.user);
      const isDifferentAccount =
        isBoundExisting &&
        ((existingBinding.server_user_id &&
          String(existingBinding.server_user_id) !== returnedUserId) ||
          (existingBinding.server_origin && existingBinding.server_origin !== serverOrigin));

      if (isDifferentAccount) {
        const currentAccount = {
          id: existingBinding.server_user_id ?? null,
          label: existingBinding.server_account_label ?? existingBinding.server_user_id ?? '',
          serverOrigin: existingBinding.server_origin ?? null,
        };
        const newAccount = {
          id: returnedUserId,
          label: returnedAccountLabel,
          username: tokenData.user.username ?? null,
          email: tokenData.user.email ?? null,
          serverOrigin,
        };

        // Always keep a distinct new UUID for pendingRebind device_id,
        // preferring the device_id actually sent during rebind login.
        const returnedDeviceId = tokenData.device_id ? String(tokenData.device_id) : '';
        const newDeviceId =
          returnedDeviceId && returnedDeviceId !== existingBinding.device_id
            ? returnedDeviceId
            : requestedDeviceId && requestedDeviceId !== existingBinding.device_id
              ? requestedDeviceId
              : randomUUID();

        const previousPending = pendingRebinds.get(initiatorId);
        if (previousPending?.tokenResponse?.refresh_token) {
          void revokeTokenBestEffort(
            previousPending.tokenResponse.refresh_token,
            previousPending.serverOrigin
          );
        }

        pendingRebinds.set(initiatorId, {
          localUserId: initiatorId,
          tokenResponse: { ...tokenData, device_id: newDeviceId },
          deviceId: newDeviceId,
          serverOrigin,
          user: tokenData.user,
          currentAccount,
          newAccount,
          expiresAt: nowMs() + pendingRebindTtlMs,
        });

        return {
          status: 'needs_rebind',
          currentAccount,
          newAccount,
        };
      }

      const finalDeviceId = tokenData.device_id ? String(tokenData.device_id) : requestedDeviceId;

      let result;
      try {
        result = persistNewOrReloginBinding({
          localUserId: initiatorId,
          existingBinding,
          serverOrigin,
          tokenData,
          deviceId: finalDeviceId,
        });
      } catch (err) {
        if (err?.code === 'SYNC_ACCOUNT_ALREADY_BOUND') {
          await revokeTokenBestEffort(tokenData.refresh_token, serverOrigin);
        }
        throw err;
      }

      // If this user previously had a pending rebind, discard it cleanly.
      const stalePending = pendingRebinds.get(initiatorId);
      if (stalePending) {
        pendingRebinds.delete(initiatorId);
        if (stalePending.tokenResponse?.refresh_token) {
          void revokeTokenBestEffort(
            stalePending.tokenResponse.refresh_token,
            stalePending.serverOrigin
          );
        }
      }

      return {
        status: 'bound',
        user: tokenData.user,
        isNewBinding: result.isNewBinding,
      };
    } finally {
      if (loginState.timer !== null) {
        clearTimeoutFn(loginState.timer);
        loginState.timer = null;
      }
      if (loginState.server) {
        closeServerGracefully(loginState.server);
        loginState.server = null;
      }
      if (activeLogin === loginState) {
        activeLogin = null;
      }
      emitStatus();
    }
  }

  async function doRefreshToken(userId) {
    const secret = syncStore.loadSecret(userId, cipher);
    if (!secret || !secret.refresh_token) {
      throw makeError('SYNC_NOT_BOUND', '尚未绑定服务器账号');
    }

    const binding = syncStore.getBinding(userId);
    const serverOrigin = secret.server_origin || binding?.server_origin || syncStore.getServerUrl();
    const deviceId = secret.device_id || binding?.device_id || undefined;
    const refreshRequestId = randomUUID();

    let tokenData;
    try {
      tokenData = await postTokenForm(serverOrigin, {
        grant_type: 'refresh_token',
        refresh_token: secret.refresh_token,
        client_id: OAUTH_CLIENT_ID,
        device_id: deviceId,
        refresh_request_id: refreshRequestId,
      });
    } catch (err) {
      // Network/5xx/SYNC_DISABLED keep existing secret and binding state intact.
      if (err?.code === 'SYNC_NETWORK' || err?.code === 'SYNC_DISABLED') {
        throw err;
      }
      // Auth failures (invalid_grant / 400 / 401): mark auth_expired, keep secret & outbox.
      if (binding && binding.state !== 'unbound') {
        try {
          syncStore.upsertBinding(userId, {
            state: 'auth_expired',
            last_error: err?.message || '授权已失效，请重新登录服务器',
          });
        } catch {
          // Preserve auth expired error even if binding write fails.
        }
      }
      emitStatus();
      throw makeError('SYNC_AUTH_EXPIRED', err?.message || '授权已失效，请重新登录服务器', {
        oauthError: err?.oauthError,
        status: err?.status,
      });
    }

    if (!tokenData.access_token) {
      throw makeError('SYNC_OAUTH_ERROR', '服务器刷新响应缺少 access_token');
    }

    const nextSecret = buildSecretObject(
      {
        ...tokenData,
        user: tokenData.user || { id: secret.server_user_id },
      },
      {
        deviceId: tokenData.device_id ? String(tokenData.device_id) : secret.device_id,
        serverOrigin,
        fallbackRefreshToken: secret.refresh_token,
      }
    );
    syncStore.saveSecret(userId, nextSecret, cipher);
    return nextSecret.access_token;
  }

  async function getAccessToken(localUserId, { forceRefresh = false } = {}) {
    const id = String(localUserId ?? currentUser()?.id ?? '');
    if (!id) {
      throw makeError('UNAUTHORIZED', '未登录');
    }

    const secret = syncStore.loadSecret(id, cipher);
    if (!secret || !secret.access_token) {
      throw makeError('SYNC_NOT_BOUND', '尚未绑定服务器账号');
    }

    if (!forceRefresh) {
      const expiresAtMs = secret.expires_at ? Date.parse(secret.expires_at) : 0;
      if (Number.isFinite(expiresAtMs) && expiresAtMs - accessTokenLeewayMs > nowMs()) {
        return secret.access_token;
      }
    }

    const existingPromise = refreshInFlight.get(id);
    if (existingPromise) return existingPromise;

    const promise = doRefreshToken(id).finally(() => {
      if (refreshInFlight.get(id) === promise) {
        refreshInFlight.delete(id);
      }
    });
    refreshInFlight.set(id, promise);
    return promise;
  }

  function forceRefresh(localUserId) {
    return getAccessToken(localUserId, { forceRefresh: true });
  }

  async function logoutSync(localUserId) {
    const id =
      localUserId !== undefined && localUserId !== null
        ? String(localUserId)
        : currentUser()?.id != null
          ? String(currentUser().id)
          : '';
    if (!id) {
      throw makeError('UNAUTHORIZED', '未登录');
    }

    const binding = syncStore.getBinding(id);
    let secret = null;
    try {
      secret = syncStore.loadSecret(id, cipher);
    } catch {
      // Allow unbinding even when OS safeStorage is unavailable.
      secret = null;
    }

    const pending = pendingRebinds.get(id);
    if (pending) {
      pendingRebinds.delete(id);
      if (pending.tokenResponse?.refresh_token) {
        await revokeTokenBestEffort(pending.tokenResponse.refresh_token, pending.serverOrigin);
      }
    }

    if (secret?.refresh_token) {
      const serverOrigin = secret.server_origin || binding?.server_origin || syncStore.getServerUrl();
      await revokeTokenBestEffort(secret.refresh_token, serverOrigin);
    }

    // markUnbound clears server fields/secret and bumps binding_epoch while
    // keeping local business rows and outbox untouched.
    syncStore.markUnbound(id);
    emitStatus();
    return { ok: true };
  }

  function getPendingRebind(localUserId) {
    const id =
      localUserId !== undefined && localUserId !== null
        ? String(localUserId)
        : currentUser()?.id != null
          ? String(currentUser().id)
          : '';
    if (!id) return null;
    return publicPendingRebind(getActivePendingRebind(id));
  }

  async function discardPendingRebind(localUserId) {
    const id =
      localUserId !== undefined && localUserId !== null
        ? String(localUserId)
        : currentUser()?.id != null
          ? String(currentUser().id)
          : '';
    if (!id) {
      throw makeError('UNAUTHORIZED', '未登录');
    }
    const entry = pendingRebinds.get(id);
    pendingRebinds.delete(id);
    if (entry?.tokenResponse?.refresh_token) {
      await revokeTokenBestEffort(entry.tokenResponse.refresh_token, entry.serverOrigin);
    }
    emitStatus();
    return { ok: true, discarded: Boolean(entry) };
  }

  function takePendingRebind(localUserId) {
    const id =
      localUserId !== undefined && localUserId !== null
        ? String(localUserId)
        : currentUser()?.id != null
          ? String(currentUser().id)
          : '';
    if (!id) return null;
    const entry = getActivePendingRebind(id);
    if (!entry) return null;
    pendingRebinds.delete(id);
    emitStatus();
    return entry;
  }

  return {
    startLogin,
    cancelLogin,
    getAccessToken,
    forceRefresh,
    logoutSync,
    status,
    getPendingRebind,
    discardPendingRebind,
    takePendingRebind,
  };
}
