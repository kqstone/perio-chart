import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import {
  Alert,
  App as AntdApp,
  Badge,
  Button,
  Card,
  Checkbox,
  Drawer,
  Dropdown,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Popover,
  Radio,
  Select,
  Space,
  Spin,
  Switch,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import {
  AppstoreOutlined,
  ArrowLeftOutlined,
  AudioOutlined,
  BarChartOutlined,
  CalendarOutlined,
  CloseOutlined,
  DiffOutlined,
  DownloadOutlined,
  DeleteOutlined,
  DoubleRightOutlined,
  DownOutlined,
  EditOutlined,
  FileTextOutlined,
  HistoryOutlined,
  LockOutlined,
  MergeCellsOutlined,
  PlusOutlined,
  PrinterOutlined,
  ProfileOutlined,
  QrcodeOutlined,
  RadarChartOutlined,
  RedoOutlined,
  RightOutlined,
  ScanOutlined,
  SearchOutlined,
  SplitCellsOutlined,
  SwapOutlined,
  ThunderboltOutlined,
  UndoOutlined,
  UploadOutlined,
  UserAddOutlined,
} from '@ant-design/icons';
import {
  ALL_PERIO_ITEMS,
  ChartHistoryController,
  DEFAULT_PERIO_ITEMS,
  PERIO_ITEM_LABELS,
  PerioChartWorkspace,
  autoRevealDataItems,
  buildChartData,
  createDefaultChartData,
  isDefaultVisibleItems,
  normalizeVisibleItems,
  type ChartData,
  type DecodedChartQrResult,
  type PerioItem,
} from '@kqstone/perio-chart';
import {
  ApiError,
  acquirePatientLock,
  consumePendingHospitalOpen,
  onHospitalOpenPatient,
  createMergedView,
  createPatient,
  createPatientChart,
  deleteChart,
  deleteMergedView,
  deletePatient,
  deletePatientsBatch,
  exportPatients,
  importPatients,
  fetchChart,
  fetchChartAudit,
  fetchMergedViews,
  fetchPatient,
  fetchPatientAudit,
  fetchPatientsPage,
  formatAge,
  genderLabel,
  heartbeatPatientLock,
  isDesktopApp,
  releasePatientLock,
  recordChartAuditEvent,
  releasePatientLockBeacon,
  updateChart,
  updateMergedView,
  updatePatient,
  type AuditEventItem,
  type ChartDetail,
  type ChartUpdatePayload,
  type PatientDetail,
  type PatientPayload,
  type PatientImportConflictStrategy,
  type PatientSummary,
  type HospitalOpenRequest,
  type SyncConflictItem,
  type SyncDataChangedInfo,
} from './api';
import type { DesktopSyncCallbacks, VoiceAuthContext } from './components/AuthGate';
import { useWorkbenchVoice } from './voice/useWorkbenchVoice';
import { VOICE_FEATURE_ENABLED } from './voice/voiceFeatureFlag';
import { WorkbenchVoiceDock, WorkbenchVoiceOverlays } from './voice/WorkbenchVoiceDock';
import { WebRelayAsrTransport } from './voice/webRelayAsrTransport';
import {
  CompositeBrowserAsrRuntime,
  WebAudioCaptureAdapter,
} from '@kqstone/perio-voice';
import { formatChartConflictLabel } from './components/desktopSyncHelpers';
import { NewChartModal } from './NewChartModal';
import { PatientFormModal } from './components/PatientFormModal';
import { useAutoSave } from './hooks/useAutoSave';
import { useIsWideViewport } from './hooks/useIsWideViewport';
import { useDateListAutoCollapse } from './hooks/useDateListAutoCollapse';
import { buildDateRailTooltip, formatShortDateForRail } from './hooks/dateRailState';
import { AuditTimeline } from './components/AuditTimeline';
import { QrExportModal } from './components/QrExportModal';
import type { ApplyDslResult, ChartMeta } from '@kqstone/perio-chart/dsl';
import {
  encodePerioPackage,
  encodeSingleChartPerio,
} from '@kqstone/perio-chart/package';
import { WorkbenchDslDock, type DslApplyMeta } from './components/WorkbenchDslDock';
import type { DslAuditMeta } from './api';
import { QrScanModal } from './components/QrScanModal';
import { PrintSheet } from './components/PrintSheet';
import { MergeConflictModal } from './components/MergeConflictModal';
import { PraDetail, PraOverallBadge } from './components/PraPanel';
import { PraInputsForm } from './components/PraInputsForm';
import { SaveStatusBadge } from './components/SaveStatusBadge';
import { WorkbenchInsightsDock } from './components/WorkbenchInsightsDock';
import { MetricsChangeTab, type StatsRow } from './components/StatsTrends';
import {
  closePraDock,
  closeStatsDock,
  hasInsightsDockOpen,
  openPraDock,
  togglePraDock,
  toggleStatsDock,
} from './hooks/rightDockState';
import { countCorePraInputs, type ExplicitPraPayload } from './newChartPra';
import {
  buildStatsCacheKey,
  mergeLiveActiveDraftIntoSource,
  resolveSyncedChartData,
  shouldIgnoreWorkspaceDirty,
  shouldInvalidateStatsOnAutoSave,
} from './chartDraftSync';
import {
  buildDisplayChartList,
  createMergedViewId,
  deriveMerge,
  getMergedSourceIdSet,
  type MergeSourceChart,
  type MergeStrategy,
  type MergedView,
} from './mergeCharts';
import {
  MERGED_SCAN_BLOCKED_MESSAGE,
  canApplyScanToCurrent,
  clearMergedCollapsed,
  mergedViewFromRecord,
  saveMergedCollapsed,
} from './mergedViewPersistence';
import {
  planImportBatchAsync,
  type DetectedImportFormat,
  type ImportBatchPlan,
  type ImportSourceFile,
} from './importCompat';
import { DEFAULT_PREFERENCES, type DisplayPreferences } from './preferences';
import EntryOrderFloatPanel from './components/EntryOrderFloat';
import {
  getLocalTodayDate,
  resolveOpenChartTarget,
  resolveQrNewChartDate,
  type OpenPatientMode,
} from './chartGuards';
import {
  computeExamStats,
  computePra,
  formatSmokingDisplay,
  formatSystemicDisplay,
  smokingTierFromCigs,
  type PraInputs,
  type SmokingStatus,
  type SystemicFactor,
} from './pra';

const PAGE_SIZE = 20;
type View = 'home' | 'patient';
type PatientTab = 'basic' | 'chart' | 'stats';

type ChartStats = StatsRow;

interface ChartSnapshot {
  data: ChartData;
  boneLossPercent: number | null;
  smoking: SmokingStatus;
  smokingCigsPerDay: number | null;
  systemic: SystemicFactor;
  hba1c: number | null;
  chartDate: string;
  visibleItems: PerioItem[];
}

/** Undo snapshot: chart data + chartDate + PRA inputs + visibleItems (atomic). */
interface HistorySnapshot {
  data: ChartData;
  chartDate: string;
  pra: PraInputs;
  visibleItems: PerioItem[];
}

function sameChartValue(a: unknown, b: unknown): boolean {
  if (a === b || Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!sameChartValue(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  let definedA = 0;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (objA[key] === undefined) continue;
    definedA += 1;
    if (!sameChartValue(objA[key], objB[key])) return false;
  }
  const keysB = Object.keys(objB);
  let definedB = 0;
  for (let i = 0; i < keysB.length; i += 1) {
    if (objB[keysB[i]] !== undefined) definedB += 1;
  }
  return definedA === definedB;
}

/**
 * Coalesce key for a data change: the single changed cell path
 * (e.g. "16.pd_buccal.0"), or undefined when many cells changed.
 */
function chartDiffKey(prev: ChartData, next: ChartData): string | undefined {
  const changed: string[] = [];
  const toothKeys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const toothKey of toothKeys) {
    const a = prev[toothKey] as unknown as Record<string, unknown> | undefined;
    const b = next[toothKey] as unknown as Record<string, unknown> | undefined;
    if (a === b) continue;
    const fields = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
    for (const field of fields) {
      const av = a?.[field];
      const bv = b?.[field];
      if (sameChartValue(av, bv)) continue;
      if (Array.isArray(av) && Array.isArray(bv)) {
        const idx = av.findIndex((v, i) => !sameChartValue(v, bv[i]));
        const multi = av.some(
          (v, i) => i !== idx && !sameChartValue(v, bv[i])
        );
        changed.push(multi ? `${toothKey}.${field}` : `${toothKey}.${field}.${idx}`);
      } else {
        changed.push(`${toothKey}.${field}`);
      }
      if (changed.length > 1) return undefined;
    }
  }
  return changed.length === 1 ? changed[0] : undefined;
}

interface PrintPreviewMeta {
  chartIds: string[];
  mode: 'single' | 'all';
}

interface PrintSheetItem {
  chartDate: string;
  data: ChartData;
  pra: PraInputs;
  visibleItems: PerioItem[];
  mergedSources?: string[];
}

interface PrintCompletedEvent {
  chartIds: string[];
  mode: 'single' | 'all';
  printedAt: number;
}

interface ElectronPrintAPI {
  printPreview?: (meta?: PrintPreviewMeta) => Promise<unknown>;
  onPrintCompleted?: (callback: (payload: PrintCompletedEvent) => void) => () => void;
}

function getElectronPrintAPI(): ElectronPrintAPI | undefined {
  return (window as Window & { electronAPI?: ElectronPrintAPI }).electronAPI;
}

/**
 * Wait until React commits and paints the print sheet DOM and webfonts are
 * loaded before capturing printToPDF or calling window.print().
 */
async function waitForPrintReady(): Promise<void> {
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready.catch(() => undefined);
  }
}

