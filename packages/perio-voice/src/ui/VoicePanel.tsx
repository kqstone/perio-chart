import React from 'react';
import {
  AudioOutlined,
  CheckOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  RollbackOutlined,
  SoundOutlined,
} from '@ant-design/icons';
import { VoiceWaveform } from './VoiceWaveform';
import type { VoicePanelViewModel, VoiceSiteCardModel } from './voicePanelModel';

export interface VoicePanelProps {
  variant: 'landscape' | 'portrait' | 'docked';
  model: VoicePanelViewModel;
  samplesRef: React.MutableRefObject<number[]>;
  lastSampleAtRef: React.MutableRefObject<number>;
  onPause: () => void;
  onResume: () => void;
  onStart: () => void;
  onUndo: () => void;
  onEnd: () => void;
  onConfirmPending?: () => void;
  onCancelPending?: () => void;
  onRetryLlm?: (rawText: string, calibratedText: string) => void;
  onAbortLlm?: () => void;
  onOpenAiFallback?: (text: string) => void;
}

function siteCardClass(card: VoiceSiteCardModel, compact: boolean): string {
  const cls = [compact ? 'pt-site' : 'vp-site-card'];
  if (card.severity === 'safe') cls.push('sev-safe');
  else if (card.severity === 'warning') cls.push('sev-warn');
  else if (card.severity === 'light') cls.push('sev-light');
  else if (card.severity === 'deep') cls.push('sev-deep');
  else if (card.status === 'empty') cls.push('is-empty');
  else if (card.tone === 'positive') cls.push('tone-pos');
  else if (card.tone === 'negative') cls.push('tone-neg');

  if (card.status === 'draft') cls.push('is-draft');
  if (card.status === 'current') cls.push('is-focus');
  return cls.join(' ');
}

function channelBadgeClass(tone: VoicePanelViewModel['channelTone']): string {
  if (tone === 'cloud') return 'vp-pill vp-pill-cloud';
  if (tone === 'local') return 'vp-pill vp-pill-local';
  if (tone === 'offline') return 'vp-pill vp-pill-offline';
  return 'vp-pill vp-pill-standby';
}

