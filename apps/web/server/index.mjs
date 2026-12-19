import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './config.mjs';
import {
  createChart,
  createPatient,
  deleteChart,
  deletePatient,
  getChart,
  getPatient,
  getSettings,
  initDb,
  listPatients,
  listUsers,
  publicUser,
  updateChart,
  updatePatient,
  updateSettings,
} from './db/index.mjs';
import {
  HttpError,
  adminApprove,
  adminPatchUser,
  adminResetPassword,
  assertLoginAllowed,
  bootstrapAdminFromEnv,
  changePassword,
  loginUser,
  registerUser,
} from './auth/service.mjs';
import {
  clearCookieHeader,
  issueSession,
  resolveSessionUser,
  revokeSession,
  sessionCookieHeader,
} from './auth/session.mjs';
import { clientIp, rateLimitExceeded, recordAttempt } from './auth/rate-limit.mjs';

const DEFAULT_PORT = Number(process.env.PORT || 3001);
const LOCAL_OWNER_ID = 0;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

// Serve one static dist directory. Paths with a file extension that do not
// exist return 404 (never HTML, which would break module/MIME loading);
// extensionless paths fall back to index.html for SPA routing.
function tryServeStatic(res, staticDir, pathname) {
  if (!staticDir) return false;
  const safePath = pathname === '/' ? '/index.html' : pathname;
  let filePath = resolve(staticDir, `.${safePath}`);
  if (!filePath.startsWith(resolve(staticDir))) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    if (extname(safePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return true;
    }
    filePath = join(staticDir, 'index.html');
  }
  if (!existsSync(filePath)) return false;
  const ext = extname(filePath).toLowerCase();
  const headers = { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' };
  if (filePath.endsWith('index.html')) {
    headers['Cache-Control'] = 'no-cache';
  } else if (pathname.includes('/assets/')) {
    headers['Cache-Control'] = 'public, max-age=31536000, immutable';
  }
  res.writeHead(200, headers);
  res.end(readFileSync(filePath));
  return true;
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin || !config.corsOrigins.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function sendJson(req, res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...corsHeaders(req),
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 10 * 1024 * 1024) {
        reject(new HttpError(413, '请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolvePromise({});
      try {
        resolvePromise(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const PUBLIC_API = new Set([
  'GET /api/health',
  'GET /api/config',
  'POST /api/auth/register',
  'POST /api/auth/login',
]);

export function createAppServer({
  staticDir = process.env.PERIO_STATIC_DIR || '',
  websiteDir = process.env.PERIO_WEBSITE_DIR || '',
} = {}) {
  const resolvedStaticDir = staticDir ? resolve(staticDir) : '';
  // Website mode (Docker): / serves the marketing site, /app/ the workbench.
  // Unset (desktop/local): / serves the workbench exactly as before.
  const resolvedWebsiteDir =
    websiteDir && existsSync(resolve(websiteDir)) ? resolve(websiteDir) : '';
  let readyPromise = null;
  const ready = () => {
    if (!readyPromise) {
      readyPromise = (async () => {
        await initDb();
        await bootstrapAdminFromEnv();
      })();
    }
    return readyPromise;
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders(req));
        res.end();
        return;
      }
      await ready();

      // Deny-by-default: only whitelisted API routes are public; static
      // assets are public so the login page itself can load.
      const isPublicApi = PUBLIC_API.has(`${req.method} ${path}`);
      let ownerId = LOCAL_OWNER_ID;
      let session = null;
      if (path.startsWith('/api/') && !isPublicApi && config.authMode === 'local') {
        session = await resolveSessionUser(req);
        if (!session) throw new HttpError(401, '未登录或登录已过期');
        assertLoginAllowed(session.user);
        ownerId = Number(session.user.id);
      }
      const requireAdmin = () => {
        const user = session?.user;
        if (!user || !(user.is_admin === true || user.is_admin === 1)) {
          throw new HttpError(403, '需要管理员权限');
        }
        return user;
      };

      if (req.method === 'GET' && path === '/api/health') {
        sendJson(req, res, 200, { ok: true });
        return;
      }

      if (req.method === 'GET' && path === '/api/config') {
        const settings = await getSettings();
        sendJson(req, res, 200, {
          authMode: config.authMode,
          allowRegister: settings.allowRegister,
          requireApproval: settings.requireApproval,
        });
        return;
      }

      if (req.method === 'POST' && path === '/api/auth/register') {
        if (config.authMode !== 'local') throw new HttpError(404, 'Not found');
        const body = await readBody(req);
        const key = `register:${clientIp(req)}:${String(body.username || '').toLowerCase()}`;
        if (rateLimitExceeded(key)) throw new HttpError(429, '尝试次数过多，请稍后再试');
        recordAttempt(key);
        const { user, pending } = await registerUser(body);
        if (pending) {
          sendJson(req, res, 201, { user, pending: true, message: '注册已提交，待管理员审批' });
          return;
        }
        const { token, maxAgeSeconds } = await issueSession(user.id, req.headers['user-agent']);
        sendJson(req, res, 201, { user, pending: false }, {
          'Set-Cookie': sessionCookieHeader(req, token, maxAgeSeconds),
        });
        return;
      }

      if (req.method === 'POST' && path === '/api/auth/login') {
        if (config.authMode !== 'local') throw new HttpError(404, 'Not found');
        const body = await readBody(req);
        const key = `login:${clientIp(req)}:${String(body.username || '').toLowerCase()}`;
        if (rateLimitExceeded(key)) throw new HttpError(429, '尝试次数过多，请稍后再试');
        recordAttempt(key);
        const user = await loginUser(body);
        const { token, maxAgeSeconds } = await issueSession(user.id, req.headers['user-agent']);
        sendJson(req, res, 200, { user }, {
          'Set-Cookie': sessionCookieHeader(req, token, maxAgeSeconds),
        });
        return;
      }

      if (req.method === 'POST' && path === '/api/auth/logout') {
        await revokeSession(req);
        sendJson(req, res, 200, { ok: true }, { 'Set-Cookie': clearCookieHeader(req) });
        return;
      }

      if (req.method === 'GET' && path === '/api/auth/me') {
        sendJson(req, res, 200, {
          authMode: config.authMode,
          user: session ? publicUser(session.user) : null,
        });
        return;
      }

      if (req.method === 'POST' && path === '/api/auth/change-password') {
        if (!session) throw new HttpError(404, 'Not found');
        const body = await readBody(req);
        await changePassword(session.user.id, body, session.tokenHash);
        sendJson(req, res, 200, { ok: true });
        return;
      }

      if (req.method === 'GET' && path === '/api/admin/users') {
        requireAdmin();
        const status = url.searchParams.get('status') || '';
        sendJson(req, res, 200, { items: await listUsers(status === 'all' ? '' : status) });
        return;
      }
      const adminUserMatch = path.match(
        /^\/api\/admin\/users\/(\d+)(\/(approve|reject|reset-password))?$/
      );
      if (adminUserMatch) {
        const admin = requireAdmin();
        const userId = Number(adminUserMatch[1]);
        const action = adminUserMatch[3];
        if (req.method === 'POST' && action === 'approve') {
          sendJson(req, res, 200, { user: await adminApprove(admin.id, userId, 'approved') });
          return;
        }
        if (req.method === 'POST' && action === 'reject') {
          sendJson(req, res, 200, { user: await adminApprove(admin.id, userId, 'rejected') });
          return;
        }
        if (req.method === 'POST' && action === 'reset-password') {
          const body = await readBody(req);
          sendJson(req, res, 200, { user: await adminResetPassword(userId, body.password) });
          return;
        }
        if (req.method === 'PATCH' && !action) {
          const body = await readBody(req);
          const user = await adminPatchUser(admin.id, userId, {
            isActive: body.is_active ?? body.isActive,
            isAdmin: body.is_admin ?? body.isAdmin,
          });
          sendJson(req, res, 200, { user });
          return;
        }
        throw new HttpError(404, 'Not found');
      }
      if (path === '/api/admin/settings' && (req.method === 'GET' || req.method === 'PUT')) {
        requireAdmin();
        if (req.method === 'GET') {
          sendJson(req, res, 200, await getSettings());
          return;
        }
        const body = await readBody(req);
        const settings = await updateSettings({
          requireApproval: body.requireApproval ?? body.require_approval,
          allowRegister: body.allowRegister ?? body.allow_register,
        });
        sendJson(req, res, 200, settings);
        return;
      }

      // Patients & charts: owner-scoped, cross-owner reads as 404.
      if (req.method === 'GET' && path === '/api/patients') {
        const q = url.searchParams.get('q') || '';
        const limitParam = url.searchParams.get('limit');
        const offsetParam = url.searchParams.get('offset');
        sendJson(
          req,
          res,
          200,
          await listPatients(ownerId, q, {
            limit: limitParam == null ? null : Number(limitParam),
            offset: offsetParam == null ? 0 : Number(offsetParam),
          })
        );
        return;
      }

      if (req.method === 'POST' && path === '/api/patients') {
        const body = await readBody(req);
        try {
          const created = await createPatient(ownerId, {
            name: body.name,
            gender: body.gender || '',
            birth_date: body.birth_date || '',
            record_no: body.record_no || '',
          });
          sendJson(req, res, 201, created);
        } catch (err) {
          sendJson(req, res, 400, {
            error: err instanceof Error ? err.message : 'Invalid patient payload',
          });
        }
        return;
      }

      const patientMatch = path.match(/^\/api\/patients\/(\d+)$/);
      if (patientMatch) {
        const patientId = Number(patientMatch[1]);
        if (req.method === 'GET') {
          const patient = await getPatient(ownerId, patientId);
          if (!patient) throw new HttpError(404, 'Patient not found');
          sendJson(req, res, 200, patient);
          return;
        }
        if (req.method === 'PUT') {
          const body = await readBody(req);
          try {
            const updated = await updatePatient(ownerId, patientId, body);
            if (!updated) throw new HttpError(404, 'Patient not found');
            sendJson(req, res, 200, updated);
          } catch (err) {
            if (err instanceof HttpError) throw err;
            sendJson(req, res, 400, {
              error: err instanceof Error ? err.message : 'Update patient failed',
            });
          }
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await deletePatient(ownerId, patientId);
          if (!deleted) throw new HttpError(404, 'Patient not found');
          sendJson(req, res, 200, { deleted: true });
          return;
        }
      }

      const patientChartsMatch = path.match(/^\/api\/patients\/(\d+)\/charts$/);
      if (patientChartsMatch && req.method === 'POST') {
        const patientId = Number(patientChartsMatch[1]);
        const body = await readBody(req);
        try {
          const created = await createChart(ownerId, {
            patient_id: patientId,
            chart_date: body.chart_date || new Date().toISOString().slice(0, 10),
            data: body.data || {},
            copy_from_chart_id: body.copy_from_chart_id,
            bone_loss_percent: body.bone_loss_percent,
            smoking: body.smoking,
            systemic: body.systemic,
          });
          sendJson(req, res, 201, created);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Create chart failed';
          sendJson(req, res, message === '患者不存在' ? 404 : 400, { error: message });
        }
        return;
      }

      const chartMatch = path.match(/^\/api\/charts\/(\d+)$/);
      if (chartMatch) {
        const chartId = Number(chartMatch[1]);
        if (req.method === 'GET') {
          const chart = await getChart(ownerId, chartId);
          if (!chart) throw new HttpError(404, 'Chart not found');
          sendJson(req, res, 200, chart);
          return;
        }
        if (req.method === 'PUT') {
          const body = await readBody(req);
          let updated;
          try {
            updated = await updateChart(ownerId, chartId, body);
          } catch (err) {
            sendJson(req, res, 400, {
              error: err instanceof Error ? err.message : 'Update chart failed',
            });
            return;
          }
          if (!updated) throw new HttpError(404, 'Chart not found');
          sendJson(req, res, 200, updated);
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = await deleteChart(ownerId, chartId);
          if (!deleted) throw new HttpError(404, 'Chart not found');
          sendJson(req, res, 200, { deleted: true });
          return;
        }
      }

      if (!path.startsWith('/api/')) {
        if (resolvedWebsiteDir) {
          if (path === '/app') {
            res.writeHead(302, { Location: `/app/${url.search}` });
            res.end();
            return;
          }
          if (path.startsWith('/app/')) {
            if (tryServeStatic(res, resolvedStaticDir, path.slice(4) || '/')) return;
          } else if (tryServeStatic(res, resolvedWebsiteDir, path)) {
            return;
          }
        } else if (tryServeStatic(res, resolvedStaticDir, path)) {
          return;
        }
      }
      throw new HttpError(404, 'Not found');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) console.error(err);
      sendJson(req, res, status, {
        error: err instanceof Error ? err.message : 'Internal error',
      });
    }
  });
}

export async function startServer({
  port = DEFAULT_PORT,
  host = process.env.HOST || '127.0.0.1',
  staticDir = process.env.PERIO_STATIC_DIR || '',
  websiteDir = process.env.PERIO_WEBSITE_DIR || '',
} = {}) {
  await initDb();
  await bootstrapAdminFromEnv();
  const server = createAppServer({ staticDir, websiteDir });
  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      console.log(
        `[perio-server] ${config.driver}/${config.authMode} listening on http://${host}:${actualPort}`
      );
      resolvePromise({ server, port: actualPort });
    });
  });
}

const isDirectRun =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
  startServer().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
