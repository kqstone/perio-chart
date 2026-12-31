import React, { useEffect, useRef } from 'react';
import {
  buildWaveformSvgGeometry,
  decayWaveformBuffer,
  type WaveformMode,
} from '../voice/waveform';

const VIEW_WIDTH = 280;
const FRAME_INTERVAL_MS = 40; // ~25 fps for smooth live line without taxing WebView
const SILENCE_DECAY_AFTER_MS = 180;

export interface VoiceWaveformProps {
  mode: WaveformMode;
  samplesRef: React.MutableRefObject<number[]>;
  lastSampleAtRef: React.MutableRefObject<number>;
  height?: number;
  compact?: boolean;
}

/**
 * Lightweight SVG waveform driven by a mutable ring buffer via requestAnimationFrame.
 * Audio volumeLevel events never trigger React re-renders.
 */
export const VoiceWaveform: React.FC<VoiceWaveformProps> = ({
  mode,
  samplesRef,
  lastSampleAtRef,
  height = 38,
  compact = false,
}) => {
  const areaRef = useRef<SVGPathElement | null>(null);
  const lineRef = useRef<SVGPathElement | null>(null);
  const tipRef = useRef<SVGCircleElement | null>(null);

  useEffect(() => {
    const paint = (phase: number) => {
      const geo = buildWaveformSvgGeometry(samplesRef.current, {
        width: VIEW_WIDTH,
        height,
        mode,
        phase,
      });
      if (areaRef.current) {
        areaRef.current.setAttribute('d', geo.areaPath);
      }
      if (lineRef.current) {
        lineRef.current.setAttribute('d', geo.linePath);
        if (geo.dashed) lineRef.current.setAttribute('stroke-dasharray', '5 4');
        else lineRef.current.removeAttribute('stroke-dasharray');
      }
      if (tipRef.current) {
        tipRef.current.setAttribute('cx', String(geo.tipX));
        tipRef.current.setAttribute('cy', String(geo.tipY));
      }
    };

    paint(0);
    if (mode === 'paused') return undefined;

    let rafId = 0;
    let lastDraw = 0;
    let phase = 0;
    const step = (now: number) => {
      rafId = window.requestAnimationFrame(step);
      if (now - lastDraw < FRAME_INTERVAL_MS) return;
      const dt = lastDraw ? (now - lastDraw) / 1000 : 0.04;
      lastDraw = now;
      phase += mode === 'standby' ? dt * 2.1 : dt * 4.2;
      if (mode === 'active' && Date.now() - lastSampleAtRef.current > SILENCE_DECAY_AFTER_MS) {
        decayWaveformBuffer(samplesRef.current, 0.84);
      }
      paint(phase);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [height, lastSampleAtRef, mode, samplesRef]);

  const initial = buildWaveformSvgGeometry([], {
    width: VIEW_WIDTH,
    height,
    mode,
    phase: 0,
  });

  const isPaused = mode === 'paused';
  const isStandby = mode === 'standby';
  const isTts = mode === 'tts';

  const areaFill = isTts
    ? 'rgba(186, 230, 253, 0.28)'
    : 'rgba(153, 246, 228, 0.24)';
  const strokeColor = isPaused
    ? '#d97706'
    : isStandby
      ? '#94a3b8'
      : isTts
        ? '#bae6fd'
        : '#ccfbf1';
  const tipColor = isPaused
    ? '#f59e0b'
    : isStandby
      ? '#0d9488'
      : isTts
        ? '#e0f2fe'
        : '#ffffff';

  return (
    <div className={`vp-wf-box${compact ? ' is-compact' : ''}${isPaused ? ' amber' : isStandby ? ' light' : ''}`}>
      <svg
        className="wf-svg"
        viewBox={`0 0 ${VIEW_WIDTH} ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path ref={areaRef} d={initial.areaPath} fill={areaFill} />
        <path
          ref={lineRef}
          d={initial.linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth={isPaused ? 1.8 : 2}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={initial.dashed ? '5 4' : undefined}
        />
        <circle ref={tipRef} cx={initial.tipX} cy={initial.tipY} r={isPaused ? 3 : 3.2} fill={tipColor} />
      </svg>
    </div>
  );
};
