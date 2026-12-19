import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Card,
  Dropdown,
  Empty,
  Input,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tabs,
  Tag,
  Tooltip,
} from 'antd';
import {
  ArrowLeftOutlined,
  CalendarOutlined,
  DeleteOutlined,
  DownOutlined,
  PlusOutlined,
  PrinterOutlined,
  QrcodeOutlined,
  SaveOutlined,
  ScanOutlined,
  SearchOutlined,
  UserAddOutlined,
} from '@ant-design/icons';
import {
  PerioChartWorkspace,
  buildChartData,
  createDefaultChartData,
  type ChartData,
  type DecodedChartQrResult,
} from '@kqstone/perio-chart';
import {
  createPatient,
  createPatientChart,
  deleteChart,
  deletePatient,
  fetchChart,
  fetchPatient,
  fetchPatientsPage,
  formatAge,
  genderLabel,
  updateChart,
  updatePatient,
  type ChartDetail,
  type Gender,
  type PatientDetail,
  type PatientPayload,
  type PatientSummary,
} from './api';
import { NewChartModal } from './NewChartModal';
import { QrExportModal } from './components/QrExportModal';
import { QrScanModal } from './components/QrScanModal';
import { PrintSheet } from './components/PrintSheet';
import { PraDetail, PraOverallBadge } from './components/PraPanel';
import {
  SMOKING_LABELS,
  SYSTEMIC_LABELS,
  computeExamStats,
  computePra,
  type ExamStats,
  type PraInputs,
  type SmokingStatus,
  type SystemicFactor,
} from './pra';

const PAGE_SIZE = 20;
type View = 'home' | 'patient';
type PatientTab = 'basic' | 'chart' | 'stats';

interface ChartStats extends ExamStats {
  chartId: string;
  chartDate: string;
}

function computeStats(chartId: string, chartDate: string, data: ChartData): ChartStats {
  return { chartId, chartDate, ...computeExamStats(data) };
}

function TrendChart({
  title,
  color,
  points,
  format,
}: {
  title: string;
  color: string;
  points: { label: string; value: number }[];
  format: (v: number) => string;
}) {
  const width = 640;
  const height = 180;
  const padX = 56;
  const padTop = 30;
  const padBottom = 34;
  const max = Math.max(...points.map((p) => p.value), 1);
  const coords = points.map((p, i) => {
    const x =
      points.length === 1
        ? width / 2
        : padX + (i * (width - padX * 2)) / (points.length - 1);
    const y = padTop + (1 - p.value / max) * (height - padTop - padBottom);
    return { ...p, x, y };
  });
  return (
    <Card size="small" title={title} className="trend-card">
      {points.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无检查数据" />
      ) : (
        <svg viewBox={`0 0 ${width} ${height}`} className="trend-svg" role="img" aria-label={title}>
          <line x1={24} y1={height - padBottom} x2={width - 24} y2={height - padBottom} stroke="#e2e8f0" />
          {coords.length > 1 ? (
            <polyline
              points={coords.map((c) => `${c.x},${c.y}`).join(' ')}
              fill="none"
              stroke={color}
              strokeWidth={3}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null}
          {coords.map((c) => (
            <g key={c.label}>
              <circle cx={c.x} cy={c.y} r={5} fill={color} />
              <text x={c.x} y={c.y - 12} textAnchor="middle" fontSize={14} fontWeight={700} fill="#0f172a">
                {format(c.value)}
              </text>
              <text x={c.x} y={height - 10} textAnchor="middle" fontSize={12} fill="#94a3b8">
                {c.label}
              </text>
            </g>
          ))}
        </svg>
      )}
    </Card>
  );
}

