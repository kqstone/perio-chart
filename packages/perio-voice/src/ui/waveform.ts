export const WAVEFORM_SAMPLE_COUNT = 56;

export type WaveformMode = 'active' | 'tts' | 'paused' | 'standby';

export interface WaveformGeometryOptions {
  width: number;
  height: number;
  mode: WaveformMode;
  /** Animation phase in radians (used for gentle standby breath / TTS ripple). */
  phase?: number;
}

export interface WaveformGeometry {
  linePath: string;
  areaPath: string;
  tipX: number;
  tipY: number;
  dashed: boolean;
}

export function createWaveformBuffer(size: number = WAVEFORM_SAMPLE_COUNT): number[] {
  const count = Math.max(8, Math.floor(size));
  return new Array<number>(count).fill(0);
}

/**
 * Push one real SherpaAsr volumeLevel sample into a fixed-length ring buffer
 * (in-place shift for zero per-frame array churn).
 */
export function pushWaveformSample(
  buffer: number[],
  level: number,
  rms: number = 0,
): number {
  const safeLevel = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  const safeRms = Number.isFinite(rms) ? Math.max(0, Math.min(1, rms)) : 0;
  // Blend gentle RMS sensitivity so low voices still show visible contour
  // without faking energy during silence.
  const blended = Math.max(safeLevel, Math.min(1, safeRms * 12));
  const value = blended < 0.02 ? 0 : Math.min(1, Math.max(0, blended));
  if (buffer.length === 0) return value;
  for (let i = 0; i < buffer.length - 1; i += 1) {
    buffer[i] = buffer[i + 1];
  }
  buffer[buffer.length - 1] = value;
  return value;
}

/**
 * Decay samples toward zero when no fresh volumeLevel arrives (e.g. silence gap).
 */
export function decayWaveformBuffer(buffer: number[], factor: number = 0.86): void {
  const f = Number.isFinite(factor) ? Math.max(0, Math.min(1, factor)) : 0.86;
  for (let i = 0; i < buffer.length; i += 1) {
    const next = buffer[i] * f;
    buffer[i] = next < 0.01 ? 0 : next;
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Derive SVG waveform geometry strictly from the live sample buffer and mode:
 * - active : real level contour + soft symmetric envelope + live endpoint dot
 * - tts    : calm pale-blue anti-echo ripple (no mic upload during TTS)
 * - paused : flat dashed line at midline
 * - standby: near-flat whisper baseline with subtle breathing
 */
export function buildWaveformSvgGeometry(
  samples: readonly number[],
  options: WaveformGeometryOptions,
): WaveformGeometry {
  const width = Math.max(40, options.width);
  const height = Math.max(16, options.height);
  const midY = height / 2;
  const padX = 6;
  const usableW = Math.max(1, width - padX * 2);
  const maxAmp = Math.max(2, height * 0.42);
  const phase = Number.isFinite(options.phase) ? (options.phase as number) : 0;

  if (options.mode === 'paused') {
    const x0 = round1(padX);
    const x1 = round1(width - padX);
    const y = round1(midY);
    return {
      linePath: `M${x0},${y} L${x1},${y}`,
      areaPath: '',
      tipX: x1,
      tipY: y,
      dashed: true,
    };
  }

  const count = Math.max(2, samples.length || WAVEFORM_SAMPLE_COUNT);

  if (options.mode === 'standby') {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      const x = round1(padX + t * usableW);
      const y = round1(midY + Math.sin(t * Math.PI * 3 + phase) * 1.15);
      pts.push([x, y]);
    }
    const linePath = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
    const last = pts[pts.length - 1];
    return { linePath, areaPath: '', tipX: last[0], tipY: last[1], dashed: false };
  }

  if (options.mode === 'tts') {
    const topPts: Array<[number, number]> = [];
    const botPts: Array<[number, number]> = [];
    const linePts: Array<[number, number]> = [];
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      const x = round1(padX + t * usableW);
      const windowEnv = Math.sin(t * Math.PI);
      const ripple =
        Math.sin(t * Math.PI * 6 - phase * 1.6) * 0.65 +
        Math.sin(t * Math.PI * 10 - phase * 0.9) * 0.35;
      const amp = maxAmp * 0.38 * (0.28 + 0.72 * windowEnv);
      linePts.push([x, round1(midY + ripple * amp)]);
      topPts.push([x, round1(midY - Math.abs(ripple * amp) * 0.85 - 1.2)]);
      botPts.push([x, round1(midY + Math.abs(ripple * amp) * 0.85 + 1.2)]);
    }
    const linePath = linePts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
    const areaPath =
      topPts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ') +
      ' ' +
      botPts
        .slice()
        .reverse()
        .map(([x, y]) => `L${x},${y}`)
        .join(' ') +
      ' Z';
    const last = linePts[linePts.length - 1];
    return { linePath, areaPath, tipX: last[0], tipY: last[1], dashed: false };
  }

  // active: real microphone level envelope driven by SherpaAsr volumeLevel
  const topPts: Array<[number, number]> = [];
  const botPts: Array<[number, number]> = [];
  const linePts: Array<[number, number]> = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const x = round1(padX + t * usableW);
    const raw = i < samples.length ? samples[i] : 0;
    const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
    const env = Math.max(0.06, clamped) * maxAmp;
    // Slight alternating harmonic gives speech bursts a clear oscilloscope feel
    // while strictly scaling amplitude by the real measured level.
    const harmonic =
      clamped < 0.02
        ? Math.sin(t * Math.PI * 4 + phase) * 0.7
        : Math.sin(i * 1.45 + phase * 0.35) * (env * 0.92);
    linePts.push([x, round1(midY + harmonic)]);
    topPts.push([x, round1(midY - Math.max(1.2, clamped * maxAmp * 0.96))]);
    botPts.push([x, round1(midY + Math.max(1.2, clamped * maxAmp * 0.96))]);
  }
  const linePath = linePts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
  const areaPath =
    topPts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ') +
    ' ' +
    botPts
      .slice()
      .reverse()
      .map(([x, y]) => `L${x},${y}`)
      .join(' ') +
    ' Z';
  const last = linePts[linePts.length - 1];
  return { linePath, areaPath, tipX: last[0], tipY: last[1], dashed: false };
}
