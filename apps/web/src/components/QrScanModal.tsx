import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Descriptions,
  Flex,
  Input,
  Modal,
  Select,
  Space,
  Tabs,
  Tag,
  Typography,
  Upload,
} from 'antd';
import {
  CameraOutlined,
  CheckCircleOutlined,
  FileImageOutlined,
  FileTextOutlined,
  InboxOutlined,
  ReloadOutlined,
  WarningFilled,
} from '@ant-design/icons';
import jsQR from 'jsqr';
import { decodeChartQrPayload, type ChartData, type DecodedChartQrResult } from '@kqstone/perio-chart';
import {
  evaluateQrOverwriteGuard,
  getLocalTodayDate,
  resolveQrNewChartDate,
  summarizeChartContent,
} from '../chartGuards';
import type { PraInputs } from '../pra';
import { ScannerWedgeBuffer } from './scannerWedge';

const { Text } = Typography;
const { Dragger } = Upload;

interface QrScanModalProps {
  open: boolean;
  onClose: () => void;
  hasActiveChart: boolean;
  /** A merged view is active: apply-to-current is forbidden (read-only
   * derivation); importing as a new independent chart stays allowed. */
  mergedViewActive?: boolean;
  /** Read-only lock on the active patient: disables overwrite. */
  readOnly?: boolean;
  /** Active target chart metadata used to decide direct overwrite vs confirmation. */
  targetChartDate?: string | null;
  targetChartData?: ChartData | null;
  targetPra?: PraInputs | null;
  onImportAsNew: (decoded: DecodedChartQrResult) => Promise<void>;
  onApplyToCurrent: (decoded: DecodedChartQrResult) => void;
}

type ScanTabKey = 'camera' | 'image' | 'text';

