#!/usr/bin/env python3
"""Patch cropped/whitespace PerioChart cards in promo.mp4 & tutorial-full.mp4.

Replaces ONLY the broken white chart-card interior in:
  - promo.mp4: S2 (5.50s - 15.35s, exact linear alpha compensation on xfades)
  - tutorial-full.mp4: Ch2 (37.83s - 55.98s), Ch3 (55.98s - 75.50s), Ch5 (92.99s - 112.78s)

Preserves:
  - Exact original audio streams (narration, BGM, timing)
  - Exact video durations (45.00s and 216.53s) so VTT and chapter chips stay synced
  - Original top headers, right-side panels (Ch2/Ch3), Ch5 toolbar, bottom cursor bars
  - All unaffected scenes (S1/S3/S4/S5/S6 and Intro/Ch1/Ch4/Ch6/Ch7/Ch8/Ch9/Outro)

Uses only stdlib + Pillow + ffmpeg (no numpy/cv2 required).
"""
import argparse
import os
import shutil
import subprocess
import tempfile
from PIL import Image, ImageChops

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VID_DIR = os.path.join(ROOT, "public", "videos")
CHART_PNG = os.path.join(ROOT, "public", "chart.png")
W, H, FPS = 1280, 720, 30


def run(cmd):
    subprocess.run(cmd, check=True)


def probe_fps_and_dur(path: str):
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "format=duration:stream=nb_frames",
        "-of", "csv=p=0", path,
    ]).decode().strip().splitlines()
    return out


def make_fitted_chart_card(chart: Image.Image, box_w: int, box_h: int, pad_x: int = 8, pad_y: int = 6) -> Image.Image:
    """Scale full-mouth chart.png proportionally to fill white card with zero crop."""
    canvas = Image.new("RGB", (box_w, box_h), (255, 255, 255))
    avail_w = max(1, box_w - pad_x * 2)
    avail_h = max(1, box_h - pad_y * 2)
    cw, ch = chart.size
    scale = min(avail_w / cw, avail_h / ch)
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = chart.resize((nw, nh), Image.Resampling.LANCZOS)
    ox = (box_w - nw) // 2
    oy = (box_h - nh) // 2
    canvas.paste(resized, (ox, oy))
    return canvas


def blend_region_exact(frame: Image.Image, old_ref: Image.Image, new_card: Image.Image, rect, alpha: float) -> Image.Image:
    """Mathematically exact xfade replacement: out = orig + alpha * (new - old)."""
    x0, y0, x1, y1 = rect
    if alpha >= 0.999:
        out = frame.copy()
        out.paste(new_card, (x0, y0))
        return out
    if alpha <= 0.001:
        return frame

    # Per-channel clamped float arithmetic inside the card bbox only
    orig_crop = frame.crop((x0, y0, x1, y1)).convert("RGB")
    old_crop = old_ref.crop((x0, y0, x1, y1)).convert("RGB")
    # Use Pillow LUT/point math via bytearrays (fast enough for ~10 fade frames)
    o_px = orig_crop.tobytes()
    r_px = old_crop.tobytes()
    n_px = new_card.tobytes()
    res = bytearray(len(o_px))
    a = alpha
    for i in range(len(o_px)):
        val = o_px[i] + a * (n_px[i] - r_px[i])
        if val < 0:
            val = 0
        elif val > 255:
            val = 255
        res[i] = int(val + 0.5)
    patched = Image.frombytes("RGB", orig_crop.size, bytes(res))
    out = frame.copy()
    out.paste(patched, (x0, y0))
    return out


def frame_diff_score(a: Image.Image, b: Image.Image, sample_pts) -> float:
    return sum(
        abs(a.getpixel(p)[c] - b.getpixel(p)[c])
        for p in sample_pts for c in range(3)
    ) / (len(sample_pts) * 3)


def extract_frames(src: str, out_dir: str):
    os.makedirs(out_dir, exist_ok=True)
    run([
        "ffmpeg", "-y", "-v", "error", "-i", src,
        "-vsync", "0", os.path.join(out_dir, "f%05d.png"),
    ])


def encode_with_original_audio(frames_dir: str, orig_mp4: str, out_mp4: str, crf: int = 23, preset: str = "medium"):
    run([
        "ffmpeg", "-y", "-v", "error",
        "-framerate", str(FPS),
        "-i", os.path.join(frames_dir, "f%05d.png"),
        "-i", orig_mp4,
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "libx264", "-profile:v", "high", "-level", "4.0",
        "-pix_fmt", "yuv420p", "-crf", str(crf), "-preset", preset,
        "-c:a", "copy",
        "-movflags", "+faststart",
        "-shortest",
        out_mp4,
    ])


