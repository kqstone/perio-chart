import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Layout,
  List,
  Popconfirm,
  Space,
  Tag,
  Typography,
} from 'antd';
import {
  CalendarOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  PrinterOutlined,
  QrcodeOutlined,
  ScanOutlined,
  SearchOutlined,
  UserAddOutlined,
  UserOutlined,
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
  fetchPatients,
  formatAge,
  genderLabel,
  updateChart,
  updatePatient,
  type ChartDetail,
  type PatientDetail,
  type PatientPayload,
  type PatientSummary,
} from './api';
import { NewChartModal } from './NewChartModal';
import { PatientModal } from './PatientModal';
import { QrExportModal } from './components/QrExportModal';
import { QrScanModal } from './components/QrScanModal';
import { PrintSheet } from './components/PrintSheet';

const { Header, Sider, Content } = Layout;
const { Title, Text } = Typography;

export default function App() {
  const { message, modal } = AntdApp.useApp();

  const [patients, setPatients] = useState<PatientSummary[]>([]);
  const [loadingPatients, setLoadingPatients] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [activePatient, setActivePatient] = useState<PatientDetail | null>(null);
  const [activeChart, setActiveChart] = useState<ChartDetail | null>(null);
  const [chartDate, setChartDate] = useState('');
  const [loadingChart, setLoadingChart] = useState(false);

  const [isDirty, setIsDirty] = useState(false);
  const [savedToken, setSavedToken] = useState(0);
  const latestChartDataRef = useRef<ChartData>(createDefaultChartData());

  const [patientModalOpen, setPatientModalOpen] = useState(false);
  const [editingPatient, setEditingPatient] = useState<PatientDetail | null>(null);
  const [submittingPatient, setSubmittingPatient] = useState(false);

  const [newChartModalOpen, setNewChartModalOpen] = useState(false);
  const [submittingChart, setSubmittingChart] = useState(false);

  const [exportQrOpen, setExportQrOpen] = useState(false);
  const [exportQrData, setExportQrData] = useState<ChartData>(() => createDefaultChartData());
  const [printData, setPrintData] = useState<ChartData | null>(null);
  const [scanQrOpen, setScanQrOpen] = useState(false);
  const [workspaceToken, setWorkspaceToken] = useState(0);

  const loadPatients = useCallback(
    async (query = searchQuery) => {
      setLoadingPatients(true);
      try {
        const items = await fetchPatients(query);
        setPatients(items);
        return items;
      } catch (err) {
        message.error(err instanceof Error ? err.message : '无法连接后端服务，请确认 SQLite API 已启动');
        return [];
      } finally {
        setLoadingPatients(false);
      }
    },
    [message, searchQuery]
  );

  const loadChartDetail = useCallback(
    async (chartId: number) => {
      setLoadingChart(true);
      try {
        const detail = await fetchChart(chartId);
        const normalized = buildChartData(detail.data);
        setActiveChart({ ...detail, data: normalized });
        setChartDate(detail.chart_date);
        latestChartDataRef.current = normalized;
        setIsDirty(false);
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载牙周检查表失败');
      } finally {
        setLoadingChart(false);
      }
    },
    [message]
  );

  const selectPatient = useCallback(
    async (patientId: number, preferredChartId?: number) => {
      try {
        const detail = await fetchPatient(patientId);
        setActivePatient(detail);
        if (detail.charts.length > 0) {
          const targetId =
            preferredChartId && detail.charts.some((c) => c.id === preferredChartId)
              ? preferredChartId
              : detail.charts[0].id;
          await loadChartDetail(targetId);
        } else {
          setActiveChart(null);
          setChartDate('');
          setIsDirty(false);
        }
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载患者信息失败');
      }
    },
    [loadChartDetail, message]
  );

  // Initial load
  useEffect(() => {
    fetchPatients('')
      .then((items) => {
        setPatients(items);
        if (items.length > 0) {
          selectPatient(items[0].id);
        }
      })
      .catch(() => {
        message.error('无法连接后端服务，请确认 SQLite API 已启动');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadPatients(searchQuery);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery, loadPatients]);

  const confirmDiscardIfDirty = useCallback(
    (action: () => void | Promise<void>) => {
      if (!isDirty) {
        void action();
        return;
      }
      modal.confirm({
        title: '当前检查表有未保存的修改',
        content: '切换前是否丢弃未保存的修改？',
        okText: '丢弃并继续',
        okButtonProps: { danger: true },
        cancelText: '返回编辑',
        onOk: () => action(),
      });
    },
    [isDirty, modal]
  );

  const handleSaveChart = useCallback(
    async (data: ChartData) => {
      if (!activeChart) return;
      const updated = await updateChart(activeChart.id, {
        chart_date: chartDate || activeChart.chart_date,
        data,
      });
      setActiveChart((prev) => (prev ? { ...prev, ...updated, data } : null));
      setIsDirty(false);
      setSavedToken((t) => t + 1);
      if (activePatient) {
        const refreshed = await fetchPatient(activePatient.id);
        setActivePatient(refreshed);
      }
      await loadPatients(searchQuery);
    },
    [activeChart, activePatient, chartDate, loadPatients, searchQuery]
  );

  // Ctrl+S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (activeChart) {
          e.preventDefault();
          handleSaveChart(latestChartDataRef.current)
            .then(() => message.success('牙周检查表已保存'))
            .catch((err) => message.error(err instanceof Error ? err.message : '保存失败'));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeChart, handleSaveChart, message]);

  const handlePatientModalSubmit = async (values: PatientPayload) => {
    setSubmittingPatient(true);
    try {
      if (editingPatient) {
        const updated = await updatePatient(editingPatient.id, values);
        setActivePatient(updated);
        message.success('患者档案已更新');
        setPatientModalOpen(false);
        await loadPatients(searchQuery);
      } else {
        const created = await createPatient(values);
        message.success('已新建患者档案');
        setPatientModalOpen(false);
        setSearchQuery('');
        await loadPatients('');
        await selectPatient(created.id);
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存患者档案失败');
    } finally {
      setSubmittingPatient(false);
    }
  };

  const handleDeletePatient = async (patientId: number) => {
    try {
      await deletePatient(patientId);
      message.success('已删除患者档案');
      const items = await loadPatients(searchQuery);
      if (activePatient?.id === patientId) {
        if (items.length > 0) {
          await selectPatient(items[0].id);
        } else {
          setActivePatient(null);
          setActiveChart(null);
          setChartDate('');
          setIsDirty(false);
        }
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除患者失败');
    }
  };

  const handleCreateChart = async (values: { chart_date: string; copy_from_chart_id?: number }) => {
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
      await loadPatients(searchQuery);
      await selectPatient(activePatient.id, created.id);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '新建检查表失败');
    } finally {
      setSubmittingChart(false);
    }
  };

  const handleDeleteChart = async (chartId: number) => {
    if (!activePatient) return;
    try {
      await deleteChart(chartId);
      message.success('已删除该次检查记录');
      await loadPatients(searchQuery);
      await selectPatient(activePatient.id);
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
      if (activePatient) {
        const refreshed = await fetchPatient(activePatient.id);
        setActivePatient(refreshed);
      }
      await loadPatients(searchQuery);
      message.success('检查日期已更新');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '更新日期失败');
    }
  };

  const handleImportQrAsNew = useCallback(
    async (decoded: DecodedChartQrResult) => {
      const importedDate =
        decoded.meta?.chart_date?.trim() || new Date().toISOString().slice(0, 10);
      const normalizedData = buildChartData(decoded.chartData);
      try {
        let targetPatientId = activePatient?.id;
        if (!targetPatientId) {
          const importedName =
            decoded.meta?.patient_name?.trim() || `扫码导入 ${patients.length + 1}`;
          const createdPatient = await createPatient({ name: importedName });
          targetPatientId = createdPatient.id;
        }
        const createdChart = await createPatientChart(targetPatientId, {
          chart_date: importedDate,
          data: normalizedData,
        });
        await loadPatients(searchQuery);
        await selectPatient(targetPatientId, createdChart.id);
        message.success('已从二维码新建牙周检查记录');
      } catch (err) {
        message.error(err instanceof Error ? err.message : '二维码导入新建记录失败');
        throw err;
      }
    },
    [activePatient, loadPatients, message, patients.length, searchQuery, selectPatient]
  );

  const handleApplyQrToCurrent = useCallback(
    (decoded: DecodedChartQrResult) => {
      if (!activeChart) return;
      const normalizedData = buildChartData(decoded.chartData);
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

  const ageText = useMemo(
    () => (activePatient ? formatAge(activePatient.birth_date) : null),
    [activePatient]
  );

  return (
    <>
    <Layout className="app-shell" style={{ minHeight: '100vh' }}>
      <Header
        className="no-print"
        style={{
          background: '#fff',
          borderBottom: '1px solid #f0f0f0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 20px',
          height: 56,
        }}
      >
        <Space size={12}>
          <Title level={4} style={{ margin: 0 }}>
            牙周检查临床工作台
          </Title>
          <Tag color="blue">SQLite 本地库</Tag>
        </Space>
        <Space>
          <Button icon={<ScanOutlined />} onClick={() => setScanQrOpen(true)}>
            扫码录入
          </Button>
          <Button
            icon={<QrcodeOutlined />}
            disabled={!activeChart}
            onClick={() => {
              setExportQrData(latestChartDataRef.current);
              setExportQrOpen(true);
            }}
          >
            导出二维码
          </Button>
          <Button
            type="primary"
            icon={<UserAddOutlined />}
            onClick={() => {
              setEditingPatient(null);
              setPatientModalOpen(true);
            }}
          >
            新建患者
          </Button>
          <Button
            icon={<PrinterOutlined />}
            disabled={!activeChart}
            onClick={() => {
              setPrintData(latestChartDataRef.current);
              // Let the print sheet render with the latest data first.
              window.setTimeout(() => window.print(), 50);
            }}
          >
            打印检查表
          </Button>
        </Space>
      </Header>

      <Layout>
        <Sider
          width={290}
          theme="light"
          className="no-print"
          style={{
            borderRight: '1px solid #f0f0f0',
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <Input
            allowClear
            prefix={<SearchOutlined style={{ color: '#bfbfbf' }} />}
            placeholder="搜索姓名或病历号..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ marginBottom: 10 }}
          />
          <Flex justify="space-between" align="center" style={{ marginBottom: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              患者列表 ({patients.length})
            </Text>
          </Flex>
          <div style={{ flex: 1, overflowY: 'auto' }}>
            <List
              loading={loadingPatients}
              dataSource={patients}
              locale={{ emptyText: searchQuery ? '未找到匹配患者' : '暂无患者，请先新建' }}
              renderItem={(item) => {
                const isSelected = item.id === activePatient?.id;
                const itemAge = formatAge(item.birth_date);
                return (
                  <List.Item
                    onClick={() => {
                      if (item.id === activePatient?.id) return;
                      confirmDiscardIfDirty(() => selectPatient(item.id));
                    }}
                    style={{
                      cursor: 'pointer',
                      padding: '10px 12px',
                      borderRadius: 8,
                      border: isSelected ? '1px solid #91caff' : '1px solid transparent',
                      background: isSelected ? '#e6f4ff' : '#fafafa',
                      marginBottom: 6,
                      transition: 'all 0.15s',
                    }}
                  >
                    <div style={{ width: '100%' }}>
                      <Flex justify="space-between" align="center">
                        <Space size={6}>
                          <Text strong>{item.name}</Text>
                          {item.gender ? (
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              {genderLabel(item.gender)}
                              {itemAge ? ` · ${itemAge}` : ''}
                            </Text>
                          ) : itemAge ? (
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              {itemAge}
                            </Text>
                          ) : null}
                        </Space>
                        <Tag color={item.chart_count > 0 ? 'processing' : 'default'} style={{ margin: 0 }}>
                          {item.chart_count} 次检查
                        </Tag>
                      </Flex>
                      <Flex justify="space-between" align="center" style={{ marginTop: 4 }}>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          病历号: {item.record_no}
                        </Text>
                        {item.last_chart_date ? (
                          <Text type="secondary" style={{ fontSize: 11 }}>
                            {item.last_chart_date}
                          </Text>
                        ) : null}
                      </Flex>
                    </div>
                  </List.Item>
                );
              }}
            />
          </div>
        </Sider>

        <Content className="print-only-content" style={{ padding: 16, overflow: 'auto' }}>
          {!activePatient ? (
            <Card>
              <Empty description="请选择左侧患者，或点击右上角“新建患者”" />
            </Card>
          ) : (
            <Flex vertical gap={12}>
              {/* Patient Banner */}
              <Card size="small">
                <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
                  <Space size={16} wrap>
                    <Space size={8}>
                      <UserOutlined style={{ color: '#1677ff', fontSize: 16 }} />
                      <Title level={5} style={{ margin: 0 }}>
                        {activePatient.name}
                      </Title>
                    </Space>
                    <Tag>{activePatient.record_no}</Tag>
                    <Text type="secondary">性别：{genderLabel(activePatient.gender)}</Text>
                    <Text type="secondary">
                      出生日期：{activePatient.birth_date || '未填写'}
                      {ageText ? `（${ageText}）` : ''}
                    </Text>
                    {activeChart ? (
                      <Text type="secondary">本次检查日期：{chartDate}</Text>
                    ) : null}
                  </Space>

                  <Space className="no-print">
                    <Button
                      size="small"
                      icon={<EditOutlined />}
                      onClick={() => {
                        setEditingPatient(activePatient);
                        setPatientModalOpen(true);
                      }}
                    >
                      编辑档案
                    </Button>
                    <Popconfirm
                      title={`确定删除患者“${activePatient.name}”吗？`}
                      description="删除患者将同时删除其名下所有牙周检查记录。"
                      okText="确定删除"
                      okButtonProps={{ danger: true }}
                      cancelText="取消"
                      onConfirm={() => handleDeletePatient(activePatient.id)}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />}>
                        删除患者
                      </Button>
                    </Popconfirm>
                  </Space>
                </Flex>
              </Card>

              {/* Examination Switcher Bar */}
              <Card size="small" className="no-print">
                <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
                  <Space wrap align="center">
                    <Text strong>历次检查 ({activePatient.charts.length})：</Text>
                    {activePatient.charts.length === 0 ? (
                      <Text type="secondary">暂无检查记录</Text>
                    ) : (
                      activePatient.charts.map((chart, index) => {
                        const isCurrent = chart.id === activeChart?.id;
                        return (
                          <Button
                            key={chart.id}
                            size="small"
                            type={isCurrent ? 'primary' : 'default'}
                            icon={<CalendarOutlined />}
                            onClick={() => {
                              if (isCurrent) return;
                              confirmDiscardIfDirty(() => loadChartDetail(chart.id));
                            }}
                          >
                            {chart.chart_date}
                            {index === 0 ? ' (最新)' : ''}
                          </Button>
                        );
                      })
                    )}
                    <Button
                      size="small"
                      type="dashed"
                      icon={<PlusOutlined />}
                      onClick={() =>
                        confirmDiscardIfDirty(() => setNewChartModalOpen(true))
                      }
                    >
                      新建检查
                    </Button>
                  </Space>

                  {activeChart ? (
                    <Space>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        检查日期:
                      </Text>
                      <Input
                        type="date"
                        size="small"
                        value={chartDate}
                        onChange={(e) => handleDateChange(e.target.value)}
                        style={{ width: 140 }}
                      />
                      <Popconfirm
                        title="确定删除本次检查记录吗？"
                        okText="确定"
                        okButtonProps={{ danger: true }}
                        cancelText="取消"
                        onConfirm={() => handleDeleteChart(activeChart.id)}
                      >
                        <Button size="small" danger icon={<DeleteOutlined />}>
                          删除本次检查
                        </Button>
                      </Popconfirm>
                    </Space>
                  ) : null}
                </Flex>
              </Card>

              {/* Periodontal Chart Workspace */}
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
                <Card size="small" loading={loadingChart} style={{ overflowX: 'auto' }}>
                  <PerioChartWorkspace
                    key={`${activeChart.id}-${workspaceToken}`}
                    initialChartData={activeChart.data}
                    hideRecognize
                    savedToken={savedToken}
                    onDirtyChange={(dirty, data) => {
                      setIsDirty(dirty);
                      latestChartDataRef.current = data;
                    }}
                    onSave={handleSaveChart}
                  />
                </Card>
              )}
            </Flex>
          )}
        </Content>
      </Layout>

      <PatientModal
        open={patientModalOpen}
        editingPatient={editingPatient}
        submitting={submittingPatient}
        onCancel={() => setPatientModalOpen(false)}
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

      <QrExportModal
        open={exportQrOpen}
        onClose={() => setExportQrOpen(false)}
        patientName={activePatient?.name || ''}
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
    </Layout>
    {activePatient && activeChart ? (
      <PrintSheet
        patientName={activePatient.name}
        gender={activePatient.gender}
        birthDate={activePatient.birth_date}
        chartDate={chartDate}
        chartData={printData ?? activeChart.data}
      />
    ) : null}
  </>
  );
}
