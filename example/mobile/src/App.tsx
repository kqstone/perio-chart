import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { App as AntdApp, Button, ConfigProvider, Popconfirm, Select, Tag, message } from 'antd';
import {
  ClearOutlined,
  EditOutlined,
  QrcodeOutlined,
  RobotOutlined,
  RollbackOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  PerioChartBoard,
  UPPER_TEETH_LEFT_TO_RIGHT,
  createDefaultChartData,
  normalizePlaque,
  type ChartData,
  type ToothData,
  type ToothFieldValue,
} from '../../../src/index';
import '../../../src/PerioChart.css';
import './mobile.css';
import { AiEntryDrawer } from './components/AiEntryDrawer';
import { QrExportModal } from './components/QrExportModal';
import { SettingsModal } from './components/SettingsModal';
import { ToothQuickSheet } from './components/ToothQuickSheet';
import { SherpaAsr, type AsrStatusResult } from './native/sherpaAsr';
import {
  loadLlmConfig,
  loadStoredChart,
  saveLlmConfig,
  saveStoredChart,
  type LlmConfig,
} from './storage/localStore';

const ALL_TEETH = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];

function MobileWorkspace() {
  const [chartData, setChartData] = useState<ChartData>(() => loadStoredChart());
  const [undoSnapshot, setUndoSnapshot] = useState<ChartData | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => loadLlmConfig());

  const [aiOpen, setAiOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quickToothFdi, setQuickToothFdi] = useState<number | null>(null);

  const [asrStatus, setAsrStatus] = useState<AsrStatusResult>({
    nativeSupported: false,
    modelReady: false,
    downloading: false,
    listening: false,
    hasMicPermission: false,
    modelDir: '',
  });

  const refreshAsrStatus = useCallback(async () => {
    try {
      const next = await SherpaAsr.getStatus();
      setAsrStatus(next);
    } catch {
      // Ignore outside native shell
    }
  }, []);

  useEffect(() => {
    void refreshAsrStatus();
  }, [refreshAsrStatus]);

  useEffect(() => {
    saveStoredChart(chartData);
  }, [chartData]);

  const handleSaveConfig = useCallback((next: LlmConfig) => {
    setLlmConfig(next);
    saveLlmConfig(next);
  }, []);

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
    [],
  );

  const handleApplyAiChart = useCallback(
    (nextChart: ChartData, summaryText: string) => {
      setUndoSnapshot(chartData);
      setChartData(nextChart);
      message.success(`已填入：${summaryText}`);
    },
    [chartData],
  );

  const handleUndoAi = () => {
    if (!undoSnapshot) return;
    setChartData(undoSnapshot);
    setUndoSnapshot(null);
    message.info('已撤回上一次 AI 填入');
  };

  const handleResetAll = () => {
    setUndoSnapshot(chartData);
    setChartData(createDefaultChartData());
    message.success('已重置为空白检查表');
  };

  const stats = useMemo(() => {
    let bleeding = 0;
    let totalSites = 0;
    let deepPockets = 0;
    let plaqueFree = 0;
    let plaqueSites = 0;
    let missingCount = 0;

    Object.values(chartData).forEach((tooth) => {
      if (tooth.tooth_type === 'missing') {
        missingCount += 1;
        return;
      }
      const allBop = [...tooth.bleeding_buccal, ...tooth.bleeding_lingual];
      const allPd = [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual];
      const plq = normalizePlaque(tooth.plaque);
      bleeding += allBop.filter(Boolean).length;
      totalSites += 6;
      deepPockets += allPd.filter((v) => v >= 4).length;
      plaqueFree += plq.filter((v) => !v).length;
      plaqueSites += 4;
    });

    return {
      bleeding,
      totalSites,
      bopPct: totalSites > 0 ? Math.round((bleeding / totalSites) * 100) : 0,
      pcrPct: plaqueSites > 0 ? Math.round((plaqueFree / plaqueSites) * 100) : 0,
      deepPockets,
      missingCount,
    };
  }, [chartData]);

  const handleBoardClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const fdiCell = target.closest('.tooth-fdi');
    if (!fdiCell) return;
    const match = fdiCell.textContent?.match(/\b(1[1-8]|2[1-8]|3[1-8]|4[1-8])\b/);
    if (match) {
      setQuickToothFdi(Number(match[1]));
    }
  };

  return (
    <div className="mobile-shell">
      <div className="mobile-topbar">
        <div className="mobile-stats-row">
          <span className="mobile-stat-pill" style={{ background: '#fff2f0', color: '#cf1322' }}>
            BOP {stats.bopPct}% ({stats.bleeding}/{stats.totalSites})
          </span>
          <span className="mobile-stat-pill" style={{ background: '#f6ffed', color: '#389e0d' }}>
            PCR {stats.pcrPct}%
          </span>
          <span className="mobile-stat-pill" style={{ background: '#fff7e6', color: '#d46b08' }}>
            PD≥4: {stats.deepPockets}
          </span>
          <Tag style={{ margin: 0, fontSize: 11 }}>缺牙 {stats.missingCount}</Tag>
        </div>

        <div className="mobile-actions-row">
          <Button type="primary" size="small" icon={<RobotOutlined />} onClick={() => setAiOpen(true)}>
            AI 语音/文字录入
          </Button>
          <Button size="small" icon={<QrcodeOutlined />} onClick={() => setQrOpen(true)}>
            导出二维码
          </Button>
          <Select
            size="small"
            placeholder="单牙快编"
            value={quickToothFdi ?? undefined}
            style={{ width: 100 }}
            suffixIcon={<EditOutlined />}
            onChange={(v) => setQuickToothFdi(v)}
            options={ALL_TEETH.map((fdi) => ({ label: `牙位 ${fdi}`, value: fdi }))}
          />
          {undoSnapshot ? (
            <Button size="small" icon={<RollbackOutlined />} onClick={handleUndoAi}>
              撤回
            </Button>
          ) : null}
          <Popconfirm title="确定清空当前检查表所有数据吗？" onConfirm={handleResetAll}>
            <Button size="small" danger icon={<ClearOutlined />}>
              清空
            </Button>
          </Popconfirm>
          <Button size="small" icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>
            设置
          </Button>
        </div>
      </div>

      <div className="mobile-tooth-strip">
        <span style={{ fontSize: 11, color: '#888', flexShrink: 0 }}>点击牙号快编:</span>
        {ALL_TEETH.map((fdi) => {
          const tooth = chartData[String(fdi)];
          const isMissing = tooth?.tooth_type === 'missing';
          const hasDeep = [...(tooth?.probing_depth_buccal || []), ...(tooth?.probing_depth_lingual || [])].some(
            (v) => v >= 4,
          );
          return (
            <button
              key={fdi}
              type="button"
              className={`mobile-tooth-chip ${isMissing ? 'missing' : hasDeep ? 'abnormal' : ''}`}
              onClick={() => setQuickToothFdi(fdi)}
            >
              {fdi}
            </button>
          );
        })}
      </div>

      <div className="mobile-board-card" onClick={handleBoardClick}>
        <PerioChartBoard chartData={chartData} onToothChange={handleToothChange} />
      </div>

      <AiEntryDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        currentChart={chartData}
        config={llmConfig}
        asrStatus={asrStatus}
        onOpenSettings={() => setSettingsOpen(true)}
        onApplyChart={handleApplyAiChart}
      />

      <QrExportModal open={qrOpen} onClose={() => setQrOpen(false)} chartData={chartData} />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={llmConfig}
        onSaveConfig={handleSaveConfig}
        asrStatus={asrStatus}
        onRefreshAsrStatus={refreshAsrStatus}
      />

      <ToothQuickSheet
        fdi={quickToothFdi}
        data={quickToothFdi != null ? chartData[String(quickToothFdi)] : null}
        onClose={() => setQuickToothFdi(null)}
        onChange={handleToothChange}
      />
    </div>
  );
}

export default function App() {
  return (
    <ConfigProvider>
      <AntdApp>
        <MobileWorkspace />
      </AntdApp>
    </ConfigProvider>
  );
}
