#!/usr/bin/env python3
"""Compose an upbeat, bright 120 BPM promo soundtrack (zero third-party assets).

Key: C major (Cmaj9 -> G/B -> Am7 -> Fmaj7), 120 BPM (2 beats/sec), 24 bars = 48.0s.
Layers:
  - Bright marimba / kalimba pluck arpeggios (bouncy 8th-note motif)
  - Warm electric-piano stabs (light off-beat sparkle)
  - Bouncy rounded synth bassline
  - Soft punchy kick (4-on-the-floor gentle pulse) + crisp shaker (subtle swing) + 2/4 clap/snap
  - Gentle rise into the UI showcase & sparkling resolving chime at the outro

Usage:
  python3 compose_bgm.py --out /tmp/promo_bgm.wav --duration 48.0
"""
import argparse
import wave
import numpy as np

SR = 44100
BPM = 120.0
BEAT = 60.0 / BPM          # 0.5s
BAR = BEAT * 4.0           # 2.0s


def midi_to_hz(m: float) -> float:
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


def add_stereo(buf: np.ndarray, t0: float, sig: np.ndarray, pan: float = 0.0, gain: float = 1.0):
    i0 = int(t0 * SR)
    if i0 >= buf.shape[0] or i0 + len(sig) <= 0:
        return
    s0 = max(0, -i0)
    d0 = max(0, i0)
    n = min(len(sig) - s0, buf.shape[0] - d0)
    if n <= 0:
        return
    l_gain = gain * np.cos((pan + 1.0) * np.pi / 4.0)
    r_gain = gain * np.sin((pan + 1.0) * np.pi / 4.0)
    seg = sig[s0:s0 + n]
    buf[d0:d0 + n, 0] += seg * l_gain
    buf[d0:d0 + n, 1] += seg * r_gain


def pluck_note(freq: float, dur: float = 0.36) -> np.ndarray:
    """Bright marimba / kalimba pluck with woody attack harmonic."""
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    env = np.exp(-t * 10.5) * np.minimum(1.0, t / 0.004)
    body = np.sin(2 * np.pi * freq * t)
    h2 = 0.30 * np.sin(2 * np.pi * freq * 2.0 * t) * np.exp(-t * 20.0)
    h3 = 0.14 * np.sin(2 * np.pi * freq * 3.0 * t) * np.exp(-t * 28.0)
    h4 = 0.05 * np.sin(2 * np.pi * freq * 4.0 * t) * np.exp(-t * 42.0)
    return (body + h2 + h3 + h4) * env


def ep_chord(freqs: list[float], dur: float = 0.85) -> np.ndarray:
    """Warm airy electric-piano chord stab."""
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    env = np.exp(-t * 3.2) * np.minimum(1.0, t / 0.012) * np.minimum(1.0, np.maximum(0.0, (dur - t) / 0.08))
    sig = np.zeros_like(t)
    for idx, f in enumerate(freqs):
        det = 1.0 + (idx - 1.5) * 0.0014
        sig += (np.sin(2 * np.pi * f * t) + 0.22 * np.sin(2 * np.pi * f * det * 2.0 * t) * np.exp(-t * 9.0))
    return (sig / max(1, len(freqs))) * env


def bass_note(freq: float, dur: float = 0.42) -> np.ndarray:
    """Rounded bouncy bass tone."""
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    env = np.exp(-t * 6.5) * np.minimum(1.0, t / 0.006) * np.minimum(1.0, np.maximum(0.0, (dur - t) / 0.04))
    return (np.sin(2 * np.pi * freq * t) + 0.28 * np.sin(2 * np.pi * freq * 2.0 * t) * np.exp(-t * 14.0)) * env


def kick_hit() -> np.ndarray:
    """Gentle warm acoustic-pop kick."""
    dur = 0.22
    t = np.arange(int(dur * SR), dtype=np.float32) / SR
    freq = 128.0 * np.exp(-t * 28.0) + 46.0
    phase = 2 * np.pi * np.cumsum(freq) / SR
    env = np.exp(-t * 18.0) * np.minimum(1.0, t / 0.003)
    return np.sin(phase) * env


def shaker_hit(rng: np.random.Generator, bright: float = 1.0) -> np.ndarray:
    """Crisp light shaker burst."""
    dur = 0.065
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    noise = rng.standard_normal(n).astype(np.float32)
    # Simple high-pass difference filter for silky shimmer
    hp = np.diff(noise, prepend=0.0)
    hp = np.diff(hp, prepend=0.0)
    env = np.exp(-t * 58.0) * np.minimum(1.0, t / 0.004)
    return hp * env * 0.22 * bright


def snap_hit(rng: np.random.Generator) -> np.ndarray:
    """Light finger-snap / soft clap on beats 2 & 4."""
    dur = 0.14
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float32) / SR
    noise = rng.standard_normal(n).astype(np.float32)
    hp = np.diff(noise, prepend=0.0)
    env = (np.exp(-t * 44.0) + 0.55 * np.exp(-np.maximum(0.0, t - 0.014) * 52.0) * (t >= 0.014))
    tone = 0.18 * np.sin(2 * np.pi * 1680.0 * t) * np.exp(-t * 65.0)
    return (hp * 0.19 * env + tone)


