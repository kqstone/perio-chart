#!/usr/bin/env python3
"""Phase 3 Promo Composer: Flow ambience (30-35%) + real UI recording (65-70%).

Outputs:
  - public/videos/promo.mp4 (1280x720, 30fps, H.264 High yuv420p, AAC, faststart, <= 5.5 MB)
  - public/videos/promo-poster.jpg + promo-poster.webp (zero whitespace)
  - public/videos/promo.zh.vtt (exact time-aligned Chinese captions)

Flow source clips live outside git (default: ~/workspace/flow-video):
  - s1-a.mp4 (opening frosted glass + precision rings)
  - s5-b.mp4 (overhead glass desk push-in for real UI overlay)
  - s6-b.mp4 (symmetrical teal ring portal for logo + compliance closing)
"""
import argparse
import math
import os
import subprocess
import tempfile
import wave
import struct

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from scipy import ndimage

W, H, FPS = 1280, 720, 30
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, "public")
OUT_DIR = os.path.join(PUB, "videos")
FONT_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
FONT_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
BG = (4, 47, 46)
TEAL = (45, 212, 191)
XF = 0.35

SLOTS = [
    ("s1", 5.5, 0.40, "为牙周检查打造的记录与统计工具。"),
    ("s2", 9.5, 0.45, "全口八项指标一张表录完，游标实时跟随，所见即所得。"),
    ("s3", 7.0, 0.40, "内置 PerioDSL 2.0，几行文本，精确无损落表。"),
    ("s4", 9.8, 0.45, "自动汇总当次统计与 PRA 参考分层，双栏工作台追踪全口与单牙变化。"),
    ("s5", 6.4, 0.35, "A4 一页成表，网页、桌面、移动扫码与自部署。"),
    ("s6", 6.8, 0.40, "PerioChart，让每一次牙周记录更高效、更清晰。"),
]
# Total = 45.0s exact (xfades absorbed inside slot overlap padding)


def run(cmd):
    subprocess.run(cmd, check=True)


def font(size, bold=True):
    return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)


def center_text(d, y, text, f, fill, shadow=True):
    bb = d.textbbox((0, 0), text, font=f)
    tw = bb[2] - bb[0]
    x = (W - tw) // 2 - bb[0]
    if shadow:
        d.text((x + 1, y + 2), text, font=f, fill=(0, 0, 0, 110))
    d.text((x, y), text, font=f, fill=fill)


def make_s1_overlay(path):
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    # Subtle soft scrim so text pops crisply over sunlit frosted glass
    for y in range(H):
        a = int(125 * max(0.0, (y - 360) / 360))
        d.rectangle([0, y, W, y], fill=(4, 47, 46, a))
    # Pill badge
    badge = "PerioChart 2.0"
    fb = font(22, True)
    bb = d.textbbox((0, 0), badge, font=fb)
    bw, bh = bb[2] - bb[0] + 40, 44
    bx = (W - bw) // 2
    d.rounded_rectangle([bx, 456, bx + bw, 456 + bh], 22, fill=(13, 148, 136, 230))
    d.text((bx + 20 - bb[0], 456 + 7 - bb[1]), badge, font=fb, fill=(255, 255, 255, 255))
    center_text(d, 518, "牙周检查，录得快、看得清", font(54, True), (255, 255, 255, 255))
    center_text(d, 602, "记录与统计工具 · 非医疗器械 · 画面均为虚拟示例", font(22, False), (204, 251, 241, 240))
    im.save(path)


def make_s5_caption(path):
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for y in range(540, H):
        a = int(195 * ((y - 540) / 180))
        d.rectangle([0, y, W, y], fill=(4, 47, 46, a))
    center_text(d, 594, "A4 一页打印 · 多端协同", font(40, True), (255, 255, 255, 255))
    center_text(d, 652, "网页版 · 桌面离线/同步 · Android 辅助录入 · 内网自部署", font(22, False), (153, 246, 228, 245))
    im.save(path)


