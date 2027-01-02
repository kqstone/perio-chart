#!/usr/bin/env python3
"""Phase 3 Tutorial Composer: 9 chapters, real UI renders + edge-tts narration ONLY (no BGM).

User decision (2026-12-26 & 5A): narration only, zero background music so voice
stays crystal clear. Fixes all legacy issues: no 1.0 title card, no whitespace
chart, no English Right/Left screen, no admin login into doctor workbench.

Outputs:
  - public/videos/tutorial-full.mp4 (1280x720, 30fps, H.264 High yuv420p, AAC, faststart)
  - public/videos/tutorial-full-poster.jpg + tutorial-full-poster.webp
  - Prints JSON with exact duration & 9 chapter start timestamps for App.tsx
"""
import argparse
import json
import os
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1280, 720, 30
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, "public")
OUT_DIR = os.path.join(PUB, "videos")
FONT_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
FONT_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
BG = (4, 47, 46)
TEAL = (45, 212, 191)

CHAPTER_TITLES = [
    "注册与新建患者",
    "键盘快录、游标与自定义顺序",
    "触摸键盘与八项指标勾选",
    "PerioDSL 2.0 快速录表",
    "自动保存、撤销、合并检查与桌面同步",
    "当次统计、PRA 参考分层与双栏变化",
    "A4 一页打印",
    "移动端二维码交换与扫码枪",
    "批量导入导出与自部署备份概览",
]


def run(cmd):
    subprocess.run(cmd, check=True)


def probe_duration(path: str) -> float:
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "csv=p=0", path,
    ])
    return float(out.strip())


def font(size, bold=True):
    return ImageFont.truetype(FONT_BOLD if bold else FONT_REG, size)


