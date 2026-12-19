import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const SERVER = resolve(__dirname, '../server/index.mjs');
const suffix = Math.random().toString(36).slice(2, 8);

interface RunningServer {
  base: string;
  stop: () => Promise<void>;
}

async function startServer(env: Record<string, string>): Promise<RunningServer> {
  const port = 3300 + Math.floor(Math.random() * 500);
  const childEnv: Record<string, string> = { ...process.env, ...env, PORT: String(port), HOST: '127.0.0.1' } as Record<string, string>;
  if (!env.DATABASE_URL) delete childEnv.DATABASE_URL;
  const child: ChildProcess = spawn('node', [SERVER], { env: childEnv, stdio: 'pipe' });
  let log = '';
  child.stdout?.on('data', (d) => (log += d));
  child.stderr?.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  for (;;) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`server did not start: ${log}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  return {
    base,
    stop: () =>
      new Promise((resolveStop) => {
        child.once('exit', () => resolveStop());
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 3000);
      }),
  };
}

interface Resp {
  status: number;
  body: Record<string, unknown>;
  cookie: string | null;
}

async function req(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  cookie?: string | null
): Promise<Resp> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.get('set-cookie');
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as Record<string, unknown>,
    cookie: setCookie ? setCookie.split(';')[0] : null,
  };
}

describe('multi-user auth (sqlite, AUTH_MODE=local)', () => {
  let server: RunningServer;
  let dataDir: string;

  afterAll(async () => {
    await server?.stop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it('register/login/isolation/approval/disable flow', async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'perio-auth-test-'));
    server = await startServer({
      PERIO_DATA_DIR: dataDir,
      PERIO_DB_DRIVER: 'sqlite',
      PERIO_AUTH_MODE: 'local',
      ADMIN_USERNAME: 'admin',
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'admin-pass-123',
    });
    const { base } = server;

    // Unauthenticated business API is rejected.
    expect((await req(base, 'GET', '/api/patients')).status).toBe(401);

    // Default: no approval needed, register logs straight in.
    const alice = await req(base, 'POST', '/api/auth/register', {
      username: `alice_${suffix}`,
      email: `alice_${suffix}@test.local`,
      password: 'alice-pass-123',
    });
    expect(alice.status).toBe(201);
    expect(alice.body.pending).toBe(false);
    expect(alice.cookie).toBeTruthy();

    const created = await req(
      base,
      'POST',
      '/api/patients',
      { name: 'Alice患者', owner_id: 9999 },
      alice.cookie
    );
    expect(created.status).toBe(201);
    const patientId = (created.body as { id: number }).id;

    // Second user cannot see or touch Alice's patient (404, not 403).
    const bob = await req(base, 'POST', '/api/auth/register', {
      username: `bob_${suffix}`,
      email: `bob_${suffix}@test.local`,
      password: 'bob-pass-123',
    });
    expect(bob.status).toBe(201);
    const bobList = await req(base, 'GET', '/api/patients', undefined, bob.cookie);
    expect((bobList.body as { total: number }).total).toBe(0);
    expect((await req(base, 'GET', `/api/patients/${patientId}`, undefined, bob.cookie)).status).toBe(404);
    expect(
      (await req(base, 'PUT', `/api/patients/${patientId}`, { name: 'x' }, bob.cookie)).status
    ).toBe(404);
    expect(
      (await req(base, 'DELETE', `/api/patients/${patientId}`, undefined, bob.cookie)).status
    ).toBe(404);
    expect(
      (await req(base, 'POST', `/api/patients/${patientId}/charts`, { data: {} }, bob.cookie)).status
    ).toBe(404);

    // Normal user cannot call admin APIs.
    expect((await req(base, 'GET', '/api/admin/users', undefined, bob.cookie)).status).toBe(403);

    // Admin turns on approval; next registration is pending and cannot log in.
    const admin = await req(base, 'POST', '/api/auth/login', {
      username: 'admin',
      password: 'admin-pass-123',
    });
    expect(admin.status).toBe(200);
    const settings = await req(
      base,
      'PUT',
      '/api/admin/settings',
      { requireApproval: true },
      admin.cookie
    );
    expect(settings.status).toBe(200);
    expect((settings.body as { requireApproval: boolean }).requireApproval).toBe(true);

    const carol = await req(base, 'POST', '/api/auth/register', {
      username: `carol_${suffix}`,
      email: `carol_${suffix}@test.local`,
      password: 'carol-pass-123',
    });
    expect(carol.status).toBe(201);
    expect(carol.body.pending).toBe(true);
    expect(carol.cookie).toBeNull();
    const carolLogin = await req(base, 'POST', '/api/auth/login', {
      username: `carol_${suffix}`,
      password: 'carol-pass-123',
    });
    expect(carolLogin.status).toBe(403);
    expect(String(carolLogin.body.error)).toContain('审批');

    // Admin approves; Carol can log in.
    const pending = await req(base, 'GET', '/api/admin/users?status=pending', undefined, admin.cookie);
    const carolRow = (pending.body as { items: { id: number; username: string }[] }).items.find(
      (u) => u.username === `carol_${suffix}`
    );
    expect(carolRow).toBeTruthy();
    expect(
      (await req(base, 'POST', `/api/admin/users/${carolRow!.id}/approve`, {}, admin.cookie)).status
    ).toBe(200);
    const carolLogin2 = await req(base, 'POST', '/api/auth/login', {
      username: `carol_${suffix}`,
      password: 'carol-pass-123',
    });
    expect(carolLogin2.status).toBe(200);
    expect(carolLogin2.cookie).toBeTruthy();

    // Disabling Bob revokes his existing session immediately.
    const users = await req(base, 'GET', '/api/admin/users?status=all', undefined, admin.cookie);
    const bobRow = (users.body as { items: { id: number; username: string }[] }).items.find(
      (u) => u.username === `bob_${suffix}`
    );
    expect(
      (await req(base, 'PATCH', `/api/admin/users/${bobRow!.id}`, { is_active: false }, admin.cookie))
        .status
    ).toBe(200);
    const bobAfter = await req(base, 'GET', '/api/patients', undefined, bob.cookie);
    expect([401, 403]).toContain(bobAfter.status);

    // Admin still cannot see Alice's patients.
    const adminList = await req(base, 'GET', '/api/patients', undefined, admin.cookie);
    expect((adminList.body as { total: number }).total).toBe(0);
  }, 60000);
});

describe('single-user mode (sqlite, AUTH_MODE=none)', () => {
  it('business API needs no login and config reports none', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'perio-none-test-'));
    const server = await startServer({ PERIO_DATA_DIR: dataDir });
    try {
      const cfg = await req(server.base, 'GET', '/api/config');
      expect((cfg.body as { authMode: string }).authMode).toBe('none');
      const list = await req(server.base, 'GET', '/api/patients');
      expect(list.status).toBe(200);
      expect((list.body as { total: number }).total).toBeGreaterThanOrEqual(1); // seeded demo
      const created = await req(server.base, 'POST', '/api/patients', { name: '本地患者' });
      expect(created.status).toBe(201);
    } finally {
      await server.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 60000);
});

const pgUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!pgUrl)('multi-user auth (postgres)', () => {
  it('register, create patient, isolation', async () => {
    const server = await startServer({
      PERIO_DB_DRIVER: 'postgres',
      DATABASE_URL: pgUrl!,
      PERIO_REQUIRE_APPROVAL: 'false',
    });
    try {
      const cfg = await req(server.base, 'GET', '/api/config');
      expect((cfg.body as { authMode: string }).authMode).toBe('local');
      const u1 = await req(server.base, 'POST', '/api/auth/register', {
        username: `pg1_${suffix}`,
        email: `pg1_${suffix}@test.local`,
        password: 'pg-pass-12345',
      });
      expect(u1.status).toBe(201);
      expect(u1.cookie).toBeTruthy();
      const created = await req(server.base, 'POST', '/api/patients', { name: 'PG患者' }, u1.cookie);
      expect(created.status).toBe(201);
      const patientId = (created.body as { id: number }).id;
      const chart = await req(
        server.base,
        'POST',
        `/api/patients/${patientId}/charts`,
        { data: { '11': { tooth_type: 'natural' } }, bone_loss_percent: 30, smoking: 'light', systemic: 'none' },
        u1.cookie
      );
      expect(chart.status).toBe(201);
      expect((chart.body as { bone_loss_percent: number }).bone_loss_percent).toBe(30);

      const u2 = await req(server.base, 'POST', '/api/auth/register', {
        username: `pg2_${suffix}`,
        email: `pg2_${suffix}@test.local`,
        password: 'pg-pass-12345',
      });
      expect(
        (await req(server.base, 'GET', `/api/patients/${patientId}`, undefined, u2.cookie)).status
      ).toBe(404);
    } finally {
      await server.stop();
    }
  }, 60000);
});