async function decodeQrFromImageBlob(blob: Blob): Promise<string> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('无法读取该图片文件'));
      image.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('浏览器不支持 Canvas 2D 解码');
    }
    ctx.drawImage(img, 0, 0);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const qr = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (!qr?.data) {
      throw new Error('未在图片中识别到有效二维码，请确认二维码清晰完整');
    }
    return qr.data;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const QrScanModal: React.FC<QrScanModalProps> = ({
  open,
  onClose,
  hasActiveChart,
  mergedViewActive = false,
  readOnly = false,
  targetChartDate = null,
  targetChartData = null,
  targetPra = null,
  onImportAsNew,
  onApplyToCurrent,
}) => {
  const [activeTab, setActiveTab] = useState<ScanTabKey>('camera');
  const [decoded, setDecoded] = useState<DecodedChartQrResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [rawText, setRawText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmOverwriteOpen, setConfirmOverwriteOpen] = useState(false);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string | undefined>(undefined);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const decodingRef = useRef(false);
  const confirmCancelBtnRef = useRef<HTMLButtonElement>(null);
  const confirmNewBtnRef = useRef<HTMLButtonElement>(null);

  const today = getLocalTodayDate();
  const newChartDate = resolveQrNewChartDate(decoded?.meta?.chart_date, today);
  const overwriteDecision = open
    ? evaluateQrOverwriteGuard({
        hasActiveChart,
        mergedViewActive,
        readOnly,
        chartDate: targetChartDate,
        chartData: targetChartData,
        pra: targetPra,
        today,
      })
    : {
        canOverwrite: false,
        blockReason: null,
        needsConfirm: false,
        isNotToday: false,
        isNonEmpty: false,
        defaultFocus: null,
        message: '',
      };
  const contentSummary = open && confirmOverwriteOpen
    ? summarizeChartContent(targetChartData, targetPra)
    : { teethCount: 0, itemCount: 0, labels: [] as string[] };

  const stopCamera = useCallback(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleDecodedPayload = useCallback(async (payloadText: string) => {
    if (decodingRef.current) return;
    decodingRef.current = true;
    try {
      const result = await decodeChartQrPayload(payloadText);
      stopCamera();
      setError(null);
      setDecoded(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : '二维码解析失败');
    } finally {
      decodingRef.current = false;
    }
  }, [stopCamera]);

  // USB scanners in keyboard-wedge mode type the payload; capture it
  // anywhere in the modal (except while typing in a field) so scanning
  // works without a camera. UVC scanner cameras use the camera tab below.
  useEffect(() => {
    if (!open || decoded) return;
    const buffer = new ScannerWedgeBuffer();
    let idleTimer: number | null = null;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const payload = buffer.feed(e.key, performance.now());
      if (idleTimer != null) window.clearTimeout(idleTimer);
      if (payload) {
        e.preventDefault();
        void handleDecodedPayload(payload);
        return;
      }
      idleTimer = window.setTimeout(() => {
        const idlePayload = buffer.flushIdle(performance.now());
        if (idlePayload) void handleDecodedPayload(idlePayload);
      }, 350);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (idleTimer != null) window.clearTimeout(idleTimer);
    };
  }, [open, decoded, handleDecodedPayload]);

  const resetModalState = useCallback(() => {
    stopCamera();
    setDecoded(null);
    setError(null);
    setCameraError(null);
    setRawText('');
    setConfirmOverwriteOpen(false);
  }, [stopCamera]);

  const handleClose = useCallback(() => {
    resetModalState();
    onClose();
  }, [resetModalState, onClose]);

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }
  }, [open, stopCamera]);

  useEffect(() => {
    if (!open || !navigator.mediaDevices?.enumerateDevices) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (!cancelled) {
          setCameras(devices.filter((d) => d.kind === 'videoinput'));
        }
      } catch {
        // Enumeration is best-effort; getUserMedia below reports real errors.
      }
    };
    void refresh();
    navigator.mediaDevices.addEventListener?.('devicechange', refresh);
    return () => {
      cancelled = true;
      navigator.mediaDevices.removeEventListener?.('devicechange', refresh);
    };
  }, [open]);

  useEffect(() => {
    if (!open || activeTab !== 'camera' || decoded) {
      stopCamera();
      return;
    }

    let cancelled = false;

    const startCamera = async () => {
      await Promise.resolve();
      if (cancelled) return;
      setCameraError(null);

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('当前浏览器或页面环境不支持摄像头访问，请使用“上传/粘贴图片”或“粘贴编码文本”');
        return;
      }

      try {
        // Desktop/USB cameras often have no 'environment' facing mode, and
        // a previously picked device may have been unplugged: fall back
        // through progressively looser constraints before giving up.
        const attempts: MediaStreamConstraints[] = [
          ...(selectedCameraId
            ? [{ video: { deviceId: { exact: selectedCameraId } }, audio: false }]
            : []),
          { video: { facingMode: { ideal: 'environment' } }, audio: false },
          { video: true, audio: false },
        ];
        let stream: MediaStream | null = null;
        let lastError: unknown = null;
        for (const constraints of attempts) {
          try {
            stream = await navigator.mediaDevices.getUserMedia(constraints);
            break;
          } catch (err) {
            lastError = err;
            const name = err instanceof Error ? err.name : '';
            if (name !== 'NotFoundError' && name !== 'OverconstrainedError') break;
          }
        }
        if (!stream) throw lastError ?? new Error('摄像头启动失败');
        // Labels become available after permission is granted.
        void navigator.mediaDevices
          .enumerateDevices()
          .then((devices) => setCameras(devices.filter((d) => d.kind === 'videoinput')))
          .catch(() => undefined);
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const scanFrame = () => {
          if (cancelled || !videoRef.current || !canvasRef.current) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v.readyState === v.HAVE_ENOUGH_DATA && v.videoWidth > 0 && v.videoHeight > 0) {
            c.width = v.videoWidth;
            c.height = v.videoHeight;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, 0, 0, c.width, c.height);
              const imageData = ctx.getImageData(0, 0, c.width, c.height);
              const qr = jsQR(imageData.data, imageData.width, imageData.height, {
                inversionAttempts: 'attemptBoth',
              });
              if (qr?.data) {
                void handleDecodedPayload(qr.data);
                return;
              }
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame);
        };

        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        if (!cancelled) {
          const name = err instanceof Error ? err.name : '';
          const hint =
            name === 'NotFoundError' || name === 'OverconstrainedError'
              ? '未检测到摄像头设备。USB 扫码枪多为键盘模式而非摄像头，可直接对准二维码扫描（无需打开摄像头），或切换到“粘贴编码文本”后扫描'
              : name === 'NotAllowedError'
                ? '摄像头权限被拒绝，请在系统设置中允许本应用使用摄像头；USB 扫码枪也可直接扫描（键盘模式，无需摄像头）'
                : name === 'NotReadableError'
                  ? '摄像头被其他程序占用，请关闭占用摄像头的程序后重试'
                  : '可切换到“上传/粘贴图片”识别二维码，USB 扫码枪也可直接扫描';
          const msg = err instanceof Error ? err.message : '摄像头启动失败';
          setCameraError(`无法打开摄像头 (${msg})。${hint}`);
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, activeTab, decoded, selectedCameraId, handleDecodedPayload, stopCamera]);

  const handleImageBlob = useCallback(async (blob: Blob) => {
    setError(null);
    try {
      const qrText = await decodeQrFromImageBlob(blob);
      await handleDecodedPayload(qrText);
    } catch (err) {
      setError(err instanceof Error ? err.message : '识别图片二维码失败');
    }
  }, [handleDecodedPayload]);

  useEffect(() => {
    if (!open || activeTab !== 'image' || decoded) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void handleImageBlob(blob);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, activeTab, decoded, handleImageBlob]);

  useEffect(() => {
    if (!confirmOverwriteOpen) return;
    const timer = window.setTimeout(() => {
      if (overwriteDecision.defaultFocus === 'new') {
        confirmNewBtnRef.current?.focus();
      } else if (overwriteDecision.defaultFocus === 'cancel') {
        confirmCancelBtnRef.current?.focus();
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [confirmOverwriteOpen, overwriteDecision.defaultFocus]);

  const handleReset = () => {
    setDecoded(null);
    setError(null);
    setConfirmOverwriteOpen(false);
  };

  const handleCreateNew = async () => {
    if (!decoded) return;
    setSubmitting(true);
    try {
      await onImportAsNew(decoded);
      handleClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleApplyCurrent = () => {
    if (!decoded || !overwriteDecision.canOverwrite) return;
    if (overwriteDecision.needsConfirm) {
      setConfirmOverwriteOpen(true);
      return;
    }
    onApplyToCurrent(decoded);
    handleClose();
  };

  const handleConfirmOverwrite = () => {
    if (!decoded || !overwriteDecision.canOverwrite) {
      setConfirmOverwriteOpen(false);
      return;
    }
    onApplyToCurrent(decoded);
    handleClose();
  };

  return (
    <>
    <Modal
      title="扫描二维码录入检查表"
      open={open}
      onCancel={handleClose}
      destroyOnHidden
      width={540}
      footer={
        decoded ? (
          <Space wrap>
            <Button icon={<ReloadOutlined />} onClick={handleReset} disabled={submitting}>
              重新扫描
            </Button>
            {hasActiveChart && !mergedViewActive && (
              <Button
                onClick={handleApplyCurrent}
                disabled={submitting || !overwriteDecision.canOverwrite}
              >
                覆盖当前检查表
              </Button>
            )}
            <Button
              type="primary"
              icon={<CheckCircleOutlined />}
              loading={submitting}
              onClick={handleCreateNew}
            >
              新建检查记录（{newChartDate}）
            </Button>
          </Space>
        ) : (
          <Button onClick={handleClose}>取消</Button>
        )
      }
    >
      <Flex vertical gap={12}>
        {mergedViewActive ? (
          <Alert
            type="warning"
            showIcon
            title="合并视图只读，不支持扫码导入到合并视图；可新建为独立普通检查记录。"
          />
        ) : null}
        {error && <Alert type="error" title={error} showIcon />}

        {decoded ? (
          <Flex vertical gap={12}>
            <Alert
              type="success"
              showIcon
              title="二维码解析成功，请确认录入方式"
            />
            <Descriptions bordered size="small" column={2}>
              <Descriptions.Item label="协议版本">v{decoded.version}</Descriptions.Item>
              <Descriptions.Item label="患者元数据">
                {decoded.hasMeta ? '包含' : '仅牙周数据'}
              </Descriptions.Item>
              {decoded.hasMeta && decoded.meta && (
                <>
                  <Descriptions.Item label="患者姓名">
                    {decoded.meta.patient_name || '（空）'}
                  </Descriptions.Item>
                  <Descriptions.Item label="检查日期">
                    {decoded.meta.chart_date || '（空）'}
                  </Descriptions.Item>
                  <Descriptions.Item label="备注" span={2}>
                    {decoded.meta.notes || '（无）'}
                  </Descriptions.Item>
                </>
              )}
              <Descriptions.Item label="数据摘要" span={2}>
                <Space wrap size={6}>
                  <Tag color="blue">已记录牙位: {decoded.summary.recordedTeeth}</Tag>
                  <Tag>缺失牙: {decoded.summary.missingTeeth}</Tag>
                  <Tag color="orange">PD≥4mm 位点: {decoded.summary.pd4PlusSites}</Tag>
                  <Tag color={decoded.summary.bopExamined === false ? 'default' : 'red'}>
                    {decoded.summary.bopExamined === false ? 'BOP: 未查' : `BOP 位点: ${decoded.summary.bopSites}`}
                  </Tag>
                  {decoded.summary.piExamined ? (
                    <Tag color="gold">PI+: {decoded.summary.piPositiveSites ?? 0} 位点</Tag>
                  ) : null}
                  {decoded.summary.ktwRecordedTeeth ? (
                    <Tag color={decoded.summary.ktwLt2Teeth ? 'gold' : 'default'}>
                      KTW: {decoded.summary.ktwRecordedTeeth}牙
                      {decoded.summary.ktwLt2Teeth ? ` (<2mm: ${decoded.summary.ktwLt2Teeth})` : ''}
                    </Tag>
                  ) : null}
                  {decoded.summary.supExamined ? (
                    <Tag color={decoded.summary.supPositiveSites ? 'volcano' : 'green'}>
                      SUP+: {decoded.summary.supPositiveSites ?? 0} 位点
                    </Tag>
                  ) : null}
                </Space>
              </Descriptions.Item>
            </Descriptions>
          </Flex>
        ) : (
          <Tabs
            activeKey={activeTab}
            onChange={(key) => {
              setError(null);
              setActiveTab(key as ScanTabKey);
            }}
            items={[
              {
                key: 'camera',
                label: (
                  <span>
                    <CameraOutlined /> 摄像头扫码
                  </span>
                ),
                children: (
                  <Flex vertical gap={10}>
                    {cameras.length > 1 ? (
                      <Select
                        value={selectedCameraId}
                        onChange={(value) => setSelectedCameraId(value)}
                        placeholder="选择摄像头（USB 扫码摄像头）"
                        options={cameras.map((camera, i) => ({
                          value: camera.deviceId,
                          label: camera.label || `摄像头 ${i + 1}`,
                        }))}
                        style={{ width: '100%' }}
                      />
                    ) : null}
                    {cameraError ? (
                      <Alert type="warning" title={cameraError} showIcon />
                    ) : (
                      <>
                        <video
                          ref={videoRef}
                          playsInline
                          muted
                          style={{
                            width: '100%',
                            maxHeight: 300,
                            borderRadius: 8,
                            background: '#111',
                            objectFit: 'cover',
                          }}
                        />
                        <canvas ref={canvasRef} style={{ display: 'none' }} />
                        <Text type="secondary" style={{ fontSize: 12, textAlign: 'center' }}>
                          请将牙周检查表二维码对准摄像头，识别成功后将自动进入确认界面。USB 扫码枪（键盘模式）无需摄像头，直接扫描即可
                        </Text>
                      </>
                    )}
                  </Flex>
                ),
              },
              {
                key: 'image',
                label: (
                  <span>
                    <FileImageOutlined /> 上传/粘贴图片
                  </span>
                ),
                children: (
                  <Dragger
                    accept="image/*"
                    showUploadList={false}
                    beforeUpload={(file) => {
                      void handleImageBlob(file);
                      return false;
                    }}
                  >
                    <p className="ant-upload-drag-icon">
                      <InboxOutlined />
                    </p>
                    <p className="ant-upload-text">点击或拖拽二维码图片到此处识别</p>
                    <p className="ant-upload-hint">
                      也支持直接按 Ctrl+V 粘贴剪贴板中的二维码截图
                    </p>
                  </Dragger>
                ),
              },
              {
                key: 'text',
                label: (
                  <span>
                    <FileTextOutlined /> 粘贴编码文本
                  </span>
                ),
                children: (
                  <Flex vertical gap={10}>
                    <Input.TextArea
                      rows={4}
                      value={rawText}
                      onChange={(e) => setRawText(e.target.value)}
                      placeholder="粘贴 PC1:... 开头的二维码压缩文本"
                    />
                    <Flex justify="end">
                      <Button
                        type="primary"
                        disabled={!rawText.trim()}
                        onClick={() => void handleDecodedPayload(rawText)}
                      >
                        解析检查表数据
                      </Button>
                    </Flex>
                  </Flex>
                ),
              },
            ]}
          />
        )}
      </Flex>
    </Modal>

    <Modal
      open={confirmOverwriteOpen && Boolean(decoded)}
      centered
      width={420}
      maskClosable={false}
      onCancel={() => setConfirmOverwriteOpen(false)}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <WarningFilled style={{ color: '#d97706' }} />
          确认覆盖当前检查表
        </span>
      }
      footer={
        <Space wrap>
          <Button
            ref={confirmCancelBtnRef}
            type="text"
            disabled={submitting}
            onClick={() => setConfirmOverwriteOpen(false)}
          >
            取消
          </Button>
          <Button
            danger
            disabled={submitting || !overwriteDecision.canOverwrite}
            onClick={handleConfirmOverwrite}
          >
            覆盖当前表
          </Button>
          <Button
            ref={confirmNewBtnRef}
            type="primary"
            loading={submitting}
            onClick={() => void handleCreateNew()}
          >
            新建检查记录（{newChartDate}）
          </Button>
        </Space>
      }
    >
      <Flex vertical gap={10}>
        <Space wrap size={6}>
          {overwriteDecision.isNotToday ? (
            <Tag color="warning">非当日</Tag>
          ) : null}
          {overwriteDecision.isNonEmpty ? (
            <Tag color="default">已有数据</Tag>
          ) : null}
          {targetChartDate ? <Tag>{targetChartDate}</Tag> : <Tag>日期缺失</Tag>}
        </Space>
        <Text>{overwriteDecision.message}</Text>
        <div
          style={{
            fontSize: 12.5,
            lineHeight: 1.75,
            color: '#475569',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: 8,
            padding: '8px 12px',
          }}
        >
          <div>
            · 目标日期：{targetChartDate?.trim() || '缺失/异常'}
            {overwriteDecision.isNotToday ? '（非当日）' : '（今日）'}
          </div>
          <div>· 当前今日：{today}</div>
          <div>
            · 扫码日期：{decoded?.meta?.chart_date?.trim() || '未包含（新建默认今日）'}
          </div>
          <div>
            · 已有内容：
            {overwriteDecision.isNonEmpty
              ? `${contentSummary.labels.join(' / ') || '已有记录'}${
                  contentSummary.teethCount > 0 ? `（${contentSummary.teethCount} 颗牙，` : '（'
                }${contentSummary.itemCount} 项记录）`
              : '空表'}
          </div>
          <div style={{ color: '#64748b', marginTop: 2 }}>
            覆盖将保留目标表日期；操作后可通过「撤销」一键恢复。
          </div>
        </div>
      </Flex>
    </Modal>
    </>
  );
};
