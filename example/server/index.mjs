import { createServer } from 'node:http';
import {
  createChart,
  deleteChart,
  getChart,
  listCharts,
  updateChart,
} from './db.mjs';

const PORT = Number(process.env.PORT || 3001);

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

const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {});
    return;
  }

  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const path = url.pathname;

  try {
    if (req.method === 'GET' && path === '/api/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'GET' && path === '/api/charts') {
      sendJson(res, 200, { items: listCharts() });
      return;
    }

    if (req.method === 'POST' && path === '/api/charts') {
      const body = await readBody(req);
      if (!body.patient_name) {
        sendJson(res, 400, { error: 'patient_name is required' });
        return;
      }
      const created = createChart({
        patient_name: body.patient_name,
        chart_date: body.chart_date || new Date().toISOString().slice(0, 10),
        notes: body.notes || '',
        data: body.data || {},
      });
      sendJson(res, 201, created);
      return;
    }

    const match = path.match(/^\/api\/charts\/(\d+)$/);
    if (match) {
      const id = Number(match[1]);

      if (req.method === 'GET') {
        const chart = getChart(id);
        if (!chart) {
          sendJson(res, 404, { error: 'Chart not found' });
          return;
        }
        sendJson(res, 200, chart);
        return;
      }

      if (req.method === 'PUT') {
        const body = await readBody(req);
        const updated = updateChart(id, body);
        if (!updated) {
          sendJson(res, 404, { error: 'Chart not found' });
          return;
        }
        sendJson(res, 200, updated);
        return;
      }

      if (req.method === 'DELETE') {
        const deleted = deleteChart(id);
        if (!deleted) {
          sendJson(res, 404, { error: 'Chart not found' });
          return;
        }
        sendJson(res, 200, { deleted: true });
        return;
      }
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal error' });
  }
});

server.listen(PORT, () => {
  console.log(`[example-server] SQLite API listening on http://localhost:${PORT}`);
});