export const VoicePanel: React.FC<VoicePanelProps> = ({
  variant,
  model,
  samplesRef,
  lastSampleAtRef,
  onPause,
  onResume,
  onStart,
  onUndo,
  onEnd,
  onConfirmPending,
  onCancelPending,
  onRetryLlm,
  onAbortLlm,
  onOpenAiFallback,
}) => {
  const isPaused = model.theme === 'paused';
  const isStandby = model.theme === 'standby';
  const isTts = model.theme === 'tts';

  const handlePrimaryClick = () => {
    if (model.readOnly) return;
    if (model.primaryAction === 'pause') onPause();
    else if (model.primaryAction === 'resume') onResume();
    else onStart();
  };

  const renderM3Overlays = (compact: boolean) => (
    <>
      {model.readOnly && (
        <div className={`vp-m3-banner is-readonly${compact ? ' is-compact' : ''}`}>
          <span>只读已锁定：{model.readOnlyReason || '禁止语音录入与编辑'}</span>
        </div>
      )}
      {model.llmBusy && (
        <div className={`vp-m3-banner is-llm${compact ? ' is-compact' : ''}`}>
          <span>{model.llmStatusText}</span>
          {onAbortLlm && (
            <button type="button" className="vp-m3-mini-btn" onClick={onAbortLlm}>
              取消
            </button>
          )}
        </div>
      )}
      {model.pendingAction && (
        <div
          className={`vp-m3-pending${model.pendingAction.kind === 'high_risk' ? ' is-high' : ''}${compact ? ' is-compact' : ''}`}
          role="alert"
        >
          <div className="vp-m3-pending-head">
            <span>
              {model.pendingAction.kind === 'high_risk'
                ? '高危操作待确认'
                : model.pendingAction.kind === 'llm_conflict'
                  ? 'AI 结果与新录入冲突'
                  : '待确认 / 已挂起'}
            </span>
            <span className={`vp-m3-timer${model.pendingTimerPaused ? ' is-paused' : ''}`}>
              {model.pendingTimerPaused
                ? compact
                  ? `播报中 · ${model.pendingRemainingSec}s`
                  : `播报中 · 暂停计时 (${model.pendingRemainingSec}s)`
                : `${model.pendingRemainingSec}s`}
            </span>
          </div>
          <div className="vp-m3-pending-reason">{model.pendingAction.reasonText}</div>
          {model.pendingAction.calibratedText && (
            <div className="vp-m3-pending-text">「{model.pendingAction.calibratedText}」</div>
          )}
          {model.pendingAction.candidateSummary && (
            <div className="vp-m3-pending-summary">{model.pendingAction.candidateSummary}</div>
          )}
          {model.pendingVoiceHint && (
            <div className={`vp-m3-pending-hint${model.pendingTimerPaused ? ' is-paused' : ''}`}>
              {model.pendingVoiceHint}
            </div>
          )}
          <div className="vp-m3-pending-actions">
            {model.pendingAction.canConfirm && onConfirmPending && (
              <button type="button" className="vp-m3-btn is-confirm" onClick={onConfirmPending}>
                确认执行
              </button>
            )}
            {!model.pendingAction.canConfirm &&
              model.pendingAction.source === 'voice_llm' &&
              onRetryLlm && (
                <button
                  type="button"
                  className="vp-m3-btn is-retry"
                  onClick={() =>
                    onRetryLlm(
                      model.pendingAction?.rawText || '',
                      model.pendingAction?.calibratedText || '',
                    )
                  }
                >
                  重试 AI
                </button>
              )}
            {onCancelPending && (
              <button type="button" className="vp-m3-btn" onClick={onCancelPending}>
                重报 / 取消
              </button>
            )}
            {onOpenAiFallback && (
              <button
                type="button"
                className="vp-m3-btn is-ai"
                onClick={() =>
                  onOpenAiFallback(
                    model.pendingAction?.calibratedText || model.pendingAction?.rawText || '',
                  )
                }
              >
                {model.pendingAction.source === 'voice_llm' && !model.pendingAction.canConfirm
                  ? '进 AI 面板重试'
                  : 'AI 面板'}
              </button>
            )}
          </div>
        </div>
      )}
      {model.mediumRiskWarnings.length > 0 && !model.pendingAction && (
        <div className={`vp-m3-banner is-warn${compact ? ' is-compact' : ''}`}>
          <span>警示：{model.mediumRiskWarnings.join('；')}</span>
        </div>
      )}
    </>
  );

  if (variant === 'portrait') {
    return (
      <section className={`vp-card pt-panel theme-${model.theme}`} aria-label="语音录入面板">
        <div className={`pt-head${isPaused ? ' is-paused' : isStandby ? ' is-standby' : isTts ? ' is-tts' : ''}`}>
          <span className={`vp-live-dot${isPaused ? ' amber' : isStandby ? ' slate' : ''}`} />
          <span className="pt-state-title">{model.stateTitle}</span>
          <span className={channelBadgeClass(model.channelTone)}>{model.channelLabel}</span>
          <div className="pt-wf-inline">
            <VoiceWaveform
              mode={model.waveformMode}
              samplesRef={samplesRef}
              lastSampleAtRef={lastSampleAtRef}
              height={26}
              compact
            />
          </div>
          <button
            type="button"
            className={`pt-pause-chip${isPaused ? ' is-resume' : ''}`}
            onClick={handlePrimaryClick}
          >
            {model.primaryAction === 'pause' ? (
              <>
                <PauseOutlined /> 暂停
              </>
            ) : (
              <>
                <PlayCircleOutlined /> 恢复
              </>
            )}
          </button>
        </div>

        {model.showTtsStrip && (
          <div className="vp-tts-strip is-compact">
            <SoundOutlined />
            <span className="vp-tts-text">播报中：「{model.ttsStripText}」</span>
            <span className="tts-sub">暂避回声</span>
          </div>
        )}

        <div className="pt-body">
          {renderM3Overlays(true)}
          {model.tooth && (
            <div className={`pt-main-row${model.tooth.muted ? ' is-muted' : ''}`}>
              <div className="pt-tooth-col">
                <div className="pt-tooth-top">
                  <div className={`pt-fdi${model.tooth.muted ? ' paused' : ''}`}>{model.tooth.fdi}</div>
                  <div className="pt-tooth-text">
                    <span className="pt-tooth-zh">{model.tooth.zhName}</span>
                    {model.tooth.showSide && (
                      <span className="pt-tooth-side">{model.tooth.sideLabel}</span>
                    )}
                  </div>
                </div>
                <div className="pt-metric-line">
                  <span className="vp-metric-tag">
                    {model.tooth.metricCode} {model.tooth.metricName}
                  </span>
                  {model.tooth.showDirection && (
                    <span className="vp-dir-tag">{model.tooth.directionLabel}</span>
                  )}
                </div>
              </div>

              <div
                className="pt-sites-col"
                style={{ gridTemplateColumns: `repeat(${Math.max(1, model.siteCards.length)}, 1fr)` }}
              >
                {model.siteCards.map((card) => (
                  <div key={card.key} className={siteCardClass(card, true)}>
                    <span className="pt-site-lbl">{card.shortLabel}</span>
                    <span className="pt-site-val">{card.valueText}</span>
                    <span className={`pt-site-st${card.status === 'current' ? ' cur' : ''}`}>
                      {card.statusLabel}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="pt-asr-strip">
            <span className="pt-asr-text">
              {model.transcriptText}
              {model.theme === 'active' && model.isPartialTranscript && <span className="vp-caret" />}
            </span>
            {model.calibrationDiffs.length > 0 && (
              <span className="pt-asr-badge">已校准</span>
            )}
          </div>

          <div className="pt-meta-row">
            <span className="pt-last-summary">
              {model.lastCommitSummary ? (
                <>
                  刚定稿 {model.lastCommitSummary.label}：
                  <strong>{model.lastCommitSummary.valuesText}</strong> <CheckOutlined />
                </>
              ) : (
                <span>
                  {model.stateSubtitle}
                  {model.saveStatusLabel ? ` · ${model.saveStatusLabel}` : ''}
                </span>
              )}
            </span>
            <button
              type="button"
              className="pt-undo-pill"
              disabled={!model.canUndo}
              onClick={onUndo}
            >
              <RollbackOutlined /> 撤销
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <aside
      className={`vp-card ${variant === 'docked' ? 'vp-docked' : 'ls-voice-panel'} theme-${model.theme}`}
      aria-label="语音录入面板"
    >
      <div className={`vp-head${isPaused ? ' is-paused' : isStandby ? ' is-standby' : isTts ? ' is-tts' : ''}`}>
        <div className="vp-head-row">
          <div className="vp-state-left">
            <span className={`vp-live-dot${isPaused ? ' amber' : isStandby ? ' slate' : ''}`} />
            <span className="vp-state-title">{model.stateTitle}</span>
          </div>
          <div className="vp-badges">
            {model.showTtsStrip && (
              <span className="vp-pill vp-pill-tts">
                <SoundOutlined /> 播报中
              </span>
            )}
            <span className={channelBadgeClass(model.channelTone)}>{model.channelLabel}</span>
          </div>
        </div>

        <VoiceWaveform
          mode={model.waveformMode}
          samplesRef={samplesRef}
          lastSampleAtRef={lastSampleAtRef}
          height={42}
        />

        <div className="vp-head-sub">
          <span className="vp-head-sub-text">
            {model.stateSubtitle}
            {model.saveStatusLabel ? ` · ${model.saveStatusLabel}` : ''}
          </span>
          <span className="vp-elapsed">{model.elapsedText}</span>
        </div>
      </div>

      <div className="vp-body">
        {renderM3Overlays(false)}
        {model.showTtsStrip && (
          <div className="vp-tts-strip">
            <SoundOutlined />
            <span className="vp-tts-text">播报中：「{model.ttsStripText}」</span>
            <span className="tts-sub">暂避回声</span>
          </div>
        )}

        {isStandby ? (
          <div className="vp-standby-box">
            <p className="vp-standby-text">{model.standbyHint}</p>
            <button type="button" className="vp-btn vp-btn-start" onClick={onStart}>
              <AudioOutlined /> {model.primaryActionLabel}
            </button>
          </div>
        ) : (
          <>
            {model.tooth && (
              <div className={`vp-tooth-box${model.tooth.muted ? ' muted' : ''}`}>
                <div className="vp-tooth-top">
                  <div className="vp-fdi-group">
                    <div className={`vp-fdi-badge${model.tooth.muted ? ' paused' : ''}`}>
                      {model.tooth.fdi}
                    </div>
                    <div className="vp-tooth-meta">
                      <div className="vp-tooth-name">
                        <span>{model.tooth.zhName}</span>
                        {model.tooth.showSide && (
                          <span className="vp-tooth-side">{model.tooth.sideLabel}</span>
                        )}
                      </div>
                      <div className="vp-metric-row">
                        <span className="vp-metric-tag">
                          {model.tooth.metricCode} {model.tooth.metricName}
                        </span>
                        {model.tooth.showDirection && (
                          <span className="vp-dir-tag">{model.tooth.directionLabel}</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div
                  className="vp-sites"
                  style={{ gridTemplateColumns: `repeat(${Math.max(1, model.siteCards.length)}, 1fr)` }}
                >
                  {model.siteCards.map((card) => (
                    <div key={card.key} className={siteCardClass(card, false)}>
                      <span className="vp-site-lbl">{card.label}</span>
                      <span className="vp-site-val">{card.valueText}</span>
                      <span className={`vp-site-chip${card.status === 'current' ? ' cur' : ''}`}>
                        {card.statusLabel}
                      </span>
                    </div>
                  ))}
                </div>

                {model.lastCommitSummary && (
                  <div className="vp-last-row">
                    <span>刚定稿 · {model.lastCommitSummary.label}</span>
                    <span className="vp-last-vals">
                      {model.lastCommitSummary.valuesText} <CheckOutlined />
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="vp-asr-box">
              <div className="vp-asr-head">
                <span>识别文字（已校准）</span>
                <span className="vp-asr-tag">
                  {model.isPartialTranscript ? '流式更新' : '已定稿'}
                </span>
              </div>
              <div className="vp-asr-live">
                {model.transcriptText}
                {model.theme === 'active' && model.isPartialTranscript && <span className="vp-caret" />}
              </div>
              {model.calibrationDiffs.length > 0 && (
                <div className="vp-calib-note">
                  同音已校准：
                  {model.calibrationDiffs.map((d, idx) => (
                    <span key={idx}>
                      「{d.from}」→「{d.to}」
                    </span>
                  ))}
                </div>
              )}
              {model.recentCommits.length > 0 && (
                <div className="vp-asr-hist">
                  {model.recentCommits.map((item) => (
                    <div key={item.id} className="vp-asr-hist-row">
                      <span className="vp-asr-hist-text">
                        {item.summary} ← “{item.text}”
                      </span>
                      <span
                        className={
                          item.status === 'committed'
                            ? 'ok'
                            : item.status === 'llm'
                              ? 'llm'
                              : item.status === 'warning'
                                ? 'warn'
                                : 'rej'
                        }
                      >
                        {item.status === 'committed'
                          ? '已定稿'
                          : item.status === 'llm'
                            ? 'AI填入'
                            : item.status === 'warning'
                              ? '警示'
                              : '已退回'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="vp-actions-wrap">
              <div className="vp-actions">
                {isPaused ? (
                  <>
                    <button type="button" className="vp-btn vp-btn-resume" onClick={onResume}>
                      <PlayCircleOutlined /> {model.primaryActionLabel}
                    </button>
                    <button
                      type="button"
                      className="vp-btn"
                      disabled={!model.canUndo}
                      onClick={onUndo}
                    >
                      <RollbackOutlined /> 撤销
                    </button>
                    <button type="button" className="vp-btn vp-btn-end" onClick={onEnd}>
                      结束
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="vp-btn vp-btn-pause" onClick={onPause}>
                      <PauseOutlined /> 暂停
                    </button>
                    <button
                      type="button"
                      className="vp-btn"
                      disabled={!model.canUndo}
                      onClick={onUndo}
                    >
                      <RollbackOutlined /> 撤销
                    </button>
                  </>
                )}
              </div>
              <div className="vp-cmd-hint">口令：「暂停」「小周继续」「撤销」「结束录入」</div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
