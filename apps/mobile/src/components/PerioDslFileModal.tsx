import React, { useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Flex,
  Input,
  Modal,
  Segmented,
  Space,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  DownloadOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import type { ChartData } from '@kqstone/perio-chart';
import {
  decodeSingleChartPerio,
  encodeSingleChartPerio,
} from '@kqstone/perio-chart/package';

const { Text } = Typography;
const { TextArea } = Input;

export interface PerioDslFileModalProps {
  open: boolean;
  onClose: () => void;
  chartData: ChartData;
  onApplyChart: (nextChart: ChartData, summaryText: string) => void;
}

/**
 * Single-chart pure PerioDSL 2.0 (`.perio`) export/import modal for mobile.
 * Zero patient PII; does not touch PC1 QR codec (`QrExportModal.tsx`).
 */
export const PerioDslFileModal: React.FC<PerioDslFileModalProps> = ({
  open,
  onClose,
  chartData,
  onApplyChart,
}) => {
  const [tab, setTab] = useState<'export' | 'import'>('export');
  const [compact, setCompact] = useState<boolean>(true);
  const [importText, setImportText] = useState('');
  const [importFileName, setImportFileName] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const exportText = useMemo(
    () => (open ? encodeSingleChartPerio(chartData, undefined, { compact }) : ''),
    [open, chartData, compact],
  );

  const importPreview = useMemo(() => {
    if (!open || tab !== 'import' || !importText.trim()) return null;
    return decodeSingleChartPerio(importText, {
      fileName: importFileName || 'input.perio',
    });
  }, [open, tab, importText, importFileName]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(exportText);
      message.success('已复制单表 .perio 文本（不含隐私信息）');
    } catch {
      message.error('复制失败，请检查剪贴板权限');
    }
  };

  const handleSaveOrShare = async () => {
    const fileName = 'perio-chart.perio';
    const blob = new Blob([exportText], {
      type: 'text/vnd.perio-chart.dsl;charset=utf-8',
    });
    if (typeof navigator.share === 'function') {
      try {
        const file = new File([blob], fileName, { type: 'text/plain' });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: '牙周检查表 .perio',
            files: [file],
          });
          return;
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    message.success('已导出 .perio 文件（不含患者隐私信息）');
  };

  const handlePickFile = async (file: File) => {
    try {
      const text = await file.text();
      setImportFileName(file.name);
      setImportText(text);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '读取 .perio 文件失败');
    }
  };

  const handleApplyImport = () => {
    if (!importPreview?.ok || !importPreview.chartData) return;
    onApplyChart(
      importPreview.chartData,
      `已导入单表 .perio${importFileName ? `（${importFileName}）` : ''}`,
    );
    setImportText('');
    setImportFileName('');
    onClose();
  };

  const handleClose = () => {
    setImportText('');
    setImportFileName('');
    onClose();
  };

  const firstErr = importPreview?.diagnostics.find((d) => d.severity === 'error');

  return (
    <Modal
      title="单表 .perio 文件"
      open={open}
      onCancel={handleClose}
      destroyOnHidden
      width={400}
      footer={
        tab === 'export' ? (
          <Space wrap>
            <Button icon={<CopyOutlined />} onClick={() => void handleCopy()}>
              复制文本
            </Button>
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              onClick={() => void handleSaveOrShare()}
            >
              保存 / 分享
            </Button>
            <Button onClick={handleClose}>关闭</Button>
          </Space>
        ) : (
          <Space wrap>
            <Button
              icon={<UploadOutlined />}
              onClick={() => fileInputRef.current?.click()}
            >
              选择文件
            </Button>
            <Button
              type="primary"
              icon={<CheckOutlined />}
              disabled={!importPreview?.ok || !importPreview.chartData}
              onClick={handleApplyImport}
            >
              预览无误，应用
            </Button>
            <Button onClick={handleClose}>关闭</Button>
          </Space>
        )
      }
    >
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as 'export' | 'import')}
        items={[
          {
            key: 'export',
            label: '导出 .perio',
            children: (
              <Flex vertical gap={10}>
                <Flex align="center" justify="space-between">
                  <Space size={6}>
                    <Tag color="cyan">@perio 2</Tag>
                    <Tag>{exportText.length} 字符</Tag>
                  </Space>
                  <Segmented
                    size="small"
                    value={compact ? 'compact' : 'flat'}
                    onChange={(v) => setCompact(v === 'compact')}
                    options={[
                      { label: 'Compact', value: 'compact' },
                      { label: 'Flat', value: 'flat' },
                    ]}
                  />
                </Flex>
                <TextArea
                  readOnly
                  rows={10}
                  value={exportText}
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  仅含标准 PerioDSL 2.0 临床语义数据，不含患者姓名等隐私信息；二维码 PC1 导出独立保留。
                </Text>
              </Flex>
            ),
          },
          {
            key: 'import',
            label: '导入 .perio',
            children: (
              <Flex vertical gap={10}>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".perio,.txt,text/plain"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handlePickFile(file);
                  }}
                />
                <TextArea
                  rows={9}
                  value={importText}
                  onChange={(e) => {
                    setImportFileName('');
                    setImportText(e.target.value);
                  }}
                  placeholder={'粘贴 @perio 2 文本或点击“选择文件”导入 .perio'}
                  style={{ fontFamily: 'monospace', fontSize: 12 }}
                />
                {importPreview ? (
                  importPreview.ok ? (
                    <Alert
                      type="success"
                      showIcon
                      title="校验通过（严格临床模式，未发现越界或隐私字段），点击应用将覆盖当前表（可撤回）"
                    />
                  ) : (
                    <Alert
                      type="error"
                      showIcon
                      title={
                        firstErr
                          ? `第 ${firstErr.fileLine} 行错误：${firstErr.message}`
                          : '解析失败，请检查 .perio 内容'
                      }
                    />
                  )
                ) : null}
                <Text type="secondary" style={{ fontSize: 12 }}>
                  仅支持单表纯 PerioDSL 2.0（@perio 2）；多患者档案包（@perio-pkg）请在网页或桌面端导入。
                </Text>
              </Flex>
            ),
          },
        ]}
      />
    </Modal>
  );
};
