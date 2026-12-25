import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createIpcHandlers } from '../ipc.mjs';
import {
  buildSystemPrintOptions,
  MAX_COPIES,
  normalizePrintMeta,
  parsePageRanges,
  sanitizePrinters,
  validatePrintRequest,
} from '../print-options.mjs';

const SAMPLE_PRINTERS = [
  { name: 'HP_LaserJet', displayName: 'HP LaserJet Pro', isDefault: true, status: 0 },
  { name: 'Microsoft Print to PDF', displayName: 'Microsoft Print to PDF', isDefault: false, status: 0 },
];

test('normalizePrintMeta sanitizes mode and deduplicates chartIds', () => {
  assert.deepEqual(normalizePrintMeta(null), { chartIds: [], mode: 'single' });
  assert.deepEqual(normalizePrintMeta({ mode: 'bogus', chartIds: ['a', '', 'a', 123, ' b '] }), {
    chartIds: ['a', 'b'],
    mode: 'single',
  });
  assert.deepEqual(normalizePrintMeta({ mode: 'all', chartIds: ['c1', 'c2', 'c1'] }), {
    chartIds: ['c1', 'c2'],
    mode: 'all',
  });
  const huge = Array.from({ length: 600 }, (_, i) => `c-${i}`);
  assert.equal(normalizePrintMeta({ mode: 'all', chartIds: huge }).chartIds.length, 500);
});

test('sanitizePrinters deduplicates and normalizes printer entries', () => {
  const result = sanitizePrinters([
    null,
    { name: '' },
    { name: 'P1', displayName: '', isDefault: 1, status: 0, description: 'Desk' },
    { name: 'P1', displayName: 'Dup', isDefault: false },
    { name: 'P2', displayName: 'Printer Two', isDefault: false, status: NaN },
  ]);
  assert.deepEqual(result, [
    { name: 'P1', displayName: 'P1', isDefault: true, status: 0, description: 'Desk' },
    { name: 'P2', displayName: 'Printer Two', isDefault: false, status: 0, description: '' },
  ]);
});

test('parsePageRanges converts 1-based input to merged 0-based inclusive ranges', () => {
  assert.deepEqual(parsePageRanges('1-3,5', 6), {
    ok: true,
    ranges: [
      { from: 0, to: 2 },
      { from: 4, to: 4 },
    ],
    normalized: '1-3,5',
  });
  assert.deepEqual(parsePageRanges('5, 2-4, 1-2', 6), {
    ok: true,
    ranges: [{ from: 0, to: 4 }],
    normalized: '1-5',
  });
  assert.deepEqual(parsePageRanges('1–2，4', 4), {
    ok: true,
    ranges: [
      { from: 0, to: 1 },
      { from: 3, to: 3 },
    ],
    normalized: '1-2,4',
  });
  assert.deepEqual(parsePageRanges('3', 5), {
    ok: true,
    ranges: [{ from: 2, to: 2 }],
    normalized: '3',
  });
});

test('parsePageRanges rejects invalid inputs', () => {
  for (const input of ['', '   ', '0', '0-2', '3-1', '1-7', 'abc', '1,', '1,,2', '1-2-3']) {
    const res = parsePageRanges(input, 5);
    assert.equal(res.ok, false, `expected failure for "${input}"`);
  }
  assert.equal(parsePageRanges(123, 5).ok, false);
  assert.equal(parsePageRanges('1', 0).ok, false);
});

test('validatePrintRequest builds exact Electron options without forbidden keys', () => {
  const res = validatePrintRequest(
    {
      deviceName: 'HP_LaserJet',
      copies: 2,
      color: false,
      duplexMode: 'longEdge',
      pageSize: 'A4',
      pageRangeMode: 'custom',
      pageRangeText: '1-3,5',
    },
    { printers: SAMPLE_PRINTERS, pageCount: 5 }
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.options, {
    silent: true,
    printBackground: true,
    landscape: false,
    margins: { marginType: 'none' },
    pageSize: 'A4',
    color: false,
    copies: 2,
    duplexMode: 'longEdge',
    deviceName: 'HP_LaserJet',
    pageRanges: [
      { from: 0, to: 2 },
      { from: 4, to: 4 },
    ],
  });
  assert.equal('preferCSSPageSize' in res.options, false);
  assert.equal('scaleFactor' in res.options, false);
});

test('validatePrintRequest omits deviceName and pageRanges when empty/all', () => {
  const res = validatePrintRequest(
    {
      deviceName: '',
      copies: 1,
      color: true,
      duplexMode: 'simplex',
      pageSize: 'Letter',
      pageRangeMode: 'all',
    },
    { printers: SAMPLE_PRINTERS, pageCount: 3 }
  );
  assert.equal(res.ok, true);
  assert.equal('deviceName' in res.options, false);
  assert.equal('pageRanges' in res.options, false);
  assert.equal(res.options.pageSize, 'Letter');
  assert.equal('preferCSSPageSize' in res.options, false);
  assert.equal('scaleFactor' in res.options, false);
});

test('validatePrintRequest rejects unknown printer, bad copies, color, duplex, paperSize, ranges', () => {
  const base = {
    deviceName: 'HP_LaserJet',
    copies: 1,
    color: true,
    duplexMode: 'simplex',
    pageSize: 'A4',
    pageRangeMode: 'all',
  };
  const ctx = { printers: SAMPLE_PRINTERS, pageCount: 4 };

  assert.equal(validatePrintRequest(null, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, deviceName: 'FakePrinter' }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, deviceName: 123 }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, copies: 0 }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, copies: -2 }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, copies: 1.5 }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, copies: '2' }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, copies: MAX_COPIES + 1 }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, copies: MAX_COPIES }, ctx).ok, true);
  assert.equal(validatePrintRequest({ ...base, color: 'true' }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, duplexMode: 'invalid' }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, pageSize: 'Legal' }, ctx).ok, false);
  assert.equal(validatePrintRequest({ ...base, pageRangeMode: 'weird' }, ctx).ok, false);
  assert.equal(
    validatePrintRequest({ ...base, pageRangeMode: 'custom', pageRangeText: '1-9' }, ctx).ok,
    false
  );
  assert.equal(validatePrintRequest({ ...base, duplexMode: 'shortEdge' }, ctx).ok, true);
});

test('buildSystemPrintOptions omits preferCSSPageSize and scaleFactor', () => {
  const opts = buildSystemPrintOptions('A4');
  assert.deepEqual(opts, {
    silent: false,
    printBackground: true,
    landscape: false,
    margins: { marginType: 'none' },
    pageSize: 'A4',
  });
  assert.equal('preferCSSPageSize' in opts, false);
  assert.equal('scaleFactor' in opts, false);
  assert.equal(buildSystemPrintOptions('Invalid').pageSize, 'A4');
  assert.equal(buildSystemPrintOptions('Letter').pageSize, 'Letter');
});

test('IPC print-preview forwards audit meta to printPreview handler', () => {
  let received = null;
  const handlers = createIpcHandlers(
    { auth: { requireAuth: () => ({ id: 'u1' }) } },
    {
      printPreview: (_event, meta) => {
        received = meta;
        return { opened: true };
      },
    }
  );
  const res = handlers['print-preview']({ sender: {} }, { chartIds: ['c1', 'c2'], mode: 'all' });
  assert.deepEqual(res, { opened: true });
  assert.deepEqual(received, { chartIds: ['c1', 'c2'], mode: 'all' });
});
