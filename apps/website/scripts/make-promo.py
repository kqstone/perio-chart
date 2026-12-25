#!/usr/bin/env python3
"""Regenerate public/videos/promo.mp4 + promo-poster.jpg.

Duration is driven by the storyboard (each scene gets time to read),
not squeezed into a fixed length. Background music is synthesized
procedurally in this script (128 BPM kick/snare/hats/bass/arp over
A-F-C-G) -- no third-party audio, so no licensing question.
Output: H.264 High yuv420p + AAC, faststart, phone-browser friendly.
Requires: ffmpeg, Pillow, Noto Sans CJK.
"""
import math
import os
import random
import struct
import subprocess
import tempfile
import wave

from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 720
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, "public")
FONT = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
BG = (4, 47, 46)
TEAL = (45, 212, 191)


def run(cmd):
    subprocess.run(cmd, check=True)


def font(size):
    return ImageFont.truetype(FONT, size)


def center_text(d, y, text, f, fill):
    bb = d.textbbox((0, 0), text, font=f)
    d.text(((W - (bb[2] - bb[0])) // 2 - bb[0], y), text, font=f, fill=fill)


def title_card(path, kicker, title, sub):
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)
    d.rectangle([0, H - 10, W, H], fill=TEAL)
    center_text(d, 196, kicker, font(30), (94, 234, 212))
    center_text(d, 252, title, font(84), (255, 255, 255))
    center_text(d, 392, sub, font(38), (204, 251, 241))
    d.rounded_rectangle([W // 2 - 70, 478, W // 2 + 70, 486], 4, fill=TEAL)
    im.save(path)


def scene_card(path, image, headline, sub):
    im = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(im)
    shot = Image.open(os.path.join(PUB, image)).convert("RGB")
    shot.thumbnail((1160, 540))
    x, y = (W - shot.width) // 2, 28 + (540 - shot.height) // 2
    d.rounded_rectangle([x - 8, y - 8, x + shot.width + 8, y + shot.height + 8],
                        16, fill=(255, 255, 255))
    im.paste(shot, (x, y))
    center_text(d, 588, headline, font(42), (255, 255, 255))
    center_text(d, 648, sub, font(27), (153, 246, 228))
    d.rectangle([0, H - 8, W, H], fill=TEAL)
    im.save(path)


# (kind, args..., seconds on screen) -- natural reading time per scene
SCENES = [
    ("title", ("PerioChart 1.0", "PerioChart", "牙周检查，录得快、看得清"), 4.0),
    ("scene", ("chart.png", "八项指标，一张表录完",
               "PD / GM / BOP / PI / MOB / FURC / KTW / SUP"), 6.0),
    ("scene", ("settings.png", "默认录入指标，自由勾选",
               "建表自动套用，每张表还能单独改"), 5.0),
    ("scene", ("stats-current.png", "当次统计，自动生成",
               "PD 分布、BOP / SUP、PSR 六分区"), 5.0),
    ("scene", ("stats.png", "历次变化，一眼看清",
               "BOP / SUP 阳性率与 PD 趋势对比"), 5.0),
    ("scene", ("pra-radar.png", "PRA 风险分层，A4 一页打印",
               "检查表 + 统计 + PRA，一键成表"), 5.0),
    ("scene", ("plugin.png", "多端可用，数据在自己手里",
               "网页端 · 客户端本地 / 同步 · 自部署"), 5.0),
    ("title", ("PerioChart 1.0", "PerioChart", "牙周检查，快人一步"), 4.5),
]
XF = 0.4  # crossfade seconds


def synth_music(path, total):
    """Procedural 128 BPM backing track; original to this project."""
    sr, beat = 44100, 60 / 128
    roots = [110.0, 87.31, 130.81, 98.0]  # A F C G
    random.seed(7)
    with wave.open(path, "w") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        frames = bytearray()
        for n in range(int(sr * total)):
            t = n / sr
            b = t / beat
            bi, ph = int(b), b - int(b)
            root = roots[int(t / (beat * 4)) % 4]
            v = math.sin(2 * math.pi * (58 - 26 * ph) * t) * math.exp(-ph * 7) * 0.8
            if bi % 4 in (1, 3):
                v += (random.random() * 2 - 1) * math.exp(-ph * 16) * 0.26
            hp = (b * 2) % 1
            v += (random.random() * 2 - 1) * math.exp(-hp * 28) * 0.08
            eighth, ep = int(b * 2), (b * 2) - int(b * 2)
            v += math.sin(2 * math.pi * root * 2 * t) * math.exp(-ep * 4) * 0.26
            arp = [1, 1.5, 2, 2.5][eighth % 4]
            v += math.sin(2 * math.pi * root * 4 * arp * t) * math.exp(-ep * 6) * 0.09
            fade = min(1.0, t / 0.4, max(0.0, (total - t) / 1.2))
            frames += struct.pack("<h", int(max(-1, min(1, v * fade)) * 24000))
        w.writeframes(bytes(frames))


def main():
    tmp = tempfile.mkdtemp(prefix="promo-")
    cards = []
    for i, (kind, args, _) in enumerate(SCENES):
        p = os.path.join(tmp, f"card{i}.png")
        (title_card if kind == "title" else scene_card)(p, *args)
        cards.append(p)

    # Per-scene segments with a slow push-in so stills feel alive.
    segs = []
    for i, (_, _, dur) in enumerate(SCENES):
        seg = os.path.join(tmp, f"seg{i}.mp4")
        run(["ffmpeg", "-y", "-v", "error", "-loop", "1", "-framerate", "30",
             "-t", str(dur), "-i", cards[i], "-vf",
             "scale=1408:792,zoompan=z='1+0.045*on/(30*" + str(dur) + ")'"
             ":x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1280x720:fps=30,"
             "format=yuv420p",
             "-r", "30", "-c:v", "libx264", "-crf", "18", "-preset", "medium",
             "-an", seg])
        segs.append(seg)

    total = sum(d for _, _, d in SCENES) - XF * (len(SCENES) - 1)
    music = os.path.join(tmp, "music.wav")
    synth_music(music, total)

    inputs, filt = [], []
    for seg in segs:
        inputs += ["-i", seg]
    inputs += ["-i", music]
    cur, acc = "[0:v]", SCENES[0][2]
    for i in range(1, len(SCENES)):
        out = "[vo]" if i == len(SCENES) - 1 else f"[x{i}]"
        filt.append(f"{cur}[{i}:v]xfade=transition=fade:duration={XF}"
                    f":offset={acc - XF:.3f}{out}")
        cur, acc = out, acc + SCENES[i][2] - XF

    out_mp4 = os.path.join(PUB, "videos", "promo.mp4")
    run(["ffmpeg", "-y", "-v", "error", *inputs,
         "-filter_complex", ";".join(filt),
         "-map", "[vo]", "-map", f"{len(SCENES)}:a", "-t", f"{total:.3f}",
         "-r", "30", "-c:v", "libx264", "-profile:v", "high", "-level", "4.0",
         "-pix_fmt", "yuv420p", "-crf", "20", "-preset", "medium",
         "-c:a", "aac", "-b:a", "160k", "-ac", "2",
         "-movflags", "+faststart", out_mp4])
    run(["ffmpeg", "-y", "-v", "error", "-ss", "5.0", "-i", out_mp4,
         "-frames:v", "1", "-vf", "format=yuvj420p",
         os.path.join(PUB, "videos", "promo-poster.jpg")])
    print(f"promo {total:.1f}s {os.path.getsize(out_mp4) // 1024}KB -> {out_mp4}")


if __name__ == "__main__":
    main()
