// Desktop sync Phase 5 tests: OAuth 2.1 + PKCE loopback login, state/error/
// timeout/cancel guards, user-switch abort, re-login vs needs_rebind,
// single-flight refresh, logoutSync, unique-account conflict, safeStorage
// unavailability, and IPC boundary checks.
// Run: node --test "apps/desktop/tests/*.test.mjs"
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openStore } from '../db/sqlite.mjs';
import { createIpcHandlers } from '../ipc.mjs';
import { OAUTH_CLIENT_ID, OAUTH_SCOPE, createSyncAuth } from '../sync/auth.mjs';
import { DEFAULT_SERVER_URL } from '../sync/store.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-desktop-sync-auth-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeCipher({ available = true } = {}) {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => available,
    encryptString(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc]);
    },
    decryptString(buf) {
      const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const enc = raw.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    },
  };
}

function httpRequest(url, { method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeTokenPayload({
  accessToken = 'access-tok-1',
  refreshToken = 'refresh-tok-1',
  expiresIn = 900,
  refreshExpiresIn = 2592000,
  deviceId,
  user = { id: 'srv-u-1', username: 'alice', email: 'alice@example.com' },
} = {}) {
  return {
    token_type: 'Bearer',
    access_token: accessToken,
    expires_in: expiresIn,
    refresh_token: refreshToken,
    refresh_expires_in: refreshExpiresIn,
    scope: OAUTH_SCOPE,
    device_id: deviceId,
    user,
  };
}

function assertNoSecrets(obj, forbidden = []) {
  const serialized = JSON.stringify(obj);
  for (const needle of forbidden) {
    assert.equal(
      serialized.includes(needle),
      false,
      `unexpected secret leaked in object: ${needle}`
    );
  }
  for (const key of ['access_token', 'refresh_token', 'code_verifier']) {
    assert.equal(
      serialized.includes(`"${key}"`),
      false,
      `unexpected secret key leaked in object: ${key}`
    );
  }
}

test('full PKCE loopback login persists encrypted secret and binding without leaking tokens', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  store.authCreateUser('local-alice', 'password-123');
  const cipher = makeFakeCipher();
  const baseTime = Date.parse('2026-12-22T12:00:00.000Z');
  let capturedAuthUrl = null;
  let capturedTokenForm = null;
  let callbackRes = null;
  let callbackDone = Promise.resolve();
  let focusCount = 0;

  const syncAuth = createSyncAuth({
    store,
    cipher,
    now: () => baseTime,
    appVersion: '0.1.0-test',
    deviceName: 'TestStation',
    platform: 'linux',
    onFocusWindow: () => {
      focusCount += 1;
    },
    openExternal: (url) => {
      callbackDone = (async () => {
        capturedAuthUrl = new URL(url);
        const redirectUri = capturedAuthUrl.searchParams.get('redirect_uri');
        const state = capturedAuthUrl.searchParams.get('state');
        // Non-GET / wrong path return 404 without terminating login.
        const wrongPath = await httpRequest(redirectUri.replace('/callback', '/other'));
        assert.equal(wrongPath.statusCode, 404);
        const wrongMethod = await httpRequest(redirectUri, { method: 'POST' });
        assert.equal(wrongMethod.statusCode, 404);
        callbackRes = await httpRequest(
          `${redirectUri}?code=auth-code-secret-1&state=${encodeURIComponent(state)}`
        );
      })();
      return callbackDone;
    },
    fetchImpl: async (url, init) => {
      assert.equal(url, `${DEFAULT_SERVER_URL}/api/v1/oauth/token`);
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
      capturedTokenForm = new URLSearchParams(init.body);
      return jsonResponse(
        makeTokenPayload({
          accessToken: 'super-secret-access-1',
          refreshToken: 'super-secret-refresh-1',
          deviceId: capturedTokenForm.get('device_id'),
        })
      );
    },
  });

  const result = await syncAuth.startLogin();
  await callbackDone;
  assert.deepEqual(result, {
    status: 'bound',
    user: { id: 'srv-u-1', username: 'alice', email: 'alice@example.com' },
    isNewBinding: true,
  });
  assert.equal(focusCount, 1);

  // Verify authorize URL parameters.
  assert.equal(capturedAuthUrl.origin, DEFAULT_SERVER_URL);
  assert.equal(capturedAuthUrl.pathname, '/api/v1/oauth/authorize');
  assert.equal(capturedAuthUrl.searchParams.get('response_type'), 'code');
  assert.equal(capturedAuthUrl.searchParams.get('client_id'), OAUTH_CLIENT_ID);
  assert.equal(capturedAuthUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(capturedAuthUrl.searchParams.get('scope'), OAUTH_SCOPE);
  assert.match(
    capturedAuthUrl.searchParams.get('redirect_uri'),
    /^http:\/\/127\.0\.0\.1:\d+\/callback$/
  );
  assert.ok(capturedAuthUrl.searchParams.get('state').length >= 32);

  // Verify callback HTML response security headers & copy.
  assert.equal(callbackRes.statusCode, 200);
  assert.match(callbackRes.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(callbackRes.headers['cache-control'], 'no-store');
  assert.match(callbackRes.body, /登录成功，正在返回桌面端/);
  assert.match(callbackRes.body, /可关闭本标签页/);

  // Verify token form & PKCE S256 match.
  const verifier = capturedTokenForm.get('code_verifier');
  assert.ok(verifier.length >= 43 && verifier.length <= 128);
  assert.match(verifier, /^[A-Za-z0-9\-._~]+$/);
  const expectedChallenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  assert.equal(expectedChallenge, capturedAuthUrl.searchParams.get('code_challenge'));
  assert.equal(capturedTokenForm.get('grant_type'), 'authorization_code');
  assert.equal(capturedTokenForm.get('code'), 'auth-code-secret-1');
  assert.equal(capturedTokenForm.get('client_id'), OAUTH_CLIENT_ID);
  assert.equal(capturedTokenForm.get('device_name'), 'TestStation');
  assert.equal(capturedTokenForm.get('platform'), 'linux');
  assert.equal(capturedTokenForm.get('app_version'), '0.1.0-test');
  assert.match(capturedTokenForm.get('device_id'), /^[0-9a-f-]{36}$/);

  // Verify binding and encrypted secret persistence.
  const localId = String(store.auth.currentUser().id);
  const binding = store.sync.getBinding(localId);
  assert.equal(binding.state, 'initializing');
  assert.equal(binding.binding_epoch, 1);
  assert.equal(binding.server_user_id, 'srv-u-1');
  assert.equal(binding.server_account_label, 'alice');
  assert.equal(binding.device_id, capturedTokenForm.get('device_id'));

  const rawSecret = Buffer.from(
    store.db.prepare('SELECT ciphertext FROM sync_secrets WHERE local_user_id = ?').get(localId)
      .ciphertext
  );
  assert.equal(rawSecret.includes(Buffer.from('super-secret-access-1')), false);
  assert.equal(rawSecret.includes(Buffer.from('super-secret-refresh-1')), false);

  // Status never leaks secrets.
  const status = syncAuth.status();
  assert.equal(status.bound, true);
  assert.equal(status.state, 'initializing');
  assert.equal(status.hasLocalPassword, true);
  assert.equal(status.loginInProgress, false);
  assertNoSecrets(status, ['super-secret-access-1', 'super-secret-refresh-1', 'auth-code-secret-1', verifier]);
  assertNoSecrets(result, ['super-secret-access-1', 'super-secret-refresh-1', 'auth-code-secret-1', verifier]);

  // getAccessToken returns valid unexpired token without calling fetch.
  const tok = await syncAuth.getAccessToken(localId);
  assert.equal(tok, 'super-secret-access-1');
});

test('startLogin rejects without local password and never opens browser', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  store.authCreateUser('nopass', '');
  let opened = false;
  const syncAuth = createSyncAuth({
    store,
    cipher: makeFakeCipher(),
    openExternal: () => {
      opened = true;
    },
    fetchImpl: () => {
      throw new Error('should not fetch');
    },
  });

  await assert.rejects(
    () => syncAuth.startLogin(),
    (err) => err.code === 'LOCAL_PASSWORD_REQUIRED'
  );
  assert.equal(opened, false);
  assert.equal(syncAuth.status().hasLocalPassword, false);
});

test('callback guards: state mismatch, access_denied, missing code, oversized query', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  store.authCreateUser('alice', 'password-123');
  const cipher = makeFakeCipher();

  // State mismatch
  {
    let res;
    let done = Promise.resolve();
    const syncAuth = createSyncAuth({
      store,
      cipher,
      openExternal: (url) => {
        done = (async () => {
          const redirectUri = new URL(url).searchParams.get('redirect_uri');
          res = await httpRequest(`${redirectUri}?code=abc&state=wrong-state`);
        })();
        return done;
      },
      fetchImpl: () => {
        throw new Error('must not exchange token');
      },
    });
    await assert.rejects(
      () => syncAuth.startLogin(),
      (err) => err.code === 'SYNC_LOGIN_STATE_MISMATCH'
    );
    await done;
    assert.equal(res.statusCode, 400);
  }

  // access_denied error
  {
    let res;
    let done = Promise.resolve();
    const syncAuth = createSyncAuth({
      store,
      cipher,
      openExternal: (url) => {
        done = (async () => {
          const parsed = new URL(url);
          const redirectUri = parsed.searchParams.get('redirect_uri');
          const state = parsed.searchParams.get('state');
          res = await httpRequest(
            `${redirectUri}?error=access_denied&state=${encodeURIComponent(state)}`
          );
        })();
        return done;
      },
      fetchImpl: () => {
        throw new Error('must not exchange token');
      },
    });
    await assert.rejects(
      () => syncAuth.startLogin(),
      (err) => err.code === 'SYNC_LOGIN_DENIED'
    );
    await done;
    assert.equal(res.statusCode, 400);
  }

  // Missing code
  {
    const syncAuth = createSyncAuth({
      store,
      cipher,
      openExternal: async (url) => {
        const parsed = new URL(url);
        const redirectUri = parsed.searchParams.get('redirect_uri');
        const state = parsed.searchParams.get('state');
        await httpRequest(`${redirectUri}?state=${encodeURIComponent(state)}`);
      },
      fetchImpl: () => {
        throw new Error('must not exchange token');
      },
    });
    await assert.rejects(
      () => syncAuth.startLogin(),
      (err) => err.code === 'SYNC_CALLBACK_INVALID'
    );
  }

  // Oversized query string
  {
    const syncAuth = createSyncAuth({
      store,
      cipher,
      openExternal: async (url) => {
        const redirectUri = new URL(url).searchParams.get('redirect_uri');
        await httpRequest(`${redirectUri}?code=${'a'.repeat(3000)}`);
      },
      fetchImpl: () => {
        throw new Error('must not exchange token');
      },
    });
    await assert.rejects(
      () => syncAuth.startLogin(),
      (err) => err.code === 'SYNC_CALLBACK_INVALID'
    );
  }
});

test('timeout, cancelLogin, and concurrent startLogin close loopback port cleanly', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  store.authCreateUser('alice', 'password-123');
  const cipher = makeFakeCipher();

  // Timeout closes server port
  let timedOutRedirect = '';
  const timeoutAuth = createSyncAuth({
    store,
    cipher,
    loginTimeoutMs: 60,
    openExternal: (url) => {
      timedOutRedirect = new URL(url).searchParams.get('redirect_uri');
    },
    fetchImpl: () => jsonResponse({}),
  });
  await assert.rejects(
    () => timeoutAuth.startLogin(),
    (err) => err.code === 'SYNC_LOGIN_TIMEOUT'
  );
  await assert.rejects(() => httpRequest(timedOutRedirect));

  // cancelLogin + concurrent startLogin blocked
  let cancelRedirect = '';
  let resolveOpened;
  const openedPromise = new Promise((r) => {
    resolveOpened = r;
  });
  const cancelAuth = createSyncAuth({
    store,
    cipher,
    loginTimeoutMs: 5000,
    openExternal: (url) => {
      cancelRedirect = new URL(url).searchParams.get('redirect_uri');
      resolveOpened();
    },
    fetchImpl: () => jsonResponse({}),
  });
  const firstPromise = cancelAuth.startLogin();
  await openedPromise;
  assert.equal(cancelAuth.status().loginInProgress, true);
  await assert.rejects(
    () => cancelAuth.startLogin(),
    (err) => err.code === 'SYNC_LOGIN_IN_PROGRESS'
  );
  const cancelResult = cancelAuth.cancelLogin();
  assert.equal(cancelResult.cancelled, true);
  await assert.rejects(
    () => firstPromise,
    (err) => err.code === 'SYNC_LOGIN_CANCELLED'
  );
  assert.equal(cancelAuth.status().loginInProgress, false);
  await assert.rejects(() => httpRequest(cancelRedirect));
});