def make_card(path: str, kicker: str, title: str, sub: str):
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)
    d.rectangle([0, H - 10, W, H], fill=TEAL)

    def center(y, text, f, fill):
        bb = d.textbbox((0, 0), text, font=f)
        d.text(((W - (bb[2] - bb[0])) // 2 - bb[0], y), text, font=f, fill=fill)

    center(200, kicker, font(28, True), (94, 234, 212))
    center(262, title, font(68, True), (255, 255, 255))
    center(390, sub, font(28, False), (204, 251, 241))
    d.rounded_rectangle([W // 2 - 70, 462, W // 2 + 70, 470], 4, fill=TEAL)
    im.save(path)


def render_seq_segment(frames_dir: str, out_mp4: str, dur: float):
    imgs = sorted(f for f in os.listdir(frames_dir) if f.endswith(".png"))
    per = dur / len(imgs)
    lst = out_mp4 + ".txt"
    with open(lst, "w") as f:
        for img in imgs:
            f.write(f"file '{os.path.join(frames_dir, img)}'\n")
            f.write(f"duration {per:.4f}\n")
        f.write(f"file '{os.path.join(frames_dir, imgs[-1])}'\n")
    run([
        "ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
        "-i", lst, "-t", f"{dur:.3f}", "-vf", f"fps={FPS},scale={W}:{H},format=yuv420p",
        "-c:v", "libx264", "-crf", "22", "-preset", "veryfast", "-an", out_mp4,
    ])


def render_still_segment(img_path: str, out_mp4: str, dur: float):
    run([
        "ffmpeg", "-y", "-v", "error", "-loop", "1", "-framerate", str(FPS),
        "-t", f"{dur:.3f}", "-i", img_path,
        "-vf", f"scale={W}:{H},format=yuv420p",
        "-c:v", "libx264", "-crf", "22", "-preset", "veryfast", "-an", out_mp4,
    ])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes-dir", default="/tmp/video-scenes")
    ap.add_argument("--voice-dir", default="/tmp/tut-work")
    args = ap.parse_args()

    os.makedirs(OUT_DIR, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="tut-build-")

    intro_card = os.path.join(tmp, "intro.png")
    make_card(intro_card, "PerioChart 2.0", "使用指导（9 章完整版）", "记录与统计工具 · 非医疗器械 · 画面均为虚拟脱敏示例")
    outro_card = os.path.join(tmp, "outro.png")
    make_card(outro_card, "PerioChart 2.0", "开始使用", "网页端 · 桌面离线 / 同步 · Android 辅助 · 内网自部署")

    # (voice_key, chapter_idx_or_None, visual_kind, visual_target)
    plan = [
        ("intro", None, "still", intro_card),
        ("ch1", 0, "still", os.path.join(args.scenes_dir, "tut_ch1.png")),
        ("ch2", 1, "seq", os.path.join(args.scenes_dir, "tut_ch2")),
        ("ch3", 2, "seq", os.path.join(args.scenes_dir, "tut_ch3")),
        ("ch4", 3, "seq", os.path.join(args.scenes_dir, "tut_ch4")),
        ("ch5", 4, "seq", os.path.join(args.scenes_dir, "tut_ch5")),
        ("ch6a", 5, "still", os.path.join(args.scenes_dir, "tut_ch6_a.png")),
        ("ch6b", None, "still", os.path.join(args.scenes_dir, "tut_ch6_b.png")),
        ("ch7", 6, "still", os.path.join(args.scenes_dir, "tut_ch7.png")),
        ("ch8", 7, "still", os.path.join(args.scenes_dir, "tut_ch8.png")),
        ("ch9", 8, "still", os.path.join(args.scenes_dir, "tut_ch9.png")),
        ("outro", None, "still", outro_card),
    ]

    v_segs, a_segs = [], []
    chapter_starts = [0.0] * 9
    acc = 0.0
    for i, (vkey, ch_idx, kind, target) in enumerate(plan):
        mp3 = os.path.join(args.voice_dir, f"voice_{vkey}.mp3")
        vdur = probe_duration(mp3)
        seg_dur = round(vdur + 0.9, 3)
        if ch_idx is not None:
            chapter_starts[ch_idx] = round(acc, 2)

        v_out = os.path.join(tmp, f"v{i:02d}.mp4")
        if kind == "seq":
            render_seq_segment(target, v_out, seg_dur)
        else:
            render_still_segment(target, v_out, seg_dur)
        v_segs.append(v_out)

        a_out = os.path.join(tmp, f"a{i:02d}.wav")
        run([
            "ffmpeg", "-y", "-v", "error", "-i", mp3,
            "-af", f"aresample=48000,adelay=350|350,apad=whole_dur={seg_dur:.3f},atrim=0:{seg_dur:.3f}",
            "-ac", "2", a_out,
        ])
        a_segs.append(a_out)
        acc += seg_dur

    vlist = os.path.join(tmp, "vlist.txt")
    alist = os.path.join(tmp, "alist.txt")
    with open(vlist, "w") as f:
        for p in v_segs:
            f.write(f"file '{p}'\n")
    with open(alist, "w") as f:
        for p in a_segs:
            f.write(f"file '{p}'\n")

    out_mp4 = os.path.join(OUT_DIR, "tutorial-full.mp4")
    run([
        "ffmpeg", "-y", "-v", "error",
        "-f", "concat", "-safe", "0", "-i", vlist,
        "-f", "concat", "-safe", "0", "-i", alist,
        "-c:v", "libx264", "-profile:v", "high", "-level", "4.0",
        "-pix_fmt", "yuv420p", "-crf", "24", "-preset", "veryfast",
        "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
        "-c:a", "aac", "-b:a", "96k", "-ac", "2",
        "-movflags", "+faststart", "-shortest", out_mp4,
    ])

    audio_dur = float(subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "a:0",
        "-show_entries", "stream=duration", "-of", "csv=p=0", out_mp4,
    ]))
    if abs(audio_dur - acc) > 1.5:
        raise SystemExit(f"audio {audio_dur:.1f}s != video {acc:.1f}s")

    poster_jpg = os.path.join(OUT_DIR, "tutorial-full-poster.jpg")
    poster_webp = os.path.join(OUT_DIR, "tutorial-full-poster.webp")
    run([
        "ffmpeg", "-y", "-v", "error", "-ss", f"{chapter_starts[1] + 2.0:.2f}",
        "-i", out_mp4, "-frames:v", "1", "-q:v", "3", poster_jpg,
    ])
    Image.open(poster_jpg).save(poster_webp, "WEBP", quality=85)

    meta = {
        "duration": round(acc, 2),
        "bytes": os.path.getsize(out_mp4),
        "chapter_starts": chapter_starts,
        "chapters": [{"title": t, "start": s} for t, s in zip(CHAPTER_TITLES, chapter_starts)],
    }
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