export default function App({ headerExtra }: { headerExtra?: React.ReactNode }) {
  const { message, modal } = AntdApp.useApp();

  const [view, setView] = useState<View>('home');
  const [tab, setTab] = useState<PatientTab>('basic');

  // Home patient list (paged, newest first, substring search).
  const [patients, setPatients] = useState<PatientSummary[]>([]);
  const [, setTotalPatients] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const patientListRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const patientsRef = useRef<PatientSummary[]>([]);
  useEffect(() => {
    patientsRef.current = patients;
  }, [patients]);

  // Patient page.
  const [activePatient, setActivePatient] = useState<PatientDetail | null>(null);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [draft, setDraft] = useState<PatientPayload>({
    name: '',
    record_no: '',
    gender: '',
    birth_date: '',
  });
  const [savingPatient, setSavingPatient] = useState(false);

  const [activeChart, setActiveChart] = useState<ChartDetail | null>(null);
  const [chartDate, setChartDate] = useState('');
  const [loadingChart, setLoadingChart] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [savedToken, setSavedToken] = useState(0);
  const [workspaceToken, setWorkspaceToken] = useState(0);
  const latestChartDataRef = useRef<ChartData>(createDefaultChartData());

  const [newChartModalOpen, setNewChartModalOpen] = useState(false);
  const [submittingChart, setSubmittingChart] = useState(false);
  const [exportQrOpen, setExportQrOpen] = useState(false);
  const [exportQrData, setExportQrData] = useState<ChartData>(() => createDefaultChartData());
  const [printData, setPrintData] = useState<ChartData | null>(null);
  const [currentChartData, setCurrentChartData] = useState<ChartData>(() =>
    createDefaultChartData()
  );
  const [praInputs, setPraInputs] = useState<PraInputs>({
    boneLossPercent: null,
    smoking: '',
    systemic: '',
  });
  const [savedPraInputs, setSavedPraInputs] = useState<PraInputs>({
    boneLossPercent: null,
    smoking: '',
    systemic: '',
  });
  const [floatPanel, setFloatPanel] = useState<'stats' | 'pra' | null>(null);
  const [latestChart, setLatestChart] = useState<ChartDetail | null>(null);
  const [scanQrOpen, setScanQrOpen] = useState(false);

  const [statsRows, setStatsRows] = useState<ChartStats[]>([]);
  const [loadingStats, setLoadingStats] = useState(false);
  const statsKeyRef = useRef('');

  const patientDirty = useMemo(() => {
    if (isNewDraft) {
      return Boolean(draft.name.trim() || draft.record_no.trim() || draft.gender || draft.birth_date);
    }
    if (!activePatient) return false;
    return (
      draft.name !== activePatient.name ||
      draft.record_no !== activePatient.record_no ||
      draft.gender !== activePatient.gender ||
      draft.birth_date !== activePatient.birth_date
    );
  }, [activePatient, draft, isNewDraft]);

  const praDirty =
    praInputs.boneLossPercent !== savedPraInputs.boneLossPercent ||
    praInputs.smoking !== savedPraInputs.smoking ||
    praInputs.systemic !== savedPraInputs.systemic;
  const chartDirty = isDirty || praDirty;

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

  const loadChartDetail = useCallback(
    async (chartId: string) => {
      setLoadingChart(true);
      try {
        const detail = await fetchChart(chartId);
        const normalized = buildChartData(detail.data);
        setActiveChart({ ...detail, data: normalized });
        setChartDate(detail.chart_date);
        latestChartDataRef.current = normalized;
        setCurrentChartData(normalized);
        const inputs: PraInputs = {
          boneLossPercent: detail.bone_loss_percent,
          smoking: detail.smoking ?? '',
          systemic: detail.systemic ?? '',
        };
        setPraInputs(inputs);
        setSavedPraInputs(inputs);
        setFloatPanel(null);
        setIsDirty(false);
        return { ...detail, data: normalized };
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载牙周检查表失败');
        return null;
      } finally {
        setLoadingChart(false);
      }
    },
    [message]
  );

  const openPatient = useCallback(
    async (patientId: string, preferredChartId?: string, targetTab: PatientTab = 'chart') => {
      try {
        const detail = await fetchPatient(patientId);
        setActivePatient(detail);
        setIsNewDraft(false);
        setDraft({
          name: detail.name,
          record_no: detail.record_no,
          gender: detail.gender,
          birth_date: detail.birth_date,
        });
        setView('patient');
        setTab(targetTab);
        statsKeyRef.current = '';
        if (detail.charts.length > 0) {
          const targetId =
            preferredChartId && detail.charts.some((c) => c.id === preferredChartId)
              ? preferredChartId
              : detail.charts[0].id;
          const loaded = await loadChartDetail(targetId);
          if (detail.charts[0].id === targetId) {
            setLatestChart(loaded);
          } else {
            const latest = await fetchChart(detail.charts[0].id);
            setLatestChart({ ...latest, data: buildChartData(latest.data) });
          }
        } else {
          setActiveChart(null);
          setLatestChart(null);
          setChartDate('');
          setIsDirty(false);
        }
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载患者信息失败');
      }
    },
    [loadChartDetail, message]
  );

  const startNewPatient = useCallback(() => {
    setActivePatient(null);
    setActiveChart(null);
    setLatestChart(null);
    setChartDate('');
    setIsDirty(false);
    setIsNewDraft(true);
    setDraft({ name: '', record_no: '', gender: '', birth_date: '' });
    setStatsRows([]);
    statsKeyRef.current = '';
    setView('patient');
    setTab('basic');
  }, []);

  const confirmDiscardIfNeeded = useCallback(
    (action: () => void | Promise<void>) => {
      const parts: string[] = [];
      if (patientDirty) parts.push('患者信息');
      if (chartDirty) parts.push('检查表');
      if (parts.length === 0) {
        void action();
        return;
      }
      modal.confirm({
        title: `${parts.join('和')}有未保存的修改`,
        content: '继续将丢弃未保存的修改，确定吗？',
        okText: '丢弃并继续',
        okButtonProps: { danger: true },
        cancelText: '返回编辑',
        onOk: () => action(),
      });
    },
    [chartDirty, modal, patientDirty]
  );

  const handleSavePatient = async () => {
    if (!draft.name.trim()) {
      message.warning('请填写患者姓名（必填）');
      return;
    }
    setSavingPatient(true);
    try {
      if (isNewDraft || !activePatient) {
        const created = await createPatient({ ...draft, name: draft.name.trim() });
        setActivePatient(created);
        setIsNewDraft(false);
        setDraft({
          name: created.name,
          record_no: created.record_no,
          gender: created.gender,
          birth_date: created.birth_date,
        });
        message.success(`患者已保存，病历号 ${created.record_no}`);
        setTab('chart');
        void loadFirstPage(searchQuery);
      } else {
        const updated = await updatePatient(activePatient.id, {
          ...draft,
          name: draft.name.trim(),
        });
        setActivePatient(updated);
        setDraft({
          name: updated.name,
          record_no: updated.record_no,
          gender: updated.gender,
          birth_date: updated.birth_date,
        });
        message.success('患者信息已保存');
        void loadFirstPage(searchQuery);
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存患者信息失败');
    } finally {
      setSavingPatient(false);
    }
  };

  const handleDeletePatient = async () => {
    if (!activePatient) return;
    try {
      await deletePatient(activePatient.id);
      message.success('已删除患者档案');
      setActivePatient(null);
      setActiveChart(null);
      setView('home');
      void loadFirstPage(searchQuery);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除患者失败');
    }
  };

  const handleSaveChart = useCallback(
    async (data: ChartData) => {
      if (!activeChart) return;
      const updated = await updateChart(activeChart.id, {
        chart_date: chartDate || activeChart.chart_date,
        data,
        bone_loss_percent: praInputs.boneLossPercent,
        smoking: praInputs.smoking,
        systemic: praInputs.systemic,
      });
      setActiveChart((prev) => (prev ? { ...prev, ...updated, data } : null));
      setLatestChart((prev) =>
        prev && prev.id === activeChart.id ? { ...prev, ...updated, data } : prev
      );
      setSavedPraInputs(praInputs);
      setIsDirty(false);
      setSavedToken((t) => t + 1);
      statsKeyRef.current = '';
      if (activePatient) {
        setActivePatient(await fetchPatient(activePatient.id));
      }
      void loadFirstPage(searchQuery);
    },
    [activeChart, activePatient, chartDate, loadFirstPage, praInputs, searchQuery]
  );

  // Auto-save PRA inputs (bone loss, smoking, systemic) with debounce.
  useEffect(() => {
    if (!activeChart || !praDirty) return;
    const chartId = activeChart.id;
    const snapshot = praInputs;
    const timer = window.setTimeout(() => {
      updateChart(chartId, {
        bone_loss_percent: snapshot.boneLossPercent,
        smoking: snapshot.smoking,
        systemic: snapshot.systemic,
      })
        .then((updated) => {
          setActiveChart((prev) => (prev && prev.id === chartId ? { ...prev, ...updated } : prev));
          setLatestChart((prev) => (prev && prev.id === chartId ? { ...prev, ...updated } : prev));
          setSavedPraInputs((prev) =>
            prev.boneLossPercent === snapshot.boneLossPercent &&
            prev.smoking === snapshot.smoking &&
            prev.systemic === snapshot.systemic
              ? prev
              : snapshot
          );
        })
        .catch((err) => {
          message.error(err instanceof Error ? err.message : 'PRA 指标自动保存失败');
        });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [activeChart, praDirty, praInputs]);

  // Ctrl+S saves the chart.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && activeChart) {
        e.preventDefault();
        handleSaveChart(latestChartDataRef.current)
          .then(() => message.success('牙周检查表已保存'))
          .catch((err) => message.error(err instanceof Error ? err.message : '保存失败'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeChart, handleSaveChart, message]);

  const handleCreateChart = async (values: { chart_date: string; copy_from_chart_id?: string }) => {
    if (!activePatient) return;
    setSubmittingChart(true);
    try {
      const created = await createPatientChart(activePatient.id, {
        chart_date: values.chart_date,
        data: values.copy_from_chart_id ? undefined : createDefaultChartData(),
        copy_from_chart_id: values.copy_from_chart_id,
      });
      message.success('已新建牙周检查表');
      setNewChartModalOpen(false);
      void loadFirstPage(searchQuery);
      await openPatient(activePatient.id, created.id, 'chart');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '新建检查表失败');
    } finally {
      setSubmittingChart(false);
    }
  };

  const handleDeleteChart = async (chartId: string) => {
    if (!activePatient) return;
    try {
      await deleteChart(chartId);
      message.success('已删除该次检查记录');
      void loadFirstPage(searchQuery);
      await openPatient(activePatient.id, undefined, 'chart');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除检查表失败');
    }
  };

  const handleDateChange = async (nextDate: string) => {
    setChartDate(nextDate);
    if (!activeChart || !nextDate) return;
    try {
      await updateChart(activeChart.id, { chart_date: nextDate });
      setActiveChart((prev) => (prev ? { ...prev, chart_date: nextDate } : null));
      setLatestChart((prev) =>
        prev && prev.id === activeChart.id ? { ...prev, chart_date: nextDate } : prev
      );
      statsKeyRef.current = '';
      if (activePatient) setActivePatient(await fetchPatient(activePatient.id));
      void loadFirstPage(searchQuery);
      message.success('检查日期已更新');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '更新日期失败');
    }
  };

  const handleImportQrAsNew = useCallback(
    async (decoded: DecodedChartQrResult) => {
      const importedDate = decoded.meta?.chart_date?.trim() || new Date().toISOString().slice(0, 10);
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
          });
          targetPatientId = createdPatient.id;
        }
        const createdChart = await createPatientChart(targetPatientId, {
          chart_date: importedDate,
          data: normalizedData,
        });
        void loadFirstPage(searchQuery);
        await openPatient(targetPatientId, createdChart.id, 'chart');
        message.success('已从二维码新建牙周检查记录');
      } catch (err) {
        message.error(err instanceof Error ? err.message : '二维码导入新建记录失败');
        throw err;
      }
    },
    [activePatient, loadFirstPage, message, openPatient, searchQuery]
  );

  const handleApplyQrToCurrent = useCallback(
    (decoded: DecodedChartQrResult) => {
      if (!activeChart) return;
      const normalizedData = buildChartData(decoded.chartData, { legacyZeroBlank: false });
      if (decoded.hasMeta && decoded.meta?.chart_date) {
        setChartDate(decoded.meta.chart_date);
      }
      setActiveChart((prev) => (prev ? { ...prev, data: normalizedData } : null));
      latestChartDataRef.current = normalizedData;
      setWorkspaceToken((t) => t + 1);
      setIsDirty(true);
      message.success('已将二维码数据填入当前检查表，请核对后点击保存');
    },
    [activeChart, message]
  );

  // Stats tab: aggregate every chart of the saved patient.
  useEffect(() => {
    if (view !== 'patient' || tab !== 'stats' || !activePatient) return;
    const key = `${activePatient.id}:${activePatient.charts.map((c) => c.id).join(',')}:${savedToken}`;
    if (statsKeyRef.current === key) return;
    statsKeyRef.current = key;
    let cancelled = false;
    setLoadingStats(true);
    Promise.all(activePatient.charts.map((c) => fetchChart(c.id)))
      .then((details) => {
        if (cancelled) return;
        const rows = details
          .map((d) => computeStats(d.id, d.chart_date, buildChartData(d.data)))
          .sort((a, b) => a.chartDate.localeCompare(b.chartDate));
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
  }, [activePatient, message, savedToken, tab, view]);

  const ageText = formatAge(draft.birth_date);
  const summaryMeta = [
    draft.gender ? genderLabel(draft.gender) : null,
    draft.birth_date ? `${draft.birth_date}${ageText ? `（${ageText}）` : ''}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const tabsLocked = isNewDraft || !activePatient;
  const latestStats = statsRows[statsRows.length - 1];
  const prevStats = statsRows[statsRows.length - 2];
  const delta = (cur?: number, prev?: number, unit = '') => {
    if (cur == null || prev == null) return null;
    const diff = cur - prev;
    if (diff === 0) return <span className="stat-delta flat">较上次持平</span>;
    return (
      <span className={`stat-delta ${diff < 0 ? 'down' : 'up'}`}>
        较上次 {diff < 0 ? '↓' : '↑'} {Math.abs(diff)}
        {unit}
      </span>
    );
  };

  const currentStats = computeExamStats(currentChartData);
  const currentPra = computePra(currentStats, praInputs, draft.birth_date, chartDate);
  const latestPra = latestChart
    ? computePra(
        computeExamStats(latestChart.data),
        {
          boneLossPercent: latestChart.bone_loss_percent,
          smoking: latestChart.smoking ?? '',
          systemic: latestChart.systemic ?? '',
        },
        draft.birth_date,
        latestChart.chart_date
      )
    : null;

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
              <Space>
                {headerExtra}
                <Button icon={<ScanOutlined />} onClick={() => setScanQrOpen(true)}>
                  扫码导入
                </Button>
                <Button type="primary" icon={<UserAddOutlined />} onClick={startNewPatient}>
                  新建患者
                </Button>
              </Space>
            </header>

            <Input
              className="patient-search"
              size="large"
              allowClear
              prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
              placeholder="按姓名或病历号搜索（模糊匹配）…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />

            <div ref={patientListRef} className="patient-list">
              {patients.map((item) => {
                const itemAge = formatAge(item.birth_date);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="patient-row"
                    onClick={() => void openPatient(item.id)}
                  >
                    <span className="avatar">{item.name.slice(0, 1) || '?'}</span>
                    <span className="patient-main">
                      <span className="patient-name">{item.name}</span>
                      <span className="patient-meta">
                        {[item.gender ? genderLabel(item.gender) : null, itemAge]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </span>
                    </span>
                    <Tag className="record-tag">{item.record_no}</Tag>
                    <span className="patient-recent">
                      {item.last_chart_date ? (
                        <>
                          最近检查 <strong>{item.last_chart_date}</strong>
                          <small>{item.chart_count} 次检查</small>
                        </>
                      ) : (
                        <small>暂无检查</small>
                      )}
                    </span>
                    <span className="row-arrow">›</span>
                  </button>
                );
              })}
              {!loadingList && patients.length === 0 ? (
                <Card>
                  <Empty
                    description={searchQuery ? '未找到匹配患者' : '暂无患者，点击右上角新建'}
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
                        confirmDiscardIfNeeded(() => {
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
                    {patientDirty ? <span className="dirty-dot">● 未保存</span> : null}
                  </div>
                </header>

                <Tabs
                  className="patient-tabs"
                  activeKey={tab}
                  onChange={(key) => {
                    const next = key as PatientTab;
                    if (next === tab) return;
                    confirmDiscardIfNeeded(() => setTab(next));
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
                        <Tooltip title="先保存患者信息">指标统计与变化</Tooltip>
                      ) : (
                        '指标统计与变化'
                      ),
                      disabled: tabsLocked,
                    },
                  ]}
                />
                {headerExtra}
              </div>
            </div>

            <div className={`patient-body${tab === 'chart' && activePatient ? ' is-chart' : ''}`}>
              <div className="patient-body-inner">
            {tab === 'basic' ? (
              <div className="basic-layout">
                <div className="basic-main">
                <Card className="form-card" title="基本信息">
                  <div className="form-grid">
                    <label>
                      姓名 <span className="required">*</span>
                      <Input
                        size="large"
                        placeholder="请输入患者姓名"
                        value={draft.name}
                        onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                      />
                    </label>
                    <label>
                      病历号（留空自动生成）
                      <Input
                        size="large"
                        placeholder="留空自动生成"
                        value={draft.record_no}
                        onChange={(e) => setDraft((d) => ({ ...d, record_no: e.target.value }))}
                      />
                    </label>
                    <label>
                      性别
                      <Select<Gender>
                        size="large"
                        style={{ width: '100%' }}
                        value={draft.gender}
                        onChange={(gender) => setDraft((d) => ({ ...d, gender }))}
                        options={[
                          { value: '', label: '未填写' },
                          { value: 'male', label: '男' },
                          { value: 'female', label: '女' },
                        ]}
                      />
                    </label>
                    <label>
                      出生日期
                      <Input
                        size="large"
                        type="date"
                        value={draft.birth_date}
                        onChange={(e) => setDraft((d) => ({ ...d, birth_date: e.target.value }))}
                      />
                    </label>
                    <label>
                      吸烟（最近一次检查）
                      <Input
                        size="large"
                        readOnly
                        value={
                          latestChart
                            ? `${SMOKING_LABELS[latestChart.smoking ?? '']} · ${latestChart.chart_date}`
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
                            ? `${SYSTEMIC_LABELS[latestChart.systemic ?? '']} · ${latestChart.chart_date}`
                            : '未记录'
                        }
                      />
                    </label>
                  </div>
                  <Space style={{ marginTop: 20 }}>
                    <Button
                      type="primary"
                      icon={<SaveOutlined />}
                      loading={savingPatient}
                      onClick={() => void handleSavePatient()}
                    >
                      {isNewDraft ? '保存并进入检查表' : '保存修改'}
                    </Button>
                    {patientDirty && activePatient ? (
                      <Button
                        onClick={() =>
                          setDraft({
                            name: activePatient.name,
                            record_no: activePatient.record_no,
                            gender: activePatient.gender,
                            birth_date: activePatient.birth_date,
                          })
                        }
                      >
                        撤销修改
                      </Button>
                    ) : null}
                  </Space>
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
                        <Button danger icon={<DeleteOutlined />}>
                          删除患者
                        </Button>
                      </Popconfirm>
                    </div>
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

            {tab === 'chart' && activePatient ? (
              <div className="chart-layout">
                <aside className="date-list">
                  <div className="date-list-head">
                    <h4>检查日期</h4>
                    <button
                      type="button"
                      className="date-item new"
                      onClick={() => confirmDiscardIfNeeded(() => setNewChartModalOpen(true))}
                    >
                      <PlusOutlined /> 新建检查
                    </button>
                  </div>
                  <div className="date-list-scroll">
                    {activePatient.charts.map((chart, index) => (
                      <div
                        key={chart.id}
                        className={`date-item${chart.id === activeChart?.id ? ' on' : ''}`}
                      >
                        <button
                          type="button"
                          className="date-item-main"
                          onClick={() => {
                            if (chart.id === activeChart?.id) return;
                            confirmDiscardIfNeeded(async () => { await loadChartDetail(chart.id); });
                          }}
                        >
                          <span className="date-item-text">{chart.chart_date}</span>
                          {index === 0 ? <span className="date-latest-dot" title="最新" /> : null}
                        </button>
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
                            aria-label={`删除 ${chart.chart_date} 检查记录`}
                            title="删除本次检查"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <DeleteOutlined />
                          </button>
                        </Popconfirm>
                      </div>
                    ))}
                  </div>
                </aside>

                <section className="chart-main">
                  <div className="chart-toolbar">
                    <Button icon={<ScanOutlined />} onClick={() => setScanQrOpen(true)}>
                      扫码导入
                    </Button>
                    <Dropdown
                      disabled={!activeChart}
                      menu={{
                        items: [
                          { key: 'qr', icon: <QrcodeOutlined />, label: '导出二维码' },
                        ],
                        onClick: ({ key }) => {
                          if (key === 'qr') {
                            setExportQrData(latestChartDataRef.current);
                            setExportQrOpen(true);
                          }
                        },
                      }}
                    >
                      <Button>
                        导出 <DownOutlined />
                      </Button>
                    </Dropdown>
                    {activeChart ? (
                      <>
                        <span className="toolbar-label">
                          <CalendarOutlined /> 检查日期
                        </span>
                        <Input
                          type="date"
                          value={chartDate}
                          onChange={(e) => void handleDateChange(e.target.value)}
                          style={{ width: 150 }}
                        />
                      </>
                    ) : null}
                    <span className="toolbar-spacer" />
                    {chartDirty ? <span className="dirty-dot">● 未保存</span> : null}
                    <Button
                      icon={<PrinterOutlined />}
                      disabled={!activeChart}
                      onClick={() => {
                        setPrintData(latestChartDataRef.current);
                        window.setTimeout(() => {
                          const electronPrint = (
                            window as Window & {
                              electronAPI?: { printPreview?: () => Promise<void> };
                            }
                          ).electronAPI?.printPreview;
                          if (electronPrint) {
                            electronPrint().catch((err) => {
                              message.error(
                                err instanceof Error ? err.message : '打开打印预览失败'
                              );
                            });
                          } else {
                            window.print();
                          }
                        }, 50);
                      }}
                    >
                      打印
                    </Button>
                    <Button
                      type="primary"
                      icon={<SaveOutlined />}
                      disabled={!activeChart}
                      onClick={() =>
                        handleSaveChart(latestChartDataRef.current)
                          .then(() => message.success('牙周检查表已保存'))
                          .catch((err) =>
                            message.error(err instanceof Error ? err.message : '保存失败')
                          )
                      }
                    >
                      保存
                    </Button>
                  </div>

                  {!activeChart ? (
                    <Card>
                      <Empty description="该患者暂无牙周检查表">
                        <Button
                          type="primary"
                          icon={<PlusOutlined />}
                          onClick={() => setNewChartModalOpen(true)}
                        >
                          立即新建检查表
                        </Button>
                      </Empty>
                    </Card>
                  ) : (
                    <Card size="small" loading={loadingChart} className="workspace-card">
                      <PerioChartWorkspace
                        key={`${activeChart.id}-${workspaceToken}`}
                        initialChartData={activeChart.data}
                        hideRecognize
                        hideSave
                        savedToken={savedToken}
                        onDirtyChange={(dirty, data) => {
                          setIsDirty(dirty);
                          latestChartDataRef.current = data;
                          setCurrentChartData(data);
                        }}
                        onSave={handleSaveChart}
                      />
                    </Card>
                  )}

                  {activeChart ? (
                    <>
                      <div className="float-actions">
                        <button
                          type="button"
                          className={`float-btn${floatPanel === 'stats' ? ' on' : ''}`}
                          onClick={() =>
                            setFloatPanel((v) => (v === 'stats' ? null : 'stats'))
                          }
                        >
                          统计
                        </button>
                        <button
                          type="button"
                          className={`float-btn alt${floatPanel === 'pra' ? ' on' : ''}`}
                          onClick={() => setFloatPanel((v) => (v === 'pra' ? null : 'pra'))}
                        >
                          PRA
                        </button>
                      </div>
                      {floatPanel === 'stats' ? (
                        <div className="float-card">
                          <div className="float-card-head">
                            <strong>当次检查统计</strong>
                            <button type="button" onClick={() => setFloatPanel(null)}>
                              ✕
                            </button>
                          </div>
                          <div className="stats-grid">
                            <div>在位牙<b>{currentStats.probableTeeth}</b></div>
                            <div>BOP<b>{currentStats.bopPercent}%</b></div>
                            <div>PD 均值<b>{currentStats.pdMean}mm</b></div>
                            <div>菌斑 PCR<b>{currentStats.plaquePercent}%</b></div>
                            <div>PD≥4 位点<b>{currentStats.pd4Plus}</b></div>
                            <div>PD≥5 位点<b>{currentStats.pd5Plus}</b></div>
                            <div>PD≥6 位点<b>{currentStats.pd6Plus}</b></div>
                            <div>GM 最大<b>{currentStats.recMax}mm</b></div>
                            <div>松动≥I<b>{currentStats.mobilityTeeth} 颗</b></div>
                            <div>根分叉≥I<b>{currentStats.furcationTeeth} 颗</b></div>
                          </div>
                        </div>
                      ) : null}
                      {floatPanel === 'pra' ? (
                        <div className="float-card">
                          <div className="float-card-head">
                            <strong>PRA 风险因素参考分层</strong>
                            <PraOverallBadge pra={currentPra} />
                            <button type="button" onClick={() => setFloatPanel(null)}>
                              ✕
                            </button>
                          </div>
                          <div className="pra-card-inputs">
                            <label>
                              <span>最大骨吸收</span>
                              <Input
                                size="small"
                                type="number"
                                min={0}
                                max={100}
                                suffix="%"
                                value={praInputs.boneLossPercent ?? ''}
                                onChange={(e) =>
                                  setPraInputs((v) => ({
                                    ...v,
                                    boneLossPercent:
                                      e.target.value === '' ? null : Number(e.target.value),
                                  }))
                                }
                              />
                            </label>
                            <label>
                              <span>吸烟</span>
                              <Select<SmokingStatus>
                                size="small"
                                value={praInputs.smoking}
                                onChange={(smoking) => setPraInputs((v) => ({ ...v, smoking }))}
                                options={[
                                  { value: '', label: '未记录' },
                                  { value: 'none', label: SMOKING_LABELS.none },
                                  { value: 'light', label: SMOKING_LABELS.light },
                                  { value: 'heavy', label: SMOKING_LABELS.heavy },
                                ]}
                              />
                            </label>
                            <label>
                              <span>全身因素</span>
                              <Select<SystemicFactor>
                                size="small"
                                value={praInputs.systemic}
                                onChange={(systemic) => setPraInputs((v) => ({ ...v, systemic }))}
                                options={[
                                  { value: '', label: '未记录' },
                                  { value: 'none', label: SYSTEMIC_LABELS.none },
                                  { value: 'present', label: SYSTEMIC_LABELS.present },
                                ]}
                              />
                            </label>
                          </div>
                          <PraDetail pra={currentPra} radarSize={300} />
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </section>
              </div>
            ) : null}

            {tab === 'stats' && activePatient ? (
              <Spin spinning={loadingStats}>
                {statsRows.length === 0 && !loadingStats ? (
                  <Card>
                    <Empty description="暂无检查记录，先在检查表页新建检查" />
                  </Card>
                ) : (
                  <>
                    <div className="stat-cards">
                      <Card size="small" className="stat-card">
                        <p className="stat-k">BOP 出血位点</p>
                        <p className="stat-v">{latestStats?.bopPercent ?? '—'}%</p>
                        {delta(latestStats?.bopPercent, prevStats?.bopPercent, '%')}
                      </Card>
                      <Card size="small" className="stat-card">
                        <p className="stat-k">PD ≥ 4mm 位点</p>
                        <p className="stat-v">{latestStats?.pd4Plus ?? '—'}</p>
                        {delta(latestStats?.pd4Plus, prevStats?.pd4Plus)}
                      </Card>
                      <Card size="small" className="stat-card">
                        <p className="stat-k">PD ≥ 6mm 位点</p>
                        <p className="stat-v">{latestStats?.pd6Plus ?? '—'}</p>
                        {delta(latestStats?.pd6Plus, prevStats?.pd6Plus)}
                      </Card>
                      <Card size="small" className="stat-card">
                        <p className="stat-k">菌斑 PCR</p>
                        <p className="stat-v">{latestStats?.plaquePercent ?? '—'}%</p>
                        {delta(latestStats?.plaquePercent, prevStats?.plaquePercent, '%')}
                      </Card>
                      <Card size="small" className="stat-card">
                        <p className="stat-k">检查次数</p>
                        <p className="stat-v">{statsRows.length}</p>
                        <span className="stat-delta flat">
                          {statsRows[0]?.chartDate.slice(0, 7)} 至{' '}
                          {latestStats?.chartDate.slice(0, 7)}
                        </span>
                      </Card>
                    </div>
                    <div className="trend-grid">
                      <TrendChart
                        title="BOP 出血位点占比"
                        color="#0d9488"
                        format={(v) => `${v}%`}
                        points={statsRows.map((r) => ({ label: r.chartDate, value: r.bopPercent }))}
                      />
                      <TrendChart
                        title="PD ≥ 4mm 位点数"
                        color="#2563eb"
                        format={(v) => `${v}`}
                        points={statsRows.map((r) => ({ label: r.chartDate, value: r.pd4Plus }))}
                      />
                      <TrendChart
                        title="PD ≥ 6mm 位点数"
                        color="#dc2626"
                        format={(v) => `${v}`}
                        points={statsRows.map((r) => ({ label: r.chartDate, value: r.pd6Plus }))}
                      />
                      <TrendChart
                        title="菌斑 PCR"
                        color="#d97706"
                        format={(v) => `${v}%`}
                        points={statsRows.map((r) => ({ label: r.chartDate, value: r.plaquePercent }))}
                      />
                    </div>
                    <Card size="small" title="历次检查对比">
                      <table className="stats-table">
                        <thead>
                          <tr>
                            <th>检查日期</th>
                            <th>BOP</th>
                            <th>PD ≥ 4mm</th>
                            <th>PD ≥ 6mm</th>
                            <th>菌斑 PCR</th>
                            <th>缺失牙</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[...statsRows].reverse().map((r) => (
                            <tr key={r.chartId}>
                              <td>{r.chartDate}</td>
                              <td>{r.bopPercent}%</td>
                              <td>{r.pd4Plus}</td>
                              <td>{r.pd6Plus}</td>
                              <td>{r.plaquePercent}%</td>
                              <td>{r.missingTeeth}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </Card>
                  </>
                )}
              </Spin>
            ) : null}
              </div>
            </div>
          </main>
        )}
      </div>

      <NewChartModal
        open={newChartModalOpen}
        patientName={activePatient?.name || ''}
        existingCharts={activePatient?.charts || []}
        submitting={submittingChart}
        onCancel={() => setNewChartModalOpen(false)}
        onSubmit={handleCreateChart}
      />
      <QrExportModal
        open={exportQrOpen}
        onClose={() => setExportQrOpen(false)}
        patientName={draft.name || activePatient?.name || ''}
        chartDate={chartDate}
        notes=""
        chartData={exportQrData}
      />
      <QrScanModal
        open={scanQrOpen}
        onClose={() => setScanQrOpen(false)}
        hasActiveChart={activeChart != null}
        onImportAsNew={handleImportQrAsNew}
        onApplyToCurrent={handleApplyQrToCurrent}
      />
      {activePatient && activeChart ? (
        <PrintSheet
          patientName={draft.name || activePatient.name}
          gender={draft.gender}
          birthDate={draft.birth_date}
          chartDate={chartDate}
          chartData={printData ?? activeChart.data}
          stats={computeExamStats(printData ?? currentChartData)}
          pra={computePra(
            computeExamStats(printData ?? currentChartData),
            praInputs,
            draft.birth_date,
            chartDate
          )}
        />
      ) : null}
    </>
  );
}