def make_s6_overlay(path):
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    # Minimal centered geometric tooth-grid emblem matching brand teal
    cx, cy = W // 2, 272
    d.rounded_rectangle([cx - 46, cy - 46, cx + 46, cy + 46], 22, fill=(13, 148, 136, 235), outline=(153, 246, 228, 210), width=2)
    d.text((cx - 19, cy - 30), "P", font=font(56, True), fill=(255, 255, 255, 255), anchor=None)
    center_text(d, 344, "PerioChart", font(64, True), (255, 255, 255, 255))
    center_text(d, 434, "牙周检查，快人一步", font(30, True), (153, 246, 228, 255))
    # Subtle compliance micro-text at bottom
    d.rectangle([0, H - 56, W, H], fill=(4, 47, 46, 175))
    center_text(
        d,
        H - 42,
        "记录与统计工具 · 非医疗器械 · PRA 为文献参考分层 · 画面均为虚拟脱敏示例",
        font(20, False),
        (204, 251, 241, 235),
        shadow=False,
    )
    im.save(path)


def render_s5_tracked(flow_s5: str, out_mp4: str, dur: float, scenes_dir: str, tmp: str):
    """Extract s5-b frames, detect 3 white device screens, paste real UI overlays, encode."""
    frames_in = os.path.join(tmp, "s5_in")
    frames_out = os.path.join(tmp, "s5_out")
    os.makedirs(frames_in, exist_ok=True)
    os.makedirs(frames_out, exist_ok=True)
    run([
        "ffmpeg", "-y", "-v", "error", "-ss", "0.4", "-t", f"{dur:.3f}",
        "-i", flow_s5, "-vf", f"fps={FPS},scale={W}:{H}",
        os.path.join(frames_in, "f%04d.png"),
    ])
    ov_laptop = Image.open(os.path.join(scenes_dir, "overlay_laptop.png")).convert("RGBA")
    ov_tablet = Image.open(os.path.join(scenes_dir, "overlay_tablet.png")).convert("RGBA")
    ov_phone = Image.open(os.path.join(scenes_dir, "overlay_phone.png")).convert("RGBA")
    overlays = [ov_laptop, ov_tablet, ov_phone]

    cap_path = os.path.join(tmp, "s5_cap.png")
    make_s5_caption(cap_path)
    caption = Image.open(cap_path).convert("RGBA")

    files = sorted(os.listdir(frames_in))
    prev_boxes = None
    for idx, fname in enumerate(files):
        im = Image.open(os.path.join(frames_in, fname)).convert("RGBA")
        arr = np.array(im.convert("RGB"))
        r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
        bright = (r > 215) & (g > 215) & (b > 215) & (np.abs(r - b) < 20)
        lbl, n = ndimage.label(bright)
        boxes = []
        for i in range(1, n + 1):
            ys, xs = np.where(lbl == i)
            if len(xs) > 3000:
                boxes.append((int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())))
        boxes.sort(key=lambda bx: bx[0])
        if len(boxes) == 3:
            prev_boxes = boxes
        elif prev_boxes is not None:
            boxes = prev_boxes

        if len(boxes) == 3:
            for (x0, y0, x1, y1), ov in zip(boxes, overlays):
                # Slight inset so bezels remain crisp
                ix0, iy0, ix1, iy1 = x0 + 3, y0 + 3, x1 - 3, y1 - 3
                bw, bh = max(20, ix1 - ix0), max(20, iy1 - iy0)
                resized = ov.resize((bw, bh), Image.Resampling.LANCZOS)
                # Gentle rounded mask matching device corners
                mask = Image.new("L", (bw, bh), 0)
                md = ImageDraw.Draw(mask)
                md.rounded_rectangle([0, 0, bw, bh], radius=max(3, min(bw, bh) // 35), fill=245)
                im.paste(resized, (ix0, iy0), mask)

        im = Image.alpha_composite(im, caption)
        im.convert("RGB").save(os.path.join(frames_out, fname))

    run([
        "ffmpeg", "-y", "-v", "error", "-framerate", str(FPS),
        "-i", os.path.join(frames_out, "f%04d.png"),
        "-t", f"{dur:.3f}", "-c:v", "libx264", "-crf", "17",
        "-pix_fmt", "yuv420p", "-an", out_mp4,
    ])


def render_image_sequence(frames_dir: str, out_mp4: str, dur: float, label_text: str | None = None):
    imgs = sorted(f for f in os.listdir(frames_dir) if f.endswith(".png"))
    if not imgs:
        raise RuntimeError(f"No PNG frames in {frames_dir}")
    per = dur / len(imgs)
    list_txt = out_mp4 + ".txt"
    with open(list_txt, "w") as f:
        for img in imgs:
            f.write(f"file '{os.path.join(frames_dir, img)}'\n")
            f.write(f"duration {per:.4f}\n")
        f.write(f"file '{os.path.join(frames_dir, imgs[-1])}'\n")
    vf = f"fps={FPS},scale={W}:{H},format=yuv420p"
    run([
        "ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
        "-i", list_txt, "-t", f"{dur:.3f}", "-vf", vf,
        "-c:v", "libx264", "-crf", "17", "-pix_fmt", "yuv420p", "-an", out_mp4,
    ])


def synth_ambient_bgm(path: str, total: float):
    """Calm clinical-tech ambient pad (Cmaj7 - Am7 - Fmaj7 - Gsus4), zero harsh drums."""
    sr = 44100
    chords = [
        [261.63, 329.63, 392.00, 493.88],  # Cmaj7
        [220.00, 261.63, 329.63, 392.00],  # Am7
        [174.61, 220.00, 261.63, 329.63],  # Fmaj7
        [196.00, 261.63, 293.66, 392.00],  # Gsus4
    ]
    n_samples = int(sr * total)
    t = np.arange(n_samples, dtype=np.float32) / sr
    chord_len = 5.625  # 2 full progressions across 45s
    out = np.zeros(n_samples, dtype=np.float32)
    for i in range(int(math.ceil(total / chord_len))):
        t0 = i * chord_len
        mask = (t >= t0) & (t < t0 + chord_len)
        local = t[mask] - t0
        env = np.minimum(1.0, local / 1.1) * np.minimum(1.0, (chord_len - local) / 1.1)
        chord = chords[i % len(chords)]
        pad = np.zeros_like(local)
        for fi, freq in enumerate(chord):
            detune = 1.0 + (fi - 1.5) * 0.0018
            pad += np.sin(2 * np.pi * freq * local) * 0.22
            pad += np.sin(2 * np.pi * freq * detune * local) * 0.14
            # Very soft octave shimmer
            pad += np.sin(2 * np.pi * (freq * 2.0) * local) * 0.03
        # Gentle soft pulse every 1.40625s
        pulse = np.exp(-((local % 1.40625) * 3.8)) * 0.06
        bell_freq = chord[(i + 1) % len(chord)] * 2.0
        out[mask] += (pad * env + np.sin(2 * np.pi * bell_freq * local) * pulse * env)

    # Master fade in/out + very gentle level so voice is unmistakably dominant
    fade = np.minimum(1.0, t / 0.8) * np.minimum(1.0, np.maximum(0.0, (total - t) / 1.6))
    out = out * fade * 0.18
    pcm = np.clip(out * 32767.0, -32767, 32767).astype(np.int16)
    with wave.open(path, "w") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


def fmt_vtt(sec: float) -> str:
    ms = int(round((sec - int(sec)) * 1000))
    s = int(sec)
    if ms >= 1000:
        s += 1
        ms -= 1000
    h, m, s = s // 3600, (s % 3600) // 60, s % 60
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def write_vtt(path: str):
    acc = 0.0
    lines = ["WEBVTT", ""]
    for i, (_key, dur, delay, text) in enumerate(SLOTS, 1):
        start = acc + delay
        end = acc + dur - 0.15
        lines.append(f"{i}")
        lines.append(f"{fmt_vtt(start)} --> {fmt_vtt(end)}")
        lines.append(text)
        lines.append("")
        acc += dur
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--flow-dir", default=os.path.expanduser("~/workspace/flow-video"))
    ap.add_argument("--scenes-dir", default="/tmp/video-scenes")
    ap.add_argument("--voice-dir", default="/tmp/promo-work")
    args = ap.parse_args()

    os.makedirs(OUT_DIR, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="promo-build-")

    # Slot durations with XF overlap padding absorbed cleanly so final == 45.0s
    durs = [s[1] for s in SLOTS]
    total = sum(durs)
    assert abs(total - 45.0) < 0.01, f"Expected 45.0s, got {total}"

    # 1. Build each video segment (padded by XF on non-final segments for smooth xfade)
    segs = []
    # S1: Flow s1-a + title overlay
    s1_ov = os.path.join(tmp, "s1_ov.png")
    make_s1_overlay(s1_ov)
    s1_mp4 = os.path.join(tmp, "s1.mp4")
    run([
        "ffmpeg", "-y", "-v", "error", "-ss", "0.8", "-t", f"{durs[0] + XF:.3f}",
        "-i", os.path.join(args.flow_dir, "s1-a.mp4"), "-i", s1_ov,
        "-filter_complex", f"[0:v]fps={FPS},scale={W}:{H},eq=saturation=1.08:contrast=1.04[bg];[bg][1:v]overlay=0:0,format=yuv420p[v]",
        "-map", "[v]", "-c:v", "libx264", "-crf", "17", "-an", s1_mp4,
    ])
    segs.append(s1_mp4)

    # S2: Real PerioChartBoard cursor sequence
    s2_mp4 = os.path.join(tmp, "s2.mp4")
    render_image_sequence(os.path.join(args.scenes_dir, "promo_s2"), s2_mp4, durs[1] + XF)
    segs.append(s2_mp4)

    # S3: Real PerioDSL 2.0 typing + live board update
    s3_mp4 = os.path.join(tmp, "s3.mp4")
    render_image_sequence(os.path.join(args.scenes_dir, "promo_s3"), s3_mp4, durs[2] + XF)
    segs.append(s3_mp4)

    # S4: Real CurrentStats + PRA radar -> PR #115 dual-column trends
    s4_mp4 = os.path.join(tmp, "s4.mp4")
    s4_a = os.path.join(args.scenes_dir, "promo_s4", "f000.png")
    s4_b = os.path.join(args.scenes_dir, "promo_s4", "f001.png")
    half = 4.6
    run([
        "ffmpeg", "-y", "-v", "error",
        "-loop", "1", "-t", f"{half + XF:.3f}", "-i", s4_a,
        "-loop", "1", "-t", f"{durs[3] - half + XF:.3f}", "-i", s4_b,
        "-filter_complex",
        f"[0:v]fps={FPS},scale={W}:{H},format=yuv420p[a];"
        f"[1:v]fps={FPS},scale={W}:{H},format=yuv420p[b];"
        f"[a][b]xfade=transition=fade:duration={XF}:offset={half:.3f}[v]",
        "-map", "[v]", "-t", f"{durs[3] + XF:.3f}", "-c:v", "libx264", "-crf", "17", "-an", s4_mp4,
    ])
    segs.append(s4_mp4)

    # S5: Flow s5-b glass desk with tracked real UI overlays
    s5_mp4 = os.path.join(tmp, "s5.mp4")
    render_s5_tracked(os.path.join(args.flow_dir, "s5-b.mp4"), s5_mp4, durs[4] + XF, args.scenes_dir, tmp)
    segs.append(s5_mp4)

    # S6: Flow s6-b teal ring portal + logo + tagline + compliance micro-text
    s6_ov = os.path.join(tmp, "s6_ov.png")
    make_s6_overlay(s6_ov)
    s6_mp4 = os.path.join(tmp, "s6.mp4")
    run([
        "ffmpeg", "-y", "-v", "error", "-ss", "0.8", "-t", f"{durs[5]:.3f}",
        "-i", os.path.join(args.flow_dir, "s6-b.mp4"), "-i", s6_ov,
        "-filter_complex", f"[0:v]fps={FPS},scale={W}:{H},eq=saturation=1.06:contrast=1.05[bg];[bg][1:v]overlay=0:0,format=yuv420p[v]",
        "-map", "[v]", "-c:v", "libx264", "-crf", "17", "-an", s6_mp4,
    ])
    segs.append(s6_mp4)

    # 2. Build ambient BGM
    bgm_wav = os.path.join(tmp, "bgm.wav")
    synth_ambient_bgm(bgm_wav, total)

    # 3. Assemble video xfade + voice tracks + ducked BGM
    inputs = []
    for seg in segs:
        inputs += ["-i", seg]
    inputs += ["-i", bgm_wav]
    for key, _dur, _delay, _txt in SLOTS:
        inputs += ["-i", os.path.join(args.voice_dir, f"voice_{key}.mp3")]

    vfilt = []
    cur, acc = "[0:v]", durs[0]
    for i in range(1, len(SLOTS)):
        out = "[vo]" if i == len(SLOTS) - 1 else f"[vx{i}]"
        vfilt.append(f"{cur}[{i}:v]xfade=transition=fade:duration={XF}:offset={acc:.3f}{out}")
        cur, acc = out, acc + durs[i]

    afilt = []
    acc = 0.0
    v_labels = []
    for i, (_key, dur, delay, _txt) in enumerate(SLOTS):
        ms = int(round((acc + delay) * 1000))
        lbl = f"[vn{i}]"
        afilt.append(f"[{len(SLOTS) + 1 + i}:a]aresample=48000,adelay={ms}|{ms},apad=whole_dur={total:.3f},atrim=0:{total:.3f},asetpts=PTS-STARTPTS{lbl}")
        v_labels.append(lbl)
        acc += dur

    afilt.append("".join(v_labels) + f"amix=inputs={len(SLOTS)}:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[voice]")
    afilt.append(f"[{len(SLOTS)}:a]aresample=48000,volume=0.55,atrim=0:{total:.3f},asetpts=PTS-STARTPTS[bgm]")
    afilt.append("[voice][bgm]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[ao]")

    out_mp4 = os.path.join(OUT_DIR, "promo.mp4")
    run([
        "ffmpeg", "-y", "-v", "error", *inputs,
        "-filter_complex", ";".join(vfilt + afilt),
        "-map", "[vo]", "-map", "[ao]", "-t", f"{total:.3f}",
        "-r", str(FPS), "-c:v", "libx264", "-profile:v", "high", "-level", "4.0",
        "-pix_fmt", "yuv420p", "-crf", "24", "-preset", "medium",
        "-c:a", "aac", "-b:a", "128k", "-ac", "2",
        "-movflags", "+faststart", out_mp4,
    ])

    # Poster from S1 title over sunlit frosted rings (zero blank whitespace)
    poster_jpg = os.path.join(OUT_DIR, "promo-poster.jpg")
    poster_webp = os.path.join(OUT_DIR, "promo-poster.webp")
    run([
        "ffmpeg", "-y", "-v", "error", "-ss", "4.2", "-i", out_mp4,
        "-frames:v", "1", "-q:v", "3", poster_jpg,
    ])
    Image.open(poster_jpg).save(poster_webp, "WEBP", quality=85)

    # Captions WebVTT
    vtt_path = os.path.join(OUT_DIR, "promo.zh.vtt")
    write_vtt(vtt_path)

    size_mb = os.path.getsize(out_mp4) / (1024 * 1024)
    print(f"promo.mp4: {total:.2f}s  {size_mb:.2f} MB  -> {out_mp4}")
    print(f"poster: {os.path.getsize(poster_jpg)//1024}KB jpg / {os.path.getsize(poster_webp)//1024}KB webp")
    print(f"vtt: {vtt_path}")


if __name__ == "__main__":
    main()