test('switching local user mid-login discards code before token exchange', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { user: alice } = store.authCreateUser('alice', 'password-123');
  store.authLogout();
  const { user: bob } = store.authCreateUser('bob', 'password-456');
  let current = alice;
  let fetchCalled = false;

  const syncAuth = createSyncAuth({
    store,
    cipher: makeFakeCipher(),
    getCurrentLocalUser: () => current,
    hasPassword: () => true,
    requirePasswordSet: () => true,
    openExternal: async (url) => {
      const parsed = new URL(url);
      const redirectUri = parsed.searchParams.get('redirect_uri');
      const state = parsed.searchParams.get('state');
      // Switch active local user before callback returns.
      current = bob;
      await httpRequest(`${redirectUri}?code=abc&state=${encodeURIComponent(state)}`);
    },
    fetchImpl: () => {
      fetchCalled = true;
      return jsonResponse({});
    },
  });

  await assert.rejects(
    () => syncAuth.startLogin(),
    (err) => err.code === 'SYNC_LOGIN_USER_CHANGED'
  );
  assert.equal(fetchCalled, false);
  assert.equal(store.sync.getBinding(alice.id), null);
  assert.equal(store.sync.getBinding(bob.id), null);
});

test('same-account relogin keeps device_id/last_seq/state; different account stages needs_rebind and revokes on discard', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { user: localUser } = store.authCreateUser('alice', 'password-123');
  const cipher = makeFakeCipher();

  // Seed existing active binding
  store.sync.upsertBinding(localUser.id, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-u-1',
    server_account_label: 'alice',
    device_id: 'orig-device-uuid-1111-1111-111111111111',
    last_seq: 42,
    state: 'active',
    binding_epoch: 3,
    last_error: 'old error',
  });
  store.sync.saveSecret(
    localUser.id,
    {
      access_token: 'old-access',
      refresh_token: 'old-refresh',
      expires_at: '2026-12-23T00:00:00.000Z',
      device_id: 'orig-device-uuid-1111-1111-111111111111',
      server_user_id: 'srv-u-1',
      server_origin: DEFAULT_SERVER_URL,
    },
    cipher
  );

  // 1. Same-account relogin reuses device_id, preserves state/last_seq/epoch.
  let seenDeviceId = null;
  const reloginAuth = createSyncAuth({
    store,
    cipher,
    openExternal: async (url) => {
      const parsed = new URL(url);
      await httpRequest(
        `${parsed.searchParams.get('redirect_uri')}?code=c1&state=${encodeURIComponent(
          parsed.searchParams.get('state')
        )}`
      );
    },
    fetchImpl: async (_url, init) => {
      const form = new URLSearchParams(init.body);
      seenDeviceId = form.get('device_id');
      return jsonResponse(
        makeTokenPayload({
          accessToken: 'relogin-access',
          refreshToken: 'relogin-refresh',
          deviceId: seenDeviceId,
          user: { id: 'srv-u-1', username: 'alice-renamed', email: 'alice@example.com' },
        })
      );
    },
  });
  const reloginRes = await reloginAuth.startLogin();
  assert.equal(reloginRes.status, 'bound');
  assert.equal(reloginRes.isNewBinding, false);
  assert.equal(seenDeviceId, 'orig-device-uuid-1111-1111-111111111111');
  const afterRelogin = store.sync.getBinding(localUser.id);
  assert.equal(afterRelogin.device_id, 'orig-device-uuid-1111-1111-111111111111');
  assert.equal(afterRelogin.last_seq, 42);
  assert.equal(afterRelogin.state, 'active');
  assert.equal(afterRelogin.binding_epoch, 3);
  assert.equal(afterRelogin.last_error, null);
  assert.equal(afterRelogin.server_account_label, 'alice-renamed');

  // 2. Different server account returns needs_rebind, leaves binding & secret untouched.
  const revokedTokens = [];
  const rebindAuth = createSyncAuth({
    store,
    cipher,
    openExternal: async (url) => {
      const parsed = new URL(url);
      await httpRequest(
        `${parsed.searchParams.get('redirect_uri')}?code=c2&state=${encodeURIComponent(
          parsed.searchParams.get('state')
        )}`
      );
    },
    fetchImpl: async (url, init) => {
      if (url.endsWith('/revoke')) {
        revokedTokens.push(new URLSearchParams(init.body).get('token'));
        return jsonResponse({ revoked: true });
      }
      return jsonResponse(
        makeTokenPayload({
          accessToken: 'bob-access',
          refreshToken: 'bob-refresh',
          deviceId: 'orig-device-uuid-1111-1111-111111111111',
          user: { id: 'srv-u-2', username: 'bob', email: 'bob@example.com' },
        })
      );
    },
  });

  const rebindRes = await rebindAuth.startLogin();
  assert.equal(rebindRes.status, 'needs_rebind');
  assert.equal(rebindRes.currentAccount.id, 'srv-u-1');
  assert.equal(rebindRes.newAccount.id, 'srv-u-2');
  assertNoSecrets(rebindRes, ['bob-access', 'bob-refresh']);
  assertNoSecrets(rebindAuth.getPendingRebind(), ['bob-access', 'bob-refresh']);
  assert.equal(rebindAuth.status().pendingRebind.newAccount.id, 'srv-u-2');

  // Original binding and secret remain intact.
  assert.equal(store.sync.getBinding(localUser.id).server_user_id, 'srv-u-1');
  assert.equal(store.sync.loadSecret(localUser.id, cipher).access_token, 'relogin-access');

  // Discard revokes new refresh_token and clears pendingRebind.
  await rebindAuth.discardPendingRebind();
  assert.deepEqual(revokedTokens, ['bob-refresh']);
  assert.equal(rebindAuth.getPendingRebind(), null);
  assert.equal(rebindAuth.status().pendingRebind, null);

  // takePendingRebind returns full entry with a brand-new deviceId and clears memory.
  await rebindAuth.startLogin();
  const taken = rebindAuth.takePendingRebind();
  assert.equal(taken.user.id, 'srv-u-2');
  assert.equal(taken.tokenResponse.refresh_token, 'bob-refresh');
  assert.notEqual(taken.deviceId, 'orig-device-uuid-1111-1111-111111111111');
  assert.equal(rebindAuth.takePendingRebind(), null);
});

