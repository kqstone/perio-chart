import React, { useMemo, useState } from 'react';
import { Segmented, Space, Tabs, Typography } from 'antd';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  PerioChartWorkspace,
  PerioRecognizeCompare,
  PerioTemplateEditor,
  PerioTemplatesPage,
  UPPER_TEETH_LEFT_TO_RIGHT,
  buildChartData,
  type ChartData,
  type ChartDisplayMode,
  type PerioChartLayout,
  type PerioChartTemplate,
  type PerioTemplateApi,
  type ToothData,
  type ToothFieldValue,
} from '@kqstone/perio-chart';

const { Paragraph } = Typography;

function makeMockLayout(): PerioChartLayout {
  const upperCols = UPPER_TEETH_LEFT_TO_RIGHT.map((fdi, idx) => ({
    fdi,
    x: 0.14 + (0.8 * idx) / 15,
    pinned: false,
  }));
  const lowerCols = LOWER_TEETH_LEFT_TO_RIGHT.map((fdi, idx) => ({
    fdi,
    x: 0.14 + (0.8 * idx) / 15,
    pinned: false,
  }));
  return {
    match_box: [0.06, 0.1, 0.96, 0.9],
    roi: { box: [0.06, 0.1, 0.96, 0.9], source: 'auto', mode: 'auto', locked: false, angle: 0 },
    columns: { upper: upperCols, lower: lowerCols },
    rows: [
      { id: 'u_pd_b', label: '上颌颊侧 PD', arch: 'upper', side: 'buccal', kind: 'triplet', field: 'p', y: 0.14, h: 0.04, pinned: false },
      { id: 'u_bop_b', label: '上颌颊侧 BOP', arch: 'upper', side: 'buccal', kind: 'color_bop', y: 0.2, h: 0.03, pinned: false },
      { id: 'l_pd_b', label: '下颌颊侧 PD', arch: 'lower', side: 'buccal', kind: 'triplet', field: 'p', y: 0.72, h: 0.04, pinned: false },
    ],
  };
}

function makeSampleSvgBlob(): Blob {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="720" viewBox="0 0 1200 720">
    <rect width="1200" height="720" fill="#ffffff"/>
    <rect x="72" y="72" width="1080" height="576" fill="#f8fafc" stroke="#94a3b8" stroke-width="2"/>
    <text x="600" y="42" font-family="sans-serif" font-size="20" text-anchor="middle" fill="#0f172a">Sample Periodontal Chart Sheet</text>
  </svg>`;
  return new Blob([svg], { type: 'image/svg+xml' });
}

export const PlaygroundApp: React.FC = () => {
  const [chartDisplayMode, setChartDisplayMode] = useState<ChartDisplayMode>('classic');
  const [compareChart, setCompareChart] = useState<ChartData>(() => {
    const data = buildChartData();
    data['16'].probing_depth_buccal = [4, 3, 5];
    data['16'].bleeding_buccal = [true, false, true];
    data['16'].plaque = [true, true, false, false];
    return data;
  });
  const [templates, setTemplates] = useState<PerioChartTemplate[]>([
    {
      id: 'demo-tpl',
      name: 'Florida Probe Demo',
      chart_type: 'florida_software',
      is_default: true,
      has_sample: true,
      layout: makeMockLayout(),
    },
  ]);
  const [editingId, setEditingId] = useState<string | null>(null);

  const mockApi = useMemo<PerioTemplateApi>(() => ({
    update: async (id, payload) => {
      let updated: PerioChartTemplate | undefined;
      setTemplates((prev) => prev.map((item) => {
        if (item.id !== id) return item;
        updated = { ...item, ...payload };
        return updated;
      }));
      return updated ?? templates[0];
    },
    uploadSample: async (id) => {
      const target = templates.find((item) => item.id === id) ?? templates[0];
      return { ...target, has_sample: true };
    },
    align: async (id) => templates.find((item) => item.id === id) ?? templates[0],
    tryRecognize: async () => ({
      is_periodontal_chart: true,
      chart_type: 'florida_software',
      chart_data: compareChart,
      cell_confidence: { '16.probing_depth_buccal.2': 0.45 },
      warnings: [],
      layout: makeMockLayout(),
      usage: { path: 'mock', calls: 0 },
    }),
    fetchSampleBlob: async () => makeSampleSvgBlob(),
  }), [compareChart, templates]);

  const editingTemplate = templates.find((item) => item.id === editingId) || null;

  return (
    <div style={{ padding: 24, maxWidth: 1320, margin: '0 auto' }}>
      <Space style={{ marginBottom: 12, justifyContent: 'space-between', width: '100%' }}>
        <Paragraph type="secondary" style={{ marginBottom: 0 }}>
          @kqstone/perio-chart 本地调试 Playground（纯前端组件验证，无后端服务）。
        </Paragraph>
        <Segmented
          aria-label="检查表显示方式"
          value={chartDisplayMode}
          options={[
            { label: '经典', value: 'classic' },
            { label: '解剖弧形', value: 'anatomic' },
          ]}
          onChange={(v) => setChartDisplayMode(v as ChartDisplayMode)}
        />
      </Space>
      <Tabs
        items={[
          {
            key: 'workspace',
            label: '录入工作台',
            children: (
              <PerioChartWorkspace
                initialChartData={buildChartData()}
                chartDisplayMode={chartDisplayMode}
                onSave={async (data) => {
                  console.info('Saved chart data:', data);
                }}
                onRecognize={async () => ({
                  is_periodontal_chart: true,
                  chart_type: 'florida_software',
                  chart_data: compareChart,
                  cell_confidence: { '16.probing_depth_buccal.2': 0.42 },
                  warnings: [],
                  usage: { path: 'mock', calls: 0 },
                })}
              />
            ),
          },
          {
            key: 'compare',
            label: '识别对照',
            children: (
              <PerioRecognizeCompare
                chartData={compareChart}
                chartDisplayMode={chartDisplayMode}
                cellConfidence={{ '16.probing_depth_buccal.2': 0.42 }}
                onToothChange={(fdi: number, field: keyof ToothData, value: ToothFieldValue) => {
                  setCompareChart((prev) => ({
                    ...prev,
                    [String(fdi)]: { ...prev[String(fdi)], [field]: value },
                  }));
                }}
              />
            ),
          },
          {
            key: 'templates',
            label: '模板管理',
            children: editingTemplate ? (
              <PerioTemplateEditor
                key={editingTemplate.id}
                template={editingTemplate}
                api={mockApi}
                onBack={() => setEditingId(null)}
                onTemplateChange={(next) => {
                  setTemplates((prev) => prev.map((item) => (item.id === next.id ? next : item)));
                }}
              />
            ) : (
              <PerioTemplatesPage
                templates={templates}
                onCreate={async (payload) => {
                  const row: PerioChartTemplate = {
                    id: `tpl-${Date.now()}`,
                    name: payload.name,
                    chart_type: payload.chart_type,
                    is_default: Boolean(payload.is_default),
                    has_sample: true,
                    layout: makeMockLayout(),
                  };
                  setTemplates((prev) => [...prev, row]);
                  return row;
                }}
                onEdit={(id) => setEditingId(id)}
                onDelete={async (id) => {
                  setTemplates((prev) => prev.filter((item) => item.id !== id));
                }}
              />
            ),
          },
        ]}
      />
    </div>
  );
};
