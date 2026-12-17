import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Flex, Modal, QRCode, Space, Spin, Tag, Typography, message } from 'antd';
import { CopyOutlined, DownloadOutlined } from '@ant-design/icons';
import { encodeChartQrPayload, type EncodeChartQrResult } from '../../../../src/chartQrCodec';
import type { ChartData } from '../../../../src/types';

const { Text } = Typography;

interface QrExportModalProps {
  open: boolean;
  onClose: () => void;
  chartData: ChartData;
}

export const QrExportModal: React.FC<QrExportModalProps> = ({ open, onClose, chartData }) => {
  const [encodeState, setEncodeState] = useState<{
    key: string;
    result: EncodeChartQrResult | null;
    error: string | null;
  }>({ key: '', result: null, error: null });
  const qrWrapperRef = useRef<HTMLDivElement>(null);

  const currentKey = open ? JSON.stringify(chartData) : '';
  const encoding = open && encodeState.key !== currentKey;
  const encoded = encodeState.key === currentKey ? encodeState.result : null;
  const error = encodeState.key === currentKey ? encodeState.error : null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const targetKey = currentKey;

    encodeChartQrPayload({
      chartData,
      includeMeta: false,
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
  }, [open, currentKey, chartData]);

  const handleCopyPayload = async () => {
    if (!encoded) return;
    try {
      await navigator.clipboard.writeText(encoded.payload);
      message.success('已复制 PC1 二维码文本');
    } catch {
      message.error('复制失败，请检查剪贴板权限');
    }
  };

  const handleSaveOrSharePng = async () => {
    const canvas = qrWrapperRef.current?.querySelector('canvas');
    if (!canvas) {
      message.error('二维码尚未渲染完成');
      return;
    }

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (blob && typeof navigator.share === 'function') {
      try {
        const file = new File([blob], 'perio-chart-qr.png', { type: 'image/png' });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: '牙周检查表二维码',
            files: [file],
          });
          return;
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = 'perio-chart-qr.png';
    a.click();
    message.success('已导出二维码 PNG');
  };

  return (
    <Modal
      title="导出检查表二维码"
      open={open}
      onCancel={onClose}
      destroyOnHidden
      width={380}
      footer={
        <Space wrap>
          <Button icon={<CopyOutlined />} disabled={!encoded} onClick={handleCopyPayload}>
            复制编码
          </Button>
          <Button
            type="primary"
            icon={<DownloadOutlined />}
            disabled={!encoded}
            onClick={() => void handleSaveOrSharePng()}
          >
            保存 / 分享图片
          </Button>
          <Button onClick={onClose}>关闭</Button>
        </Space>
      }
    >
      <Flex vertical gap={12} align="center">
        {error ? (
          <Alert type="error" title={error} showIcon style={{ width: '100%' }} />
        ) : encoding || !encoded ? (
          <Flex align="center" justify="center" style={{ height: 240 }}>
            <Spin description="正在压缩编码检查表..." />
          </Flex>
        ) : (
          <>
            <div
              ref={qrWrapperRef}
              style={{
                padding: 14,
                background: '#ffffff',
                borderRadius: 10,
                border: '1px solid #f0f0f0',
              }}
            >
              <QRCode value={encoded.payload} size={236} bordered={false} errorLevel="M" />
            </div>

            <Space size={[6, 6]} wrap style={{ justifyContent: 'center' }}>
              <Tag color="blue">协议: PC1 (仅表数据)</Tag>
              <Tag color="green">长度: {encoded.qrCharLength} 字符</Tag>
              <Tag>原 JSON: {encoded.rawJsonBytes} B</Tag>
            </Space>

            <Text type="secondary" style={{ fontSize: 12, textAlign: 'center' }}>
              可在电脑/网页端使用“扫码录入”直接识别恢复全部 32 颗牙数据（不含患者姓名等隐私信息）。
            </Text>
          </>
        )}
      </Flex>
    </Modal>
  );
};