test('single-flight refresh, forceRefresh, invalid_grant, network error, and SYNC_DISABLED', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { user } = store.authCreateUser('alice', 'password-123');
  const cipher = makeFakeCipher();
  const baseMs = Date.parse('2026-12-22T12:00:00.000Z');
  let nowValue = baseMs;

  store.sync.upsertBinding(user.id, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-u-1',
    server_account_label: 'alice',
    device_id: 'dev-1',
    state: 'active',
    binding_epoch: 1,
  });
  store.sync.saveSecret(
    user.id,
    {
      access_token: 'expiring-access',
      refresh_token: 'rt-1',
      expires_at: new Date(baseMs + 30_000).toISOString(), // within 60s leeway
      device_id: 'dev-1',
      server_user_id: 'srv-u-1',
      server_origin: DEFAULT_SERVER_URL,
    },
    cipher
  );
  // Seed an outbox row to confirm invalid_grant preserves it.
  store.db
    .prepare(
      `INSERT INTO sync_outbox (id, mutation_id, owner_id, binding_epoch, entity_type, entity_id,
         op, client_updated_at, status)
       VALUES ('o1', 'm1', ?, 1, 'patient', 'p1', 'upsert', '2026-12-22', 'pending')`
    )
    .run(user.id);

  let refreshCalls = 0;
  let seenRefreshRequestId = '';
  let nextFetchBehavior = 'ok';
  const syncAuth = createSyncAuth({
    store,
    cipher,
    now: () => nowValue,
    openExternal: () => {},
    fetchImpl: async (_url, init) => {
      refreshCalls += 1;
      const form = new URLSearchParams(init.body);
      seenRefreshRequestId = form.get('refresh_request_id');
      await new Promise((r) => setTimeout(r, 20));
      if (nextFetchBehavior === 'ok') {
        return jsonResponse(
          makeTokenPayload({
            accessToken: `access-rot-${refreshCalls}`,
            refreshToken: `rt-rot-${refreshCalls}`,
            expiresIn: 900,
            deviceId: 'dev-1',
          })
        );
      }
      if (nextFetchBehavior === 'network') {
        throw new TypeError('fetch failed');
      }
      if (nextFetchBehavior === '500') {
        return jsonResponse({ error: 'server_error' }, 500);
      }
      if (nextFetchBehavior === 'disabled-fastapi') {
        return jsonResponse({ detail: { code: 'SYNC_DISABLED', message: '桌面同步未启用' } }, 503);
      }
      if (nextFetchBehavior === 'disabled-oauth') {
        return jsonResponse(
          { error: 'SYNC_DISABLED', error_description: '桌面同步暂未开启' },
          503
        );
      }
      return jsonResponse({ error: 'invalid_grant', error_description: 'refresh token expired' }, 400);
    },
  });

  // Concurrent 3 calls near expiry -> single refresh request.
  const [t1, t2, t3] = await Promise.all([
    syncAuth.getAccessToken(user.id),
    syncAuth.getAccessToken(user.id),
    syncAuth.getAccessToken(user.id),
  ]);
  assert.equal(refreshCalls, 1);
  assert.equal(t1, 'access-rot-1');
  assert.equal(t2, 'access-rot-1');
  assert.equal(t3, 'access-rot-1');
  assert.match(seenRefreshRequestId, /^[0-9a-f-]{36}$/);
  assert.equal(store.sync.loadSecret(user.id, cipher).refresh_token, 'rt-rot-1');

  // forceRefresh triggers refresh even though access token is fresh.
  nextFetchBehavior = 'network';
  await assert.rejects(
    () => syncAuth.forceRefresh(user.id),
    (err) => err.code === 'SYNC_NETWORK' && err.retryable === true
  );
  assert.equal(store.sync.loadSecret(user.id, cipher).refresh_token, 'rt-rot-1');
  assert.equal(store.sync.getBinding(user.id).state, 'active');

  // 5xx also keeps secret and binding state.
  nextFetchBehavior = '500';
  await assert.rejects(
    () => syncAuth.forceRefresh(user.id),
    (err) => err.code === 'SYNC_NETWORK' && err.retryable === true
  );
  assert.equal(store.sync.loadSecret(user.id, cipher).refresh_token, 'rt-rot-1');

  // 503 SYNC_DISABLED in both FastAPI and OAuth error shapes.
  nextFetchBehavior = 'disabled-fastapi';
  await assert.rejects(
    () => syncAuth.forceRefresh(user.id),
    (err) => err.code === 'SYNC_DISABLED' && /未启用/.test(err.message)
  );
  nextFetchBehavior = 'disabled-oauth';
  await assert.rejects(
    () => syncAuth.forceRefresh(user.id),
    (err) => err.code === 'SYNC_DISABLED' && /暂未开启/.test(err.message)
  );

  // invalid_grant sets auth_expired while keeping secret & outbox.
  nextFetchBehavior = 'invalid_grant';
  await assert.rejects(
    () => syncAuth.forceRefresh(user.id),
    (err) => err.code === 'SYNC_AUTH_EXPIRED'
  );
  assert.equal(store.sync.getBinding(user.id).state, 'auth_expired');
  assert.equal(store.sync.loadSecret(user.id, cipher).refresh_token, 'rt-rot-1');
  assert.equal(
    store.db.prepare('SELECT COUNT(*) AS c FROM sync_outbox WHERE owner_id = ?').get(user.id).c,
    1
  );

  // Missing secret throws SYNC_NOT_BOUND.
  store.sync.deleteSecret(user.id);
  await assert.rejects(
    () => syncAuth.getAccessToken(user.id),
    (err) => err.code === 'SYNC_NOT_BOUND'
  );
});

