import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createChart,
  createPatient,
  deleteChart,
  deletePatient,
  getChart,
  getPatient,
  listPatients,
  updateChart,
  updatePatient,
} from './db.mjs';

const DEFAULT_PORT = Number(process.env.PORT || 3001);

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
    filePath = join(staticDir, 'index.html');
  }
  if (!existsSync(filePath)) return false;
  const ext = extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  res.end(readFileSync(filePath));
  return true;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

export function createAppServer({ staticDir = process.env.PERIO_STATIC_DIR || '' } = {}) {
  const resolvedStaticDir = staticDir ? resolve(staticDir) : '';
  return createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return;
  }

  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const path = url.pathname;

  try {
    if (req.method === 'GET' && path === '/api/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    // Patients collection
    if (req.method === 'GET' && path === '/api/patients') {
      const q = url.searchParams.get('q') || '';
      const limitParam = url.searchParams.get('limit');
      const offsetParam = url.searchParams.get('offset');
      sendJson(
        res,
        200,
        listPatients(q, {
          limit: limitParam == null ? null : Number(limitParam),
          offset: offsetParam == null ? 0 : Number(offsetParam),
        })
      );
      return;
    }

    if (req.method === 'POST' && path === '/api/patients') {
      const body = await readBody(req);
      try {
        const created = createPatient({
          name: body.name,
          gender: body.gender || '',
          birth_date: body.birth_date || '',
          record_no: body.record_no || '',
        });
        sendJson(res, 201, created);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid patient payload' });
      }
      return;
    }

    // Patient item
    const patientMatch = path.match(/^\/api\/patients\/(\d+)$/);
    if (patientMatch) {
      const patientId = Number(patientMatch[1]);

      if (req.method === 'GET') {
        const patient = getPatient(patientId);
        if (!patient) {
          sendJson(res, 404, { error: 'Patient not found' });
          return;
        }
        sendJson(res, 200, patient);
        return;
      }

      if (req.method === 'PUT') {
        const body = await readBody(req);
        try {
          const updated = updatePatient(patientId, body);
          if (!updated) {
            sendJson(res, 404, { error: 'Patient not found' });
            return;
          }
          sendJson(res, 200, updated);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Update patient failed' });
        }
        return;
      }

      if (req.method === 'DELETE') {
        const deleted = deletePatient(patientId);
        if (!deleted) {
          sendJson(res, 404, { error: 'Patient not found' });
          return;
        }
        sendJson(res, 200, { deleted: true });
        return;
      }
    }

    // Create chart under a patient
    const patientChartsMatch = path.match(/^\/api\/patients\/(\d+)\/charts$/);
    if (patientChartsMatch && req.method === 'POST') {
      const patientId = Number(patientChartsMatch[1]);
      const body = await readBody(req);
      try {
        const created = createChart({
          patient_id: patientId,
          chart_date: body.chart_date || new Date().toISOString().slice(0, 10),
          data: body.data || {},
          copy_from_chart_id: body.copy_from_chart_id,
          bone_loss_percent: body.bone_loss_percent,
          smoking: body.smoking,
          systemic: body.systemic,
        });
        sendJson(res, 201, created);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Create chart failed' });
      }
      return;
    }

    // Single chart item
    const chartMatch = path.match(/^\/api\/charts\/(\d+)$/);
    if (chartMatch) {
      const chartId = Number(chartMatch[1]);

      if (req.method === 'GET') {
        const chart = getChart(chartId);
        if (!chart) {
          sendJson(res, 404, { error: 'Chart not found' });
          return;
        }
        sendJson(res, 200, chart);
        return;
      }

      if (req.method === 'PUT') {
        const body = await readBody(req);
        let updated;
        try {
          updated = updateChart(chartId, body);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Update chart failed' });
          return;
        }
        if (!updated) {
          sendJson(res, 404, { error: 'Chart not found' });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }

      if (req.method === 'DELETE') {
        const deleted = deleteChart(chartId);
        if (!deleted) {
          sendJson(res, 404, { error: 'Chart not found' });
          return;
        }
        sendJson(res, 200, { deleted: true });
        return;
      }
    }

    if (!path.startsWith('/api/') && tryServeStatic(res, resolvedStaticDir, path)) {
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal error' });
  }
  });
}

export function startServer({
  port = DEFAULT_PORT,
  host = '127.0.0.1',
  staticDir = process.env.PERIO_STATIC_DIR || '',
} = {}) {
  const server = createAppServer({ staticDir });
  return new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      console.log(`[example-server] SQLite API listening on http://${host}:${actualPort}`);
      resolvePromise({ server, port: actualPort });
    });
  });
}

const isDirectRun =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
  startServer();
}