def compose(out_path: str, total: float):
    rng = np.random.default_rng(20261231)
    n_samples = int(total * SR)
    buf = np.zeros((n_samples, 2), dtype=np.float32)

    # Chord progression: Cmaj9 -> G/B -> Am7 -> Fmaj7 (bright, optimistic, clean tech vibe)
    chords = [
        # (bass_midi, ep_midis, arp_midis)
        (48, [60, 64, 67, 71, 74], [72, 76, 79, 83, 79, 76, 74, 79]),  # Cmaj9
        (47, [59, 62, 67, 74],     [71, 74, 79, 83, 79, 74, 71, 79]),  # G/B
        (45, [57, 60, 64, 67, 72], [69, 72, 76, 79, 76, 72, 74, 76]),  # Am7
        (41, [53, 57, 60, 64, 69], [69, 72, 76, 81, 79, 76, 72, 76]),  # Fmaj7
    ]

    kick = kick_hit()
    snap = snap_hit(rng)
    shk_a = shaker_hit(rng, 1.0)
    shk_b = shaker_hit(rng, 0.58)

    n_bars = int(np.ceil(total / BAR))
    for bar_i in range(n_bars):
        t_bar = bar_i * BAR
        if t_bar >= total:
            break
        bass_m, ep_ms, arp_ms = chords[bar_i % len(chords)]

        # Energy curve: light intro (bars 0-1), full bright groove (bars 2-19), airy outro resolve (bars 20+)
        is_intro = bar_i < 2
        is_outro = bar_i >= n_bars - 2
        is_final = bar_i == n_bars - 1

        if is_final:
            # Final uplifting Cmaj9 bell chord ring
            final_freqs = [midi_to_hz(m) for m in [60, 64, 67, 71, 74, 76]]
            add_stereo(buf, t_bar, ep_chord(final_freqs, min(2.2, total - t_bar)), pan=0.0, gain=0.40)
            for si, m in enumerate([72, 76, 79, 83, 86]):
                add_stereo(buf, t_bar + si * 0.08, pluck_note(midi_to_hz(m), 1.4), pan=(si - 2) * 0.25, gain=0.20)
            continue

        # 1. Marimba/kalimba bright 8th-note arpeggio
        arp_gain = 0.16 if is_intro else (0.14 if is_outro else 0.19)
        for step, m in enumerate(arp_ms):
            swing = 0.016 if (step % 2 == 1) else 0.0
            ts = t_bar + step * (BEAT / 2.0) + swing
            pan = -0.32 + 0.64 * (step % 4) / 3.0
            vel = 1.0 if step % 2 == 0 else 0.72
            add_stereo(buf, ts, pluck_note(midi_to_hz(m), 0.34), pan=pan, gain=arp_gain * vel)

        # 2. Warm electric piano chords (bouncy syncopated pop hits)
        ep_freqs = [midi_to_hz(m) for m in ep_ms]
        ep_gain = 0.20 if is_intro else 0.24
        add_stereo(buf, t_bar, ep_chord(ep_freqs, 0.78), pan=-0.12, gain=ep_gain)
        if not is_intro:
            add_stereo(buf, t_bar + 1.5 * BEAT, ep_chord(ep_freqs, 0.45), pan=0.14, gain=ep_gain * 0.68)
            add_stereo(buf, t_bar + 3.0 * BEAT, ep_chord(ep_freqs, 0.62), pan=-0.08, gain=ep_gain * 0.75)

        # 3. Extra bright lead sparkle melody on main section (bars 3..n_bars-3)
        if 3 <= bar_i < n_bars - 2 and bar_i % 2 == 1:
            lead_seq = [(0.0, 84), (1.0, 83), (1.5, 79), (2.5, 76), (3.0, 79)] if (bar_i % 4 == 1) else [(0.0, 81), (1.0, 83), (2.0, 86), (3.0, 84)]
            for bt, m in lead_seq:
                add_stereo(buf, t_bar + bt * BEAT, pluck_note(midi_to_hz(m), 0.45), pan=0.22, gain=0.13)

        # 4. Bouncy bassline (enters at bar 2, relaxes on outro)
        if not is_intro and not is_outro:
            bf = midi_to_hz(bass_m)
            bf5 = midi_to_hz(bass_m + 7)
            for bt, f, g in [(0.0, bf, 0.28), (1.5, bf, 0.19), (2.0, bf, 0.24), (3.0, bf5, 0.17), (3.5, bf, 0.16)]:
                add_stereo(buf, t_bar + bt * BEAT, bass_note(f, 0.36), pan=0.0, gain=g)

        # 5. Light crisp drum groove
        if not is_intro and not is_outro:
            for b in range(4):
                add_stereo(buf, t_bar + b * BEAT, kick, pan=0.0, gain=0.24)
            add_stereo(buf, t_bar + 1.0 * BEAT, snap, pan=0.08, gain=0.24)
            add_stereo(buf, t_bar + 3.0 * BEAT, snap, pan=-0.08, gain=0.24)
        for s in range(8):
            swing = 0.015 if s % 2 == 1 else 0.0
            sg = 0.14 if is_intro else (0.12 if is_outro else 0.22)
            add_stereo(buf, t_bar + s * (BEAT / 2.0) + swing, shk_a if s % 2 == 0 else shk_b, pan=0.28 if s % 2 == 0 else -0.28, gain=sg)

    # Gentle stereo shimmer fade-in / fade-out + soft saturation limiter
    t_all = np.arange(n_samples, dtype=np.float32) / SR
    fade = np.minimum(1.0, t_all / 0.35) * np.minimum(1.0, np.maximum(0.0, (total - t_all) / 1.1))
    buf *= fade[:, None]

    # Soft tanh ceiling + normalize cleanly to -1.5 dBFS peak
    buf = np.tanh(buf * 1.15)
    peak = float(np.max(np.abs(buf)))
    if peak > 1e-6:
        buf *= 0.84 / peak

    pcm = np.clip(buf * 32767.0, -32767, 32767).astype(np.int16)
    with wave.open(out_path, "w") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    print(f"BGM written: {out_path} ({total:.2f}s, stereo {SR}Hz, {BPM:.0f} BPM)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--duration", type=float, default=48.0)
    args = ap.parse_args()
    compose(args.out, args.duration)


if __name__ == "__main__":
    main()