test('logoutSync revokes token, clears secret, marks unbound, bumps epoch, keeps business data and outbox', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { user } = store.authCreateUser('alice', 'password-123');
  const patient = store.patientsCreate({ name: '张三', record_no: 'L001' });
  const cipher = makeFakeCipher();
  const revoked = [];

  store.sync.upsertBinding(user.id, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-u-1',
    server_account_label: 'alice',
    device_id: 'dev-1',
    state: 'active',
    binding_epoch: 2,
  });
  store.sync.saveSecret(
    user.id,
    {
      access_token: 'acc-1',
      refresh_token: 'ref-logout-1',
      expires_at: '2026-12-23T00:00:00.000Z',
      device_id: 'dev-1',
      server_user_id: 'srv-u-1',
      server_origin: DEFAULT_SERVER_URL,
    },
    cipher
  );
  store.db
    .prepare(
      `INSERT INTO sync_outbox (id, mutation_id, owner_id, binding_epoch, entity_type, entity_id,
         op, client_updated_at, status)
       VALUES ('o1', 'm1', ?, 2, 'patient', ?, 'upsert', '2026-12-22', 'pending')`
    )
    .run(user.id, patient.id);

  const syncAuth = createSyncAuth({
    store,
    cipher,
    openExternal: () => {},
    fetchImpl: async (url, init) => {
      assert.equal(url, `${DEFAULT_SERVER_URL}/api/v1/oauth/revoke`);
      const form = new URLSearchParams(init.body);
      revoked.push({ token: form.get('token'), hint: form.get('token_type_hint') });
      return jsonResponse({ revoked: true });
    },
  });

  const out = await syncAuth.logoutSync();
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(revoked, [{ token: 'ref-logout-1', hint: 'refresh_token' }]);
  assert.equal(store.sync.loadSecret(user.id, cipher), null);
  const binding = store.sync.getBinding(user.id);
  assert.equal(binding.state, 'unbound');
  assert.equal(binding.binding_epoch, 3);
  assert.equal(store.patientsList('', 20, 0).total, 1);
  assert.equal(
    store.db.prepare('SELECT COUNT(*) AS c FROM sync_outbox WHERE owner_id = ?').get(user.id).c,
    1
  );
});

