import React, { useEffect, useState } from 'react';
import { Button, Drawer, Modal, Space, Typography } from 'antd';
import { CloseOutlined, HistoryOutlined } from '@ant-design/icons';
import {
  VoiceAuditDrawer,
  VoicePanel,
  type VoiceAuditStore,
  type VoicePanelViewModel,
} from '@kqstone/perio-voice';
import '@kqstone/perio-voice/styles.css';
import type { WorkbenchVoiceDiagnostics } from './useWorkbenchVoice';

const { Text } = Typography;

export interface WorkbenchVoiceDockProps {
  open: boolean;
  onClose: () => void;
  auditOpen: boolean;
  onOpenAudit: () => void;
  onCloseAudit: () => void;
  auditStore: VoiceAuditStore;
  model: VoicePanelViewModel;
  diagnostics?: WorkbenchVoiceDiagnostics;
  samplesRef: React.MutableRefObject<number[]>;
  lastSampleAtRef: React.MutableRefObject<number>;
  privacyModalOpen: boolean;
  onConfirmPrivacy: () => void;
  onCancelPrivacy: () => void;
  isDesktop: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onEnd: () => void;
  onUndo: () => void;
  onConfirmPending: () => void;
  onCancelPending: () => void;
}

const WIDE_BREAKPOINT = 1200;