function lockHolderId(): string {
  const key = 'perio_lock_holder_id';
  let id = sessionStorage.getItem(key);
  if (!id) {
    id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `holder-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    sessionStorage.setItem(key, id);
  }
  return id;
}

function computeStats(
  chartId: string,
  chartDate: string,
  data: ChartData,
  praInputs: PraInputs,
  birthDate: string,
  visibleItems: PerioItem[] | null
): ChartStats {
  const stats = computeExamStats(data);
  return {
    chartId,
    chartDate,
    data,
    ...stats,
    pra: computePra(stats, praInputs, birthDate, chartDate, visibleItems),
    praInputs,
  };
}

export default function App({
  headerExtra,
  preferences = DEFAULT_PREFERENCES,
  onPreferencesChange,
  onRegisterSyncCallbacks,
  voiceContext,
}: {
  headerExtra?: React.ReactNode;
  preferences?: DisplayPreferences;
  onPreferencesChange?: (prefs: DisplayPreferences) => void;
  onRegisterSyncCallbacks?: (callbacks: DesktopSyncCallbacks | null) => void;
  voiceContext?: VoiceAuthContext;
}) {
  const { message, modal } = AntdApp.useApp();
  const defaultEntryItemsForNewChart = useCallback(
    (data?: ChartData) => autoRevealDataItems(preferences.defaultEntryItems, data),
    [preferences.defaultEntryItems]
  );

  const [view, setView] = useState<View>('home');
  const [tab, setTab] = useState<PatientTab>('basic');

  // Home patient list (paged, newest first, substring search).
  const [patients, setPatients] = useState<PatientSummary[]>([]);
  const [, setTotalPatients] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedPatientIds, setSelectedPatientIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [importState, setImportState] = useState<{
    plan: ImportBatchPlan;
    sources: ImportSourceFile[];
    passphrase: string;
    singleChartPatients: Record<
      string,
      { record_no: string; name: string; gender?: 'male' | 'female' | ''; birth_date?: string }
    >;
    decryptBusy?: boolean;
  } | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportEncryptPii, setExportEncryptPii] = useState(true);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState('');
  const [exportCompressGzip, setExportCompressGzip] = useState(false);
  const [importConflict, setImportConflict] = useState<{
    conflicts: Array<{ record_no: string; name: string }>;
    strategy: 'overwrite' | 'rename';
  } | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const patientListRef = useRef<HTMLDivElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const patientsRef = useRef<PatientSummary[]>([]);
  useEffect(() => {
    patientsRef.current = patients;
  }, [patients]);

  // Patient page.
  const [activePatient, setActivePatient] = useState<PatientDetail | null>(null);
  const [draft, setDraft] = useState<PatientPayload>({
    name: '',
    record_no: '',
    gender: '',
    birth_date: '',
    phone: '',
    id_card: '',
  });
  const [patientModal, setPatientModal] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    initial?: PatientPayload;
  }>({ open: false, mode: 'create' });
  const [lockMode, setLockMode] = useState<'editor' | 'readonly' | null>(null);
  const [lockLost, setLockLost] = useState(false);
  const lockRef = useRef<{ patientId: string; mode: 'editor' | 'readonly' } | null>(null);
  const lockRenewRef = useRef<{ patientId: string; promise: Promise<void> } | null>(null);
  const versionRef = useRef<number>(1);
  const snapshotRef = useRef<ChartSnapshot | null>(null);

  const [activeChart, setActiveChart] = useState<ChartDetail | null>(null);
  const [chartDate, setChartDate] = useState('');
  const chartDateRef = useRef('');
  useEffect(() => {
    chartDateRef.current = chartDate;
  }, [chartDate]);
  const [loadingChart, setLoadingChart] = useState(false);
  const [savedToken, setSavedToken] = useState(0);
  const [workspaceToken, setWorkspaceToken] = useState(0);
  const latestChartDataRef = useRef<ChartData>(createDefaultChartData());

  const [newChartModalOpen, setNewChartModalOpen] = useState(false);
  const [submittingChart, setSubmittingChart] = useState(false);
  const [exportQrOpen, setExportQrOpen] = useState(false);
  const [exportQrMerged, setExportQrMerged] = useState(false);
  const [exportQrData, setExportQrData] = useState<ChartData>(() => createDefaultChartData());
  const [printMounted, setPrintMounted] = useState(false);
  const [printSheets, setPrintSheets] = useState<PrintSheetItem[] | null>(null);
  const printSheetsRef = useRef<PrintSheetItem[] | null>(null);
  const printSeqRef = useRef(0);
  const activeMergedSheetRef = useRef<PrintSheetItem | null>(null);
  // Desktop print audit is recorded only after the main process confirms
  // printing succeeded (cancel/failure never writes an audit event).
  useEffect(() => {
    const onPrintCompleted = getElectronPrintAPI()?.onPrintCompleted;
    if (!onPrintCompleted) return undefined;
    return onPrintCompleted((payload) => {
      const ids = Array.isArray(payload?.chartIds) ? payload.chartIds : [];
      ids.forEach((id) => {
        if (typeof id === 'string' && id) {
          void recordChartAuditEvent(id, 'print').catch(() => undefined);
        }
      });
    });
  }, []);
  // Persisted merged-view rules, cached per patient and loaded from the
  // backend/desktop store on entering a patient. Only `collapsed` is
  // local (localStorage); the merged chart itself is always derived.
  const [mergedViewsByPatient, setMergedViewsByPatient] = useState<Record<string, MergedView[]>>({});
  const mergedViewsByPatientRef = useRef<Record<string, MergedView[]>>({});
  const mergedLoadSeqRef = useRef<Record<string, number>>({});
  const mergedMutationQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const [chartSelectMode, setChartSelectMode] = useState(false);
  const [selectedChartIds, setSelectedChartIds] = useState<string[]>([]);
  const [activeMergedViewId, setActiveMergedViewId] = useState<string | null>(null);
  const [mergedPreviewSources, setMergedPreviewSources] = useState<Record<string, MergeSourceChart>>({});
  const [loadingMerge, setLoadingMerge] = useState(false);
  const [mergeModalState, setMergeModalState] = useState<{
    editingViewId: string | null;
    sources: MergeSourceChart[];
    displayDate: string;
    strategy: MergeStrategy;
    resolutions: Record<string, string>;
  } | null>(null);
  const chartLongPressTimerRef = useRef<number | null>(null);
  const chartLongPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const chartLongPressTriggeredRef = useRef<string | null>(null);
  const [currentChartData, setCurrentChartData] = useState<ChartData>(() =>
    createDefaultChartData()
  );
  const [praInputs, setPraInputs] = useState<PraInputs>({
    boneLossPercent: null,
    smoking: '',
    smokingCigsPerDay: null,
    systemic: '',
    hba1c: null,
  });
  const praInputsRef = useRef(praInputs);
  useEffect(() => {
    praInputsRef.current = praInputs;
  }, [praInputs]);
  const [visibleItems, setVisibleItems] = useState<PerioItem[]>([...DEFAULT_PERIO_ITEMS]);
  const visibleItemsRef = useRef(visibleItems);
  useEffect(() => {
    visibleItemsRef.current = visibleItems;
  }, [visibleItems]);
  const [historyController] = useState(
    () =>
      new ChartHistoryController<HistorySnapshot>({
        data: createDefaultChartData(),
        chartDate: '',
        pra: { boneLossPercent: null, smoking: '', smokingCigsPerDay: null, systemic: '', hba1c: null },
        visibleItems: [...DEFAULT_PERIO_ITEMS],
      })
  );
  const [qrUndoMeta, setQrUndoMeta] = useState<{ depth: number; time: string } | null>(null);
  const qrUndoMetaRef = useRef<{ depth: number; time: string } | null>(null);
  useEffect(() => {
    qrUndoMetaRef.current = qrUndoMeta;
  }, [qrUndoMeta]);
  // Subscribe only to toolbar-visible flags so continuous cell typing does not
  // re-render the entire 4k-line App shell on every keystroke.
  const historyFlags = useSyncExternalStore(
    historyController.subscribe,
    () => {
      const s = historyController.getState();
      const meta = qrUndoMetaRef.current;
      const isQrUndo = meta !== null && s.undoDepth === meta.depth;
      return `${s.canUndo ? 1 : 0}${s.canRedo ? 1 : 0}${isQrUndo ? 1 : 0}`;
    },
    () => '000'
  );
  const canUndo = historyFlags[0] === '1';
  const canRedo = historyFlags[1] === '1';
  const isQrUndoActive = historyFlags[2] === '1';
  const historyPush = useCallback(
    (next: HistorySnapshot, opts?: Parameters<typeof historyController.push>[1]) =>
      historyController.push(next, opts),
    [historyController]
  );
  const historyUndo = useCallback(() => historyController.undo(), [historyController]);
  const historyRedo = useCallback(() => historyController.redo(), [historyController]);
  const historyClear = useCallback(
    (next?: HistorySnapshot) => historyController.clear(next),
    [historyController]
  );
  const [syncData, setSyncData] = useState<{ data: ChartData; token: number } | undefined>(
    undefined
  );
  const pendingSyncDataRef = useRef<ChartData | null>(null);
  const [floatPanel, setFloatPanel] = useState<'order' | 'items' | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [praOpen, setPraOpen] = useState(false);
  const [praInputOpen, setPraInputOpen] = useState(false);
  const statsOpenRef = useRef(false);
  const praOpenRef = useRef(false);
  const conflictAlertRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    statsOpenRef.current = statsOpen;
  }, [statsOpen]);
  useEffect(() => {
    praOpenRef.current = praOpen;
  }, [praOpen]);
  const isWideDock = useIsWideViewport();
  const isWideForPraPopover = useIsWideViewport(640);
  const floatActionsTopRef = useRef<HTMLDivElement | null>(null);
  const floatCardRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!floatPanel) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target) return;
      if (floatActionsTopRef.current?.contains(target)) return;
      if (floatCardRef.current?.contains(target)) return;
      if (
        target.closest(
          '.ant-select-dropdown, .ant-dropdown, .ant-popover, .ant-picker-dropdown, .ant-modal-root'
        )
      ) {
        return;
      }
      setFloatPanel(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const openSelect = document.querySelector(
          '.ant-select-dropdown:not(.ant-select-dropdown-hidden)'
        );
        if (!openSelect) setFloatPanel(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [floatPanel]);
  const [latestChart, setLatestChart] = useState<ChartDetail | null>(null);
  const [scanQrOpen, setScanQrOpen] = useState(false);
  const [dslOpen, setDslOpen] = useState(false);
  const dslOpenRef = useRef(false);
  useEffect(() => {
    dslOpenRef.current = dslOpen;
  }, [dslOpen]);
  const livePanelsOpenRef = useRef(false);
  useEffect(() => {
    livePanelsOpenRef.current =
      floatPanel !== null || statsOpen || praOpen || praInputOpen || scanQrOpen || dslOpen || printMounted;
  }, [dslOpen, floatPanel, praInputOpen, praOpen, printMounted, scanQrOpen, statsOpen]);

  const [patientAudit, setPatientAudit] = useState<AuditEventItem[]>([]);
  const [loadingPatientAudit, setLoadingPatientAudit] = useState(false);
  const [chartAuditOpen, setChartAuditOpen] = useState(false);
  const [chartAudit, setChartAudit] = useState<AuditEventItem[]>([]);
  const [loadingChartAudit, setLoadingChartAudit] = useState(false);
  const auditSourceRef = useRef<string | undefined>(undefined);
  const dslMetaRef = useRef<DslAuditMeta | undefined>(undefined);
  const forceOverwriteRef = useRef(false);
  const [statsRows, setStatsRows] = useState<ChartStats[]>([]);
  const [loadingStats, setLoadingStats] = useState(false);
  const statsKeyRef = useRef('');
  const [remoteUpdateNotice, setRemoteUpdateNotice] = useState<string | null>(null);
  const activePatientRef = useRef<PatientDetail | null>(null);
  const activeChartRef = useRef<ChartDetail | null>(null);
  const viewRef = useRef<View>('home');
  const tabRef = useRef<PatientTab>(tab);
  const searchQueryRef = useRef('');
  useEffect(() => {
    activePatientRef.current = activePatient;
  }, [activePatient]);
  useEffect(() => {
    activeChartRef.current = activeChart;
  }, [activeChart]);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);
  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);
  const activeMergedViewIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeMergedViewIdRef.current = activeMergedViewId;
  }, [activeMergedViewId]);
  const syncActiveChartDraftToState = useCallback(() => {
    const activeId = activeChartRef.current?.id;
    if (!activeId || activeMergedViewIdRef.current) return;
    const latestData = latestChartDataRef.current;
    setActiveChart((prev) => {
      if (!prev || prev.id !== activeId || prev.data === latestData) return prev;
      return { ...prev, data: latestData };
    });
  }, []);
  useEffect(() => {
    mergedViewsByPatientRef.current = mergedViewsByPatient;
  }, [mergedViewsByPatient]);

  const readOnly = lockMode === 'readonly';

  const activeMergedViews = useMemo(
    () => (activePatient ? mergedViewsByPatient[activePatient.id] ?? [] : []),
    [activePatient, mergedViewsByPatient],
  );
  const mergedSourceIdSet = useMemo(
    () => getMergedSourceIdSet(activeMergedViews),
    [activeMergedViews],
  );
  const displayChartList = useMemo(
    () => (activePatient ? buildDisplayChartList(activePatient.charts, activeMergedViews) : []),
    [activePatient, activeMergedViews],
  );
  const eligibleCharts = useMemo(
    () => (activePatient ? activePatient.charts.filter((c) => !mergedSourceIdSet.has(c.id)) : []),
    [activePatient, mergedSourceIdSet],
  );
  const activeMergedView = useMemo(
    () =>
      activeMergedViewId
        ? activeMergedViews.find((v) => v.id === activeMergedViewId) ?? null
        : null,
    [activeMergedViewId, activeMergedViews],
  );
  const activeMergedDerived = useMemo(() => {
    if (!activeMergedView) return null;
    const sources = activeMergedView.sourceIds
      .map((id) => mergedPreviewSources[id])
      .filter((s): s is MergeSourceChart => Boolean(s));
    if (sources.length < 2) return null;
    return deriveMerge(sources, activeMergedView.strategy, activeMergedView.resolutions);
  }, [activeMergedView, mergedPreviewSources]);
  const isMergedViewActive = Boolean(activeMergedView && activeMergedDerived);
  const effectiveReadOnly = readOnly || isMergedViewActive;
  useEffect(() => {
    if (activeMergedView && activeMergedDerived) {
      activeMergedSheetRef.current = {
        chartDate: activeMergedView.displayDate,
        data: activeMergedDerived.data,
        pra: activeMergedDerived.praInputs,
        visibleItems: normalizeVisibleItems(activeMergedDerived.visibleItems),
        mergedSources: activeMergedDerived.orderedSources.map((s) => s.chart_date),
      };
    } else {
      activeMergedSheetRef.current = null;
    }
  }, [activeMergedView, activeMergedDerived]);

  const mergedViewsSig = useMemo(
    () =>
      activeMergedViews
        .map((v) => `${v.id}:${v.displayDate}:${v.strategy}:${v.sourceIds.join(',')}:${JSON.stringify(v.resolutions)}`)
        .join('|'),
    [activeMergedViews],
  );

  /**
   * Load persisted merged views for a patient into the cache. Failure is
   * surfaced but never blocks opening the patient; the cache keeps its
   * previous value (empty on first entry) and creating a merge will
   * still be checked server-side. Returns the loaded views, or null on
   * failure / when a newer load superseded this one.
   */
  const loadMergedViewsForPatient = useCallback(
    async (patientId: string): Promise<MergedView[] | null> => {
      const seq = (mergedLoadSeqRef.current[patientId] ?? 0) + 1;
      mergedLoadSeqRef.current[patientId] = seq;
      try {
        const records = await fetchMergedViews(patientId);
        if (mergedLoadSeqRef.current[patientId] !== seq) return null;
        const views = records.map((r) => mergedViewFromRecord(r));
        setMergedViewsByPatient((prev) => ({ ...prev, [patientId]: views }));
        if (
          activePatientRef.current?.id === patientId &&
          activeMergedViewIdRef.current &&
          !views.some((v) => v.id === activeMergedViewIdRef.current)
        ) {
          setActiveMergedViewId(null);
        }
        return views;
      } catch (err) {
        if (mergedLoadSeqRef.current[patientId] === seq) {
          message.error(
            err instanceof Error ? `加载合并视图失败：${err.message}` : '加载合并视图失败',
          );
        }
        return null;
      }
    },
    [message],
  );

  /** Serialize mutations per merged view so expectedVersion stays fresh. */
  const enqueueMergedMutation = useCallback(
    (key: string, task: () => Promise<void>): Promise<void> => {
      const prev = mergedMutationQueueRef.current.get(key) ?? Promise.resolve();
      const next = prev.catch(() => undefined).then(task);
      mergedMutationQueueRef.current.set(key, next);
      void next.finally(() => {
        if (mergedMutationQueueRef.current.get(key) === next) {
          mergedMutationQueueRef.current.delete(key);
        }
      });
      return next;
    },
    [],
  );

  const mergedLockHolderId = useCallback(
    () => (isDesktopApp ? undefined : lockHolderId()),
    [],
  );

  /** Replace one cached view (matched by id) for a patient. */
  const replaceCachedMergedView = useCallback(
    (patientId: string, viewId: string, next: MergedView) => {
      setMergedViewsByPatient((prev) => ({
        ...prev,
        [patientId]: (prev[patientId] ?? []).map((v) => (v.id === viewId ? next : v)),
      }));
    },
    [],
  );

  const loadMergeSourceDetails = useCallback(
    async (ids: readonly string[]): Promise<MergeSourceChart[]> => {
      const details = await Promise.all(ids.map((id) => fetchChart(id)));
      const sources: MergeSourceChart[] = details.map((d) => ({
        id: d.id,
        chart_date: d.chart_date,
        created_at: d.created_at,
        updated_at: d.updated_at,
        data:
          !activeMergedViewId && d.id === activeChartRef.current?.id
            ? latestChartDataRef.current
            : buildChartData(d.data),
        bone_loss_percent: d.bone_loss_percent,
        smoking: d.smoking ?? '',
        smoking_cigs_per_day: d.smoking_cigs_per_day ?? null,
        systemic: d.systemic ?? '',
        hba1c: d.hba1c ?? null,
        visible_items:
          !activeMergedViewId && d.id === activeChartRef.current?.id
            ? visibleItemsRef.current
            : d.visible_items,
      }));
      setMergedPreviewSources((prev) => {
        const next = { ...prev };
        for (const s of sources) next[s.id] = s;
        return next;
      });
      return sources;
    },
    [activeMergedViewId],
  );

  const loadFirstPage = useCallback(
    async (query: string) => {
      const seq = ++listSeqRef.current;
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;
      setLoadingList(true);
      try {
        const page = await fetchPatientsPage(query, PAGE_SIZE, 0, controller.signal);
        if (listSeqRef.current !== seq) return;
        setPatients(page.items);
        setTotalPatients(page.total);
        setHasMore(page.hasMore);
      } catch (err) {
        if (listSeqRef.current !== seq) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        message.error(err instanceof Error ? err.message : '无法连接后端服务，请确认 SQLite API 已启动');
      } finally {
        if (listSeqRef.current === seq) setLoadingList(false);
      }
    },
    [message]
  );

  const loadNextPage = useCallback(async () => {
    if (loadingList || !hasMore) return;
    const seq = listSeqRef.current;
    setLoadingList(true);
    try {
      const page = await fetchPatientsPage(
        searchQuery,
        PAGE_SIZE,
        patientsRef.current.length
      );
      if (listSeqRef.current !== seq) return;
      setPatients((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        return [...prev, ...page.items.filter((p) => !seen.has(p.id))];
      });
      setTotalPatients(page.total);
      setHasMore(page.hasMore);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载患者列表失败');
    } finally {
      if (listSeqRef.current === seq) setLoadingList(false);
    }
  }, [hasMore, loadingList, message, searchQuery]);

  // Initial load + debounced realtime search (same list, same paging).
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadFirstPage(searchQuery);
    }, searchQuery ? 280 : 0);
    return () => window.clearTimeout(timer);
  }, [loadFirstPage, searchQuery]);

  // Infinite scroll sentinel.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || view !== 'home') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadNextPage();
      },
      { root: patientListRef.current, rootMargin: '240px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadNextPage, view]);

  // ---- patient edit lock (web) + auto-save -------------------------------
  // Opening a patient enters editing and acquires the patient lease
  // (basic info + all charts); leaving releases it. Another live session
  // holding it makes this one read-only until takeover/expiry.
  const releaseCurrentLock = useCallback(async () => {
    const held = lockRef.current;
    lockRef.current = null;
    setLockMode(null);
    if (held && held.mode === 'editor' && !isDesktopApp) {
      try {
        await releasePatientLock(held.patientId, lockHolderId());
      } catch {
        // Lease expires on its own; releasing is best-effort.
      }
    }
  }, []);

  const acquireLock = useCallback(async (patientId: string) => {
    if (isDesktopApp) {
      lockRef.current = { patientId, mode: 'editor' };
      setLockMode('editor');
      return;
    }
    try {
      await acquirePatientLock(patientId, lockHolderId());
      lockRef.current = { patientId, mode: 'editor' };
      setLockMode('editor');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PATIENT_LOCKED') {
        lockRef.current = { patientId, mode: 'readonly' };
        setLockMode('readonly');
      } else {
        // Lock service unreachable: fall back to optimistic-lock only.
        lockRef.current = { patientId, mode: 'editor' };
        setLockMode('editor');
      }
    }
  }, []);

  // Another session force-took-over (or otherwise now holds) the lease:
  // flip this session to read-only and tell the user explicitly, once.
  const flipToReadOnlyAfterTakeover = useCallback(
    (patientId: string) => {
      if (lockRef.current?.patientId !== patientId || lockRef.current.mode !== 'editor') {
        return;
      }
      lockRef.current = { patientId, mode: 'readonly' };
      setLockMode('readonly');
      setLockLost(true);
      modal.warning({
        title: '编辑已被其他设备接管',
        content:
          '该患者已由其他设备强制接管编辑，当前设备已转为只读。如有未保存的修改，将无法继续保存；重新加载可查看最新内容。',
        okText: '知道了',
      });
    },
    [modal]
  );

  const loadChartDetail = useCallback(
    async (chartId: string) => {
      setLoadingChart(true);
      try {
        const detail = await fetchChart(chartId);
        const normalized = buildChartData(detail.data);
        const inputs: PraInputs = {
          boneLossPercent: detail.bone_loss_percent,
          smoking: detail.smoking ?? '',
          smokingCigsPerDay: detail.smoking_cigs_per_day ?? null,
          systemic: detail.systemic ?? '',
          hba1c: detail.hba1c ?? null,
        };
        const items = autoRevealDataItems(detail.visible_items, normalized);
        snapshotRef.current = {
          data: normalized,
          boneLossPercent: inputs.boneLossPercent,
          smoking: inputs.smoking,
          smokingCigsPerDay: inputs.smokingCigsPerDay ?? null,
          systemic: inputs.systemic,
          hba1c: inputs.hba1c ?? null,
          chartDate: detail.chart_date,
          visibleItems: items,
        };
        versionRef.current = detail.version ?? 1;
        latestChartDataRef.current = normalized;
        chartDateRef.current = detail.chart_date;
        praInputsRef.current = inputs;
        visibleItemsRef.current = items;
        pendingSyncDataRef.current = null;
        auditSourceRef.current = undefined;
        dslMetaRef.current = undefined;
        qrUndoMetaRef.current = null;
        setQrUndoMeta(null);
        setDslOpen(false);
        setPraInputOpen(false);
        historyClear({
          data: normalized,
          chartDate: detail.chart_date,
          pra: inputs,
          visibleItems: items,
        });
        setCurrentChartData(normalized);
        setVisibleItems(items);
        setPraInputs(inputs);
        setChartDate(detail.chart_date);
        setFloatPanel(null);
        setActiveChart({ ...detail, data: normalized });
        setRemoteUpdateNotice(null);
        setMergedPreviewSources((prev) => ({
          ...prev,
          [detail.id]: {
            id: detail.id,
            chart_date: detail.chart_date,
            created_at: detail.created_at,
            updated_at: detail.updated_at,
            data: normalized,
            bone_loss_percent: inputs.boneLossPercent,
            smoking: inputs.smoking,
            smoking_cigs_per_day: inputs.smokingCigsPerDay ?? null,
            systemic: inputs.systemic,
            hba1c: inputs.hba1c ?? null,
            visible_items: detail.visible_items,
          },
        }));
        return { ...detail, data: normalized };
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载牙周检查表失败');
        return null;
      } finally {
        setLoadingChart(false);
      }
    },
    [historyClear, message, setDslOpen]
  );

  const autoSave = useAutoSave<ChartSnapshot, ChartUpdatePayload>({
    resourceKey: activeChart?.id ?? null,
    getSnapshot: () => snapshotRef.current,
    buildDiff: (baseline, current) => {
      const diff: ChartUpdatePayload = {};
      if (!sameChartValue(baseline.data, current.data)) {
        diff.data = current.data;
      }
      if (baseline.boneLossPercent !== current.boneLossPercent) {
        diff.bone_loss_percent = current.boneLossPercent;
      }
      if (baseline.smoking !== current.smoking) diff.smoking = current.smoking;
      if (baseline.smokingCigsPerDay !== current.smokingCigsPerDay) {
        diff.smoking_cigs_per_day = current.smokingCigsPerDay;
      }
      if (baseline.systemic !== current.systemic) diff.systemic = current.systemic;
      if (baseline.hba1c !== current.hba1c) {
        diff.hba1c = current.hba1c;
      }
      if (baseline.chartDate !== current.chartDate) diff.chart_date = current.chartDate;
      if (!sameChartValue(baseline.visibleItems, current.visibleItems)) {
        diff.visible_items = isDefaultVisibleItems(current.visibleItems)
          ? null
          : current.visibleItems;
      }
      return Object.keys(diff).length > 0 ? diff : null;
    },
    save: async (diff) => {
      const chartId = activeChart?.id;
      if (!chartId) throw new Error('无活动检查表');
      let updated;
      try {
        updated = await updateChart(chartId, {
          ...diff,
          expected_version: versionRef.current,
          lock_holder_id: isDesktopApp ? undefined : lockHolderId(),
          audit_source: auditSourceRef.current,
          dsl_meta: dslMetaRef.current,
          force_overwrite: forceOverwriteRef.current || undefined,
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          auditSourceRef.current = undefined;
          dslMetaRef.current = undefined;
        }
        throw err;
      }
      auditSourceRef.current = undefined;
      dslMetaRef.current = undefined;
      forceOverwriteRef.current = false;
      versionRef.current = updated.version ?? versionRef.current + 1;
      const syncedData = resolveSyncedChartData({
        savedChartId: chartId,
        activeChartId: activeChartRef.current?.id,
        latestChartData: latestChartDataRef.current,
        serverData: updated.data,
      });
      setActiveChart((prev) =>
        prev && prev.id === chartId ? { ...prev, ...updated, data: syncedData } : prev
      );
      setLatestChart((prev) =>
        prev && prev.id === chartId ? { ...prev, ...updated, data: syncedData } : prev
      );
      setActivePatient((prev) =>
        prev
          ? {
              ...prev,
              charts: prev.charts.map((c) =>
                c.id === chartId
                  ? { ...c, chart_date: updated.chart_date, version: updated.version }
                  : c
              ),
            }
          : prev
      );
      setSavedToken((t) => t + 1);
      if (shouldInvalidateStatsOnAutoSave(tabRef.current)) {
        statsKeyRef.current = '';
      }
      setRemoteUpdateNotice(null);
      setMergedPreviewSources((prev) => {
        const existing = prev[chartId];
        if (!existing) return prev;
        return {
          ...prev,
          [chartId]: {
            ...existing,
            chart_date: updated.chart_date,
            updated_at: updated.updated_at,
            data: latestChartDataRef.current,
            bone_loss_percent: praInputsRef.current.boneLossPercent,
            smoking: praInputsRef.current.smoking,
            smoking_cigs_per_day: praInputsRef.current.smokingCigsPerDay ?? null,
            systemic: praInputsRef.current.systemic,
            hba1c: praInputsRef.current.hba1c ?? null,
            visible_items: isDefaultVisibleItems(visibleItemsRef.current)
              ? null
              : visibleItemsRef.current,
          },
        };
      });
      return {};
    },
  });
  // Feed every draft change into the auto-saver.
  useEffect(() => {
    if (!activeChart || readOnly || activeMergedViewId) return;
    snapshotRef.current = {
      data: latestChartDataRef.current,
      boneLossPercent: praInputs.boneLossPercent,
      smoking: praInputs.smoking,
      smokingCigsPerDay: praInputs.smokingCigsPerDay ?? null,
      systemic: praInputs.systemic,
      hba1c: praInputs.hba1c ?? null,
      chartDate,
      visibleItems,
    };
    autoSave.update();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChart?.id, activeMergedViewId, chartDate, praInputs, readOnly, visibleItems]);

  // Heartbeat while holding the edit lock. A 409 only means our lease is
  // gone (expired while the tab was backgrounded/asleep, or taken over);
  // re-acquire first: success = nobody else holds it, stay editor silently.
  // Only a conflicting re-acquire means another session is editing.
  useEffect(() => {
    if (isDesktopApp || lockMode !== 'editor' || !activePatient) return;
    const patientId = activePatient.id;
    const stillEditing = () =>
      lockRef.current?.patientId === patientId && lockRef.current.mode === 'editor';
    const renew = () => {
      if (lockRenewRef.current?.patientId === patientId) return;
      const promise = (async () => {
        try {
          await heartbeatPatientLock(patientId, lockHolderId());
          return;
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 409)) return;
        }
        try {
          await acquirePatientLock(patientId, lockHolderId());
          if (!stillEditing()) {
            // Switched patient mid-flight: don't keep the old lock.
            releasePatientLock(patientId, lockHolderId()).catch(() => undefined);
          }
        } catch (err) {
          if (
            err instanceof ApiError &&
            (err.code === 'PATIENT_LOCKED' || err.status === 409) &&
            stillEditing()
          ) {
            flipToReadOnlyAfterTakeover(patientId);
          }
          // Network/other errors: keep editing, next heartbeat retries.
        }
      })();
      lockRenewRef.current = { patientId, promise };
      void promise.finally(() => {
        if (lockRenewRef.current?.promise === promise) lockRenewRef.current = null;
      });
    };
    const timer = window.setInterval(renew, 10000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') renew();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', renew);
    window.addEventListener('online', renew);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', renew);
      window.removeEventListener('online', renew);
    };
  }, [activePatient, flipToReadOnlyAfterTakeover, lockMode]);

  // A save refused with PATIENT_LOCKED means another session took over
  // between heartbeats: flip to read-only right away instead of showing
  // the version-conflict force-overwrite path.
  useEffect(() => {
    if (isDesktopApp || lockMode !== 'editor' || !activePatient) return;
    const err = autoSave.error;
    if (err instanceof ApiError && err.code === 'PATIENT_LOCKED') {
      flipToReadOnlyAfterTakeover(activePatient.id);
    }
  }, [activePatient, autoSave.error, flipToReadOnlyAfterTakeover, lockMode]);

  const autoSaveRef = useRef(autoSave);
  useEffect(() => {
    autoSaveRef.current = autoSave;
  });

  useEffect(() => {
    if (lockMode === 'editor') setLockLost(false);
  }, [lockMode, activePatient?.id]);

  const handleVoiceChartCommit = useCallback(
    (nextChart: ChartData) => {
      if (!activeChart || activeMergedViewIdRef.current || readOnly) return;
      const normalized = buildChartData(nextChart, { legacyZeroBlank: false });
      auditSourceRef.current = 'voice_dsl';
      dslMetaRef.current = {
        dsl_version: 2,
        dsl_source: 'voice',
      };
      latestChartDataRef.current = normalized;
      statsKeyRef.current = '';
      setCurrentChartData(normalized);
      setActiveChart((prev) => (prev ? { ...prev, data: normalized } : null));
      historyPush({
        data: normalized,
        chartDate: chartDateRef.current,
        pra: praInputsRef.current,
        visibleItems: visibleItemsRef.current,
      });
      setSyncData((prev) => ({ data: normalized, token: (prev?.token ?? 0) + 1 }));
      snapshotRef.current = {
        data: normalized,
        boneLossPercent: praInputsRef.current.boneLossPercent,
        smoking: praInputsRef.current.smoking,
        smokingCigsPerDay: praInputsRef.current.smokingCigsPerDay ?? null,
        systemic: praInputsRef.current.systemic,
        hba1c: praInputsRef.current.hba1c ?? null,
        chartDate: chartDateRef.current,
        visibleItems: visibleItemsRef.current,
      };
      autoSaveRef.current.update();
    },
    [activeChart, historyPush, readOnly]
  );

  const voiceSaveStatusLabel =
    autoSave.status === 'saving'
      ? '保存中'
      : autoSave.status === 'saved'
        ? '已保存'
        : autoSave.status === 'dirty'
          ? '待保存'
          : autoSave.status === 'error'
            ? '保存失败'
            : autoSave.status === 'conflict'
              ? '版本冲突'
              : '';

  const voiceFeatureAvailable = VOICE_FEATURE_ENABLED && Boolean(voiceContext?.available);
  // Desktop runtime config is already loaded before App mounts, so both flags
  // are known immediately. Web keeps the runtime enabled when the build flag is
  // on so async whitelist checks can flip `voiceContext.available` to true.
  const voiceRuntimeEnabled =
    VOICE_FEATURE_ENABLED && (!isDesktopApp || Boolean(voiceContext?.available));

  const voice = useWorkbenchVoice({
    available: voiceFeatureAvailable,
    runtimeEnabled: voiceRuntimeEnabled,
    userId: voiceContext?.userId ?? null,
    hasChart: Boolean(activeChart),
    isMergedView: isMergedViewActive,
    lockMode,
    lockLost,
    editPermission: true, // TODO: wire account-level edit permission when a backend source exists
    chartId: activeChart && !isMergedViewActive ? activeChart.id : null,
    latestChartDataRef,
    committedChart: currentChartData,
    saveStatusLabel: voiceSaveStatusLabel,
    createWebAsrRuntime: voiceRuntimeEnabled
      ? () =>
          new CompositeBrowserAsrRuntime({
            capture: new WebAudioCaptureAdapter(),
            transport: new WebRelayAsrTransport(),
          })
      : undefined,
    onCommitChart: handleVoiceChartCommit,
    onFlushSave: () => {
      if (!readOnly && autoSaveRef.current.hasUnsavedChanges()) {
        void autoSaveRef.current.flushNow();
      }
    },
    onBeforePanelOpen: () => {
      setCurrentChartData(latestChartDataRef.current);
      if (dslOpenRef.current) {
        setDslOpen(false);
      }
      if (statsOpenRef.current || praOpenRef.current) {
        setStatsOpen(false);
        setPraOpen(false);
      }
    },
  });

  const isVoiceDockVisible =
    tab === 'chart' &&
    voice.available &&
    voice.panelOpen &&
    Boolean(activeChart) &&
    !isMergedViewActive &&
    !readOnly;
  const isDslDockVisible =
    tab === 'chart' &&
    dslOpen &&
    !isVoiceDockVisible &&
    Boolean(activeChart) &&
    !isMergedViewActive &&
    !readOnly;
  const isInsightsDockVisible =
    tab === 'chart' &&
    hasInsightsDockOpen({ statsOpen, praOpen }) &&
    !isVoiceDockVisible &&
    !isDslDockVisible &&
    (Boolean(activeChart) || isMergedViewActive);
  const anyDockOpen = isVoiceDockVisible || isDslDockVisible || isInsightsDockVisible;

  const { collapsed: dateListCollapsed, expandManually: expandDateListManually } =
    useDateListAutoCollapse({
      dockOpen: anyDockOpen,
      isWide: isWideDock,
      selectMode: chartSelectMode,
    });

  const openDslDock = useCallback(() => {
    if (voice.panelOpen) {
      voice.closeVoicePanel();
    }
    if (statsOpenRef.current || praOpenRef.current) {
      setStatsOpen(false);
      setPraOpen(false);
    }
    setCurrentChartData(latestChartDataRef.current);
    setDslOpen(true);
  }, [voice]);

  const toggleDslDock = useCallback(() => {
    if (dslOpenRef.current) {
      setDslOpen(false);
      return;
    }
    openDslDock();
  }, [openDslDock]);

  const applyDockTransition = useCallback(
    (
      transition: (prev: {
        voiceOpen: boolean;
        dslOpen: boolean;
        statsOpen: boolean;
        praOpen: boolean;
      }) => {
        voiceOpen: boolean;
        dslOpen: boolean;
        statsOpen: boolean;
        praOpen: boolean;
      },
      noticeOnVoiceClose?: string,
    ) => {
      const wasVoiceOpen = voice.panelOpen;
      const prev = {
        voiceOpen: wasVoiceOpen,
        dslOpen: dslOpenRef.current,
        statsOpen: statsOpenRef.current,
        praOpen: praOpenRef.current,
      };
      const next = transition(prev);
      if (wasVoiceOpen && !next.voiceOpen) {
        voice.closeVoicePanel();
        if (noticeOnVoiceClose) {
          message.info(noticeOnVoiceClose);
        }
      }
      if (prev.dslOpen !== next.dslOpen) {
        setDslOpen(next.dslOpen);
      }
      if (next.statsOpen !== prev.statsOpen || next.praOpen !== prev.praOpen) {
        if ((next.statsOpen && !prev.statsOpen) || (next.praOpen && !prev.praOpen)) {
          setCurrentChartData(latestChartDataRef.current);
        }
        setStatsOpen(next.statsOpen);
        setPraOpen(next.praOpen);
      }
    },
    [message, voice],
  );

  const handleToggleStatsDock = useCallback(() => {
    applyDockTransition(
      (prev) => toggleStatsDock(prev, { voiceAvailable: voice.available, dslDockMode: true }),
      voice.available ? '已收起语音录入并打开统计' : undefined,
    );
  }, [applyDockTransition, voice.available]);

  const handleTogglePraDock = useCallback(() => {
    applyDockTransition(
      (prev) => togglePraDock(prev, { voiceAvailable: voice.available, dslDockMode: true }),
      voice.available ? '已收起语音录入并打开 PRA风险评估' : undefined,
    );
  }, [applyDockTransition, voice.available]);

  const handleOpenPraDock = useCallback(() => {
    applyDockTransition(
      (prev) => openPraDock(prev, { voiceAvailable: voice.available, dslDockMode: true }),
      voice.available ? '已收起语音录入并打开 PRA风险评估' : undefined,
    );
  }, [applyDockTransition, voice.available]);

  const handleCloseStatsDock = useCallback(() => {
    applyDockTransition((prev) => closeStatsDock(prev));
  }, [applyDockTransition]);

  const handleClosePraDock = useCallback(() => {
    applyDockTransition((prev) => closePraDock(prev));
  }, [applyDockTransition]);

  // Warn on close with unsaved changes; release the lock best-effort.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (autoSave.hasUnsavedChanges()) {
        e.preventDefault();
      }
      const held = lockRef.current;
      if (held && held.mode === 'editor' && !isDesktopApp) {
        releasePatientLockBeacon(held.patientId, lockHolderId());
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const clearActiveChartState = useCallback(() => {
    const blankData = createDefaultChartData();
    const blankPra: PraInputs = {
      boneLossPercent: null,
      smoking: '',
      smokingCigsPerDay: null,
      systemic: '',
      hba1c: null,
    };
    const blankItems: PerioItem[] = [...DEFAULT_PERIO_ITEMS];
    snapshotRef.current = null;
    latestChartDataRef.current = blankData;
    chartDateRef.current = '';
    praInputsRef.current = blankPra;
    visibleItemsRef.current = blankItems;
    pendingSyncDataRef.current = null;
    auditSourceRef.current = undefined;
    dslMetaRef.current = undefined;
    setActiveChart(null);
    setChartDate('');
    setCurrentChartData(blankData);
    setPraInputs(blankPra);
    setVisibleItems(blankItems);
    setSyncData(undefined);
    setFloatPanel(null);
    setStatsOpen(false);
    setPraOpen(false);
    setPraInputOpen(false);
    setDslOpen(false);
    qrUndoMetaRef.current = null;
    setQrUndoMeta(null);
    historyClear({
      data: blankData,
      chartDate: '',
      pra: blankPra,
      visibleItems: blankItems,
    });
  }, [historyClear, setDslOpen]);

  const openPatient = useCallback(
    async (
      patientId: string,
      preferredChartId?: string,
      targetTab: PatientTab = 'chart',
      entryMode?: OpenPatientMode,
    ) => {
      try {
        if (lockRef.current && lockRef.current.patientId !== patientId) {
          await releaseCurrentLock();
        }
        const detail = await fetchPatient(patientId);
        const switchingPatient = activePatientRef.current?.id !== patientId;
        if (switchingPatient) {
          setChartSelectMode(false);
          setSelectedChartIds([]);
          setActiveMergedViewId(null);
          setMergeModalState(null);
          clearActiveChartState();
        }
        // Load persisted merged views before showing the patient so the
        // date list never flashes source charts as unmerged.
        await loadMergedViewsForPatient(patientId);
        setActivePatient(detail);
        await acquireLock(patientId);
        setDraft({
          name: detail.name,
          record_no: detail.record_no,
          gender: detail.gender,
          birth_date: detail.birth_date,
          phone: detail.phone || '',
          id_card: detail.id_card || '',
        });
        setView('patient');
        setTab(targetTab);
        statsKeyRef.current = '';
        const mode: OpenPatientMode = entryMode ?? (preferredChartId ? 'explicit' : 'enter');
        const currentChartId = !switchingPatient ? activeChartRef.current?.id ?? null : null;
        const targetId = resolveOpenChartTarget(mode, detail.charts, {
          preferredChartId,
          currentChartId: preferredChartId ?? currentChartId,
        });
        if (targetId) {
          const loaded = await loadChartDetail(targetId);
          if (detail.charts[0].id === targetId) {
            setLatestChart(loaded);
          } else {
            const latest = await fetchChart(detail.charts[0].id);
            setLatestChart({ ...latest, data: buildChartData(latest.data) });
          }
        } else {
          clearActiveChartState();
          if (detail.charts.length > 0) {
            const latest = await fetchChart(detail.charts[0].id);
            setLatestChart({ ...latest, data: buildChartData(latest.data) });
          } else {
            setLatestChart(null);
          }
        }
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载患者信息失败');
      }
    },
    [
      acquireLock,
      clearActiveChartState,
      loadChartDetail,
      loadMergedViewsForPatient,
      message,
      releaseCurrentLock,
      setMergeModalState,
    ]
  );

  /** Flush pending auto-save before leaving; block on failure. */
  const guardLeave = useCallback(
    async (action: () => void | Promise<void>) => {
      if (autoSave.hasUnsavedChanges()) {
        const ok = await autoSave.flushNow();
        if (!ok) {
          modal.confirm({
            title: '检查表保存失败',
            content: '未保存的修改将丢失，确定继续吗？',
            okText: '丢弃并继续',
            okButtonProps: { danger: true },
            cancelText: '返回编辑',
            onOk: () => action(),
          });
          return;
        }
      }
      await action();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [modal]
  );

  // Register desktop sync data-change and conflict-navigation handlers.
  // Never runs on web (onRegisterSyncCallbacks is undefined when !isDesktopApp).
  useEffect(() => {
    if (!isDesktopApp || !onRegisterSyncCallbacks) return;

    const handleDataChanged = (info: SyncDataChangedInfo) => {
      void loadFirstPage(searchQueryRef.current);

      if (info?.source === 'rebind' || info?.source === 'preflight_reset') {
        setActivePatient(null);
        setActiveChart(null);
        setLatestChart(null);
        setChartDate('');
        setMergedViewsByPatient({});
        setActiveMergedViewId(null);
        setMergeModalState(null);
        setRemoteUpdateNotice(null);
        setView('home');
        return;
      }

      const currentPatient = activePatientRef.current;
      if (viewRef.current !== 'patient' || !currentPatient) return;

      void (async () => {
        try {
          const fresh = await fetchPatient(currentPatient.id);
          // User navigated away while fetching.
          if (activePatientRef.current?.id !== currentPatient.id) return;

          const currentChart = activeChartRef.current;
          const patientChanged =
            fresh.version !== currentPatient.version ||
            fresh.updated_at !== currentPatient.updated_at;
          const prevChartSig = currentPatient.charts
            .map((c) => `${c.id}:${c.version}:${c.updated_at}`)
            .join('|');
          const nextChartSig = fresh.charts
            .map((c) => `${c.id}:${c.version}:${c.updated_at}`)
            .join('|');
          const chartsChanged = prevChartSig !== nextChartSig;
          // Merged views can change on another device without touching
          // the patient row or any chart; always refresh them too.
          const prevMergedSig = (mergedViewsByPatientRef.current[currentPatient.id] ?? [])
            .map((v) => `${v.id}:${v.version ?? ''}:${v.displayDate}:${v.strategy}:${v.sourceIds.join(',')}`)
            .join('|');
          const freshMerged = await loadMergedViewsForPatient(currentPatient.id);
          if (activePatientRef.current?.id !== currentPatient.id) return;
          const mergedChanged =
            freshMerged !== null &&
            freshMerged
              .map((v) => `${v.id}:${v.version ?? ''}:${v.displayDate}:${v.strategy}:${v.sourceIds.join(',')}`)
              .join('|') !== prevMergedSig;
          if (!patientChanged && !chartsChanged) {
            if (mergedChanged) {
              statsKeyRef.current = '';
              message.info('合并视图有更新，已刷新');
            }
            return;
          }

          if (autoSaveRef.current.hasUnsavedChanges()) {
            // Keep active draft & chart untouched while editing; update sidebar list
            // so newly saved conflict copies appear right away.
            setActivePatient((prev) =>
              prev && prev.id === fresh.id ? { ...prev, charts: fresh.charts } : prev
            );
            setRemoteUpdateNotice(
              '服务器有更新，当前正在编辑检查表，已保留本地未保存修改；请保存或切换后再刷新。'
            );
            return;
          }

          setActivePatient(fresh);
          if (patientChanged) {
            setDraft({
              name: fresh.name,
              record_no: fresh.record_no,
              gender: fresh.gender,
              birth_date: fresh.birth_date,
              phone: fresh.phone || '',
              id_card: fresh.id_card || '',
            });
          }

          const freshCurrentChart = currentChart
            ? fresh.charts.find((c) => c.id === currentChart.id)
            : undefined;
          if (
            currentChart &&
            freshCurrentChart &&
            (freshCurrentChart.version !== currentChart.version ||
              freshCurrentChart.updated_at !== currentChart.updated_at)
          ) {
            await loadChartDetail(currentChart.id);
          } else if (currentChart && !freshCurrentChart) {
            clearActiveChartState();
          }
          if (fresh.charts.length > 0) {
            const latestSummary = fresh.charts[0];
            const latestDetail = await fetchChart(latestSummary.id).catch(() => null);
            if (latestDetail && activePatientRef.current?.id === fresh.id) {
              setLatestChart({ ...latestDetail, data: buildChartData(latestDetail.data) });
            }
          } else {
            setLatestChart(null);
          }
          setRemoteUpdateNotice(null);
          message.info('服务器有更新，已刷新当前患者数据');
        } catch {
          if (activePatientRef.current?.id !== currentPatient.id) return;
          if (autoSaveRef.current.hasUnsavedChanges()) {
            setRemoteUpdateNotice('当前患者可能已被远端删除，请先备份或保存本地修改。');
            return;
          }
          message.warning('当前患者已被远端删除，已返回患者列表');
          setActivePatient(null);
          setActiveChart(null);
          setLatestChart(null);
          setRemoteUpdateNotice(null);
          setView('home');
        }
      })();
    };

    const handleNavigateConflict = async (
      conflict: SyncConflictItem,
      target: 'original' | 'copy'
    ) => {
      if (conflict.entity_type === 'app_setting') {
        message.info('该冲突属于显示偏好设置，已采用最新设置');
        return;
      }
      if (conflict.entity_type === 'patient') {
        const patientId = conflict.patient_id || conflict.entity_id;
        if (!patientId) {
          message.warning('未找到对应患者记录');
          return;
        }
        try {
          await fetchPatient(patientId);
        } catch {
          message.warning('未找到对应患者记录（可能已被删除）');
          return;
        }
        await guardLeave(() => openPatient(patientId, undefined, 'basic', 'enter'));
        return;
      }

      const patientId = conflict.patient_id;
      const targetChartId = target === 'copy' ? conflict.copy_entity_id : conflict.entity_id;
      if (!patientId || !targetChartId) {
        message.warning(
          target === 'copy' ? '未找到对应的冲突副本' : '未找到对应的原检查表'
        );
        return;
      }
      try {
        const detail = await fetchPatient(patientId);
        if (!detail.charts.some((c) => c.id === targetChartId)) {
          message.warning(
            target === 'copy'
              ? '未找到对应的冲突副本（可能已被删除）'
              : '未找到对应的原检查表（可能已被删除）'
          );
          return;
        }
      } catch {
        message.warning('未找到所属患者（可能已被删除）');
        return;
      }
      await guardLeave(async () => {
        await openPatient(patientId, targetChartId, 'chart', 'explicit');
        // Land on the conflict chart itself, not a merged overlay.
        setActiveMergedViewId(null);
      });
    };

    onRegisterSyncCallbacks({
      onDataChanged: handleDataChanged,
      onNavigateConflict: handleNavigateConflict,
    });
    return () => {
      onRegisterSyncCallbacks(null);
    };
  }, [clearActiveChartState, guardLeave, loadChartDetail, loadFirstPage, loadMergedViewsForPatient, message, onRegisterSyncCallbacks, openPatient]);

  // Hospital-queue deep link (desktop only): look the card number up as
  // record_no; open the patient on an exact match, otherwise pop the
  // create dialog prefilled for the doctor to confirm. Runs on mount
  // for cold-start / pre-login clicks (pending request) and live while
  // the app is already open.
  const handleHospitalOpen = useCallback(
    async (request: HospitalOpenRequest) => {
      await guardLeave(async () => {
        if (request.card) {
          try {
            const page = await fetchPatientsPage(request.card, 20, 0);
            const hit = page.items.find((item) => item.record_no === request.card);
            if (hit) {
              await openPatient(hit.id, undefined, 'chart', 'enter');
              return;
            }
          } catch (err) {
            message.error(err instanceof Error ? err.message : '按卡号查找患者失败');
            return;
          }
        }
        setPatientModal({
          open: true,
          mode: 'create',
          initial: {
            name: request.name,
            record_no: request.card,
            gender: request.gender,
            birth_date: '',
            phone: request.phone,
            id_card: request.idCard,
          },
        });
        if (!request.card) {
          message.info('未取到卡号，请在新建患者中手填病历号');
        }
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [message, openPatient]
  );

  useEffect(() => {
    if (!isDesktopApp) return;
    let cancelled = false;
    void consumePendingHospitalOpen()
      .then((request) => {
        if (!cancelled && request) void handleHospitalOpen(request);
      })
      .catch(() => {});
    const unsubscribe = onHospitalOpenPatient((request) => {
      // Clear the pending copy so a later remount does not replay it.
      void consumePendingHospitalOpen().catch(() => {});
      void handleHospitalOpen(request);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [handleHospitalOpen]);

  const handlePatientModalSubmit = async (values: PatientPayload) => {
    if (patientModal.mode === 'create') {
      const created = await createPatient(values);
      const chart = await createPatientChart(created.id, {
        chart_date: getLocalTodayDate(),
        data: createDefaultChartData(),
        visible_items: defaultEntryItemsForNewChart(),
        lock_holder_id: isDesktopApp ? undefined : lockHolderId(),
      });
      setPatientModal({ open: false, mode: 'create' });
      message.success(`患者已保存，病历号 ${created.record_no}`);
      void loadFirstPage(searchQuery);
      await openPatient(created.id, chart.id, 'chart', 'explicit');
    } else if (activePatient) {
      let updated;
      try {
        updated = await updatePatient(activePatient.id, {
          ...values,
          expected_version: activePatient.version,
          lock_holder_id: isDesktopApp ? undefined : lockHolderId(),
        });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
          const fresh = await fetchPatient(activePatient.id);
          setActivePatient(fresh);
          setDraft({
            name: fresh.name,
            record_no: fresh.record_no,
            gender: fresh.gender,
            birth_date: fresh.birth_date,
            phone: fresh.phone || '',
            id_card: fresh.id_card || '',
          });
          throw new Error('患者信息已被其他设备修改，已刷新为最新，请核对后重新保存', {
            cause: err,
          });
        }
        throw err;
      }
      setActivePatient(updated);
      setDraft({
        name: updated.name,
        record_no: updated.record_no,
        gender: updated.gender,
        birth_date: updated.birth_date,
        phone: updated.phone || '',
        id_card: updated.id_card || '',
      });
      setPatientModal({ open: false, mode: 'edit' });
      message.success('患者信息已保存');
      void loadFirstPage(searchQuery);
    }
  };


  const togglePatientSelected = (id: string) => {
    setSelectedPatientIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedPatientIds([]);
  };

  // Selection mode is entered by long-press (~500ms) or right-click on a
  // patient row; there is no visible 选择 button. The row that triggered
  // entry starts out selected.
  const enterSelectionMode = (id: string) => {
    setSelectionMode(true);
    setSelectedPatientIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  };

  const handleRowPointerDown = (id: string, e: React.PointerEvent) => {
    if (selectionMode || e.button !== 0) return;
    cancelLongPress();
    longPressStartRef.current = { x: e.clientX, y: e.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      longPressTriggeredRef.current = id;
      // Expire the click-suppression flag if no click follows the press.
      window.setTimeout(() => {
        if (longPressTriggeredRef.current === id) longPressTriggeredRef.current = null;
      }, 1000);
      enterSelectionMode(id);
    }, 500);
  };

  const handleRowPointerMove = (e: React.PointerEvent) => {
    const start = longPressStartRef.current;
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelLongPress();
  };

  const handleRowClick = (id: string) => {
    // The click that follows a long-press must not toggle/open the row.
    if (longPressTriggeredRef.current === id) {
      longPressTriggeredRef.current = null;
      return;
    }
    if (selectionMode) togglePatientSelected(id);
    else void guardLeave(() => openPatient(id, undefined, 'chart', 'enter'));
  };

  const handleRowContextMenu = (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    cancelLongPress();
    enterSelectionMode(id);
  };

  const resetExportModal = () => {
    setExportModalOpen(false);
    setExportPassphrase('');
    setExportPassphraseConfirm('');
    setExportEncryptPii(true);
    setExportCompressGzip(false);
  };

  const handleBatchExport = () => {
    if (!selectedPatientIds.length) return;
    setExportPassphrase('');
    setExportPassphraseConfirm('');
    setExportEncryptPii(true);
    setExportCompressGzip(false);
    setExportModalOpen(true);
  };

  const handleConfirmBatchExport = async () => {
    if (!selectedPatientIds.length) return;
    if (exportEncryptPii) {
      if (!exportPassphrase) {
        message.error('请输入隐私加密口令');
        return;
      }
      if (exportPassphrase.length < 6) {
        message.error('口令长度至少 6 位');
        return;
      }
      if (exportPassphrase !== exportPassphraseConfirm) {
        message.error('两次输入的口令不一致');
        return;
      }
    }
    const localPassphrase = exportEncryptPii ? exportPassphrase : undefined;
    const compress = exportCompressGzip;
    // Clear passphrase from React state immediately before async I/O.
    setExportPassphrase('');
    setExportPassphraseConfirm('');
    setBatchBusy(true);
    try {
      const pkg = await exportPatients(selectedPatientIds, {
        export_format: 'perio-pkg-v1',
        compressed: compress,
        pii_encrypted: Boolean(localPassphrase),
      });
      const encoded = await encodePerioPackage(pkg, {
        compact: true,
        source: isDesktopApp ? 'perio-chart/desktop' : 'perio-chart/web',
        passphrase: localPassphrase,
        compress,
      });
      const blob = new Blob([encoded.bytes as BlobPart], {
        type: compress ? 'application/gzip' : 'text/vnd.perio-chart.dsl;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      a.href = url;
      a.download = `perio-patients-${stamp}.${compress ? 'perio.gz' : 'perio'}`;
      a.click();
      URL.revokeObjectURL(url);
      setExportModalOpen(false);
      const mergedCount = pkg.patients.reduce(
        (sum, p) => sum + (p.merged_views?.length ?? 0),
        0,
      );
      message.success(
        `已导出 ${pkg.patients.length} 位患者${mergedCount > 0 ? `（含 ${mergedCount} 个合并视图）` : ''}（${encoded.encrypted ? '隐私已加密' : '明文'}${compress ? ' / gzip' : ''}）`,
      );
    } catch (err) {
      message.error(err instanceof Error ? err.message : '批量导出失败');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleImportFiles = async (fileList: FileList | File[]) => {
    const selected = Array.from(fileList);
    if (selected.length === 0) return;
    const sources: ImportSourceFile[] = await Promise.all(
      selected.map(async (file) => {
        try {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          const isGzip = bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
          const text = isGzip ? '' : new TextDecoder('utf-8').decode(bytes);
          return { name: file.name, text, bytes };
        } catch (err) {
          return {
            name: file.name,
            text: '',
            readError: err instanceof Error ? err.message : '读取失败',
          };
        }
      }),
    );
    const plan = await planImportBatchAsync(sources);
    setImportState({ plan, sources, passphrase: '', singleChartPatients: {} });
  };

  const handleReplanImport = async (opts?: {
    passphrase?: string;
    singleChartPatients?: Record<
      string,
      { record_no: string; name: string; gender?: 'male' | 'female' | ''; birth_date?: string }
    >;
  }) => {
    if (!importState) return;
    const nextPass = opts?.passphrase ?? importState.passphrase;
    const nextSingle = opts?.singleChartPatients ?? importState.singleChartPatients;
    setImportState((prev) => (prev ? { ...prev, decryptBusy: true } : prev));
    try {
      const plan = await planImportBatchAsync(importState.sources, {
        passphrase: nextPass || undefined,
        singleChartPatients: nextSingle,
      });
      setImportState((prev) =>
        prev
          ? {
              ...prev,
              plan,
              // Keep passphrase only if more decryption retries are needed; clear on full success.
              passphrase: plan.requiresPassphrase ? nextPass : '',
              singleChartPatients: nextSingle,
              decryptBusy: false,
            }
          : null,
      );
    } catch (err) {
      message.error(err instanceof Error ? err.message : '重新解析导入文件失败');
      setImportState((prev) => (prev ? { ...prev, decryptBusy: false } : prev));
    }
  };

  const executeImport = async (strategy: PatientImportConflictStrategy) => {
    if (!importState?.plan.package) return;
    const skippedFilesCount = importState.plan.failedFiles.length;
    setBatchBusy(true);
    try {
      const result = await importPatients(
        importState.plan.package,
        strategy,
        isDesktopApp ? undefined : lockHolderId(),
        importState.plan.auditMeta,
      );
      setImportConflict(null);
      setImportState(null);
      void loadFirstPage(searchQuery);
      modal.info({
        title: '批量导入完成',
        content: (
          <div>
            <p>
              新导入 {result.imported} 位，覆盖 {result.overwritten} 位，改号导入{' '}
              {result.renamed} 位，跳过 {result.skipped} 位，共 {result.charts} 张检查表。
            </p>
            {skippedFilesCount > 0 ? (
              <p style={{ color: '#cf1322', marginBottom: 8 }}>
                另有 {skippedFilesCount} 个文件解析失败，未纳入本次导入。
              </p>
            ) : null}
            {result.details.filter((d) => d.status !== 'imported').length ? (
              <ul style={{ paddingLeft: 18, marginBottom: 0 }}>
                {result.details
                  .filter((d) => d.status !== 'imported')
                  .map((d, i) => (
                    <li key={`${d.record_no}-${i}`}>
                      {d.record_no}：{d.message || (d.saved_record_no ? `已保存为 ${d.saved_record_no}` : d.status)}
                    </li>
                  ))}
              </ul>
            ) : null}
          </div>
        ),
        okText: '知道了',
      });
    } catch (err) {
      message.error(err instanceof Error ? err.message : '批量导入失败');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchImport = async () => {
    if (!importState?.plan.package) return;
    setBatchBusy(true);
    try {
      const conflicts: Array<{ record_no: string; name: string }> = [];
      for (const patient of importState.plan.package.patients) {
        if (!patient.record_no) continue;
        const page = await fetchPatientsPage(patient.record_no, 20, 0);
        if (page.items.some((item) => item.record_no === patient.record_no)) {
          conflicts.push({ record_no: patient.record_no, name: patient.name });
        }
      }
      if (conflicts.length > 0) {
        setImportConflict({ conflicts, strategy: 'rename' });
        return;
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '检查病历号失败');
      return;
    } finally {
      setBatchBusy(false);
    }
    await executeImport('skip');
  };

  const handleBatchDelete = () => {
    const selected = patients.filter((item) => selectedPatientIds.includes(item.id));
    const chartCount = selected.reduce((sum, item) => sum + item.chart_count, 0);
    const doDelete = async () => {
      setBatchBusy(true);
      try {
        const result = await deletePatientsBatch(selectedPatientIds, isDesktopApp ? undefined : lockHolderId());
        message.success(`已删除 ${result.deleted} 位患者（${result.charts} 张检查表）`);
        exitSelectionMode();
        void loadFirstPage(searchQuery);
      } catch (err) {
        message.error(err instanceof Error ? err.message : '批量删除失败');
      } finally {
        setBatchBusy(false);
      }
    };
    modal.confirm({
      title: `删除选中的 ${selected.length} 位患者？`,
      content: `将同时删除其全部 ${chartCount} 张牙周检查表。`,
      okText: '继续',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => {
        modal.confirm({
          title: '再次确认删除',
          content: '删除后患者档案与检查表均不可恢复，请确认已导出备份（如需保留）。',
          okText: '我已确认',
          okButtonProps: { danger: true },
          cancelText: '取消',
          onOk: () => {
            modal.confirm({
              title: '最后一次确认',
              content: `确定永久删除这 ${selected.length} 位患者吗？此操作不可撤销。`,
              okText: '确定删除',
              okButtonProps: { danger: true },
              cancelText: '取消',
              onOk: doDelete,
            });
          },
        });
      },
    });
  };

  const exitChartSelectMode = useCallback(() => {
    setChartSelectMode(false);
    setSelectedChartIds([]);
  }, []);

  const toggleChartSelected = useCallback(
    (chartId: string) => {
      if (mergedSourceIdSet.has(chartId)) return;
      setSelectedChartIds((prev) =>
        prev.includes(chartId) ? prev.filter((id) => id !== chartId) : [...prev, chartId],
      );
    },
    [mergedSourceIdSet],
  );

  const enterChartSelectMode = useCallback(
    (chartId: string) => {
      if (mergedSourceIdSet.has(chartId)) return;
      setChartSelectMode(true);
      setSelectedChartIds((prev) => (prev.includes(chartId) ? prev : [...prev, chartId]));
    },
    [mergedSourceIdSet],
  );

  const cancelChartLongPress = useCallback(() => {
    if (chartLongPressTimerRef.current !== null) {
      window.clearTimeout(chartLongPressTimerRef.current);
      chartLongPressTimerRef.current = null;
    }
    chartLongPressStartRef.current = null;
  }, []);

  const handleChartPointerDown = (chartId: string, e: React.PointerEvent) => {
    if (chartSelectMode || e.button !== 0 || mergedSourceIdSet.has(chartId)) return;
    cancelChartLongPress();
    chartLongPressStartRef.current = { x: e.clientX, y: e.clientY };
    chartLongPressTimerRef.current = window.setTimeout(() => {
      chartLongPressTimerRef.current = null;
      chartLongPressTriggeredRef.current = chartId;
      window.setTimeout(() => {
        if (chartLongPressTriggeredRef.current === chartId) {
          chartLongPressTriggeredRef.current = null;
        }
      }, 1000);
      enterChartSelectMode(chartId);
    }, 500);
  };

  const handleChartPointerMove = (e: React.PointerEvent) => {
    const start = chartLongPressStartRef.current;
    if (!start) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelChartLongPress();
  };

  const handleChartRowClick = (chartId: string) => {
    if (chartLongPressTriggeredRef.current === chartId) {
      chartLongPressTriggeredRef.current = null;
      return;
    }
    if (chartSelectMode) {
      if (!mergedSourceIdSet.has(chartId)) toggleChartSelected(chartId);
      return;
    }
    if (!activeMergedViewId && chartId === activeChart?.id) return;
    void guardLeave(async () => {
      setActiveMergedViewId(null);
      await loadChartDetail(chartId);
    });
  };

  const handleChartContextMenu = (chartId: string, e: React.MouseEvent) => {
    e.preventDefault();
    cancelChartLongPress();
    if (!mergedSourceIdSet.has(chartId)) enterChartSelectMode(chartId);
  };

  useEffect(() => {
    if (!chartSelectMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') exitChartSelectMode();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [chartSelectMode, exitChartSelectMode]);

  const openMergedView = useCallback(
    async (view: MergedView) => {
      setLoadingMerge(true);
      try {
        await loadMergeSourceDetails(view.sourceIds);
        syncActiveChartDraftToState();
        setActiveMergedViewId(view.id);
        setFloatPanel(null);
        setPraInputOpen(false);
        setDslOpen(false);
        if (voice.panelOpen) voice.closeVoicePanel();
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载合并视图失败');
      } finally {
        setLoadingMerge(false);
      }
    },
    [loadMergeSourceDetails, message, syncActiveChartDraftToState, voice],
  );

  // ---- merged-view persistence (optimistic + rollback on failure) -------
  // Optimistic temp views carry a `merged-temp-` id until the server
  // record replaces them; adjust/date/unmerge wait for that swap.
  const isTempMergedView = (view: MergedView) => view.id.startsWith('merged-temp-');
  const makeTempMergedViewId = () => `merged-temp-${createMergedViewId()}`;

  const getCachedMergedView = (patientId: string, viewId: string) =>
    (mergedViewsByPatientRef.current[patientId] ?? []).find((v) => v.id === viewId);

  const persistCreatedMergedView = (
    patientId: string,
    tempView: MergedView,
    onFailure?: () => void,
  ) => {
    void enqueueMergedMutation(tempView.id, async () => {
      try {
        const record = await createMergedView(patientId, {
          sourceIds: tempView.sourceIds,
          displayDate: tempView.displayDate,
          strategy: tempView.strategy,
          resolutions: tempView.resolutions,
          lockHolderId: mergedLockHolderId(),
        });
        const current = getCachedMergedView(patientId, tempView.id);
        const collapsed = current?.collapsed ?? tempView.collapsed;
        if (collapsed) saveMergedCollapsed(record.id, true);
        clearMergedCollapsed(tempView.id);
        replaceCachedMergedView(patientId, tempView.id, {
          ...mergedViewFromRecord(record),
          collapsed,
        });
        if (activeMergedViewIdRef.current === tempView.id) {
          setActiveMergedViewId(record.id);
        }
        statsKeyRef.current = '';
      } catch (err) {
        // Roll back the optimistic view; sources become selectable again.
        setMergedViewsByPatient((prev) => ({
          ...prev,
          [patientId]: (prev[patientId] ?? []).filter((v) => v.id !== tempView.id),
        }));
        clearMergedCollapsed(tempView.id);
        if (activeMergedViewIdRef.current === tempView.id) {
          setActiveMergedViewId(null);
        }
        statsKeyRef.current = '';
        message.error(
          err instanceof Error
            ? `合并保存失败，已回滚：${err.message}`
            : '合并保存失败，已回滚',
        );
        onFailure?.();
      }
    });
  };

  const persistMergedViewUpdate = (
    patientId: string,
    viewId: string,
    patch: { displayDate?: string; strategy?: MergeStrategy; resolutions?: Record<string, string> },
    rollback: () => void,
    failureLabel: string,
    onFailure?: () => void,
  ) => {
    void enqueueMergedMutation(viewId, async () => {
      try {
        const current = getCachedMergedView(patientId, viewId);
        const record = await updateMergedView(viewId, {
          ...patch,
          expectedVersion: current?.version,
          lockHolderId: mergedLockHolderId(),
          patientId,
        });
        const latest = getCachedMergedView(patientId, viewId);
        if (latest) {
          // Take id/version/sourceIds from the server, keep any newer
          // optimistic UI fields (a queued follow-up PATCH persists them).
          replaceCachedMergedView(patientId, viewId, {
            ...mergedViewFromRecord(record),
            collapsed: latest.collapsed,
            displayDate: latest.displayDate,
            strategy: latest.strategy,
            resolutions: latest.resolutions,
          });
        }
        statsKeyRef.current = '';
      } catch (err) {
        rollback();
        statsKeyRef.current = '';
        message.error(
          err instanceof Error
            ? `${failureLabel}，已回滚：${err.message}`
            : `${failureLabel}，已回滚`,
        );
        onFailure?.();
      }
    });
  };

  const guardMergedMutation = (view?: MergedView): boolean => {
    if (readOnly) {
      message.warning('该患者正在被其他设备编辑，当前为只读，不能修改合并视图');
      return false;
    }
    if (view && isTempMergedView(view)) {
      message.info('合并正在保存，请稍候');
      return false;
    }
    return true;
  };

  const handleStartMergeSelected = async () => {
    if (!activePatient || selectedChartIds.length < 2) return;
    if (!guardMergedMutation()) return;
    const patientId = activePatient.id;
    const selectedIds = [...selectedChartIds];
    await guardLeave(async () => {
      setLoadingMerge(true);
      try {
        const sources = await loadMergeSourceDetails(selectedIds);
        const derived = deriveMerge(sources, 'worst', {});
        if (derived.conflicts.length === 0) {
          const newView: MergedView = {
            id: makeTempMergedViewId(),
            patientId,
            sourceIds: derived.orderedSources.map((s) => s.id),
            displayDate: derived.defaultDisplayDate,
            collapsed: true,
            strategy: 'worst',
            resolutions: {},
          };
          setMergedViewsByPatient((prev) => ({
            ...prev,
            [patientId]: [...(prev[patientId] ?? []), newView],
          }));
          exitChartSelectMode();
          syncActiveChartDraftToState();
          setActiveMergedViewId(newView.id);
          setFloatPanel(null);
          setPraInputOpen(false);
          setDslOpen(false);
          if (voice.panelOpen) voice.closeVoicePanel();
          statsKeyRef.current = '';
          message.success(`无冲突，已直接合并 ${sources.length} 次检查`);
          persistCreatedMergedView(patientId, newView, () => {
            if (activePatientRef.current?.id === patientId) {
              setChartSelectMode(true);
              setSelectedChartIds(newView.sourceIds);
            }
          });
          return;
        }
        setMergeModalState({
          editingViewId: null,
          sources: derived.orderedSources,
          displayDate: derived.defaultDisplayDate,
          strategy: 'worst',
          resolutions: {},
        });
      } catch (err) {
        message.error(err instanceof Error ? err.message : '准备合并失败');
      } finally {
        setLoadingMerge(false);
      }
    });
  };

  const handleEditMergedView = async (view: MergedView) => {
    if (!guardMergedMutation(view)) return;
    setLoadingMerge(true);
    try {
      const sources = await loadMergeSourceDetails(view.sourceIds);
      const derived = deriveMerge(sources, view.strategy, view.resolutions);
      setMergeModalState({
        editingViewId: view.id,
        sources: derived.orderedSources,
        displayDate: view.displayDate,
        strategy: view.strategy,
        resolutions: view.resolutions,
      });
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载源检查失败');
    } finally {
      setLoadingMerge(false);
    }
  };

  const handleConfirmMergeModal = (result: {
    displayDate: string;
    strategy: MergeStrategy;
    resolutions: Record<string, string>;
  }) => {
    if (!activePatient || !mergeModalState) return;
    if (!guardMergedMutation()) return;
    const patientId = activePatient.id;
    const modalSnapshot = mergeModalState;
    if (modalSnapshot.editingViewId) {
      const editId = modalSnapshot.editingViewId;
      const previous = getCachedMergedView(patientId, editId);
      if (!previous || !guardMergedMutation(previous)) return;
      setMergedViewsByPatient((prev) => ({
        ...prev,
        [patientId]: (prev[patientId] ?? []).map((v) =>
          v.id === editId
            ? {
                ...v,
                displayDate: result.displayDate,
                strategy: result.strategy,
                resolutions: result.resolutions,
              }
            : v,
        ),
      }));
      syncActiveChartDraftToState();
      setActiveMergedViewId(editId);
      message.success('已更新合并设置');
      persistMergedViewUpdate(
        patientId,
        editId,
        {
          displayDate: result.displayDate,
          strategy: result.strategy,
          resolutions: result.resolutions,
        },
        () => {
          // Roll back only if nothing newer replaced the optimistic edit.
          const current = getCachedMergedView(patientId, editId);
          if (
            current &&
            current.displayDate === result.displayDate &&
            current.strategy === result.strategy &&
            JSON.stringify(current.resolutions) === JSON.stringify(result.resolutions)
          ) {
            replaceCachedMergedView(patientId, editId, {
              ...previous,
              collapsed: current.collapsed,
            });
          }
        },
        '合并设置保存失败',
        () => {
          // Reopen with the user's choices intact so they can retry.
          if (activePatientRef.current?.id === patientId) {
            setMergeModalState(modalSnapshot);
          }
        },
      );
    } else {
      const newView: MergedView = {
        id: makeTempMergedViewId(),
        patientId,
        sourceIds: modalSnapshot.sources.map((s) => s.id),
        displayDate: result.displayDate,
        collapsed: true,
        strategy: result.strategy,
        resolutions: result.resolutions,
      };
      setMergedViewsByPatient((prev) => ({
        ...prev,
        [patientId]: [...(prev[patientId] ?? []), newView],
      }));
      exitChartSelectMode();
      syncActiveChartDraftToState();
      setActiveMergedViewId(newView.id);
      setFloatPanel(null);
      setPraInputOpen(false);
      setDslOpen(false);
      if (voice.panelOpen) voice.closeVoicePanel();
      message.success(`已合并 ${newView.sourceIds.length} 次检查`);
      persistCreatedMergedView(patientId, newView, () => {
        if (activePatientRef.current?.id === patientId) {
          setChartSelectMode(true);
          setSelectedChartIds(newView.sourceIds);
          setMergeModalState(modalSnapshot);
        }
      });
    }
    statsKeyRef.current = '';
    setMergeModalState(null);
  };

  const handleToggleMergeCollapsed = (viewId: string) => {
    if (!activePatient) return;
    const current = getCachedMergedView(activePatient.id, viewId);
    if (!current) return;
    const nextCollapsed = !current.collapsed;
    // Fold state is local-only: localStorage by view id, never the API.
    saveMergedCollapsed(viewId, nextCollapsed);
    setMergedViewsByPatient((prev) => ({
      ...prev,
      [activePatient.id]: (prev[activePatient.id] ?? []).map((v) =>
        v.id === viewId ? { ...v, collapsed: nextCollapsed } : v,
      ),
    }));
  };

  const handleMergedDisplayDateChange = (view: MergedView, nextDisplayDate: string) => {
    if (!activePatient) return;
    const patientId = activePatient.id;
    const viewId = view.id;
    const previous = view;
    if (previous.displayDate === nextDisplayDate) return;
    if (!guardMergedMutation(previous)) return;
    setMergedViewsByPatient((prev) => ({
      ...prev,
      [patientId]: (prev[patientId] ?? []).map((v) =>
        v.id === viewId ? { ...v, displayDate: nextDisplayDate } : v,
      ),
    }));
    persistMergedViewUpdate(
      patientId,
      viewId,
      { displayDate: nextDisplayDate },
      () => {
        const current = getCachedMergedView(patientId, viewId);
        if (current && current.displayDate === nextDisplayDate) {
          replaceCachedMergedView(patientId, viewId, {
            ...current,
            displayDate: previous.displayDate,
          });
        }
      },
      '合并日期保存失败',
    );
  };

  const handleUnmergeView = (view: MergedView) => {
    if (!activePatient) return;
    if (!guardMergedMutation(view)) return;
    const patientId = activePatient.id;
    const list = mergedViewsByPatientRef.current[patientId] ?? [];
    const index = list.findIndex((v) => v.id === view.id);
    const wasActive = activeMergedViewId === view.id;
    setMergedViewsByPatient((prev) => ({
      ...prev,
      [patientId]: (prev[patientId] ?? []).filter((v) => v.id !== view.id),
    }));
    statsKeyRef.current = '';
    if (wasActive) {
      setActiveMergedViewId(null);
      const fallbackId = view.sourceIds.find((id) =>
        activePatient.charts.some((c) => c.id === id),
      );
      if (fallbackId) void loadChartDetail(fallbackId);
    }
    message.success('已取消合并，源检查已恢复');
    void enqueueMergedMutation(view.id, async () => {
      try {
        await deleteMergedView(view.id, {
          expectedVersion: view.version,
          lockHolderId: mergedLockHolderId(),
          patientId,
        });
        clearMergedCollapsed(view.id);
      } catch (err) {
        // Roll back: restore the view at its old position (and as the
        // active view, unless the user has moved on meanwhile).
        setMergedViewsByPatient((prev) => {
          const current = prev[patientId] ?? [];
          if (current.some((v) => v.id === view.id)) return prev;
          const next = [...current];
          next.splice(Math.min(Math.max(index, 0), next.length), 0, view);
          return { ...prev, [patientId]: next };
        });
        if (
          wasActive &&
          activePatientRef.current?.id === patientId &&
          !activeMergedViewIdRef.current
        ) {
          setActiveMergedViewId(view.id);
        }
        statsKeyRef.current = '';
        message.error(
          err instanceof Error
            ? `取消合并失败，已恢复合并视图：${err.message}`
            : '取消合并失败，已恢复合并视图',
        );
      }
    });
  };

  const buildCurrentPrintSheet = useCallback((): PrintSheetItem | null => {
    if (!activePatientRef.current) return null;
    if (activeMergedViewIdRef.current && activeMergedSheetRef.current) {
      return activeMergedSheetRef.current;
    }
    if (!activeChartRef.current) return null;
    return {
      chartDate: chartDateRef.current,
      data: latestChartDataRef.current,
      pra: praInputsRef.current,
      visibleItems: normalizeVisibleItems(visibleItemsRef.current),
    };
  }, []);

  // Lazy-mount PrintSheet only while printing (avoid keeping a second full
  // PerioChartBoard mounted in the DOM during charting). Supports Ctrl+P via
  // beforeprint/afterprint as well as toolbar Print buttons through the same
  // printSheets pipeline.
  useEffect(() => {
    const onBeforePrint = () => {
      flushSync(() => {
        if (!printSheetsRef.current) {
          const sheet = buildCurrentPrintSheet();
          if (sheet) {
            const nextSheets = [sheet];
            printSheetsRef.current = nextSheets;
            setPrintSheets(nextSheets);
          }
        }
        setPrintMounted(true);
      });
    };
    const onAfterPrint = () => {
      printSheetsRef.current = null;
      setPrintMounted(false);
      setPrintSheets(null);
    };
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [buildCurrentPrintSheet]);

  const runPrintSheets = useCallback(
    async (
      sheets: PrintSheetItem[],
      meta: PrintPreviewMeta,
      errorFallback: string,
    ): Promise<void> => {
      const seq = ++printSeqRef.current;
      printSheetsRef.current = sheets;
      setPrintSheets(sheets);
      setPrintMounted(true);
      const electronPrint = getElectronPrintAPI()?.printPreview;
      if (electronPrint) {
        try {
          await waitForPrintReady();
          await electronPrint(meta);
        } catch (err) {
          message.error(err instanceof Error ? err.message : errorFallback);
        } finally {
          if (printSeqRef.current === seq) {
            printSheetsRef.current = null;
            setPrintMounted(false);
            setPrintSheets(null);
          }
        }
      } else {
        meta.chartIds.forEach((id) => {
          void recordChartAuditEvent(id, 'print').catch(() => undefined);
        });
        await waitForPrintReady();
        window.print();
      }
    },
    [message],
  );

  const handlePrintSingle = useCallback(() => {
    const sheet = buildCurrentPrintSheet();
    if (!sheet) return;
    const chartIds =
      !activeMergedViewIdRef.current && activeChartRef.current
        ? [activeChartRef.current.id]
        : [];
    void runPrintSheets(
      [sheet],
      { chartIds, mode: 'single' },
      '打开打印预览失败',
    );
  }, [buildCurrentPrintSheet, runPrintSheets]);

  const handlePrintAll = async () => {
    if (!activePatient || displayChartList.length === 0) return;
    try {
      if (!readOnly && !activeMergedViewId && autoSave.hasUnsavedChanges()) {
        const ok = await autoSave.flushNow();
        if (!ok) {
          message.error('当前检查表保存失败，未开始打印全部');
          return;
        }
      }
      const neededIds = new Set<string>();
      for (const entry of displayChartList) {
        if (entry.kind === 'single') neededIds.add(entry.chart.id);
        else entry.view.sourceIds.forEach((id) => neededIds.add(id));
      }
      const details = await Promise.all([...neededIds].map((id) => fetchChart(id)));
      const detailMap = new Map<string, MergeSourceChart>();
      for (const d of details) {
        const isLiveActive = !activeMergedViewId && d.id === activeChart?.id;
        detailMap.set(d.id, {
          id: d.id,
          chart_date: d.chart_date,
          created_at: d.created_at,
          updated_at: d.updated_at,
          data: isLiveActive ? latestChartDataRef.current : buildChartData(d.data),
          bone_loss_percent: d.bone_loss_percent,
          smoking: d.smoking ?? '',
          smoking_cigs_per_day: d.smoking_cigs_per_day ?? null,
          systemic: d.systemic ?? '',
          hba1c: d.hba1c ?? null,
          visible_items: isLiveActive
            ? visibleItemsRef.current
            : normalizeVisibleItems(d.visible_items),
        });
      }

      const sheets: PrintSheetItem[] = [];

      for (const entry of displayChartList) {
        if (entry.kind === 'single') {
          const s = detailMap.get(entry.chart.id);
          if (!s) continue;
          sheets.push({
            chartDate: s.chart_date,
            data: s.data,
            pra: {
              boneLossPercent: s.bone_loss_percent,
              smoking: s.smoking,
              smokingCigsPerDay: s.smoking_cigs_per_day ?? null,
              systemic: s.systemic,
              hba1c: s.hba1c ?? null,
            },
            visibleItems: normalizeVisibleItems(s.visible_items),
          });
        } else {
          const sources = entry.view.sourceIds
            .map((id) => detailMap.get(id))
            .filter((s): s is MergeSourceChart => Boolean(s));
          if (sources.length < 2) continue;
          const derived = deriveMerge(sources, entry.view.strategy, entry.view.resolutions);
          sheets.push({
            chartDate: entry.view.displayDate,
            data: derived.data,
            pra: derived.praInputs,
            visibleItems: normalizeVisibleItems(derived.visibleItems),
            mergedSources: derived.orderedSources.map((s) => s.chart_date),
          });
        }
      }

      sheets.sort((a, b) => a.chartDate.localeCompare(b.chartDate));
      await runPrintSheets(
        sheets,
        { chartIds: details.map((d) => d.id), mode: 'all' },
        '打印全部失败',
      );
    } catch (err) {
      printSheetsRef.current = null;
      setPrintMounted(false);
      setPrintSheets(null);
      message.error(err instanceof Error ? err.message : '打印全部失败');
    }
  };

  const handleDeletePatient = async () => {
    if (!activePatient) return;
    try {
      await deletePatient(activePatient.id, isDesktopApp ? undefined : lockHolderId());
      lockRef.current = null;
      setLockMode(null);
      message.success('已删除患者档案');
      setMergedViewsByPatient((prev) => {
        const next = { ...prev };
        delete next[activePatient.id];
        return next;
      });
      setActiveMergedViewId(null);
      setActivePatient(null);
      setActiveChart(null);
      setView('home');
      void loadFirstPage(searchQuery);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除患者失败');
    }
  };

  const handleManualSave = useCallback(async () => {
    const ok = await autoSave.flushNow();
    if (ok) message.success('牙周检查表已保存');
    else if (autoSave.status !== 'conflict') message.error('保存失败，请重试');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message]);

  // Ctrl/Cmd+S flushes the auto-saver immediately.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && activeChart && !readOnly) {
        e.preventDefault();
        void handleManualSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeChart, handleManualSave, readOnly]);

  // Undo/redo: apply the snapshot atomically through the normal edit channel
  // so workspace, chartDate, PRA, visibleItems, stats and auto-save stay aligned.
  const applyHistorySnapshot = useCallback((snap: HistorySnapshot) => {
    pendingSyncDataRef.current = snap.data;
    latestChartDataRef.current = snap.data;
    chartDateRef.current = snap.chartDate;
    praInputsRef.current = snap.pra;
    visibleItemsRef.current = snap.visibleItems;
    setCurrentChartData(snap.data);
    setChartDate(snap.chartDate);
    setPraInputs(snap.pra);
    setVisibleItems(snap.visibleItems);
    setSyncData((prev) => ({ data: snap.data, token: (prev?.token ?? 0) + 1 }));
    statsKeyRef.current = '';
  }, []);

  // Stable handler: an inline callback would re-fire the workspace effect on
  // every render and echo stale data back into history after undo/redo.
  const handleWorkspaceDirty = useCallback(
    (dirty: boolean, data: ChartData) => {
      if (shouldIgnoreWorkspaceDirty(dirty)) return;
      const pending = pendingSyncDataRef.current;
      if (pending !== null) {
        if (!sameChartValue(data, pending)) return; // stale pre-sync echo
        pendingSyncDataRef.current = null;
      }
      latestChartDataRef.current = data;
      if (livePanelsOpenRef.current) {
        setCurrentChartData(data);
      }
      if (!readOnly && !activeMergedViewIdRef.current && activeChartRef.current) {
        snapshotRef.current = {
          data,
          boneLossPercent: praInputsRef.current.boneLossPercent,
          smoking: praInputsRef.current.smoking,
          smokingCigsPerDay: praInputsRef.current.smokingCigsPerDay ?? null,
          systemic: praInputsRef.current.systemic,
          hba1c: praInputsRef.current.hba1c ?? null,
          chartDate: chartDateRef.current,
          visibleItems: visibleItemsRef.current,
        };
        autoSaveRef.current.update();
        statsKeyRef.current = '';
      }
      if (!readOnly) {
        historyPush(
          {
            data,
            chartDate: chartDateRef.current,
            pra: praInputsRef.current,
            visibleItems: visibleItemsRef.current,
          },
          { coalesceKey: chartDiffKey(historyController.presentSnapshot.data, data) }
        );
      }
    },
    [historyController, historyPush, readOnly]
  );

  const updatePraInputs = useCallback(
    (next: PraInputs, coalesceKey: string) => {
      praInputsRef.current = next;
      statsKeyRef.current = '';
      setPraInputs(next);
      historyPush(
        {
          data: latestChartDataRef.current,
          chartDate: chartDateRef.current,
          pra: next,
          visibleItems: visibleItemsRef.current,
        },
        { coalesceKey }
      );
    },
    [historyPush]
  );

  const toggleVisibleItem = useCallback(
    (item: PerioItem, checked: boolean) => {
      if (readOnly) return;
      const current = visibleItemsRef.current;
      const next = checked
        ? normalizeVisibleItems([...current, item])
        : current.filter((entry) => entry !== item);
      if (next.length === 0) return; // keep at least one entry item
      visibleItemsRef.current = next;
      statsKeyRef.current = '';
      setVisibleItems(next);
      historyPush(
        {
          data: latestChartDataRef.current,
          chartDate: chartDateRef.current,
          pra: praInputsRef.current,
          visibleItems: next,
        },
        { coalesceKey: 'visibleItems' }
      );
    },
    [historyPush, readOnly]
  );

  const handleUndo = useCallback(() => {
    if (readOnly) return;
    const snap = historyUndo();
    if (snap) {
      auditSourceRef.current = undefined;
      applyHistorySnapshot(snap);
    }
  }, [applyHistorySnapshot, historyUndo, readOnly]);

  const handleRedo = useCallback(() => {
    if (readOnly) return;
    const snap = historyRedo();
    if (snap) {
      auditSourceRef.current = undefined;
      applyHistorySnapshot(snap);
    }
  }, [applyHistorySnapshot, historyRedo, readOnly]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (tab !== 'chart' || !(e.ctrlKey || e.metaKey) || !activeChart || readOnly) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        target.dataset.perioEntry !== 'true' &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return; // keep native text undo inside form fields; chart entry cells use chart undo
      }
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeChart, handleRedo, handleUndo, readOnly, tab]);

  const handleTakeover = () => {
    if (!activePatient) return;
    const patientId = activePatient.id;
    modal.confirm({
      title: '强制接管编辑？',
      content:
        '该患者正在被其他设备编辑。强制接管后，其他设备将转为只读并收到提示，其未保存的修改可能无法保存。确定接管吗？',
      okText: '强制接管',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await acquirePatientLock(patientId, lockHolderId(), true);
          lockRef.current = { patientId, mode: 'editor' };
          setLockMode('editor');
          await openPatient(patientId, activeChart?.id, tab, 'refresh');
          message.success('已强制接管编辑，其他设备已转为只读');
        } catch (err) {
          message.warning(
            err instanceof Error ? err.message : '接管失败，请稍后再试'
          );
        }
      },
    });
  };

  const handleConflictReload = async () => {
    if (!activeChart) return;
    auditSourceRef.current = undefined;
    autoSave.clearConflict();
    statsKeyRef.current = '';
    await loadChartDetail(activeChart.id);
    setWorkspaceToken((t) => t + 1);
  };

  const handleConflictForce = async () => {
    const serverVersion = (autoSave.error as ApiError | null)?.detail?.version;
    if (typeof serverVersion === 'number') versionRef.current = serverVersion;
    auditSourceRef.current = undefined;
    forceOverwriteRef.current = true;
    autoSave.clearConflict();
    const ok = await autoSave.flushNow();
    if (ok) message.success('已覆盖保存');
  };

  const handleCreateChart = async (values: {
    chart_date: string;
    copy_from_chart_id?: string;
    inherit_tooth_types?: boolean;
    carry_pra?: boolean;
    pra: ExplicitPraPayload;
  }) => {
    if (!activePatient) return;
    setSubmittingChart(true);
    try {
      const created = await createPatientChart(activePatient.id, {
        chart_date: values.chart_date,
        data: values.copy_from_chart_id ? undefined : createDefaultChartData(),
        copy_from_chart_id: values.copy_from_chart_id,
        inherit_tooth_types: values.inherit_tooth_types,
        bone_loss_percent: values.pra.bone_loss_percent,
        smoking: values.pra.smoking,
        smoking_cigs_per_day: values.pra.smoking_cigs_per_day,
        systemic: values.pra.systemic,
        hba1c: values.pra.hba1c,
        visible_items: defaultEntryItemsForNewChart(),
        lock_holder_id: isDesktopApp ? undefined : lockHolderId(),
      });
      message.success('已新建牙周检查表');
      setNewChartModalOpen(false);
      void loadFirstPage(searchQuery);
      await openPatient(activePatient.id, created.id, 'chart', 'explicit');
      // Same-patient reopen keeps the merged overlay; the new chart is
      // the focus now.
      setActiveMergedViewId(null);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '新建检查表失败');
    } finally {
      setSubmittingChart(false);
    }
  };

  const handleDeleteChart = async (chartId: string) => {
    if (!activePatient) return;
    // Source charts of a merged view cannot be deleted (the backend
    // also enforces this with 409); unmerge first.
    if (mergedSourceIdSet.has(chartId)) {
      message.warning('该检查已合并，请先取消合并再删除');
      return;
    }
    try {
      await deleteChart(chartId, isDesktopApp ? undefined : lockHolderId());
      setSelectedChartIds((prev) => prev.filter((id) => id !== chartId));
      message.success('已删除该次检查记录');
      void loadFirstPage(searchQuery);
      await openPatient(activePatient.id, undefined, 'chart', 'delete');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除检查表失败');
    }
  };

  const handleDateChange = (nextDate: string) => {
    if (!nextDate || readOnly) return;
    chartDateRef.current = nextDate;
    statsKeyRef.current = '';
    setChartDate(nextDate);
    historyPush(
      {
        data: latestChartDataRef.current,
        chartDate: nextDate,
        pra: praInputsRef.current,
        visibleItems: visibleItemsRef.current,
      },
      { coalesceKey: 'chartDate' }
    );
  };

  const handleImportQrAsNew = useCallback(
    async (decoded: DecodedChartQrResult) => {
      const importedDate = resolveQrNewChartDate(decoded.meta?.chart_date, getLocalTodayDate());
      const normalizedData = buildChartData(decoded.chartData, { legacyZeroBlank: false });
      try {
        let targetPatientId = activePatient?.id;
        if (!targetPatientId) {
          const importedName = decoded.meta?.patient_name?.trim() || '扫码导入患者';
          const createdPatient = await createPatient({
            name: importedName,
            record_no: '',
            gender: '',
            birth_date: '',
            phone: '',
            id_card: '',
          });
          targetPatientId = createdPatient.id;
        }
        const createdChart = await createPatientChart(targetPatientId, {
          chart_date: importedDate,
          data: normalizedData,
          visible_items: defaultEntryItemsForNewChart(normalizedData),
          audit_source: 'qr_scan',
          lock_holder_id: isDesktopApp ? undefined : lockHolderId(),
        });
        void loadFirstPage(searchQuery);
        await openPatient(targetPatientId, createdChart.id, 'chart', 'explicit');
        // Scan import always lands on a new independent chart, never
        // inside a merged view (even if one was active when scanning).
        setActiveMergedViewId(null);
        message.success(`已新建检查记录（${importedDate}）并导入二维码数据`);
      } catch (err) {
        message.error(err instanceof Error ? err.message : '二维码导入新建记录失败');
        throw err;
      }
    },
    [activePatient, defaultEntryItemsForNewChart, loadFirstPage, message, openPatient, searchQuery]
  );

  const handleApplyDsl = useCallback(
    (nextChartData: ChartData, result: ApplyDslResult, applyMeta?: DslApplyMeta) => {
      if (!activeChart || activeMergedViewIdRef.current || readOnly) return;
      const normalizedData = buildChartData(nextChartData, { legacyZeroBlank: false });
      const nextItems = autoRevealDataItems(visibleItemsRef.current, normalizedData);
      const preservedDate = chartDateRef.current;
      const curPra = praInputsRef.current;
      const nextPra: PraInputs = { ...curPra };
      let praChanged = false;
      if (result.meta.bl !== undefined && result.meta.bl !== curPra.boneLossPercent) {
        nextPra.boneLossPercent = result.meta.bl;
        praChanged = true;
      }
      if (result.meta.cigs !== undefined) {
        nextPra.smokingCigsPerDay = result.meta.cigs;
        if (result.meta.cigs != null) {
          nextPra.smoking = smokingTierFromCigs(result.meta.cigs);
        } else if (result.meta.smoking !== undefined) {
          nextPra.smoking = result.meta.smoking ?? '';
        }
        praChanged = true;
      } else if (result.meta.smoking !== undefined && (result.meta.smoking ?? '') !== curPra.smoking) {
        nextPra.smoking = result.meta.smoking ?? '';
        if (nextPra.smoking === 'none') nextPra.smokingCigsPerDay = null;
        praChanged = true;
      }
      if (result.meta.hba1c !== undefined) {
        nextPra.hba1c = result.meta.hba1c;
        if (result.meta.hba1c != null) {
          nextPra.systemic = 'present';
        } else if (result.meta.systemic !== undefined) {
          nextPra.systemic = result.meta.systemic ?? '';
        }
        praChanged = true;
      } else if (result.meta.systemic !== undefined && (result.meta.systemic ?? '') !== curPra.systemic) {
        nextPra.systemic = result.meta.systemic ?? '';
        if (nextPra.systemic === 'none') nextPra.hba1c = null;
        praChanged = true;
      }
      if (praChanged) {
        praInputsRef.current = nextPra;
        setPraInputs(nextPra);
      }
      visibleItemsRef.current = nextItems;
      setVisibleItems(nextItems);
      setActiveChart((prev) => (prev ? { ...prev, data: normalizedData } : null));
      historyPush(
        {
          data: normalizedData,
          chartDate: preservedDate,
          pra: nextPra,
          visibleItems: nextItems,
        },
        { transaction: true }
      );
      auditSourceRef.current = 'dsl';
      dslMetaRef.current = {
        dsl_version: 2,
        dsl_source: 'manual',
        patch_count: result.patches.length,
        ...(applyMeta?.dslSha256 ? { dsl_sha256: applyMeta.dslSha256 } : {}),
        ...(applyMeta?.extensionsUsed ? { extensions_used: applyMeta.extensionsUsed } : {}),
        ...(applyMeta?.syntheticData !== undefined
          ? { synthetic_data: applyMeta.syntheticData }
          : {}),
      };
      pendingSyncDataRef.current = normalizedData;
      latestChartDataRef.current = normalizedData;
      statsKeyRef.current = '';
      setCurrentChartData(normalizedData);
      setSyncData((prev) => ({ data: normalizedData, token: (prev?.token ?? 0) + 1 }));
      const toastKey = `dsl-apply-${Date.now()}`;
      message.open({
        key: toastKey,
        type: 'success',
        duration: 5,
        content: (
          <Space size={8}>
            <span>
              已应用 DSL 变更（{result.affectedTeeth.length} 颗牙 / {result.patches.length} 处）
            </span>
            <Button
              type="link"
              size="small"
              style={{ padding: 0, height: 'auto' }}
              onClick={() => {
                message.destroy(toastKey);
                handleUndo();
              }}
            >
              撤销
            </Button>
          </Space>
        ),
      });
    },
    [activeChart, handleUndo, historyPush, message, readOnly]
  );

  const handleApplyQrToCurrent = useCallback(
    (decoded: DecodedChartQrResult) => {
      // Hard guard at the write entry, whatever opened the scanner and
      // whatever the user switched to while it was open: a merged view
      // is read-only and never receives scan imports.
      if (!canApplyScanToCurrent(activeMergedViewIdRef.current)) {
        message.error(MERGED_SCAN_BLOCKED_MESSAGE);
        return;
      }
      if (!activeChart || readOnly) return;
      const normalizedData = buildChartData(decoded.chartData, { legacyZeroBlank: false });
      const nextItems = autoRevealDataItems(visibleItemsRef.current, normalizedData);
      // Overwrite preserves the target chart's own chartDate; chartDate is still
      // recorded in the atomic undo snapshot to prevent date/data tearing.
      const preservedDate = chartDateRef.current;
      visibleItemsRef.current = nextItems;
      setVisibleItems(nextItems);
      setActiveChart((prev) => (prev ? { ...prev, data: normalizedData } : null));
      // Batch import is a single atomic undo step.
      const pushed = historyPush(
        {
          data: normalizedData,
          chartDate: preservedDate,
          pra: praInputsRef.current,
          visibleItems: nextItems,
        },
        { transaction: true }
      );
      const timeText = new Date().toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      if (pushed) {
        const nextMeta = { depth: historyController.getState().undoDepth, time: timeText };
        qrUndoMetaRef.current = nextMeta;
        setQrUndoMeta(nextMeta);
      }
      auditSourceRef.current = 'qr_scan';
      pendingSyncDataRef.current = normalizedData;
      latestChartDataRef.current = normalizedData;
      statsKeyRef.current = '';
      setCurrentChartData(normalizedData);
      setSyncData((prev) => ({ data: normalizedData, token: (prev?.token ?? 0) + 1 }));
      const toastKey = `qr-apply-${Date.now()}`;
      message.open({
        key: toastKey,
        type: 'success',
        duration: 5,
        content: (
          <Space size={8}>
            <span>
              已导入 {decoded.summary.recordedTeeth} 颗牙位数据（保留目标日期 {preservedDate}）
            </span>
            <Button
              type="link"
              size="small"
              style={{ padding: 0, height: 'auto' }}
              onClick={() => {
                message.destroy(toastKey);
                handleUndo();
                const redoKey = `qr-redo-${Date.now()}`;
                message.open({
                  key: redoKey,
                  type: 'info',
                  duration: 5,
                  content: (
                    <Space size={8}>
                      <span>已撤销本次扫码录入，已恢复导入前状态</span>
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => {
                          message.destroy(redoKey);
                          handleRedo();
                        }}
                      >
                        重做
                      </Button>
                    </Space>
                  ),
                });
              }}
            >
              撤销
            </Button>
          </Space>
        ),
      });
    },
    [activeChart, handleRedo, handleUndo, historyController, historyPush, message, readOnly]
  );

  // Patient audit timeline (basic tab).
  useEffect(() => {
    if (view !== 'patient' || tab !== 'basic' || !activePatient) return;
    let cancelled = false;
    setLoadingPatientAudit(true);
    fetchPatientAudit(activePatient.id)
      .then((res) => {
        if (!cancelled) setPatientAudit(res.items || []);
      })
      .catch(() => {
        if (!cancelled) setPatientAudit([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingPatientAudit(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activePatient, savedToken, tab, view]);

  const openChartAudit = async () => {
    if (!activeChart) return;
    setChartAuditOpen(true);
    setLoadingChartAudit(true);
    try {
      // Flush pending edits first so the session event is included.
      if (!readOnly && autoSave.hasUnsavedChanges()) await autoSave.flushNow();
      const res = await fetchChartAudit(activeChart.id);
      setChartAudit(res.items || []);
    } catch {
      setChartAudit([]);
    } finally {
      setLoadingChartAudit(false);
    }
  };

  // Stats tab: aggregate top-level items (merged views replace their source charts).
  useEffect(() => {
    if (view !== 'patient' || tab !== 'stats' || !activePatient) return;
    const key = buildStatsCacheKey(
      activePatient.id,
      activePatient.charts.map((c) => c.id),
      mergedViewsSig,
    );
    if (statsKeyRef.current === key) return;
    statsKeyRef.current = key;
    let cancelled = false;
    setLoadingStats(true);
    Promise.all(activePatient.charts.map((c) => fetchChart(c.id)))
      .then((details) => {
        if (cancelled) return;
        const liveDraft = {
          activeChartId: activeChartRef.current?.id,
          activeMergedViewId: activeMergedViewIdRef.current,
          data: latestChartDataRef.current,
          chartDate: chartDateRef.current,
          pra: praInputsRef.current,
          visibleItems: visibleItemsRef.current,
        };
        const sourceMap = new Map<string, MergeSourceChart>();
        for (const d of details) {
          sourceMap.set(d.id, mergeLiveActiveDraftIntoSource(d, liveDraft));
        }
        const entries = buildDisplayChartList(activePatient.charts, activeMergedViews);
        const rows: ChartStats[] = [];
        for (const entry of entries) {
          if (entry.kind === 'single') {
            const s = sourceMap.get(entry.chart.id);
            if (!s) continue;
            rows.push(
              computeStats(
                s.id,
                s.chart_date,
                s.data,
                {
                  boneLossPercent: s.bone_loss_percent,
                  smoking: s.smoking,
                  smokingCigsPerDay: s.smoking_cigs_per_day ?? null,
                  systemic: s.systemic,
                  hba1c: s.hba1c ?? null,
                },
                activePatient.birth_date,
                s.visible_items,
              ),
            );
          } else {
            const sources = entry.view.sourceIds
              .map((id) => sourceMap.get(id))
              .filter((s): s is MergeSourceChart => Boolean(s));
            if (sources.length < 2) continue;
            const derived = deriveMerge(sources, entry.view.strategy, entry.view.resolutions);
            rows.push({
              ...computeStats(
                entry.view.id,
                entry.view.displayDate,
                derived.data,
                derived.praInputs,
                activePatient.birth_date,
                derived.visibleItems,
              ),
              mergedSources: derived.orderedSources.map((s) => s.chart_date),
            });
          }
        }
        rows.sort((a, b) => a.chartDate.localeCompare(b.chartDate));
        setStatsRows(rows);
      })
      .catch((err) => {
        if (!cancelled) {
          message.error(err instanceof Error ? err.message : '加载统计数据失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingStats(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeMergedViews, activePatient, mergedViewsSig, message, tab, view]);

  const ageText = formatAge(draft.birth_date);
  const summaryMeta = [
    draft.gender ? genderLabel(draft.gender) : null,
    draft.birth_date ? `${draft.birth_date}${ageText ? `（${ageText}）` : ''}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const tabsLocked = !activePatient;
  const effectiveChartData =
    isMergedViewActive && activeMergedDerived ? activeMergedDerived.data : currentChartData;
  const effectiveChartDate =
    isMergedViewActive && activeMergedView ? activeMergedView.displayDate : chartDate;
  const effectivePraInputs =
    isMergedViewActive && activeMergedDerived ? activeMergedDerived.praInputs : praInputs;
  const effectiveVisibleItems =
    isMergedViewActive && activeMergedDerived ? activeMergedDerived.visibleItems : visibleItems;
  const currentStats = useMemo(
    () => computeExamStats(effectiveChartData),
    [effectiveChartData],
  );
  const currentPra = useMemo(
    () =>
      computePra(
        currentStats,
        effectivePraInputs,
        draft.birth_date,
        effectiveChartDate,
        effectiveVisibleItems,
      ),
    [currentStats, effectivePraInputs, draft.birth_date, effectiveChartDate, effectiveVisibleItems],
  );
  const latestPra = useMemo(
    () =>
      latestChart
        ? computePra(
            computeExamStats(latestChart.data),
            {
              boneLossPercent: latestChart.bone_loss_percent,
              smoking: latestChart.smoking ?? '',
              smokingCigsPerDay: latestChart.smoking_cigs_per_day ?? null,
              systemic: latestChart.systemic ?? '',
              hba1c: latestChart.hba1c ?? null,
            },
            draft.birth_date,
            latestChart.chart_date,
            latestChart.visible_items
          )
        : null,
    [latestChart, draft.birth_date],
  );

  return (
    <>
      <div className="app-shell">
        {view === 'home' ? (
          <main className="page home-page">
            <header className="page-head">
              <div>
                <h1 className="logo">
                  <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />牙周<span>检查</span>工作台
                </h1>
                <p className="page-sub">患者列表 · 按最近更新排序</p>
              </div>
              <Space>{headerExtra}</Space>
            </header>

            {selectionMode ? (
              <div className="patient-batch-bar">
                <span className="batch-count">已选 {selectedPatientIds.length} 位</span>
                <Button
                  onClick={() => setSelectedPatientIds(patients.map((item) => item.id))}
                  disabled={patients.length === 0}
                >
                  全选
                </Button>
                <Button
                  icon={<DownloadOutlined />}
                  loading={batchBusy}
                  disabled={selectedPatientIds.length === 0}
                  onClick={() => void handleBatchExport()}
                >
                  导出
                </Button>
                <Button
                  danger
                  icon={<DeleteOutlined />}
                  loading={batchBusy}
                  disabled={selectedPatientIds.length === 0}
                  onClick={handleBatchDelete}
                >
                  删除
                </Button>
                <span className="toolbar-spacer" />
                <Button icon={<CloseOutlined />} onClick={exitSelectionMode}>
                  取消选择
                </Button>
              </div>
            ) : (
              <div className="patient-search-row">
                <Input
                  className="patient-search"
                  size="large"
                  allowClear
                  prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                  placeholder="按姓名或病历号搜索（模糊匹配）…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <Button
                  size="large"
                  icon={<UploadOutlined />}
                  onClick={() => importFileRef.current?.click()}
                >
                  批量导入
                </Button>
                <Button
                  size="large"
                  type="primary"
                  icon={<UserAddOutlined />}
                  onClick={() => setPatientModal({ open: true, mode: 'create' })}
                >
                  新建患者
                </Button>
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".perio,.perio.gz,.gz,.json,.txt,application/json,application/gzip,text/plain"
                  multiple
                  hidden
                  onChange={(e) => {
                    const files = e.target.files ? Array.from(e.target.files) : [];
                    e.target.value = '';
                    if (files.length > 0) void handleImportFiles(files);
                  }}
                />
              </div>
            )}

            <div ref={patientListRef} className="patient-list">
              {patients.length > 0 ? (
                <div className="patient-table-head" aria-hidden="true">
                  <span className="patient-cell-check" />
                  <span className="patient-head-name">姓名</span>
                  <span>病历号</span>
                  <span>性别</span>
                  <span>年龄</span>
                  <span>最近检查</span>
                  <span>检查次数</span>
                  <span />
                </div>
              ) : null}
              {patients.map((item) => {
                const itemAge = formatAge(item.birth_date);
                const itemGender = item.gender ? genderLabel(item.gender) : null;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`patient-row${selectionMode && selectedPatientIds.includes(item.id) ? ' selected' : ''}`}
                    aria-pressed={selectionMode ? selectedPatientIds.includes(item.id) : undefined}
                    onClick={() => handleRowClick(item.id)}
                    onPointerDown={(e) => handleRowPointerDown(item.id, e)}
                    onPointerMove={handleRowPointerMove}
                    onPointerUp={cancelLongPress}
                    onPointerLeave={cancelLongPress}
                    onPointerCancel={cancelLongPress}
                    onContextMenu={(e) => handleRowContextMenu(item.id, e)}
                  >
                    <span className="patient-cell-check">
                      {selectionMode ? (
                        <Checkbox
                          checked={selectedPatientIds.includes(item.id)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => togglePatientSelected(item.id)}
                          aria-label={`选择患者 ${item.name}`}
                        />
                      ) : null}
                    </span>
                    <span className="patient-cell-name">
                      <span className="avatar">{item.name.slice(0, 1) || '?'}</span>
                      <span className="patient-main">
                        <span className="patient-name-line">
                          <span className="patient-name">{item.name}</span>
                          <span className="patient-meta-mobile">
                            {[itemGender, itemAge?.replace('岁', '')]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </span>
                        </span>
                        <span className="patient-record-mobile">{item.record_no}</span>
                      </span>
                    </span>
                    <span className="patient-cell-record">
                      <Tag className="record-tag">{item.record_no}</Tag>
                    </span>
                    <span className="patient-cell-gender">{itemGender || '—'}</span>
                    <span className="patient-cell-age">{itemAge || '—'}</span>
                    <span className="patient-cell-recent">
                      {item.last_chart_date ? (
                        <>
                          <span className="patient-recent-full">{item.last_chart_date}</span>
                          <span className="patient-recent-short">
                            {item.last_chart_date.slice(5)} 检查
                          </span>
                        </>
                      ) : (
                        '—'
                      )}
                    </span>
                    <span className="patient-cell-count">
                      {item.last_chart_date ? (
                        <span className="patient-count-pill">{item.chart_count} 次</span>
                      ) : (
                        <span className="patient-count-pill empty">暂无</span>
                      )}
                    </span>
                    <span className="row-arrow">›</span>
                  </button>
                );
              })}
              {!loadingList && patients.length === 0 ? (
                <Card>
                  <Empty
                    description={searchQuery ? '未找到匹配患者' : '暂无患者，点击新建患者'}
                  />
                </Card>
              ) : null}
              <div ref={sentinelRef} className="list-sentinel">
                {loadingList ? <Spin size="small" /> : hasMore ? '向下滚动加载更多…' : patients.length > 0 ? '已加载全部' : ''}
              </div>
            </div>
          </main>
        ) : (
          <main className="page patient-page">
            <div className="patient-topbar">
              <div className="patient-topbar-inner">
                <header className="patient-head">
                  <Tooltip title="返回患者列表">
                    <button
                      type="button"
                      className="back-icon-btn"
                      aria-label="返回患者列表"
                      onClick={() =>
                        void guardLeave(async () => {
                          await releaseCurrentLock();
                          setView('home');
                          void loadFirstPage(searchQuery);
                        })
                      }
                    >
                      <ArrowLeftOutlined />
                    </button>
                  </Tooltip>
                  <span className="avatar small">{draft.name.trim().slice(0, 1) || '新'}</span>
                  <div className="patient-title-row">
                    <Tooltip title={summaryMeta || '填写基本信息后保存'}>
                      <h1 className="patient-title">{draft.name.trim() || '新建患者'}</h1>
                    </Tooltip>
                    {draft.record_no ? <Tag className="record-tag">{draft.record_no}</Tag> : null}
                    <SaveStatusBadge
                      status={autoSave.status}
                      lastSavedAt={autoSave.lastSavedAt}
                      readOnly={readOnly}
                      hasActiveChart={Boolean(activeChart)}
                      isMergedView={isMergedViewActive}
                      activeTab={tab}
                      retrying={autoSave.status === 'saving'}
                      onRetry={() => void handleManualSave()}
                      onOpenConflict={() => {
                        setTab('chart');
                        conflictAlertRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                      }}
                    />
                  </div>
                </header>

                <Tabs
                  className="patient-tabs"
                  activeKey={tab}
                  onChange={(key) => {
                    const next = key as PatientTab;
                    if (next === tab) return;
                    if (tab === 'chart' && next !== 'chart') {
                      syncActiveChartDraftToState();
                    }
                    setTab(next);
                  }}
                  items={[
                    { key: 'basic', label: '基本信息' },
                    {
                      key: 'chart',
                      label: tabsLocked ? (
                        <Tooltip title="先保存患者信息">检查表</Tooltip>
                      ) : (
                        '检查表'
                      ),
                      disabled: tabsLocked,
                    },
                    {
                      key: 'stats',
                      label: tabsLocked ? (
                        <Tooltip title="先保存患者信息">指标变化</Tooltip>
                      ) : (
                        '指标变化'
                      ),
                      disabled: tabsLocked,
                    },
                  ]}
                />
              </div>
            </div>

            <div className={`patient-body${tab === 'chart' && activePatient ? ' is-chart' : ''}`}>
              <div className="patient-body-inner">
            {remoteUpdateNotice ? (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 12 }}
                title={remoteUpdateNotice}
                action={
                  <Space size="small">
                    {activePatient ? (
                      <Button
                        size="small"
                        onClick={() => {
                          setRemoteUpdateNotice(null);
                          void openPatient(activePatient.id, activeChart?.id, tab, 'refresh');
                        }}
                      >
                        重新加载
                      </Button>
                    ) : null}
                    <Button size="small" type="text" onClick={() => setRemoteUpdateNotice(null)}>
                      知道了
                    </Button>
                  </Space>
                }
              />
            ) : null}
            {readOnly && activePatient ? (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                title="该患者正在被其他设备编辑，当前为只读"
                action={
                  <Button size="small" danger onClick={handleTakeover}>
                    强制接管编辑
                  </Button>
                }
              />
            ) : null}
            {tab === 'basic' ? (
              <div className="basic-layout">
                <div className="basic-main">
                <Card
                  className="form-card"
                  title="基本信息"
                  extra={
                    <Button
                      icon={<EditOutlined />}
                      disabled={readOnly}
                      onClick={() => setPatientModal({ open: true, mode: 'edit' })}
                    >
                      修改
                    </Button>
                  }
                >
                  <div className="form-grid">
                    <label>
                      姓名
                      <Input size="large" readOnly value={draft.name} />
                    </label>
                    <label>
                      病历号
                      <Input size="large" readOnly value={draft.record_no} />
                    </label>
                    <label>
                      性别
                      <Input
                        size="large"
                        readOnly
                        value={draft.gender ? genderLabel(draft.gender) : '未填写'}
                      />
                    </label>
                    <label>
                      出生日期
                      <Input size="large" readOnly value={draft.birth_date || '未填写'} />
                    </label>
                    <label>
                      联系电话
                      <Input size="large" readOnly value={draft.phone || '未填写'} />
                    </label>
                    <label>
                      身份证号
                      <Input size="large" readOnly value={draft.id_card || '未填写'} />
                    </label>
                    <label>
                      吸烟（最近一次检查）
                      <Input
                        size="large"
                        readOnly
                        value={
                          latestChart
                            ? `${formatSmokingDisplay(latestChart.smoking ?? '', latestChart.smoking_cigs_per_day)} · ${latestChart.chart_date}`
                            : '未记录'
                        }
                      />
                    </label>
                    <label>
                      全身因素（最近一次检查）
                      <Input
                        size="large"
                        readOnly
                        value={
                          latestChart
                            ? `${formatSystemicDisplay(latestChart.systemic ?? '', latestChart.hba1c)} · ${latestChart.chart_date}`
                            : '未记录'
                        }
                      />
                    </label>
                  </div>
                </Card>
                {activePatient ? (
                  <Card className="form-card danger-card" title="危险区">
                    <div className="danger-row">
                      <span>删除患者将同时删除其全部牙周检查记录，不可恢复。</span>
                      <Popconfirm
                        title={`确定删除患者“${activePatient.name}”吗？`}
                        description="删除患者将同时删除其名下所有牙周检查记录。"
                        okText="确定删除"
                        okButtonProps={{ danger: true }}
                        cancelText="取消"
                        onConfirm={() => void handleDeletePatient()}
                      >
                        <Button danger icon={<DeleteOutlined />} disabled={readOnly}>
                          删除患者
                        </Button>
                      </Popconfirm>
                    </div>
                  </Card>
                ) : null}
                {activePatient ? (
                  <Card className="form-card" title="历史记录">
                    <AuditTimeline items={patientAudit} loading={loadingPatientAudit} />
                  </Card>
                ) : null}
                </div>
                <Card
                  className="pra-summary-card"
                  title={
                    <span className="pra-card-title">
                      PRA 风险因素参考分层
                      {latestChart ? <small>最近一次检查 {latestChart.chart_date}</small> : null}
                      {latestPra ? <PraOverallBadge pra={latestPra} /> : null}
                    </span>
                  }
                >
                  {latestChart && latestPra ? (
                    <PraDetail pra={latestPra} examDate={latestChart.chart_date} showRecall />
                  ) : (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="暂无检查记录"
                    />
                  )}
                </Card>
              </div>
            ) : null}

            {activePatient ? (
              <div
                className={`chart-layout${tab !== 'chart' ? ' is-hidden' : ''}`}
                hidden={tab !== 'chart'}
              >
                <aside
                  className={`date-list${dateListCollapsed ? ' is-collapsed' : ''}`}
                  aria-label={dateListCollapsed ? '检查日期（已收起）' : '检查日期'}
                >
                  <div className="date-list-head">
                    {dateListCollapsed ? (
                      <>
                        <Tooltip placement="right" title="展开检查日期" mouseEnterDelay={0.15}>
                          <button
                            type="button"
                            className="date-rail-toggle"
                            aria-label="展开检查日期"
                            aria-expanded={false}
                            onClick={expandDateListManually}
                          >
                            <DoubleRightOutlined />
                          </button>
                        </Tooltip>
                        <Tooltip placement="right" title="新建检查" mouseEnterDelay={0.15}>
                          <button
                            type="button"
                            className="date-item new date-rail-new"
                            aria-label="新建检查"
                            disabled={readOnly}
                            onClick={() => void guardLeave(() => setNewChartModalOpen(true))}
                          >
                            <PlusOutlined />
                          </button>
                        </Tooltip>
                      </>
                    ) : (
                      <>
                        <h4>检查日期</h4>
                        {chartSelectMode ? (
                          <div className="date-select-bar">
                            <button
                              type="button"
                              className="date-select-link"
                              onClick={exitChartSelectMode}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="date-select-link"
                              onClick={() =>
                                setSelectedChartIds(eligibleCharts.map((c) => c.id))
                              }
                            >
                              全选
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="date-item new"
                            disabled={readOnly}
                            onClick={() => void guardLeave(() => setNewChartModalOpen(true))}
                          >
                            <PlusOutlined /> 新建检查
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  <div className="date-list-scroll">
                    {(() => {
                      const latestChartId = activePatient.charts[0]?.id;
                      const renderSourceOrSingleRow = (
                        chart: (typeof activePatient.charts)[number],
                        isSourceChild: boolean,
                      ) => {
                        const isSelected = chartSelectMode && selectedChartIds.includes(chart.id);
                        const isIneligible = chartSelectMode && isSourceChild;
                        const isActive = !activeMergedViewId && chart.id === activeChart?.id;
                        const isLatest = chart.id === latestChartId;
                        const isConflict = Boolean(chart.conflict_of_id);
                        if (dateListCollapsed) {
                          const short = formatShortDateForRail(chart.chart_date);
                          const tooltipText = buildDateRailTooltip(chart.chart_date, {
                            isLatest,
                            isConflict,
                          });
                          return (
                            <Tooltip
                              key={chart.id}
                              placement="right"
                              title={tooltipText}
                              mouseEnterDelay={0.15}
                            >
                              <div
                                className={`date-item date-rail-item${isActive ? ' on' : ''}${isConflict ? ' is-conflict' : ''}`}
                              >
                                <button
                                  type="button"
                                  className="date-item-main date-rail-main"
                                  aria-current={isActive ? 'true' : undefined}
                                  aria-label={tooltipText}
                                  onClick={() => handleChartRowClick(chart.id)}
                                >
                                  <span className="date-rail-md">{short.primary}</span>
                                  {short.secondary ? (
                                    <span className="date-rail-yr">{short.secondary}</span>
                                  ) : null}
                                  {isLatest ? (
                                    <span className="date-latest-dot date-rail-dot" />
                                  ) : null}
                                </button>
                              </div>
                            </Tooltip>
                          );
                        }
                        return (
                          <div
                            key={chart.id}
                            className={`date-item${isActive && !chartSelectMode ? ' on' : ''}${isSourceChild ? ' is-source-child' : ''}${isSelected ? ' selected-merge' : ''}${isIneligible ? ' is-ineligible' : ''}`}
                            onPointerDown={(e) => {
                              if (!isSourceChild) handleChartPointerDown(chart.id, e);
                            }}
                            onPointerMove={handleChartPointerMove}
                            onPointerUp={cancelChartLongPress}
                            onPointerCancel={cancelChartLongPress}
                            onPointerLeave={cancelChartLongPress}
                            onContextMenu={(e) => {
                              if (!isSourceChild) handleChartContextMenu(chart.id, e);
                              else e.preventDefault();
                            }}
                          >
                            <button
                              type="button"
                              className="date-item-main"
                              onClick={() => handleChartRowClick(chart.id)}
                            >
                              <span className="date-item-text">{chart.chart_date}</span>
                              {isConflict ? (
                                <Tag
                                  color="orange"
                                  className="date-conflict-tag"
                                  title={formatChartConflictLabel(chart.created_at)}
                                >
                                  冲突副本
                                </Tag>
                              ) : null}
                              {isLatest ? (
                                <span className="date-latest-dot" title="最新" />
                              ) : null}
                            </button>
                            {!chartSelectMode ? (
                              <Popconfirm
                                title="确定删除本次检查记录吗？"
                                okText="确定"
                                okButtonProps={{ danger: true }}
                                cancelText="取消"
                                onConfirm={() => void handleDeleteChart(chart.id)}
                              >
                                <button
                                  type="button"
                                  className="date-del-btn"
                                  disabled={readOnly}
                                  aria-label={`删除 ${chart.chart_date} 检查记录`}
                                  title="删除本次检查"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <DeleteOutlined />
                                </button>
                              </Popconfirm>
                            ) : null}
                          </div>
                        );
                      };

                      return displayChartList.map((entry) => {
                        if (entry.kind === 'single') {
                          return renderSourceOrSingleRow(entry.chart, false);
                        }
                        const { view, sources } = entry;
                        const isActiveMerged = activeMergedViewId === view.id;
                        if (dateListCollapsed) {
                          const short = formatShortDateForRail(view.displayDate);
                          const tooltipText = buildDateRailTooltip(view.displayDate, {
                            isMerged: true,
                          });
                          return (
                            <Tooltip
                              key={view.id}
                              placement="right"
                              title={tooltipText}
                              mouseEnterDelay={0.15}
                            >
                              <div
                                className={`date-item date-rail-item is-merged${isActiveMerged ? ' on' : ''}`}
                                onContextMenu={(e) => e.preventDefault()}
                              >
                                <button
                                  type="button"
                                  className="date-item-main date-rail-main"
                                  aria-current={isActiveMerged ? 'true' : undefined}
                                  aria-label={tooltipText}
                                  onClick={() => {
                                    void guardLeave(async () => {
                                      await openMergedView(view);
                                    });
                                  }}
                                >
                                  <span className="date-rail-md">{short.primary}</span>
                                  {short.secondary ? (
                                    <span className="date-rail-yr">{short.secondary}</span>
                                  ) : null}
                                </button>
                              </div>
                            </Tooltip>
                          );
                        }
                        return (
                          <div key={view.id} className="date-merged-group">
                            <div
                              className={`date-item is-merged${isActiveMerged && !chartSelectMode ? ' on' : ''}${chartSelectMode ? ' is-ineligible' : ''}`}
                              onContextMenu={(e) => e.preventDefault()}
                            >
                              <button
                                type="button"
                                className="date-item-main"
                                onClick={() => {
                                  if (chartSelectMode) return;
                                  void guardLeave(async () => {
                                    await openMergedView(view);
                                  });
                                }}
                              >
                                <span className="date-item-text">{view.displayDate}</span>
                              </button>
                              <div className="date-merged-actions">
                                <button
                                  type="button"
                                  className="date-icon-btn"
                                  disabled={chartSelectMode}
                                  aria-label={view.collapsed ? '展开源检查' : '折叠源检查'}
                                  title={view.collapsed ? '展开源检查' : '折叠源检查'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (chartSelectMode) return;
                                    handleToggleMergeCollapsed(view.id);
                                  }}
                                >
                                  {view.collapsed ? <RightOutlined /> : <DownOutlined />}
                                </button>
                                <button
                                  type="button"
                                  className="date-icon-btn is-unmerge"
                                  disabled={chartSelectMode || readOnly || isTempMergedView(view)}
                                  aria-label="取消合并"
                                  title="取消合并（恢复源检查）"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (chartSelectMode) return;
                                    handleUnmergeView(view);
                                  }}
                                >
                                  <SplitCellsOutlined />
                                </button>
                              </div>
                            </div>
                            {!view.collapsed
                              ? sources.map((s) => renderSourceOrSingleRow(s, true))
                              : null}
                          </div>
                        );
                      });
                    })()}
                  </div>
                  {chartSelectMode ? (
                    <Button
                      block
                      type="primary"
                      icon={<MergeCellsOutlined />}
                      loading={loadingMerge}
                      disabled={selectedChartIds.length < 2 || readOnly}
                      onClick={() => void handleStartMergeSelected()}
                    >
                      合并所选（{selectedChartIds.length}）
                    </Button>
                  ) : dateListCollapsed ? (
                    <Tooltip
                      placement="right"
                      title={`打印全部（${displayChartList.length} 张）`}
                      mouseEnterDelay={0.15}
                    >
                      <Button
                        className="date-rail-print-btn"
                        icon={<PrinterOutlined />}
                        aria-label={`打印全部（${displayChartList.length} 张）`}
                        disabled={displayChartList.length === 0}
                        onClick={() => void handlePrintAll()}
                      />
                    </Tooltip>
                  ) : (
                    <Button
                      block
                      icon={<PrinterOutlined />}
                      disabled={displayChartList.length === 0}
                      onClick={() => void handlePrintAll()}
                    >
                      打印全部（{displayChartList.length} 张）
                    </Button>
                  )}
                  {chartSelectMode ? (
                    <p className="date-select-hint">
                      单击切换选中；Esc 取消。已合并项不可再嵌套合并。
                    </p>
                  ) : null}
                </aside>

                <section className="chart-main">
                  <div className="chart-toolbar">
                    {(() => {
                      const praFilledCount = countCorePraInputs(effectivePraInputs);
                      const praComplete = praFilledCount >= 3;
                      const praPanelBody = (
                        <div className="pra-entry-popover-inner">
                          <div className="pra-entry-popover-head">
                            <span className="pra-entry-popover-title">
                              <ProfileOutlined />
                              <strong>牙周风险录入</strong>
                              <span
                                className={`pra-entry-progress-tag${praComplete ? ' is-complete' : ''}`}
                              >
                                已填 {praFilledCount}/3 项
                              </span>
                            </span>
                            <button
                              type="button"
                              className="pra-entry-popover-close"
                              aria-label="关闭牙周风险录入"
                              onClick={() => setPraInputOpen(false)}
                            >
                              <CloseOutlined />
                            </button>
                          </div>
                          <div className="pra-entry-popover-body">
                            <PraInputsForm
                              layout="popover"
                              value={effectivePraInputs}
                              disabled={effectiveReadOnly}
                              getPopupContainer={(node) =>
                                node.closest('.pra-entry-popover-body') ?? document.body
                              }
                              onChange={(next, key) => {
                                if (effectiveReadOnly) return;
                                updatePraInputs(next, key);
                              }}
                            />
                          </div>
                          <div className="pra-entry-popover-foot">
                            <Button
                              type="link"
                              size="small"
                              className="pra-entry-eval-link"
                              onClick={() => {
                                if (!isWideForPraPopover) setPraInputOpen(false);
                                handleOpenPraDock();
                              }}
                            >
                              PRA风险评估
                            </Button>
                          </div>
                        </div>
                      );

                      const praEntryTrigger = (
                        <Tooltip
                          open={praInputOpen ? false : undefined}
                          placement="bottom"
                          title="牙周风险录入（骨吸收 / 吸烟 / 全身 / HbA1c）"
                        >
                          <Button
                            className={`pra-entry-trigger-btn${praInputOpen ? ' is-open' : ''}`}
                            icon={<ProfileOutlined />}
                            aria-label="牙周风险录入"
                            aria-expanded={praInputOpen}
                            aria-haspopup="dialog"
                            onClick={
                              isWideForPraPopover ? undefined : () => setPraInputOpen((v) => !v)
                            }
                          >
                            {!praComplete ? (
                              <span className="pra-entry-incomplete-dot" aria-hidden="true" />
                            ) : null}
                          </Button>
                        </Tooltip>
                      );

                      const praEntryControl = isWideForPraPopover ? (
                        <Popover
                          open={praInputOpen}
                          onOpenChange={setPraInputOpen}
                          trigger="click"
                          placement="bottomLeft"
                          arrow={false}
                          overlayClassName="pra-entry-popover"
                          content={praPanelBody}
                        >
                          {praEntryTrigger}
                        </Popover>
                      ) : (
                        <>
                          {praEntryTrigger}
                          <Drawer
                            placement="bottom"
                            height="auto"
                            closable={false}
                            title={null}
                            open={praInputOpen}
                            onClose={() => setPraInputOpen(false)}
                            className="pra-entry-drawer"
                            styles={{ body: { padding: '14px 16px 18px' } }}
                          >
                            {praPanelBody}
                          </Drawer>
                        </>
                      );

                      if (isMergedViewActive && activeMergedView && activeMergedDerived) {
                        const uniqueSourceDates = Array.from(
                          new Set(activeMergedDerived.orderedSources.map((s) => s.chart_date)),
                        );
                        const mergedDateOptions = uniqueSourceDates.includes(
                          activeMergedView.displayDate,
                        )
                          ? uniqueSourceDates
                          : [activeMergedView.displayDate, ...uniqueSourceDates];
                        const totalConflicts = activeMergedDerived.conflicts.length;
                        const pendingConflicts = activeMergedDerived.conflicts.filter(
                          (c) => !c.resolved,
                        ).length;
                        return (
                          <div className="toolbar-group">
                            <span className="toolbar-label">
                              <CalendarOutlined /> 合并日期
                            </span>
                            <Select
                              value={activeMergedView.displayDate}
                              style={{ width: 150 }}
                              disabled={readOnly || isTempMergedView(activeMergedView)}
                              aria-label="合并日期"
                              options={mergedDateOptions.map((d) => ({ value: d, label: d }))}
                              // Event handler only; ref reads inside are
                              // not render-time (react-hooks/refs false positive).
                              // eslint-disable-next-line react-hooks/refs
                              onChange={(nextDate) => handleMergedDisplayDateChange(activeMergedView, nextDate)}
                            />
                            {praEntryControl}
                            {totalConflicts > 0 ? (
                              <Badge count={pendingConflicts} size="small">
                                <Tooltip
                                  title={
                                    pendingConflicts > 0
                                      ? `调整合并（待处理 ${pendingConflicts} 处冲突）`
                                      : '调整合并'
                                  }
                                >
                                  <Button
                                    icon={<DiffOutlined />}
                                    disabled={readOnly || isTempMergedView(activeMergedView)}
                                    aria-label="调整合并"
                                    onClick={() => void handleEditMergedView(activeMergedView)}
                                  />
                                </Tooltip>
                              </Badge>
                            ) : null}
                            <Tooltip title="取消合并">
                              <Button
                                icon={<SplitCellsOutlined />}
                                disabled={readOnly || isTempMergedView(activeMergedView)}
                                aria-label="取消合并"
                                onClick={() => handleUnmergeView(activeMergedView)}
                              />
                            </Tooltip>
                          </div>
                        );
                      }

                      return (
                        <>
                          <div className="toolbar-group">
                            <Tooltip
                              title={
                                activeMergedViewId
                                  ? MERGED_SCAN_BLOCKED_MESSAGE
                                  : !activeChart
                                    ? '扫码新建检查记录'
                                    : '扫码导入'
                              }
                            >
                              <Button
                                icon={<ScanOutlined />}
                                aria-label="扫码导入"
                                disabled={effectiveReadOnly || Boolean(activeMergedViewId)}
                                onClick={() => {
                                  if (!canApplyScanToCurrent(activeMergedViewIdRef.current)) {
                                    message.error(MERGED_SCAN_BLOCKED_MESSAGE);
                                    return;
                                  }
                                  setCurrentChartData(latestChartDataRef.current);
                                  setScanQrOpen(true);
                                }}
                              />
                            </Tooltip>
                            {activeChart ? (
                              <>
                                <Tooltip title="检查日期">
                                  <Input
                                    type="date"
                                    aria-label="检查日期"
                                    value={chartDate}
                                    disabled={readOnly}
                                    onChange={(e) => handleDateChange(e.target.value)}
                                    style={{ width: 146 }}
                                  />
                                </Tooltip>
                                {activeChart.conflict_of_id ? (
                                  <Tag color="orange" className="toolbar-conflict-tag">
                                    {formatChartConflictLabel(activeChart.created_at)}
                                  </Tag>
                                ) : null}
                                {praEntryControl}
                              </>
                            ) : null}
                            <Tooltip title={!activeChart ? '请先选择或新建检查表' : '检查表历史'}>
                              <Button
                                icon={<HistoryOutlined />}
                                aria-label="检查表历史"
                                disabled={!activeChart || isMergedViewActive}
                                onClick={() => void openChartAudit()}
                              />
                            </Tooltip>
                          </div>
                          <span className="toolbar-divider" aria-hidden="true" />
                          <div className="toolbar-group">
                            <div className="toolbar-segmented" role="group" aria-label="撤销与重做">
                              <Tooltip
                                title={
                                  !activeChart
                                    ? '请先选择或新建检查表'
                                    : qrUndoMeta && isQrUndoActive
                                      ? `撤销：扫码录入（${qrUndoMeta.time}）`
                                      : '撤销'
                                }
                              >
                                <Button
                                  icon={<UndoOutlined />}
                                  disabled={!activeChart || effectiveReadOnly || !canUndo}
                                  onClick={handleUndo}
                                  aria-label="撤销"
                                />
                              </Tooltip>
                              <Tooltip title={!activeChart ? '请先选择或新建检查表' : '重做'}>
                                <Button
                                  icon={<RedoOutlined />}
                                  disabled={!activeChart || effectiveReadOnly || !canRedo}
                                  onClick={handleRedo}
                                  aria-label="重做"
                                />
                              </Tooltip>
                            </div>
                          </div>
                        </>
                      );
                    })()}
                    <span className="toolbar-spacer" />
                    <div className="toolbar-group">
                      <Tooltip title={!activeChart && !isMergedViewActive ? '请先选择或新建检查表' : undefined}>
                        <Dropdown
                          disabled={!activeChart && !isMergedViewActive}
                          menu={{
                            items: [
                              {
                                key: 'perio',
                                icon: <FileTextOutlined />,
                                label: isMergedViewActive
                                  ? '导出合并结果 .perio（纯临床 DSL，无隐私）'
                                  : '导出 .perio 文件（纯临床 DSL，无隐私）',
                              },
                              {
                                key: 'qr',
                                icon: <QrcodeOutlined />,
                                label: isMergedViewActive
                                  ? '导出合并结果二维码（单向快照，不含源记录）'
                                  : '导出二维码',
                              },
                            ],
                            onClick: ({ key }) => {
                              if (key === 'perio') {
                                const data =
                                  isMergedViewActive && activeMergedDerived
                                    ? activeMergedDerived.data
                                    : latestChartDataRef.current;
                                const pra = isMergedViewActive && activeMergedDerived
                                  ? activeMergedDerived.praInputs
                                  : praInputsRef.current;
                                const text = encodeSingleChartPerio(data, {
                                  date: effectiveChartDate || undefined,
                                  bl: pra.boneLossPercent,
                                  smoking: pra.smoking || undefined,
                                  cigs: pra.smokingCigsPerDay ?? undefined,
                                  systemic: pra.systemic || undefined,
                                  hba1c: pra.hba1c ?? undefined,
                                  items: effectiveVisibleItems,
                                });
                                const blob = new Blob([text], {
                                  type: 'text/vnd.perio-chart.dsl;charset=utf-8',
                                });
                                const url = URL.createObjectURL(blob);
                                const a = document.createElement('a');
                                a.href = url;
                                a.download = `perio-chart-${effectiveChartDate || getLocalTodayDate()}.perio`;
                                a.click();
                                URL.revokeObjectURL(url);
                                message.success('已导出单表 .perio 文件（不含患者隐私信息）');
                                if (!isMergedViewActive && activeChart) {
                                  void recordChartAuditEvent(activeChart.id, 'export.perio').catch(
                                    () => undefined
                                  );
                                }
                                return;
                              }
                              if (key === 'qr') {
                                setExportQrData(
                                  isMergedViewActive && activeMergedDerived
                                    ? activeMergedDerived.data
                                    : latestChartDataRef.current,
                                );
                                setExportQrMerged(isMergedViewActive);
                                setExportQrOpen(true);
                                if (!isMergedViewActive && activeChart) {
                                  void recordChartAuditEvent(activeChart.id, 'export.qr').catch(
                                    () => undefined
                                  );
                                }
                              }
                            },
                          }}
                        >
                          <Button>
                            导出 <DownOutlined />
                          </Button>
                        </Dropdown>
                      </Tooltip>
                      <Tooltip title={!activeChart && !isMergedViewActive ? '请先选择或新建检查表' : '打印'}>
                        <Button
                          icon={<PrinterOutlined />}
                          aria-label="打印"
                          disabled={!activeChart && !isMergedViewActive}
                          onClick={handlePrintSingle}
                        />
                      </Tooltip>
                    </div>
                  </div>

                  {autoSave.status === 'conflict' && activeChart && !readOnly ? (
                    <div ref={conflictAlertRef}>
                      <Alert
                        type="error"
                        showIcon
                        style={{ marginBottom: 12 }}
                        title="检查表已被其他设备修改，自动保存已暂停"
                        action={
                          <Space>
                            <Button size="small" onClick={() => void handleConflictReload()}>
                              加载最新
                            </Button>
                            <Button
                              size="small"
                              danger
                              onClick={() => void handleConflictForce()}
                            >
                              强制覆盖
                            </Button>
                          </Space>
                        }
                      />
                    </div>
                  ) : null}
                  {(() => {
                    const showFloatInputGroup = Boolean(activeChart && !isMergedViewActive && !readOnly);
                    const showFloatSettingsGroup =
                      Boolean(activeChart && !isMergedViewActive) &&
                      ((!readOnly && Boolean(onPreferencesChange)) ||
                        !preferences.hideEntryItemsPanel);
                    const showFloatAnalysisGroup = Boolean(activeChart || isMergedViewActive);
                    const renderRightRail = () => (
                      <aside
                        className={`chart-right-rail${floatPanel || statsOpen || praOpen ? ' is-active' : ''}`}
                        aria-label="快捷工具栏"
                      >
                        <div
                          className={`float-actions-top${floatPanel || statsOpen || praOpen ? ' is-active' : ''}`}
                          ref={floatActionsTopRef}
                        >
                          {showFloatInputGroup ? (
                            <>
                              <span className="float-rail-label" aria-hidden="true">录入</span>
                              {voice.available ? (
                                <Tooltip placement="left" title="语音录入（Alt+V）">
                                  <button
                                    type="button"
                                    className={`float-icon-btn${voice.panelOpen ? ' on' : ''}`}
                                    aria-label="语音录入"
                                    aria-pressed={voice.panelOpen}
                                    onClick={voice.toggleVoicePanel}
                                  >
                                    <AudioOutlined />
                                  </button>
                                </Tooltip>
                              ) : null}
                              <Tooltip placement="left" title="DSL 快速录入（临床模式）">
                                <button
                                  type="button"
                                  className={`float-icon-btn${dslOpen ? ' on' : ''}`}
                                  aria-label="DSL 快速录入"
                                  aria-pressed={dslOpen}
                                  onClick={toggleDslDock}
                                >
                                  <ThunderboltOutlined />
                                </button>
                              </Tooltip>
                            </>
                          ) : null}
                          {showFloatInputGroup && showFloatSettingsGroup ? (
                            <span className="float-rail-divider" aria-hidden="true" />
                          ) : null}
                          {showFloatSettingsGroup ? (
                            <>
                              <span className="float-rail-label" aria-hidden="true">设置</span>
                              {!readOnly && onPreferencesChange ? (
                                <Tooltip
                                  placement="left"
                                  title={
                                    preferences.entryOrder.skipFilled
                                      ? '录入习惯（已开启跳过已填格）'
                                      : '录入习惯'
                                  }
                                >
                                  <button
                                    type="button"
                                    className={`float-icon-btn${floatPanel === 'order' ? ' on' : ''}`}
                                    aria-label="录入习惯"
                                    aria-expanded={floatPanel === 'order'}
                                    aria-haspopup="dialog"
                                    onClick={() => setFloatPanel((v) => (v === 'order' ? null : 'order'))}
                                  >
                                    <SwapOutlined />
                                    {preferences.entryOrder.skipFilled ? (
                                      <span className="float-icon-dot" aria-hidden="true" />
                                    ) : null}
                                  </button>
                                </Tooltip>
                              ) : null}
                              {!preferences.hideEntryItemsPanel ? (
                                <Tooltip
                                  placement="left"
                                  title={`录入指标（${visibleItems.length}/${ALL_PERIO_ITEMS.length}）`}
                                >
                                  <button
                                    type="button"
                                    className={`float-icon-btn${floatPanel === 'items' ? ' on' : ''}`}
                                    aria-label={`录入指标 ${visibleItems.length}/${ALL_PERIO_ITEMS.length}`}
                                    aria-expanded={floatPanel === 'items'}
                                    aria-haspopup="dialog"
                                    onClick={() => setFloatPanel((v) => (v === 'items' ? null : 'items'))}
                                  >
                                    <AppstoreOutlined />
                                  </button>
                                </Tooltip>
                              ) : null}
                            </>
                          ) : null}
                          {(showFloatInputGroup || showFloatSettingsGroup) && showFloatAnalysisGroup ? (
                            <span className="float-rail-divider" aria-hidden="true" />
                          ) : null}
                          {showFloatAnalysisGroup ? (
                            <>
                              <span className="float-rail-label" aria-hidden="true">分析</span>
                              <Tooltip placement="left" title={isMergedViewActive ? '合并检查统计' : '当次检查统计'}>
                                <button
                                  type="button"
                                  className={`float-icon-btn${statsOpen ? ' on' : ''}`}
                                  aria-label="统计"
                                  aria-pressed={statsOpen}
                                  onClick={handleToggleStatsDock}
                                >
                                  <BarChartOutlined />
                                </button>
                              </Tooltip>
                              <Tooltip placement="left" title="PRA风险评估">
                                <button
                                  type="button"
                                  className={`float-icon-btn${praOpen ? ' on' : ''}`}
                                  aria-label="PRA风险评估"
                                  aria-pressed={praOpen}
                                  onClick={handleTogglePraDock}
                                >
                                  <RadarChartOutlined />
                                </button>
                              </Tooltip>
                            </>
                          ) : null}
                        </div>
                        {floatPanel === 'order' && showFloatSettingsGroup && !readOnly && onPreferencesChange ? (
                          <div
                            className="float-card entry-order-float-card"
                            ref={floatCardRef}
                            role="dialog"
                            aria-label="快捷切换录入习惯"
                          >
                            <div className="float-card-head">
                              <strong>录入习惯</strong>
                              <button type="button" onClick={() => setFloatPanel(null)}>
                                ✕
                              </button>
                            </div>
                            <EntryOrderFloatPanel
                              value={preferences.entryOrder}
                              onChange={(entryOrder) =>
                                onPreferencesChange({ ...preferences, entryOrder })
                              }
                              onSelectPreset={() => setFloatPanel(null)}
                            />
                          </div>
                        ) : null}
                        {floatPanel === 'items' && showFloatSettingsGroup && !preferences.hideEntryItemsPanel ? (
                          <div
                            className="float-card entry-items-float-card"
                            ref={floatCardRef}
                            role="dialog"
                            aria-label="选择录入指标"
                          >
                            <div className="float-card-head">
                              <strong>录入指标</strong>
                              <button type="button" onClick={() => setFloatPanel(null)}>
                                ✕
                              </button>
                            </div>
                            <div className="entry-items-grid">
                              {ALL_PERIO_ITEMS.map((item) => (
                                <Checkbox
                                  key={item}
                                  checked={visibleItems.includes(item)}
                                  disabled={
                                    readOnly ||
                                    (visibleItems.length === 1 && visibleItems.includes(item))
                                  }
                                  onChange={(e) => toggleVisibleItem(item, e.target.checked)}
                                >
                                  {PERIO_ITEM_LABELS[item]}
                                </Checkbox>
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </aside>
                    );

                    if (!activeChart && !isMergedViewActive) {
                      return (
                        <Card className="chart-empty-card">
                          <Empty
                            description={
                              <div className="chart-empty-copy">
                                <strong>
                                  {activePatient.charts.length === 0
                                    ? '暂无检查表'
                                    : '请选择或新建牙周检查表'}
                                </strong>
                                <p>
                                  {activePatient.charts.length === 0
                                    ? `「${activePatient.name}」还没有牙周检查记录，可新建空白检查表或通过扫码直接新建。`
                                    : `已进入「${activePatient.name}」档案；为避免误改历史记录，未自动打开最近一次检查。`}
                                </p>
                              </div>
                            }
                          >
                            <Space wrap style={{ justifyContent: 'center' }}>
                              <Button
                                type="primary"
                                icon={<PlusOutlined />}
                                disabled={readOnly}
                                onClick={() => setNewChartModalOpen(true)}
                              >
                                新建今日检查
                              </Button>
                              {activePatient.charts.length > 0 ? (
                                <Button
                                  onClick={() => void loadChartDetail(activePatient.charts[0].id)}
                                >
                                  打开最近记录（{activePatient.charts[0].chart_date}）
                                </Button>
                              ) : null}
                              <Button
                                icon={<ScanOutlined />}
                                disabled={readOnly}
                                onClick={() => {
                                  setCurrentChartData(latestChartDataRef.current);
                                  setScanQrOpen(true);
                                }}
                              >
                                扫码新建
                              </Button>
                            </Space>
                          </Empty>
                        </Card>
                      );
                    }

                    if (isMergedViewActive && activeMergedView && activeMergedDerived) {
                      return (
                        <div className="chart-voice-split">
                          <div className="chart-board-wrap">
                            <Card size="small" loading={loadingMerge} className="workspace-card">
                              <PerioChartWorkspace
                                key={`merged-${activeMergedView.id}-${mergedViewsSig}`}
                                initialChartData={activeMergedDerived.data}
                                hideRecognize
                                hideSave
                                readOnly
                                invertLingual={preferences.invertLingual}
                                chartDisplayMode={preferences.chartDisplayMode}
                                hideToothChart={preferences.hideToothChart}
                                visibleItems={activeMergedDerived.visibleItems}
                                onSave={async () => undefined}
                              />
                            </Card>
                          </div>
                          {isInsightsDockVisible ? (
                            <WorkbenchInsightsDock
                              statsOpen={statsOpen}
                              praOpen={praOpen}
                              isMergedView={true}
                              stats={currentStats}
                              visibleItems={effectiveVisibleItems}
                              pra={currentPra}
                              onCloseStats={handleCloseStatsDock}
                              onClosePra={handleClosePraDock}
                            />
                          ) : null}
                          {renderRightRail()}
                        </div>
                      );
                    }

                    if (activeChart) {
                      return (
                        <div className="chart-voice-split">
                          <div className="chart-board-wrap">
                            <Card size="small" loading={loadingChart} className="workspace-card">
                              <PerioChartWorkspace
                                key={`${activeChart.id}-${workspaceToken}`}
                                initialChartData={activeChart.data}
                                hideRecognize
                                hideSave
                                readOnly={readOnly}
                                invertLingual={preferences.invertLingual}
                                chartDisplayMode={preferences.chartDisplayMode}
                                hideToothChart={preferences.hideToothChart}
                                visibleItems={visibleItems}
                                entryOrder={preferences.entryOrder}
                                savedToken={savedToken}
                                syncChartData={syncData}
                                externalCursor={voice.externalCursor}
                                onManualCursorChange={voice.handleManualCursorChange}
                                onDirtyChange={handleWorkspaceDirty}
                                onSave={handleManualSave}
                              />
                            </Card>
                          </div>
                          {isVoiceDockVisible ? (
                            <WorkbenchVoiceDock
                              open={isVoiceDockVisible}
                              onClose={voice.closeVoicePanel}
                              onOpenAudit={() => voice.setAuditOpen(true)}
                              model={voice.panelModel}
                              diagnostics={voice.diagnostics}
                              samplesRef={voice.waveformSamplesRef}
                              lastSampleAtRef={voice.waveformLastAtRef}
                              onStart={voice.startVoice}
                              onPause={voice.pauseVoice}
                              onResume={voice.resumeVoice}
                              onEnd={voice.endVoice}
                              onUndo={voice.undoVoice}
                              onConfirmPending={voice.confirmPending}
                              onCancelPending={voice.cancelPending}
                            />
                          ) : null}
                          {isDslDockVisible ? (
                            <WorkbenchDslDock
                              key={activePatient?.id && activeChart?.id ? `${activePatient.id}:${activeChart.id}` : 'closed'}
                              open={isDslDockVisible}
                              onClose={() => setDslOpen(false)}
                              currentChart={currentChartData}
                              chartMeta={{
                                date: effectiveChartDate || null,
                                bl: praInputs.boneLossPercent,
                                smoking: praInputs.smoking,
                                cigs: praInputs.smokingCigsPerDay ?? null,
                                systemic: praInputs.systemic,
                                hba1c: praInputs.hba1c ?? null,
                                items: visibleItems,
                              } satisfies ChartMeta}
                              onApply={handleApplyDsl}
                            />
                          ) : null}
                          {isInsightsDockVisible ? (
                            <WorkbenchInsightsDock
                              statsOpen={statsOpen}
                              praOpen={praOpen}
                              isMergedView={false}
                              stats={currentStats}
                              visibleItems={effectiveVisibleItems}
                              pra={currentPra}
                              onCloseStats={handleCloseStatsDock}
                              onClosePra={handleClosePraDock}
                            />
                          ) : null}
                          {renderRightRail()}
                        </div>
                      );
                    }

                    return null;
                  })()}
                </section>
              </div>
            ) : null}

            {tab === 'stats' && activePatient ? (
              <Spin spinning={loadingStats}>
                <MetricsChangeTab
                  key={activePatient.id}
                  rows={statsRows}
                  invertLingual={preferences.invertLingual}
                  chartDisplayMode={preferences.chartDisplayMode}
                />
              </Spin>
            ) : null}
              </div>
            </div>
          </main>
        )}
      </div>


      <Modal
        open={exportModalOpen}
        title="导出 .perio 档案包"
        width={480}
        okText={exportCompressGzip ? '导出 .perio.gz' : '导出 .perio'}
        cancelText="取消"
        confirmLoading={batchBusy}
        destroyOnHidden
        onCancel={resetExportModal}
        onOk={() => void handleConfirmBatchExport()}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontSize: 13, color: '#475569' }}>
            即将导出 <strong>{selectedPatientIds.length}</strong> 位患者为纯文本分块 <code>.perio</code> 格式（临床正文明文可读；JSON 导出已下线）。
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>
              <LockOutlined style={{ marginRight: 6 }} />
              加密患者隐私字段（默认开启）
            </span>
            <Switch checked={exportEncryptPii} onChange={setExportEncryptPii} />
          </div>
          {exportEncryptPii ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Alert
                type="info"
                showIcon
                title="仅加密 5 个隐私键：姓名、病历号、电话、身份证号、出生日期（PBKDF2-SHA256 + AES-256-GCM）；临床数据保持明文。口令绝不落盘或写入日志。"
              />
              <Input.Password
                autoComplete="new-password"
                placeholder="请输入加密口令（至少 6 位）"
                value={exportPassphrase}
                onChange={(e) => setExportPassphrase(e.target.value)}
              />
              <Input.Password
                autoComplete="new-password"
                placeholder="再次输入口令以确认"
                value={exportPassphraseConfirm}
                onChange={(e) => setExportPassphraseConfirm(e.target.value)}
              />
            </div>
          ) : (
            <Alert
              type="warning"
              showIcon
              title="关闭加密后，患者姓名、病历号、电话、身份证号、出生日期将以明文写入 .perio 文件，请妥善保管。"
            />
          )}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>Gzip 压缩（输出 .perio.gz）</span>
            <Switch checked={exportCompressGzip} onChange={setExportCompressGzip} />
          </div>
        </div>
      </Modal>

      <Modal
        open={importState !== null}
        title="批量导入患者"
        width={680}
        okText="开始导入"
        cancelText="取消"
        confirmLoading={batchBusy}
        destroyOnHidden
        okButtonProps={{
          disabled:
            !importState?.plan.package
            || Boolean(importState?.plan.requiresPassphrase),
        }}
        onCancel={() => setImportState(null)}
        onOk={() => void handleBatchImport()}
      >
        {importState ? (() => {
          const { plan } = importState;
          const { summary } = plan;
          const formatLabel = (fmt: DetectedImportFormat) => {
            if (fmt === 'perio-pkg-v1') return { text: '.perio 档案包', color: 'cyan' };
            if (fmt === 'perio-dsl-v2') return { text: '单表 .perio', color: 'green' };
            if (fmt === 'perio-chart-v1') return { text: '自有 v1', color: 'blue' };
            if (fmt === 'perio-chart-v2') return { text: '自有 v2', color: 'geekblue' };
            if (fmt === 'perio-chart-v3') return { text: '自有 v3', color: 'blue' };
            if (fmt === 'perio-chart-v4') return { text: '自有 v4', color: 'blue' };
            if (fmt === 'periochart.flat.v3') return { text: 'flat.v3', color: 'purple' };
            return { text: '未识别', color: 'red' };
          };
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {plan.requiresPassphrase ? (
                <Alert
                  type="warning"
                  showIcon
                  title="检测到隐私字段已加密的 .perio 档案包，请输入解密口令"
                  description={
                    <Space orientation="vertical" style={{ width: '100%', marginTop: 6 }}>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <Input.Password
                          autoComplete="off"
                          placeholder="输入导出时设置的口令（不落盘、不记录）"
                          value={importState.passphrase}
                          onChange={(e) =>
                            setImportState((prev) =>
                              prev ? { ...prev, passphrase: e.target.value } : null,
                            )
                          }
                          onPressEnter={() => void handleReplanImport()}
                        />
                        <Button
                          type="primary"
                          loading={importState.decryptBusy}
                          onClick={() => void handleReplanImport()}
                        >
                          解密并预览
                        </Button>
                      </div>
                    </Space>
                  }
                />
              ) : null}

              {plan.singleChartDrafts && plan.singleChartDrafts.length > 0 ? (
                <Alert
                  type="info"
                  showIcon
                  title="以下单表 .perio 不含患者身份信息，请补全病历号与姓名后重新预览"
                  description={
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                      {plan.singleChartDrafts.map((draftItem) => {
                        const cur = importState.singleChartPatients[draftItem.fileName] ?? {
                          record_no: '',
                          name: '',
                        };
                        return (
                          <div key={draftItem.fileName} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <span style={{ fontSize: 12, minWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {draftItem.fileName}
                            </span>
                            <Input
                              size="small"
                              placeholder="病历号（必填）"
                              value={cur.record_no}
                              onChange={(e) =>
                                setImportState((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        singleChartPatients: {
                                          ...prev.singleChartPatients,
                                          [draftItem.fileName]: { ...cur, record_no: e.target.value },
                                        },
                                      }
                                    : null,
                                )
                              }
                            />
                            <Input
                              size="small"
                              placeholder="姓名（必填）"
                              value={cur.name}
                              onChange={(e) =>
                                setImportState((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        singleChartPatients: {
                                          ...prev.singleChartPatients,
                                          [draftItem.fileName]: { ...cur, name: e.target.value },
                                        },
                                      }
                                    : null,
                                )
                              }
                            />
                          </div>
                        );
                      })}
                      <div>
                        <Button
                          size="small"
                          type="primary"
                          loading={importState.decryptBusy}
                          onClick={() => void handleReplanImport()}
                        >
                          更新预览
                        </Button>
                      </div>
                    </div>
                  }
                />
              ) : null}

              <div style={{ fontSize: 13 }}>
                共选择 <strong>{summary.totalFiles}</strong> 个文件（成功 {summary.succeededFiles} 个
                {summary.failedFiles > 0 ? (
                  <>
                    ，<span style={{ color: '#cf1322' }}>失败 {summary.failedFiles} 个</span>
                  </>
                ) : null}
                ）；聚类后 <strong>{summary.patientCount}</strong> 位患者、
                <strong>{summary.chartCount}</strong> 张检查表
                {summary.mergedViewCount > 0 ? `、${summary.mergedViewCount} 个合并视图` : ''}
                {summary.deduplicatedChartCount > 0
                  ? `（同日重复去重 ${summary.deduplicatedChartCount} 张）`
                  : ''}
                {summary.sameDayCoexistCount > 0
                  ? `（同日并存 ${summary.sameDayCoexistCount} 张）`
                  : ''}
                。
              </div>

              {plan.failedFiles.length > 0 ? (
                <Alert
                  type="error"
                  showIcon
                  title={`${plan.failedFiles.length} 个文件解析失败（未纳入本次导入）`}
                  description={
                    <ul style={{ paddingLeft: 18, margin: '4px 0 0', maxHeight: 140, overflowY: 'auto' }}>
                      {plan.failedFiles.map((f, idx) => (
                        <li key={`${f.fileName}-${idx}`}>
                          <strong>{f.fileName}</strong>：{f.error || '未知错误'}
                          {f.diagnostics && f.diagnostics.length > 1 ? (
                            <ul style={{ paddingLeft: 16, marginTop: 2, fontSize: 11 }}>
                              {f.diagnostics
                                .filter((d) => d.severity === 'error')
                                .slice(0, 8)
                                .map((d, dIdx) => (
                                  <li key={`${d.code}-${d.fileLine}-${dIdx}`}>
                                    [L{d.fileLine}
                                    {d.patientRecordNo ? ` ${d.patientRecordNo}` : ''}
                                    {d.chartExportId ? `/${d.chartExportId}` : ''}{' '}
                                    {d.dslCode || d.code}] {d.message}
                                  </li>
                                ))}
                            </ul>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  }
                />
              ) : null}

              <div>
                <div style={{ fontWeight: 500, marginBottom: 6 }}>
                  文件解析清单（{plan.files.length}）
                </div>
                <div
                  style={{
                    maxHeight: 160,
                    overflowY: 'auto',
                    border: '1px solid #f0f0f0',
                    borderRadius: 6,
                    padding: '6px 10px',
                    background: '#fafafa',
                  }}
                >
                  {plan.files.map((f, idx) => {
                    const tag = formatLabel(f.format);
                    return (
                      <div
                        key={`${f.fileName}-${idx}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '4px 0',
                          borderBottom: idx === plan.files.length - 1 ? 'none' : '1px solid #f0f0f0',
                          fontSize: 12,
                        }}
                      >
                        <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <Tag color={tag.color} style={{ marginRight: 6 }}>
                            {tag.text}
                          </Tag>
                          <span title={f.fileName}>{f.fileName}</span>
                        </div>
                        <div style={{ flexShrink: 0, color: f.status === 'error' ? '#cf1322' : '#595959' }}>
                          {f.status === 'error'
                            ? '失败'
                            : `${f.patientCount} 患者 / ${f.chartCount} 检查${
                                f.mergedViewCount > 0 ? ` / ${f.mergedViewCount} 合并视图` : ''
                              }`}
                          {f.warnings.length > 0 ? (
                            <Tag color="gold" style={{ marginLeft: 6, marginRight: 0 }}>
                              {f.warnings.length} 告警
                            </Tag>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {plan.warnings.length > 0 ? (
                <div>
                  <div style={{ fontWeight: 500, marginBottom: 6 }}>
                    导入告警与提示（{plan.warnings.length}）
                  </div>
                  <div
                    style={{
                      maxHeight: 200,
                      overflowY: 'auto',
                      border: '1px solid #ffe58f',
                      borderRadius: 6,
                      padding: '6px 10px',
                      background: '#fffbe6',
                      fontSize: 12,
                    }}
                  >
                    <ul style={{ paddingLeft: 18, margin: 0 }}>
                      {plan.warnings.map((w, idx) => (
                        <li key={`${w.fileName}-${w.code}-${idx}`} style={{ marginBottom: 4 }}>
                          <Tag
                            color={w.severity === 'warn' ? 'orange' : 'default'}
                            style={{ marginRight: 6 }}
                          >
                            {w.severity === 'warn' ? '告警' : '提示'}
                          </Tag>
                          <span style={{ color: '#8c8c8c', marginRight: 6 }}>[{w.fileName}]</span>
                          <span>{w.message}</span>
                          {w.detail ? (
                            <span style={{ color: '#8c8c8c', marginLeft: 6 }}>（{w.detail}）</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : null}

            </div>
          );
        })() : null}
      </Modal>
      <Modal
        open={importConflict !== null}
        title="病历号已存在"
        okText="确认导入"
        cancelText="取消"
        confirmLoading={batchBusy}
        onCancel={() => setImportConflict(null)}
        onOk={() => importConflict && void executeImport(importConflict.strategy)}
      >
        {importConflict ? (
          <div>
            <p>以下 {importConflict.conflicts.length} 位患者的病历号已存在，请选择处理方式：</p>
            <ul style={{ paddingLeft: 18, maxHeight: 140, overflowY: 'auto' }}>
              {importConflict.conflicts.map((c) => (
                <li key={c.record_no}>{c.record_no}（{c.name}）</li>
              ))}
            </ul>
            <Radio.Group
              value={importConflict.strategy}
              onChange={(e) =>
                setImportConflict((prev) =>
                  prev ? { ...prev, strategy: e.target.value as 'overwrite' | 'rename' } : prev,
                )
              }
            >
              <Space direction="vertical">
                <Radio value="rename">改病历号后导入（加“-导入”后缀）</Radio>
                <Radio value="overwrite">覆盖现有患者及其全部检查表</Radio>
              </Space>
            </Radio.Group>
          </div>
        ) : null}
      </Modal>
      <PatientFormModal
        open={patientModal.open}
        mode={patientModal.mode}
        initialValues={
          patientModal.mode === 'create'
            ? patientModal.initial
            : patientModal.mode === 'edit' && activePatient
            ? {
                name: activePatient.name,
                record_no: activePatient.record_no,
                gender: activePatient.gender,
                birth_date: activePatient.birth_date,
                phone: activePatient.phone || '',
                id_card: activePatient.id_card || '',
              }
            : undefined
        }
        onCancel={() => setPatientModal((m) => ({ ...m, open: false }))}
        onSubmit={handlePatientModalSubmit}
      />
      <NewChartModal
        open={newChartModalOpen}
        patientName={activePatient?.name || ''}
        existingCharts={activePatient?.charts || []}
        submitting={submittingChart}
        onCancel={() => setNewChartModalOpen(false)}
        onSubmit={handleCreateChart}
      />
      <Drawer
        title="检查表历史"
        open={chartAuditOpen}
        onClose={() => setChartAuditOpen(false)}
        width={420}
      >
        <AuditTimeline items={chartAudit} loading={loadingChartAudit} />
      </Drawer>
      <MergeConflictModal
        key={
          mergeModalState
            ? `${mergeModalState.editingViewId ?? 'new'}:${mergeModalState.sources.map((s) => s.id).join(',')}:${mergeModalState.displayDate}`
            : 'closed'
        }
        open={mergeModalState !== null}
        isEditing={Boolean(mergeModalState?.editingViewId)}
        sources={mergeModalState?.sources ?? []}
        initialDisplayDate={mergeModalState?.displayDate ?? ''}
        initialStrategy={mergeModalState?.strategy ?? 'worst'}
        initialResolutions={mergeModalState?.resolutions ?? {}}
        invertLingual={preferences.invertLingual}
        onCancel={() => setMergeModalState(null)}
        onConfirm={handleConfirmMergeModal}
      />
      <QrExportModal
        open={exportQrOpen}
        onClose={() => setExportQrOpen(false)}
        patientName={draft.name || activePatient?.name || ''}
        chartDate={effectiveChartDate}
        notes=""
        chartData={exportQrData}
        mergedSnapshot={exportQrMerged}
      />
      {voice.available ? (
        <WorkbenchVoiceOverlays
          auditOpen={voice.auditOpen}
          onCloseAudit={() => voice.setAuditOpen(false)}
          auditStore={voice.auditStore}
          privacyModalOpen={voice.privacyModalOpen}
          onConfirmPrivacy={voice.confirmPrivacyAndStart}
          onCancelPrivacy={voice.cancelPrivacyModal}
          isDesktop={isDesktopApp}
        />
      ) : null}
      <QrScanModal
        open={scanQrOpen}
        onClose={() => setScanQrOpen(false)}
        hasActiveChart={activeChart != null && !activeMergedViewId}
        mergedViewActive={Boolean(activeMergedViewId)}
        readOnly={readOnly}
        targetChartDate={activeChart && !activeMergedViewId ? chartDate : null}
        targetChartData={activeChart && !activeMergedViewId ? currentChartData : null}
        targetPra={activeChart && !activeMergedViewId ? praInputs : null}
        onImportAsNew={handleImportQrAsNew}
        onApplyToCurrent={handleApplyQrToCurrent}
      />
      {activePatient && printMounted && printSheets
        ? printSheets.map((sheet, index) => {
            const sheetStats = computeExamStats(sheet.data);
            return (
              <PrintSheet
                key={`${sheet.chartDate}-${index}`}
                patientName={draft.name || activePatient.name}
                gender={draft.gender}
                birthDate={draft.birth_date}
                chartDate={sheet.chartDate}
                chartData={sheet.data}
                stats={sheetStats}
                pra={computePra(sheetStats, sheet.pra, draft.birth_date, sheet.chartDate, sheet.visibleItems)}
                pageIndex={index + 1}
                pageTotal={printSheets.length}
                invertLingual={preferences.invertLingual}
                chartDisplayMode={preferences.chartDisplayMode}
                visibleItems={sheet.visibleItems}
                mergedSources={sheet.mergedSources}
              />
            );
          })
        : null}
    </>
  );
}
