import * as pdfjsLib from './vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  './vendor/pdfjs/pdf.worker.min.mjs',
  import.meta.url
).href;

const api = window.printPreviewAPI;

const els = {
  pageIndicator: document.getElementById('pageIndicator'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomLabel: document.getElementById('zoomLabel'),
  fitWidthBtn: document.getElementById('fitWidthBtn'),
  fitPageBtn: document.getElementById('fitPageBtn'),
  previewScroll: document.getElementById('previewScroll'),
  pagesContainer: document.getElementById('pagesContainer'),
  viewerStatus: document.getElementById('viewerStatus'),
  modeTag: document.getElementById('modeTag'),
  warningBanner: document.getElementById('warningBanner'),
  errorBanner: document.getElementById('errorBanner'),
  successBanner: document.getElementById('successBanner'),
  printerSelect: document.getElementById('printerSelect'),
  printerHint: document.getElementById('printerHint'),
  copiesDecBtn: document.getElementById('copiesDecBtn'),
  copiesIncBtn: document.getElementById('copiesIncBtn'),
  copiesInput: document.getElementById('copiesInput'),
  copiesError: document.getElementById('copiesError'),
  pageRangeInput: document.getElementById('pageRangeInput'),
  pageRangeError: document.getElementById('pageRangeError'),
  duplexSelect: document.getElementById('duplexSelect'),
  paperSelect: document.getElementById('paperSelect'),
  printBtn: document.getElementById('printBtn'),
  exportPdfBtn: document.getElementById('exportPdfBtn'),
  cancelBtn: document.getElementById('cancelBtn'),
  systemPrintBtn: document.getElementById('systemPrintBtn'),
};

const ZOOM_STEPS = [0.5, 0.75, 0.9, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5];

const state = {
  pdfDoc: null,
  hasPdf: false,
  pageCount: 0,
  currentPage: 1,
  zoom: 1,
  firstPageSize: null,
  printers: [],
  printing: false,
  exporting: false,
  failedOnce: false,
  renderToken: 0,
  activeRenderTasks: [],
};

function setBanner(el, text) {
  if (!text) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = text;
  el.classList.remove('hidden');
}

function setFieldError(el, text) {
  if (!text) {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  el.textContent = text;
  el.classList.remove('hidden');
}

function getPageRangeMode() {
  const checked = document.querySelector('input[name="pageRangeMode"]:checked');
  return checked ? checked.value : 'all';
}

function getColorMode() {
  const checked = document.querySelector('input[name="colorMode"]:checked');
  return checked ? checked.value === 'color' : true;
}

function validateCopiesLocal() {
  const raw = els.copiesInput.value.trim();
  const num = Number(raw);
  if (!raw || !Number.isInteger(num) || num < 1 || num > 99) {
    setFieldError(els.copiesError, '请输入 1-99 的整数');
    return null;
  }
  setFieldError(els.copiesError, '');
  return num;
}

function validatePageRangeLocal() {
  const mode = getPageRangeMode();
  if (mode === 'all') {
    setFieldError(els.pageRangeError, '');
    return { valid: true, text: '' };
  }
  const text = els.pageRangeInput.value.replaceAll('，', ',').replace(/[–—−]/g, '-').trim();
  if (!text) {
    setFieldError(els.pageRangeError, '请输入页码范围，例如 1-3,5');
    return { valid: false, text };
  }
  if (state.pageCount <= 0) {
    setFieldError(els.pageRangeError, '尚未加载文档页数');
    return { valid: false, text };
  }
  for (const rawToken of text.split(',')) {
    const token = rawToken.trim();
    if (!token) {
      setFieldError(els.pageRangeError, '页码范围包含空项');
      return { valid: false, text };
    }
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(token);
    if (!m) {
      setFieldError(els.pageRangeError, `无效页码：“${token}”，示例：1-3,5`);
      return { valid: false, text };
    }
    const start = Number.parseInt(m[1], 10);
    const end = m[2] !== undefined ? Number.parseInt(m[2], 10) : start;
    if (start < 1 || end < 1 || start > end || end > state.pageCount) {
      setFieldError(els.pageRangeError, `页码须在 1-${state.pageCount} 之间：“${token}”`);
      return { valid: false, text };
    }
  }
  setFieldError(els.pageRangeError, '');
  return { valid: true, text };
}

function syncControlStates() {
  const busy = state.printing || state.exporting;
  const hasPrinters = state.printers.length > 0;
  const rangeMode = getPageRangeMode();

  els.printerSelect.disabled = busy || !hasPrinters;
  els.copiesInput.disabled = busy;
  els.copiesDecBtn.disabled = busy;
  els.copiesIncBtn.disabled = busy;
  for (const radio of document.querySelectorAll('input[name="pageRangeMode"]')) {
    radio.disabled = busy || !state.hasPdf;
  }
  els.pageRangeInput.classList.toggle('hidden', rangeMode !== 'custom');
  els.pageRangeInput.disabled = busy || rangeMode !== 'custom' || !state.hasPdf;

  for (const radio of document.querySelectorAll('input[name="colorMode"]')) {
    radio.disabled = busy;
  }
  els.duplexSelect.disabled = busy;
  els.paperSelect.disabled = busy;

  const canZoom = state.hasPdf && !busy;
  els.zoomInBtn.disabled = !canZoom || state.zoom >= 2.5;
  els.zoomOutBtn.disabled = !canZoom || state.zoom <= 0.5;
  els.fitWidthBtn.disabled = !canZoom;
  els.fitPageBtn.disabled = !canZoom;

  els.printBtn.disabled = busy || !hasPrinters || !state.hasPdf;
  els.printBtn.textContent = state.printing
    ? '打印中…'
    : state.failedOnce
      ? '重试打印'
      : '打印';

  els.exportPdfBtn.disabled = busy || !state.hasPdf;
  els.cancelBtn.disabled = state.printing;
  els.systemPrintBtn.disabled = busy;
}

function updatePageIndicator() {
  if (!state.pageCount) {
    els.pageIndicator.textContent = '第 - / - 页';
    return;
  }
  els.pageIndicator.textContent = `第 ${state.currentPage} / ${state.pageCount} 页`;
}

function updateCurrentPageFromScroll() {
  const cards = els.pagesContainer.querySelectorAll('.pp-page-card');
  if (!cards.length) return;
  const scrollRect = els.previewScroll.getBoundingClientRect();
  const focusY = scrollRect.top + scrollRect.height * 0.35;
  let bestPage = 1;
  let bestDist = Infinity;
  cards.forEach((card, idx) => {
    const rect = card.getBoundingClientRect();
    if (rect.top <= focusY && rect.bottom >= focusY) {
      bestPage = idx + 1;
      bestDist = 0;
    } else {
      const dist = Math.min(Math.abs(rect.top - focusY), Math.abs(rect.bottom - focusY));
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = idx + 1;
      }
    }
  });
  if (bestPage !== state.currentPage) {
    state.currentPage = bestPage;
    updatePageIndicator();
  }
}

function cancelActiveRenderTasks() {
  while (state.activeRenderTasks.length) {
    const task = state.activeRenderTasks.pop();
    try {
      task.cancel();
    } catch {
      // Ignore already finished tasks.
    }
  }
}

function computeFitWidthZoom() {
  if (!state.firstPageSize) return 1;
  const available = Math.max(240, els.previewScroll.clientWidth - 48);
  const raw = available / state.firstPageSize.width;
  return Math.max(0.5, Math.min(2.5, Math.round(raw * 100) / 100));
}

function computeFitPageZoom() {
  if (!state.firstPageSize) return 1;
  const availW = Math.max(240, els.previewScroll.clientWidth - 48);
  const availH = Math.max(240, els.previewScroll.clientHeight - 44);
  const raw = Math.min(availW / state.firstPageSize.width, availH / state.firstPageSize.height);
  return Math.max(0.5, Math.min(2.5, Math.round(raw * 100) / 100));
}

async function renderAllPages() {
  if (!state.pdfDoc) return;
  cancelActiveRenderTasks();
  const token = ++state.renderToken;
  const scale = state.zoom;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  els.zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  els.pagesContainer.innerHTML = '';

  const pageCount = state.pdfDoc.numPages;
  for (let i = 1; i <= pageCount; i += 1) {
    if (token !== state.renderToken) return;
    const page = await state.pdfDoc.getPage(i);
    if (token !== state.renderToken) return;
    const viewport = page.getViewport({ scale });
    const cssWidth = Math.floor(viewport.width);
    const cssHeight = Math.floor(viewport.height);

    const card = document.createElement('div');
    card.className = 'pp-page-card';
    card.dataset.page = `${i} / ${pageCount}`;
    card.style.width = `${cssWidth}px`;
    card.style.height = `${cssHeight}px`;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    card.appendChild(canvas);
    els.pagesContainer.appendChild(card);

    const ctx = canvas.getContext('2d', { alpha: false });
    const renderContext = {
      canvasContext: ctx,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      background: '#ffffff',
      // Chromium printToPDF marks sticky labels / depth overlay as
      // print-only optional content; display intent hides PD/GM lines.
      intent: 'print',
    };
    const task = page.render(renderContext);
    state.activeRenderTasks.push(task);
    try {
      await task.promise;
    } catch (err) {
      if (err && err.name === 'RenderingCancelledException') return;
      throw err;
    }
  }
  updateCurrentPageFromScroll();
}

function populatePrinters(printers) {
  state.printers = Array.isArray(printers) ? printers : [];
  els.printerSelect.innerHTML = '';

  if (state.printers.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '未检测到可用打印机';
    els.printerSelect.appendChild(opt);
    els.printerHint.textContent = '';
    setBanner(
      els.warningBanner,
      '未检测到可用打印机。您可以导出 PDF，或尝试打开系统打印对话框。'
    );
    return;
  }

  let defaultName = '';
  for (const p of state.printers) {
    const opt = document.createElement('option');
    opt.value = p.name;
    opt.textContent = p.isDefault ? `${p.displayName}（默认）` : p.displayName;
    if (p.isDefault && !defaultName) defaultName = p.name;
    els.printerSelect.appendChild(opt);
  }
  els.printerSelect.value = defaultName || state.printers[0].name;
  updatePrinterHint();
}

function updatePrinterHint() {
  const selected = state.printers.find((p) => p.name === els.printerSelect.value);
  if (selected && selected.description) {
    els.printerHint.textContent = selected.description;
  } else if (selected && selected.isDefault) {
    els.printerHint.textContent = '当前为系统默认打印机';
  } else {
    els.printerHint.textContent = '';
  }
}

function showViewerError(message) {
  els.pagesContainer.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'pp-placeholder is-error';
  box.textContent = message;
  els.pagesContainer.appendChild(box);
}

async function init() {
  try {
    const initData = await api.getInitData();
    els.modeTag.textContent = initData.mode === 'all' ? '全部检查表' : '单张检查表';
    populatePrinters(initData.printers);

    if (initData.printerError) {
      setBanner(
        els.warningBanner,
        `获取打印机列表失败：${initData.printerError}。可导出 PDF 或使用系统打印对话框。`
      );
    }

    if (initData.pdfError || !initData.pdfBytes) {
      const msg = initData.pdfError || '未能生成打印预览 PDF';
      setBanner(
        els.errorBanner,
        `预览生成失败：${msg}。可点击下方“使用系统打印对话框…”直接打印。`
      );
      showViewerError(`无法渲染 PDF 预览：${msg}`);
      syncControlStates();
      return;
    }

    const bytes =
      initData.pdfBytes instanceof Uint8Array
        ? initData.pdfBytes
        : new Uint8Array(initData.pdfBytes);
    const loadingTask = pdfjsLib.getDocument({ data: bytes });
    const pdfDoc = await loadingTask.promise;
    state.pdfDoc = pdfDoc;
    state.hasPdf = true;
    state.pageCount = pdfDoc.numPages;
    state.currentPage = 1;

    await api.setPageCount(pdfDoc.numPages);

    const firstPage = await pdfDoc.getPage(1);
    const baseVp = firstPage.getViewport({ scale: 1 });
    state.firstPageSize = { width: baseVp.width, height: baseVp.height };
    // Default to fit-page so the whole sheet (header/date, chart,
    // stats and PRA) is visible at once; fit-width crops the tall
    // A4 sheet and hides the summary below the fold.
    state.zoom = computeFitPageZoom();

    updatePageIndicator();
    syncControlStates();
    await renderAllPages();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setBanner(
      els.errorBanner,
      `预览初始化失败：${msg}。可尝试导出 PDF 或使用系统打印对话框。`
    );
    showViewerError(`预览渲染出错：${msg}`);
    syncControlStates();
  }
}

async function handlePrint() {
  if (state.printing || state.exporting) return;
  setBanner(els.errorBanner, '');
  setBanner(els.successBanner, '');

  const copies = validateCopiesLocal();
  const rangeCheck = validatePageRangeLocal();
  if (copies === null || !rangeCheck.valid) {
    if (copies === null) els.copiesInput.focus();
    else els.pageRangeInput.focus();
    return;
  }

  state.printing = true;
  syncControlStates();
  try {
    const res = await api.print({
      deviceName: els.printerSelect.value,
      copies,
      color: getColorMode(),
      duplexMode: els.duplexSelect.value,
      pageSize: els.paperSelect.value,
      pageRangeMode: getPageRangeMode(),
      pageRangeText: rangeCheck.text,
    });
    if (!res?.ok) {
      state.failedOnce = true;
      const reason = res?.failureReason || '打印失败，请检查打印机状态或重试';
      setBanner(
        els.errorBanner,
        `打印失败：${reason}。您可以重试打印、使用系统打印对话框或导出 PDF。`
      );
      return;
    }
    state.failedOnce = false;
    setBanner(els.successBanner, '已发送打印任务');
  } catch (err) {
    state.failedOnce = true;
    const msg = err instanceof Error ? err.message : String(err);
    setBanner(
      els.errorBanner,
      `打印失败：${msg}。您可以重试打印、使用系统打印对话框或导出 PDF。`
    );
  } finally {
    state.printing = false;
    syncControlStates();
  }
}

async function handleSystemPrint() {
  if (state.printing || state.exporting) return;
  setBanner(els.errorBanner, '');
  setBanner(els.successBanner, '');
  state.printing = true;
  syncControlStates();
  try {
    const res = await api.systemPrint({ pageSize: els.paperSelect.value });
    if (!res?.ok && !res?.canceled) {
      state.failedOnce = true;
      setBanner(
        els.errorBanner,
        `系统打印失败：${res?.failureReason || '未知错误'}`
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setBanner(els.errorBanner, `打开系统打印对话框失败：${msg}`);
  } finally {
    state.printing = false;
    syncControlStates();
  }
}

async function handleExportPdf() {
  if (state.printing || state.exporting || !state.hasPdf) return;
  setBanner(els.errorBanner, '');
  setBanner(els.successBanner, '');
  state.exporting = true;
  syncControlStates();
  try {
    const res = await api.exportPdf();
    if (res?.saved) {
      setBanner(els.successBanner, `PDF 已导出：${res.path}`);
    } else if (!res?.canceled && res?.error) {
      setBanner(els.errorBanner, `导出 PDF 失败：${res.error}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setBanner(els.errorBanner, `导出 PDF 失败：${msg}`);
  } finally {
    state.exporting = false;
    syncControlStates();
  }
}

function handleZoomStep(dir) {
  if (!state.hasPdf) return;
  const current = state.zoom;
  let next = current;
  if (dir > 0) {
    next = ZOOM_STEPS.find((z) => z > current + 0.01) ?? 2.5;
  } else {
    next = [...ZOOM_STEPS].reverse().find((z) => z < current - 0.01) ?? 0.5;
  }
  if (next === current) return;
  state.zoom = next;
  syncControlStates();
  void renderAllPages();
}

function bindEvents() {
  els.printerSelect.addEventListener('change', updatePrinterHint);

  els.copiesDecBtn.addEventListener('click', () => {
    const cur = Number.parseInt(els.copiesInput.value, 10) || 1;
    els.copiesInput.value = String(Math.max(1, cur - 1));
    validateCopiesLocal();
  });
  els.copiesIncBtn.addEventListener('click', () => {
    const cur = Number.parseInt(els.copiesInput.value, 10) || 1;
    els.copiesInput.value = String(Math.min(99, cur + 1));
    validateCopiesLocal();
  });
  els.copiesInput.addEventListener('input', validateCopiesLocal);

  for (const radio of document.querySelectorAll('input[name="pageRangeMode"]')) {
    radio.addEventListener('change', () => {
      syncControlStates();
      if (getPageRangeMode() === 'custom') {
        els.pageRangeInput.focus();
      } else {
        setFieldError(els.pageRangeError, '');
      }
    });
  }
  els.pageRangeInput.addEventListener('input', validatePageRangeLocal);

  els.zoomInBtn.addEventListener('click', () => handleZoomStep(1));
  els.zoomOutBtn.addEventListener('click', () => handleZoomStep(-1));
  els.fitWidthBtn.addEventListener('click', () => {
    state.zoom = computeFitWidthZoom();
    syncControlStates();
    void renderAllPages();
  });
  els.fitPageBtn.addEventListener('click', () => {
    state.zoom = computeFitPageZoom();
    syncControlStates();
    void renderAllPages();
  });

  els.previewScroll.addEventListener('scroll', updateCurrentPageFromScroll, { passive: true });

  els.printBtn.addEventListener('click', () => void handlePrint());
  els.exportPdfBtn.addEventListener('click', () => void handleExportPdf());
  els.systemPrintBtn.addEventListener('click', () => void handleSystemPrint());
  els.cancelBtn.addEventListener('click', () => {
    if (!state.printing) void api.cancel();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !state.printing) {
      e.preventDefault();
      void api.cancel();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      if (!els.printBtn.disabled) void handlePrint();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
      e.preventDefault();
      handleZoomStep(1);
    } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
      e.preventDefault();
      handleZoomStep(-1);
    }
  });

  window.addEventListener('beforeunload', () => {
    cancelActiveRenderTasks();
    if (state.pdfDoc) {
      void state.pdfDoc.destroy();
      state.pdfDoc = null;
    }
  });
}

bindEvents();
syncControlStates();
void init();