def patch_promo(chart: Image.Image, tmp: str):
    src = os.path.join(VID_DIR, "promo.mp4")
    fdir = os.path.join(tmp, "promo_frames")
    print("[promo] Extracting frames...")
    extract_frames(src, fdir)
    files = sorted(os.listdir(fdir))
    print(f"[promo] {len(files)} frames extracted.")

    # Exact card interior measured from promo_s2.png (left border 355, right border 925, header line 45, footer 684)
    rect = (356, 46, 925, 684)  # exclusive right/bottom -> 569 x 638
    new_card = make_fitted_chart_card(chart, rect[2] - rect[0], rect[3] - rect[1], pad_x=6, pad_y=6)

    # Pure S2 reference frame (around t=9.0s -> frame 270)
    ref_s2 = Image.open(os.path.join(fdir, files[270])).convert("RGB")

    # SLOTS[0] = 5.5s, SLOTS[1] = 9.5s, XF = 0.35s
    s2_in_start = 5.50
    s2_in_end = 5.85
    s2_out_start = 15.00
    s2_out_end = 15.35

    patched_count = 0
    for idx, fname in enumerate(files):
        t = idx / FPS
        if t < s2_in_start or t > s2_out_end:
            continue
        if t < s2_in_end:
            alpha = (t - s2_in_start) / (s2_in_end - s2_in_start)
        elif t <= s2_out_start:
            alpha = 1.0
        else:
            alpha = (s2_out_end - t) / (s2_out_end - s2_out_start)
        fpath = os.path.join(fdir, fname)
        im = Image.open(fpath).convert("RGB")
        # For pure S2 frames, fast direct paste; for xfade edges, exact linear alpha fix
        out = blend_region_exact(im, ref_s2, new_card, rect, alpha)
        out.save(fpath)
        patched_count += 1

    print(f"[promo] Patched {patched_count} frames in S2.")
    out_mp4 = os.path.join(tmp, "promo_fixed.mp4")
    encode_with_original_audio(fdir, src, out_mp4, crf=24, preset="medium")
    shutil.move(out_mp4, src)
    print(f"[promo] Saved -> {src} ({os.path.getsize(src) / (1024*1024):.2f} MB)")


def detect_tutorial_segments(fdir: str, files):
    """Detect exact frame ranges for Ch2, Ch3, Ch5 inside tutorial-full.mp4."""
    # Sample representative pixels for each chapter layout
    def get_im(idx):
        return Image.open(os.path.join(fdir, files[idx])).convert("RGB")

    ref_ch2 = get_im(int(44 * FPS))
    ref_ch3 = get_im(int(64 * FPS))
    ref_ch5 = get_im(int(100 * FPS))

    # Distinct probe points (headers / right panels / toolbar) away from bottom cursor text
    pts = [(20, 20), (80, 20), (150, 20), (960, 220), (960, 360), (960, 500), (640, 72)]

    def find_bounds(approx_s, approx_e, ref):
        # Scan backward from mid to find exact start
        mid = int(((approx_s + approx_e) / 2) * FPS)
        lo_search = max(0, int((approx_s - 1.5) * FPS))
        hi_search = min(len(files) - 1, int((approx_e + 1.5) * FPS))
        start = lo_search
        for i in range(mid, lo_search - 1, -1):
            if frame_diff_score(get_im(i), ref, pts) > 12.0:
                start = i + 1
                break
        end = hi_search + 1
        for i in range(mid, hi_search + 1):
            if frame_diff_score(get_im(i), ref, pts) > 12.0:
                end = i
                break
        return start, end

    return {
        "ch2": find_bounds(37.85, 55.98, ref_ch2),
        "ch3": find_bounds(55.98, 75.50, ref_ch3),
        "ch5": find_bounds(92.99, 112.78, ref_ch5),
    }


def patch_tutorial(chart: Image.Image, tmp: str):
    src = os.path.join(VID_DIR, "tutorial-full.mp4")
    fdir = os.path.join(tmp, "tut_frames")
    print("[tutorial] Extracting frames...")
    extract_frames(src, fdir)
    files = sorted(os.listdir(fdir))
    print(f"[tutorial] {len(files)} frames extracted.")

    bounds = detect_tutorial_segments(fdir, files)
    print("[tutorial] Detected exact frame ranges:", {
        k: (f"{s} ({s/FPS:.2f}s)", f"{e} ({e/FPS:.2f}s)") for k, (s, e) in bounds.items()
    })

    # Exact measured white card interiors (exclusive right/bottom)
    rects = {
        "ch2": (164, 46, 708, 684),  # 544 x 638
        "ch3": (192, 46, 741, 684),  # 549 x 638
        "ch5": (384, 98, 896, 684),  # 512 x 586 (directly below toolbar border y=97)
    }

    for key, (s, e) in bounds.items():
        rect = rects[key]
        new_card = make_fitted_chart_card(chart, rect[2] - rect[0], rect[3] - rect[1], pad_x=6, pad_y=6)
        for idx in range(s, e):
            fpath = os.path.join(fdir, files[idx])
            im = Image.open(fpath).convert("RGB")
            im.paste(new_card, (rect[0], rect[1]))
            im.save(fpath)
        print(f"[tutorial] Patched {key}: {e - s} frames ({s/FPS:.2f}s - {e/FPS:.2f}s)")

    out_mp4 = os.path.join(tmp, "tut_fixed.mp4")
    encode_with_original_audio(fdir, src, out_mp4, crf=24, preset="veryfast")
    shutil.move(out_mp4, src)
    print(f"[tutorial] Saved -> {src} ({os.path.getsize(src) / (1024*1024):.2f} MB)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", choices=["promo", "tutorial", "all"], default="all")
    args = ap.parse_args()

    chart = Image.open(CHART_PNG).convert("RGB")
    tmp = tempfile.mkdtemp(prefix="fix-video-charts-")
    try:
        if args.only in ("promo", "all"):
            patch_promo(chart, tmp)
        if args.only in ("tutorial", "all"):
            patch_tutorial(chart, tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
