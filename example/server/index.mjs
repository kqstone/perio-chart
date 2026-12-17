import { createServer } from 'node:http';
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

    // Patients collection
    if (req.method === 'GET' && path === '/api/patients') {
      const q = url.searchParams.get('q') || '';
      sendJson(res, 200, { items: listPatients(q) });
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
        const updated = updateChart(chartId, body);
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

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal error' });
  }
});

server.listen(PORT, () => {
  console.log(`[example-server] SQLite API listening on http://localhost:${PORT}`);
});
