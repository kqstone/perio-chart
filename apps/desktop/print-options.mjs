// Pure print option validation and Electron print-range conversion helpers.
// Kept Electron-free so Node unit tests can cover every edge case directly.

export const MAX_COPIES = 99;
export const MAX_CHART_IDS = 500;
export const MAX_CHART_ID_LENGTH = 200;
export const DUPLEX_MODES = Object.freeze(['simplex', 'longEdge', 'shortEdge']);
export const PAPER_SIZES = Object.freeze(['A4', 'Letter']);
export const PRINT_MODES = Object.freeze(['single', 'all']);

const DUPLEX_MODE_SET = new Set(DUPLEX_MODES);
const PAPER_SIZE_SET = new Set(PAPER_SIZES);
const PRINT_MODE_SET = new Set(PRINT_MODES);

/**
 * Normalize audit metadata passed from the web renderer when opening print preview.
 * Returns { chartIds: string[], mode: 'single' | 'all' }.
 */
export function normalizePrintMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { chartIds: [], mode: 'single' };
  }
  const mode =
    typeof raw.mode === 'string' && PRINT_MODE_SET.has(raw.mode) ? raw.mode : 'single';
  const chartIds = [];
  const seen = new Set();
  if (Array.isArray(raw.chartIds)) {
    for (const item of raw.chartIds) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > MAX_CHART_ID_LENGTH || seen.has(trimmed)) continue;
      seen.add(trimmed);
      chartIds.push(trimmed);
      if (chartIds.length >= MAX_CHART_IDS) break;
    }
  }
  return { chartIds, mode };
}

/**
 * Sanitize printer objects returned by webContents.getPrintersAsync().
 */
export function sanitizePrinters(rawPrinters) {
  if (!Array.isArray(rawPrinters)) return [];
  const result = [];
  const seen = new Set();
  for (const p of rawPrinters) {
    if (!p || typeof p !== 'object') continue;
    const name = typeof p.name === 'string' ? p.name : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    result.push({
      name,
      displayName:
        typeof p.displayName === 'string' && p.displayName.trim() ? p.displayName : name,
      isDefault: Boolean(p.isDefault),
      status: Number.isFinite(p.status) ? p.status : 0,
      description: typeof p.description === 'string' ? p.description : '',
    });
  }
  return result;
}

/**
 * Parse a 1-based user page range string (e.g. "1-3, 5") into merged, sorted
 * 0-based inclusive { from, to } entries required by Electron webContents.print.
 *
 * Returns:
 *   { ok: true, ranges: Array<{ from: number, to: number }> | null, normalized: string }
 *   or { ok: false, error: string }
 */
export function parsePageRanges(rawInput, pageCount) {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: '页码范围格式不正确' };
  }
  const trimmed = rawInput
    .replaceAll('，', ',')
    .replace(/[–—−]/g, '-')
    .trim();
  if (!trimmed) {
    return { ok: false, error: '请输入页码范围，例如 1-3,5' };
  }
  if (!Number.isInteger(pageCount) || pageCount <= 0) {
    return { ok: false, error: '尚未获取文档总页数，请稍候重试' };
  }

  const rawIntervals = [];
  const tokens = trimmed.split(',');
  for (const rawToken of tokens) {
    const token = rawToken.trim();
    if (!token) {
      return { ok: false, error: '页码范围包含空项，请检查逗号' };
    }
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(token);
    if (!match) {
      return { ok: false, error: `无效的页码项：“${token}”，示例：1-3,5` };
    }
    const start = Number.parseInt(match[1], 10);
    const end = match[2] !== undefined ? Number.parseInt(match[2], 10) : start;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
      return { ok: false, error: `页码超出范围：“${token}”` };
    }
    if (start < 1 || end < 1) {
      return { ok: false, error: '页码必须从 1 开始' };
    }
    if (start > end) {
      return { ok: false, error: `起止页码顺序错误：“${token}”` };
    }
    if (end > pageCount) {
      return { ok: false, error: `页码超出总页数（共 ${pageCount} 页）：“${token}”` };
    }
    rawIntervals.push({ from: start - 1, to: end - 1 });
  }

  rawIntervals.sort((a, b) => a.from - b.from || a.to - b.to);
  const merged = [];
  for (const cur of rawIntervals) {
    const prev = merged[merged.length - 1];
    if (prev && cur.from <= prev.to + 1) {
      prev.to = Math.max(prev.to, cur.to);
    } else {
      merged.push({ from: cur.from, to: cur.to });
    }
  }

  const normalized = merged
    .map((r) => (r.from === r.to ? String(r.from + 1) : `${r.from + 1}-${r.to + 1}`))
    .join(',');
  return { ok: true, ranges: merged, normalized };
}

/**
 * Validate preview dialog print options and construct the Electron
 * webContents.print() payload.
 *
 * IMPORTANT: Intentionally omits preferCSSPageSize and scaleFactor.
 */
export function validatePrintRequest(raw, { printers = [], pageCount = 0 } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '打印参数格式不正确' };
  }

  const allowedPrinters = new Set(sanitizePrinters(printers).map((p) => p.name));
  const deviceName = typeof raw.deviceName === 'string' ? raw.deviceName.trim() : '';
  if (raw.deviceName !== undefined && typeof raw.deviceName !== 'string') {
    return { ok: false, error: '打印机名称格式不正确' };
  }
  if (deviceName && !allowedPrinters.has(deviceName)) {
    return { ok: false, error: '所选打印机不在可用列表中，请重新选择' };
  }

  const copies = raw.copies;
  if (typeof copies !== 'number' || !Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) {
    return { ok: false, error: `份数必须是 1-${MAX_COPIES} 的整数` };
  }

  if (typeof raw.color !== 'boolean') {
    return { ok: false, error: '色彩模式参数不正确' };
  }

  const duplexMode = raw.duplexMode;
  if (typeof duplexMode !== 'string' || !DUPLEX_MODE_SET.has(duplexMode)) {
    return { ok: false, error: '双面打印模式不支持' };
  }

  const pageSize = raw.pageSize === undefined ? 'A4' : raw.pageSize;
  if (typeof pageSize !== 'string' || !PAPER_SIZE_SET.has(pageSize)) {
    return { ok: false, error: '纸张尺寸仅支持 A4 或 Letter' };
  }

  const pageRangeMode = raw.pageRangeMode === undefined ? 'all' : raw.pageRangeMode;
  if (pageRangeMode !== 'all' && pageRangeMode !== 'custom') {
    return { ok: false, error: '页码范围模式不正确' };
  }

  let pageRanges = null;
  if (pageRangeMode === 'custom') {
    const parsed = parsePageRanges(raw.pageRangeText ?? '', pageCount);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    pageRanges = parsed.ranges;
  }

  const options = {
    silent: true,
    printBackground: true,
    landscape: false,
    margins: { marginType: 'none' },
    pageSize,
    color: raw.color,
    copies,
    duplexMode,
  };
  if (deviceName) {
    options.deviceName = deviceName;
  }
  if (pageRanges) {
    options.pageRanges = pageRanges;
  }
  return { ok: true, options };
}

/**
 * Validate options for the system print dialog escape hatch.
 * Intentionally omits preferCSSPageSize and scaleFactor.
 */
export function buildSystemPrintOptions(pageSize = 'A4') {
  const normalizedSize =
    typeof pageSize === 'string' && PAPER_SIZE_SET.has(pageSize) ? pageSize : 'A4';
  return {
    silent: false,
    printBackground: true,
    landscape: false,
    margins: { marginType: 'none' },
    pageSize: normalizedSize,
  };
}