test('two local users binding the same server account is rejected and revokes new token', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { user: alice } = store.authCreateUser('alice', 'password-123');
  store.sync.upsertBinding(alice.id, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-shared',
    server_account_label: 'shared',
    device_id: 'dev-alice',
    state: 'active',
    binding_epoch: 1,
  });

  store.authLogout();
  const { user: bob } = store.authCreateUser('bob', 'password-456');
  const cipher = makeFakeCipher();
  const revoked = [];

  const syncAuth = createSyncAuth({
    store,
    cipher,
    openExternal: async (url) => {
      const parsed = new URL(url);
      await httpRequest(
        `${parsed.searchParams.get('redirect_uri')}?code=c-bob&state=${encodeURIComponent(
          parsed.searchParams.get('state')
        )}`
      );
    },
    fetchImpl: async (url, init) => {
      if (url.endsWith('/revoke')) {
        revoked.push(new URLSearchParams(init.body).get('token'));
        return jsonResponse({ revoked: true });
      }
      return jsonResponse(
        makeTokenPayload({
          accessToken: 'bob-acc',
          refreshToken: 'bob-dup-ref',
          deviceId: 'dev-bob',
          user: { id: 'srv-shared', username: 'shared', email: 'shared@example.com' },
        })
      );
    },
  });

  await assert.rejects(
    () => syncAuth.startLogin(),
    (err) => err.code === 'SYNC_ACCOUNT_ALREADY_BOUND'
  );
  assert.deepEqual(revoked, ['bob-dup-ref']);
  assert.equal(store.sync.getBinding(bob.id), null);
  assert.equal(store.sync.loadSecret(bob.id, cipher), null);
});

