import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Layout,
  List,
  Popconfirm,
  Space,
  Typography,
  message,
} from 'antd';
import { DeleteOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import {
  PerioChartBoard,
  createDefaultChartData,
  type ChartData,
  type ToothData,
  type ToothFieldValue,
} from '@kqstone/perio-chart';

const { Header, Sider, Content } = Layout;
const { Title, Text } = Typography;

interface ChartSummary {
  id: number;
  patient_name: string;
  chart_date: string;
  notes: string;
  updated_at: string;
}

interface ChartDetail extends ChartSummary {
  data: ChartData;
}

export default function App() {
  const [charts, setCharts] = useState<ChartSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [saving, setSaving] = useState(false);

  const [activeId, setActiveId] = useState<number | null>(null);
  const [patientName, setPatientName] = useState('');
  const [chartDate, setChartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [chartData, setChartData] = useState<ChartData>(() => createDefaultChartData());

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await fetch('/api/charts');
      const json = await res.json();
      const items: ChartSummary[] = json.items || [];
      setCharts(items);
      return items;
    } catch {
      message.error('无法连接后端服务，请确认 SQLite API 已启动');
      return [];
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: number) => {
    try {
      const res = await fetch(`/api/charts/${id}`);
      if (!res.ok) throw new Error('Failed to load chart');
      const detail: ChartDetail = await res.json();
      setActiveId(detail.id);
      setPatientName(detail.patient_name);
      setChartDate(detail.chart_date);
      setNotes(detail.notes);
      setChartData({ ...createDefaultChartData(), ...(detail.data || {}) });
    } catch {
      message.error('加载牙周检查记录失败');
    }
  }, []);

  useEffect(() => {
    loadList().then((items) => {
      if (items.length > 0) {
        loadDetail(items[0].id);
      }
    });
  }, [loadList, loadDetail]);

  const handleCreate = async () => {
    const newName = `新患者 ${charts.length + 1}`;
    const today = new Date().toISOString().slice(0, 10);
    const defaultData = createDefaultChartData();
    try {
      const res = await fetch('/api/charts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patient_name: newName,
          chart_date: today,
          notes: '',
          data: defaultData,
        }),
      });
      if (!res.ok) throw new Error('Create failed');
      const created: ChartDetail = await res.json();
      message.success('已新建记录');
      await loadList();
      setActiveId(created.id);
      setPatientName(created.patient_name);
      setChartDate(created.chart_date);
      setNotes(created.notes);
      setChartData({ ...createDefaultChartData(), ...(created.data || {}) });
    } catch {
      message.error('新建记录失败');
    }
  };

  const handleSave = async () => {
    if (activeId == null) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/charts/${activeId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patient_name: patientName,
          chart_date: chartDate,
          notes,
          data: chartData,
        }),
      });
      if (!res.ok) throw new Error('Save failed');
      message.success('已保存到 SQLite 数据库');
      await loadList();
    } catch {
      message.error('保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      const res = await fetch(`/api/charts/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Delete failed');
      message.success('已删除');
      const items = await loadList();
      if (activeId === id) {
        if (items.length > 0) {
          await loadDetail(items[0].id);
        } else {
          setActiveId(null);
          setPatientName('');
          setNotes('');
          setChartData(createDefaultChartData());
        }
      }
    } catch {
      message.error('删除失败');
    }
  };

  const handleToothChange = useCallback(
    (fdi: number, field: keyof ToothData, value: ToothFieldValue) => {
      const key = String(fdi);
      setChartData((prev) => ({
        ...prev,
        [key]: {
          ...prev[key],
          [field]: value,
        },
      }));
    },
    []
  );

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header
        style={{
          background: '#fff',
          borderBottom: '1px solid #f0f0f0',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 24px',
        }}
      >
        <Title level={4} style={{ margin: 0 }}>
          Perio Chart Example (React + SQLite)
        </Title>
        <Space>
          <Button icon={<PlusOutlined />} onClick={handleCreate}>
            新建检查
          </Button>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            disabled={activeId == null}
            onClick={handleSave}
          >
            保存记录
          </Button>
        </Space>
      </Header>

      <Layout>
        <Sider width={280} theme="light" style={{ borderRight: '1px solid #f0f0f0', padding: 12 }}>
          <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
            SQLite 检查记录 ({charts.length})
          </Text>
          <List
            loading={loadingList}
            dataSource={charts}
            locale={{ emptyText: '暂无记录' }}
            renderItem={(item) => (
              <List.Item
                onClick={() => loadDetail(item.id)}
                style={{
                  cursor: 'pointer',
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: item.id === activeId ? '#e6f4ff' : 'transparent',
                  marginBottom: 4,
                }}
                actions={[
                  <Popconfirm
                    key="del"
                    title="确定删除该记录吗？"
                    onConfirm={(e) => {
                      e?.stopPropagation();
                      handleDelete(item.id);
                    }}
                  >
                    <Button
                      type="text"
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </Popconfirm>,
                ]}
              >
                <List.Item.Meta
                  title={item.patient_name}
                  description={`${item.chart_date}`}
                />
              </List.Item>
            )}
          />
        </Sider>

        <Content style={{ padding: 20, overflow: 'auto' }}>
          {activeId == null ? (
            <Card>
              <Empty description="请选择或新建一条牙周检查记录" />
            </Card>
          ) : (
            <Flex vertical gap={16}>
              <Card size="small">
                <Flex gap={12} wrap="wrap" align="center">
                  <Space>
                    <Text>患者姓名:</Text>
                    <Input
                      value={patientName}
                      onChange={(e) => setPatientName(e.target.value)}
                      style={{ width: 180 }}
                    />
                  </Space>
                  <Space>
                    <Text>检查日期:</Text>
                    <Input
                      type="date"
                      value={chartDate}
                      onChange={(e) => setChartDate(e.target.value)}
                      style={{ width: 150 }}
                    />
                  </Space>
                  <Space style={{ flex: 1, minWidth: 240 }}>
                    <Text>备注:</Text>
                    <Input
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="临床备注..."
                    />
                  </Space>
                </Flex>
              </Card>

              <Card size="small" style={{ overflowX: 'auto' }}>
                <PerioChartBoard chartData={chartData} onToothChange={handleToothChange} />
              </Card>
            </Flex>
          )}
        </Content>
      </Layout>
    </Layout>
  );
}
