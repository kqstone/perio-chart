import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Flex, Modal, QRCode, Space, Spin, Switch, Tag, Typography, message } from 'antd';
import { CopyOutlined, DownloadOutlined } from '@ant-design/icons';
import { encodeChartQrPayload, type ChartData, type EncodeChartQrResult } from '@kqstone/perio-chart';

const { Text } = Typography;

interface QrExportModalProps {
  open: boolean;
  onClose: () => void;
  patientName: string;
  chartDate: string;
  notes: string;
  chartData: ChartData;
  /** Merged-view export: one-way snapshot of the derived result only. */
  mergedSnapshot?: boolean;
}

export const QrExportModal: React.FC<QrExportModalProps> = ({
  open,
  onClose,
  patientName,
  chartDate,
  notes,
  chartData,
  mergedSnapshot = false,
}) => {
  const [includeMeta, setIncludeMeta] = useState(true);
  const [encodeState, setEncodeState] = useState<{
    key: string;
    result: EncodeChartQrResult | null;
    error: string | null;
  }>({ key: '', result: null, error: null });
  const qrWrapperRef = useRef<HTMLDivElement>(null);

  const currentKey = open
    ? `${includeMeta ? '1' : '0'}:${patientName}:${chartDate}:${notes}:${JSON.stringify(chartData)}`
    : '';
  const encoding = open && encodeState.key !== currentKey;
  const encoded = encodeState.key === currentKey ? encodeState.result : null;
  const error = encodeState.key === currentKey ? encodeState.error : null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const targetKey = currentKey;

    encodeChartQrPayload({
      chartData,
      meta: {
        patient_name: patientName,
        chart_date: chartDate,
        notes,
      },
      includeMeta,
    })
      .then((result) => {
        if (!cancelled) {
          setEncodeState({ key: targetKey, result, error: null });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setEncodeState({
            key: targetKey,
            result: null,
            error: err instanceof Error ? err.message : '生成二维码数据失败',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, currentKey, chartData, patientName, chartDate, notes, includeMeta]);

  const handleCopyPayload = async () => {
    if (!encoded) return;
    try {
      // navigator.clipboard needs a secure context; the standalone
      // intranet install serves plain HTTP on a LAN IP, where it is
      // undefined. Fall back to the legacy textarea copy there.
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(encoded.payload);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = encoded.payload;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textarea);
        if (!ok) throw new Error('copy failed');
      }
      message.success('已复制二维码编码文本');
    } catch {
      message.error('复制失败，请检查剪贴板权限');
    }
  };

  const handleDownloadPng = () => {
    const canvas = qrWrapperRef.current?.querySelector('canvas');
    if (!canvas) {
      message.error('二维码尚未渲染完成');
      return;
    }
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    const safeName = (patientName || 'perio-chart').replace(/[\\/:*?"<>|]/g, '_');
    a.href = url;
    a.download = `${safeName}-${chartDate || 'chart'}.png`;
    a.click();
  };

  const ratioPct = encoded && encoded.rawJsonBytes > 0
    ? ((encoded.qrCharLength / encoded.rawJsonBytes) * 100).toFixed(1)
    : null;

  return (
    <Modal
      title={mergedSnapshot ? '导出合并结果二维码（单向快照）' : '导出检查表二维码'}
      open={open}
      onCancel={onClose}
      destroyOnHidden
      width={460}
      footer={
        <Space>
          <Button icon={<CopyOutlined />} disabled={!encoded} onClick={handleCopyPayload}>
            复制编码文本
          </Button>
          <Button
            type="primary"
            icon={<DownloadOutlined />}
            disabled={!encoded}
            onClick={handleDownloadPng}
          >
            下载二维码 PNG
          </Button>
          <Button onClick={onClose}>关闭</Button>
        </Space>
      }
    >
      <Flex vertical gap={14} align="center">
        {mergedSnapshot ? (
          <Alert
            type="info"
            showIcon
            style={{ width: '100%' }}
            title="单向快照：仅含合并后的单份结果，不含源记录与合并关系，不支持扫码回导为合并视图；扫码仅可作为独立普通检查导入。"
          />
        ) : null}
        <Flex
          align="center"
          justify="space-between"
          style={{ width: '100%', padding: '8px 12px', background: '#fafafa', borderRadius: 6 }}
        >
          <Text>包含患者姓名、检查日期与备注</Text>
          <Switch checked={includeMeta} onChange={setIncludeMeta} />
        </Flex>

        {error ? (
          <Alert type="error" title={error} showIcon style={{ width: '100%' }} />
        ) : encoding || !encoded ? (
          <Flex align="center" justify="center" style={{ height: 280 }}>
            <Spin description="正在压缩编码检查表..." />
          </Flex>
        ) : (
          <>
            <div
              ref={qrWrapperRef}
              style={{
                padding: 12,
                background: '#ffffff',
                borderRadius: 8,
                border: '1px solid #f0f0f0',
              }}
            >
              <QRCode
                value={encoded.payload}
                size={280}
                errorLevel="M"
                type="canvas"
                bgColor="#ffffff"
              />
            </div>

            <Flex vertical gap={6} align="center" style={{ width: '100%' }}>
              <Space wrap size={6}>
                <Tag color="blue">原始 JSON: {encoded.rawJsonBytes} B</Tag>
                <Tag color="cyan">位打包: {encoded.binaryBytes} B</Tag>
                <Tag color="green">
                  二维码长度: {encoded.qrCharLength} 字符
                  {ratioPct ? ` (${ratioPct}%)` : ''}
                </Tag>
              </Space>
              <Text type="secondary" style={{ fontSize: 12, textAlign: 'center' }}>
                采用紧凑位打包 + deflate-raw + Base64（PC1）压缩整张 32 牙检查表
              </Text>
            </Flex>
          </>
        )}
      </Flex>
    </Modal>
  );
};