test('unavailable safeStorage fails without writing binding or secret', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { user } = store.authCreateUser('alice', 'password-123');
  const syncAuth = createSyncAuth({
    store,
    cipher: makeFakeCipher({ available: false }),
    openExternal: async (url) => {
      const parsed = new URL(url);
      await httpRequest(
        `${parsed.searchParams.get('redirect_uri')}?code=c1&state=${encodeURIComponent(
          parsed.searchParams.get('state')
        )}`
      );
    },
    fetchImpl: async () =>
      jsonResponse(
        makeTokenPayload({
          accessToken: 'acc',
          refreshToken: 'ref',
          deviceId: 'dev-1',
        })
      ),
  });

  await assert.rejects(
    () => syncAuth.startLogin(),
    (err) => err.code === 'SYNC_SECRET_UNAVAILABLE'
  );
  assert.equal(store.sync.getBinding(user.id), null);
  assert.equal(
    store.db.prepare('SELECT * FROM sync_secrets WHERE local_user_id = ?').get(user.id),
    undefined
  );
});

test('IPC sync channels enforce login, senderFrame, serverUrl lock, and compatibility without syncAuth', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });

  // Without syncAuth: returns explicit SYNC_UNAVAILABLE after login.
  const legacyHandlers = createIpcHandlers(store);
  assert.throws(() => legacyHandlers['perio:syncStatus']({}), /未登录/);
  legacyHandlers['perio:authCreateUser']({}, 'alice', 'password-123');
  assert.throws(
    () => legacyHandlers['perio:syncStatus']({}),
    (err) => err.code === 'SYNC_UNAVAILABLE'
  );

  // With fake syncAuth:
  let discarded = false;
  const fakeSyncAuth = {
    status: () => ({
      bound: false,
      state: 'unbound',
      serverOrigin: null,
      serverAccountLabel: null,
      deviceId: null,
      lastSeq: 0,
      lastSyncAt: null,
      lastError: null,
      hasLocalPassword: true,
      pendingRebind: null,
      loginInProgress: false,
    }),
    startLogin: async () => ({
      status: 'bound',
      user: { id: 'u1', username: 'alice', email: 'a@b.c' },
      isNewBinding: true,
    }),
    cancelLogin: () => ({ ok: true, cancelled: false }),
    logoutSync: async () => ({ ok: true }),
    discardPendingRebind: async () => {
      discarded = true;
      return { ok: true, discarded: true };
    },
  };

  const handlers = createIpcHandlers(store, { syncAuth: fakeSyncAuth });
  store.authLogout();

  // Rejected while logged out.
  for (const ch of [
    'perio:syncStatus',
    'perio:syncLogin',
    'perio:syncCancelLogin',
    'perio:syncLogout',
    'perio:syncGetServerUrl',
    'perio:syncSetServerUrl',
    'perio:syncDiscardRebind',
  ]) {
    assert.throws(() => handlers[ch]({ senderFrame: { url: 'file:///app/index.html' } }), /未登录/);
  }

  await handlers['perio:authLogin']({}, 'alice', 'password-123');

  // Untrusted sender frames are rejected.
  assert.throws(
    () => handlers['perio:syncStatus']({ senderFrame: { url: 'https://evil.example/' } }),
    (err) => err.code === 'UNTRUSTED_IPC_SENDER'
  );
  assert.throws(
    () => handlers['perio:syncStatus']({ senderFrame: null }),
    (err) => err.code === 'UNTRUSTED_IPC_SENDER'
  );

  // Trusted file: frame succeeds and returns no secrets.
  const fileEvt = { senderFrame: { url: 'file:///opt/perio/dist/index.html' } };
  assertNoSecrets(handlers['perio:syncStatus'](fileEvt));
  assertNoSecrets(await handlers['perio:syncLogin'](fileEvt));
  assert.deepEqual(handlers['perio:syncCancelLogin'](fileEvt), { ok: true, cancelled: false });
  assert.deepEqual(await handlers['perio:syncDiscardRebind'](fileEvt), {
    ok: true,
    discarded: true,
  });
  assert.equal(discarded, true);
  assert.equal(handlers['perio:syncGetServerUrl'](fileEvt), DEFAULT_SERVER_URL);
  assert.equal(
    handlers['perio:syncSetServerUrl'](fileEvt, 'http://127.0.0.1:8000/'),
    'http://127.0.0.1:8000'
  );

  // Bound to a server origin -> changing to a different origin is rejected.
  const userId = String(store.auth.currentUser().id);
  store.sync.upsertBinding(userId, {
    server_origin: 'http://127.0.0.1:8000',
    server_user_id: 'u1',
    state: 'active',
  });
  assert.throws(
    () => handlers['perio:syncSetServerUrl'](fileEvt, 'https://other.example.com'),
    (err) => err.code === 'SYNC_SERVER_URL_LOCKED'
  );
  // Same origin still passes.
  assert.equal(
    handlers['perio:syncSetServerUrl'](fileEvt, 'http://127.0.0.1:8000/'),
    'http://127.0.0.1:8000'
  );
  // After unbinding, changing origin is allowed.
  store.sync.markUnbound(userId);
  assert.equal(
    handlers['perio:syncSetServerUrl'](fileEvt, 'https://other.example.com/'),
    'https://other.example.com'
  );
});