export const WorkbenchVoiceDock: React.FC<WorkbenchVoiceDockProps> = ({
  open,
  onClose,
  auditOpen,
  onOpenAudit,
  onCloseAudit,
  auditStore,
  model,
  diagnostics,
  samplesRef,
  lastSampleAtRef,
  privacyModalOpen,
  onConfirmPrivacy,
  onCancelPrivacy,
  isDesktop,
  onStart,
  onPause,
  onResume,
  onEnd,
  onUndo,
  onConfirmPending,
  onCancelPending,
}) => {
  const [isWide, setIsWide] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= WIDE_BREAKPOINT,
  );
  const [diagExpanded, setDiagExpanded] = useState(false);

  const cap = diagnostics?.runtime?.capture ?? null;
  const main = diagnostics?.main ?? null;
  const workletLabel =
    cap?.workletStatus === 'ready'
      ? '就绪'
      : cap?.workletStatus === 'loading'
        ? '加载中'
        : cap?.workletStatus === 'error'
          ? '异常'
          : '空闲';
  const gateLabel =
    diagnostics?.echoGateState === 'tts_speaking'
      ? 'TTS门控'
      : diagnostics?.echoGateState === 'tail_guard'
        ? '尾音门控'
        : diagnostics?.runtime?.echoGated || cap?.gated
          ? '已门控'
          : '放行';
  const diagError = cap?.workletError || diagnostics?.runtime?.lastError || main?.offlineLastError || main?.lastError || '';

  useEffect(() => {
    const onResize = () => setIsWide(window.innerWidth >= WIDE_BREAKPOINT);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const panelBody = (
    <div className="wb-voice-dock-inner">
      <div className="wb-voice-dock-toolbar">
        <Text strong style={{ fontSize: 13 }}>
          语音录入
        </Text>
        <Space size={4}>
          <Button
            type="text"
            size="small"
            icon={<HistoryOutlined />}
            onClick={onOpenAudit}
          >
            记录
          </Button>
          <Button
            type="text"
            size="small"
            icon={<CloseOutlined />}
            aria-label="收起语音面板"
            onClick={onClose}
          />
        </Space>
      </div>
      {/* D6A: Web & Desktop MVP omit LLM fallback callbacks. */}
      <VoicePanel
        variant="docked"
        model={model}
        samplesRef={samplesRef}
        lastSampleAtRef={lastSampleAtRef}
        onStart={onStart}
        onPause={onPause}
        onResume={onResume}
        onUndo={onUndo}
        onEnd={onEnd}
        onConfirmPending={onConfirmPending}
        onCancelPending={onCancelPending}
      />
      {diagnostics ? (
        <div
          style={{
            marginTop: 8,
            padding: '6px 8px',
            borderRadius: 8,
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            fontSize: 11,
            color: '#475569',
            lineHeight: 1.5,
          }}
          aria-label="语音拾音诊断"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span>
              采集:{workletLabel} · 帧:{cap?.frameCount ?? 0} · RMS:{(cap?.lastRms ?? 0).toFixed(3)} · 门控:{gateLabel}
            </span>
            <button
              type="button"
              onClick={() => setDiagExpanded((v) => !v)}
              style={{
                border: 'none',
                background: 'transparent',
                color: '#1677ff',
                cursor: 'pointer',
                padding: 0,
                fontSize: 11,
                flexShrink: 0,
              }}
            >
              {diagExpanded ? '收起' : '诊断'}
            </button>
          </div>
          {diagExpanded ? (
            <div style={{ marginTop: 4, borderTop: '1px dashed #cbd5e1', paddingTop: 4 }}>
              <div>
                Worklet: {cap?.workletStatus ?? 'idle'} · Ctx: {cap?.audioContextState ?? 'none'} ({cap?.inputSampleRate ?? 0}Hz→{cap?.targetSampleRate ?? 16000}Hz)
              </div>
              <div>
                音轨: {cap?.trackReadyState ?? 'none'}{cap?.trackMuted ? ' (系统静音)' : ''} · 通道:{cap?.channelCount ?? 0} · 峰值RMS:{(cap?.peakRms ?? 0).toFixed(3)} · 门控拦:{cap?.gatedFrameCount ?? 0}
              </div>
              <div>
                状态: {diagnostics.convState}/{diagnostics.runtime?.voicePhase ?? 'wake'}/{diagnostics.asrMode} · 监听:{diagnostics.runtime?.listening ? '是' : '否'} · 音频增强:{cap?.audioProcessing.echoCancellation ? '开' : '直通'}
              </div>
              {main ? (
                <div>
                  主进程: 收{main.pcmFramesReceived}帧 (云{main.pcmFramesForwardedCloud}/本地{main.pcmFramesForwardedLocal}/拦{main.pcmFramesDroppedGated}) · RMS:{main.lastMainRms.toFixed(3)} · WS:{main.wsState} · VAD:{main.vadSegmentsEmitted}段 · Worker:{main.offlineWorkerState}
                </div>
              ) : null}
            </div>
          ) : null}
          {diagError ? (
            <div style={{ marginTop: 3, color: '#dc2626', wordBreak: 'break-all' }}>
              错误: {diagError}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <>
      {open && isWide ? (
        <div className="wb-voice-dock" aria-label="停靠语音录入栏">
          {panelBody}
        </div>
      ) : null}

      {open && !isWide ? (
        <Drawer
          open
          placement="right"
          width={360}
          closable={false}
          mask={false}
          styles={{ body: { padding: 12 } }}
          onClose={onClose}
        >
          {panelBody}
        </Drawer>
      ) : null}

      <VoiceAuditDrawer
        open={auditOpen}
        onClose={onCloseAudit}
        auditStore={auditStore}
        placement="right"
        width={520}
      />

      <Modal
        open={privacyModalOpen}
        title="语音录入隐私告知"
        okText="已知晓并开始"
        cancelText="取消"
        onOk={onConfirmPrivacy}
        onCancel={onCancelPrivacy}
      >
        <Space direction="vertical" size={8}>
          <Text>
            {isDesktop
              ? '启用云端识别时，音频流将经加密连接发送至您配置的阿里云百炼（或已绑定的服务器语音中继）进行实时识别；暂停或 30 秒无录入会自动断开云端连接。'
              : '语音音频流将通过 HTTPS/WSS 加密通道经本服务器内存转发至云端识别服务（零落盘、零原文日志）；暂停、切后台、失锁或 30 秒无录入将立即断开连接。'}
          </Text>
          <Text type="warning">
            请勿在语音录入过程中口述患者姓名、病历号、手机号或身份证号等个人敏感信息。
          </Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            快捷键：Alt+V 可快速开始 / 暂停 / 恢复语音录入。
          </Text>
        </Space>
      </Modal>
    </>
  );
};