test('startLogin with intent=rebind generates a fresh device_id matching pendingRebind, and login DEVICE_ID_CONFLICT returns Chinese hint', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { user } = store.authCreateUser('alice', 'password-123');
  const localId = String(user.id);
  const cipher = makeFakeCipher();

  // Seed an existing bound account.
  store.sync.upsertBinding(localId, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-old',
    server_account_label: 'alice',
    device_id: '11111111-1111-4111-8111-111111111111',
    last_seq: 10,
    state: 'active',
    binding_epoch: 1,
  });

  const sentDeviceIds = [];
  const syncAuth = createSyncAuth({
    store,
    cipher,
    openExternal: async (url) => {
      const parsed = new URL(url);
      await httpRequest(
        `${parsed.searchParams.get('redirect_uri')}?code=c-intent&state=${encodeURIComponent(
          parsed.searchParams.get('state')
        )}`
      );
    },
    fetchImpl: async (_url, init) => {
      const form = new URLSearchParams(init.body);
      const devId = form.get('device_id');
      sentDeviceIds.push(devId);
      if (sentDeviceIds.length === 1) {
        // First call: rebind intent -> returns a different server account.
        return jsonResponse(
          makeTokenPayload({
            accessToken: 'new-acc',
            refreshToken: 'new-ref',
            deviceId: devId,
            user: { id: 'srv-new', username: 'bob', email: 'bob@example.com' },
          })
        );
      }
      // Second call: ordinary login -> server rejects with DEVICE_ID_CONFLICT.
      return jsonResponse(
        { error: 'DEVICE_ID_CONFLICT', error_description: 'device owned by another user' },
        400
      );
    },
  });

  const rebindRes = await syncAuth.startLogin({ intent: 'rebind' });
  assert.equal(rebindRes.status, 'needs_rebind');
  assert.notEqual(sentDeviceIds[0], '11111111-1111-4111-8111-111111111111');
  const pending = syncAuth.takePendingRebind(localId);
  assert.equal(pending.deviceId, sentDeviceIds[0]);

  await assert.rejects(
    () => syncAuth.startLogin({ intent: 'login' }),
    (err) =>
      err.code === 'DEVICE_ID_CONFLICT' &&
      err.message === '授权账号与当前绑定不同，请使用换绑入口重新登录'
  );
  assert.equal(sentDeviceIds[1], '11111111-1111-4111-8111-111111111111');

  await assert.rejects(
    () => syncAuth.startLogin({ intent: 'invalid' }),
    (err) => err.code === 'INVALID_LOGIN_INTENT'
  );
});

test('same-account relogin from auth_expired restores active (or initializing if never synced)', async (t) => {
  // Phase 8 E2E regression: relogin used to preserve auth_expired, leaving
  // the sync engine a permanent no-op even with fresh tokens.
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const { user: localUser } = store.authCreateUser('alice', 'password-123');
  const cipher = makeFakeCipher();

  const makeAuth = () =>
    createSyncAuth({
      store,
      cipher,
      openExternal: async (url) => {
        const parsed = new URL(url);
        await httpRequest(
          `${parsed.searchParams.get('redirect_uri')}?code=c&state=${encodeURIComponent(
            parsed.searchParams.get('state')
          )}`
        );
      },
      fetchImpl: async (_url, init) => {
        const form = new URLSearchParams(init.body);
        return jsonResponse(makeTokenPayload({ deviceId: form.get('device_id') }));
      },
    });

  // Had synced before expiring -> back to active, last_seq/epoch preserved.
  store.sync.upsertBinding(localUser.id, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-u-1',
    server_account_label: 'alice',
    device_id: 'orig-device-uuid-1111-1111-111111111111',
    last_seq: 42,
    state: 'auth_expired',
    binding_epoch: 3,
    last_sync_at: '2026-12-22T00:00:00.000Z',
    last_error: '授权已失效，请重新登录服务器',
  });
  const res1 = await makeAuth().startLogin();
  assert.equal(res1.status, 'bound');
  const after1 = store.sync.getBinding(localUser.id);
  assert.equal(after1.state, 'active');
  assert.equal(after1.last_seq, 42);
  assert.equal(after1.binding_epoch, 3);
  assert.equal(after1.last_error, null);

  // Expired before first sync completed -> initializing (preflight re-runs).
  store.sync.upsertBinding(localUser.id, {
    state: 'auth_expired',
    last_seq: 0,
    last_sync_at: null,
  });
  const res2 = await makeAuth().startLogin();
  assert.equal(res2.status, 'bound');
  assert.equal(store.sync.getBinding(localUser.id).state, 'initializing');
});
