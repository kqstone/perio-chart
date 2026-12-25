#!/usr/bin/env python3
"""Regenerate public/videos/tutorial-full.mp4 with Chinese narration.

The 1.0 silent master (120s: 4s intro + 8 chapters x (2.5s title +
2x6s scenes), shipped in git history before this script) provides the
picture. Each segment is time-stretched to fit its narration, so the
8-chapter structure and burned-in captions are preserved while the
total length follows the spoken script.

Narration: Microsoft Edge neural TTS via the open-source edge-tts
client (voice zh-CN-XiaoxiaoNeural), synthesized at build time; no
recorded human voice. Background music is a slow chord pad synthesized
procedurally below -- no third-party audio, no licensing question.
Music is ducked under the voice with sidechain compression.

Usage:
  pip install edge-tts   # plus ffmpeg on PATH
  python3 scripts/make-tutorial.py --source <silent-master.mp4>
  # Behind a proxy: EDGE_TTS_PROXY=socks5h://... python3 ...
Prints chapter start times as JSON; paste them into
src/App.tsx TUTORIAL_CHAPTERS and update the duration label.
Output: H.264 High yuv420p + AAC stereo, faststart.
"""
import argparse
import asyncio
import json
import math
import os
import struct
import subprocess
import tempfile
import wave

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, "public")
FONT = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
VOICE = "zh-CN-XiaoxiaoNeural"

# (source_start, source_seconds, narration) -- intro, then per chapter:
# title card, scene 1, scene 2. Source timings of the silent master.
SEGMENTS = [
    (0, 4, "欢迎使用 PerioChart 使用指导。接下来用八章，走完从注册、录入，"
           "到统计、打印和导出的完整流程。画面均为示例数据。"),
    (4, 2.5, "第一章，注册与新建患者。"),
    (6.5, 6, "注册账号后登录工作台。新建患者时填写姓名和病历号，"
             "病历号可以区分同名患者。"),
    (12.5, 6, "进入患者后新建检查表，历次检查按日期排列。"
              "选择新建时带入最近一次的牙齿类型，指标保持空白；"
              "也可以基于历史检查复制整表。"),
    (18.5, 2.5, "第二章，键盘快速录入。"),
    (21, 6, "探诊深度和龈缘位置用数字键连续录入六个位点，自动跳到下一格；"
            "出血、菌斑和溢脓用按键切换阳性。"),
    (27, 6, "右上角录入指标浮窗可以按表勾选八项指标；"
            "在设置里设好默认录入指标，每次建表会自动套用。"),
    (33, 2.5, "第三章，触摸键盘录入。"),
    (35.5, 6, "点选位点会弹出触摸键盘，点数字录入并自动跳到下一格，"
              "不用调出系统键盘遮挡画面。"),
    (41.5, 6, "颊侧和舌侧同屏显示，边录边看牙位图："
              "角化组织宽度是粉色虚线，溢脓是黄色菱形，"
              "与出血的红圆、菌斑的橙点一目了然。"),
    (47.5, 2.5, "第四章，自动保存、撤销与同步。"),
    (50, 6, "录入会自动保存，右上角有保存状态提示；"
            "录错了可以撤销、重做，扫码导入也可以整次撤销。"),
    (56, 6, "多次检查可以合并查看，合并结果会保存下来；"
            "客户端登录服务器后，数据会自动双向同步。"),
    (62, 2.5, "第五章，指标统计与 PRA。"),
    (64.5, 6, "当次统计自动汇总：探诊深度分布、出血和溢脓阳性率、"
              "角化组织宽度、缺失牙和 PSR 六分区，不用手工计算。"),
    (70.5, 6, "历次指标变化用趋势图对比，PRA 给出风险分层参考，"
              "帮助判断复查间隔。"),
    (76.5, 2.5, "第六章，打印检查表。"),
    (79, 6, "桌面端打印是单弹窗：左侧预览整页，右侧选打印机、份数和单双面，"
            "确认无误一键打印。"),
    (85, 6, "打印为 A4 一页，包含检查表、当次统计和 PRA，"
            "八项指标全开也放得下。"),
    (91, 2.5, "第七章，二维码导入。"),
    (93.5, 6, "移动端辅助录入后生成二维码，在电脑上扫码导入检查表；"
              "覆盖非当日或非空的表时，会先弹窗确认。"),
    (99.5, 6, "导入后先核对牙位图和指标，确认无误再保存；"
              "角化组织宽度和溢脓会随二维码一并带入。"),
    (105.5, 2.5, "第八章，批量导出与导入。"),
    (108, 6, "导入时先预览再确认，支持多文件和外部格式；"
             "病历号撞号时可以选择改号或覆盖。"),
    (114, 6, "定期导出备份，换机或重装都不丢数据；"
             "导出文件包含历次检查和合并视图。"),
]
OUTRO_TEXT = ("以上就是完整流程。网页端直接使用、客户端本地或登录同步、"
              "自部署，任选其一即可开始。祝录入顺利。")


def run(cmd):
    subprocess.run(cmd, check=True)


def probe_duration(path):
    out = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", path])
    return float(out)


async def synth_all(texts, tmp):
    import edge_tts
    proxy = os.environ.get("EDGE_TTS_PROXY") or os.environ.get("SOCKS_PROXY_URL")
    paths = [os.path.join(tmp, f"voice{i:02d}.mp3")
             for i in range(len(texts))]
    sem = asyncio.Semaphore(4)

    async def one(i, text):
        async with sem:
            await edge_tts.Communicate(text, VOICE, rate="-4%",
                                       proxy=proxy).save(paths[i])

    await asyncio.gather(*(one(i, t) for i, t in enumerate(texts)))
    return paths


def outro_card(path):
    im = Image.new("RGB", (1280, 720), (4, 47, 46))
    d = ImageDraw.Draw(im)
    d.rectangle([0, 710, 1280, 720], fill=(45, 212, 191))

    def center(y, text, size, fill):
        f = ImageFont.truetype(FONT, size)
        bb = d.textbbox((0, 0), text, font=f)
        d.text(((1280 - (bb[2] - bb[0])) // 2 - bb[0], y), text,
               font=f, fill=fill)

    center(240, "开始使用", 84, (255, 255, 255))
    center(380, "网页端 · 客户端本地 / 同步 · 自部署", 38, (204, 251, 241))
    im.save(path)


def synth_pad(path, total):
    """Slow A-F-C-G chord pad; original to this project, kept quiet."""
    sr = 44100
    chords = [[110.0, 164.81, 220.0, 261.63],
              [87.31, 130.81, 174.61, 220.0],
              [130.81, 196.0, 261.63, 329.63],
              [98.0, 146.83, 196.0, 246.94]]
    chord_len = 8.0
    with wave.open(path, "w") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        frames = bytearray()
        for n in range(int(sr * total)):
            t = n / sr
            idx = int(t / chord_len) % 4
            ph = (t % chord_len) / chord_len
            env = min(1.0, ph / 0.18, (1 - ph) / 0.18 + 0.25)
            v = sum(math.sin(2 * math.pi * f * t) for f in chords[idx]) / 4
            v += 0.35 * math.sin(2 * math.pi * chords[idx][0] / 2 * t)
            fade = min(1.0, t / 1.5, max(0.0, (total - t) / 2.5))
            frames += struct.pack(
                "<h", int(max(-1, min(1, v * env * fade)) * 5200))
        w.writeframes(bytes(frames))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True,
                    help="silent 120s master tutorial-full.mp4")
    args = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix="tutorial-")
    texts = [s[2] for s in SEGMENTS] + [OUTRO_TEXT]
    voices = asyncio.run(synth_all(texts, tmp))

    outro = os.path.join(tmp, "outro.png")
    outro_card(outro)

    durations, starts, acc = [], [], 0.0
    for i, (start, dur, _text) in enumerate(SEGMENTS):
        seg_dur = max(dur, probe_duration(voices[i]) + 0.9, 2.8)
        if i >= 1 and (i - 1) % 3 == 0:
            starts.append(round(acc, 2))
        durations.append(seg_dur)
        acc += seg_dur
    outro_dur = probe_duration(voices[-1]) + 1.2
    durations.append(outro_dur)
    acc += outro_dur

    music = os.path.join(tmp, "pad.wav")
    synth_pad(music, acc)

    # Single encode pass: trim+stretch each source segment, concat,
    # narration per segment, music ducked under voice.
    inputs = ["-i", args.source, "-loop", "1", "-framerate", "30",
              "-t", f"{outro_dur:.3f}", "-i", outro]
    for v in voices:
        inputs += ["-i", v]
    inputs += ["-i", music]
    n = len(SEGMENTS)
    filt = [f"[0:v]split={n}" + "".join(f"[s{i}]" for i in range(n))]
    for i, (start, dur, _t) in enumerate(SEGMENTS):
        filt.append(
            f"[s{i}]trim=start={start}:end={start + dur},"
            f"setpts=(PTS-STARTPTS)*{durations[i] / dur:.4f},fps=30,"
            f"scale=1280:720,format=yuv420p[v{i}]")
    filt.append(
        "[1:v]scale=1408:792,zoompan=z='1+0.04*on/(30*"
        + f"{outro_dur:.2f}" + ")':x='iw/2-(iw/zoom/2)'"
        ":y='ih/2-(ih/zoom/2)':d=1:s=1280x720:fps=30,format=yuv420p"
        f"[v{n}]")
    filt.append("".join(f"[v{i}]" for i in range(n + 1))
                + f"concat=n={n + 1}:v=1:a=0[v]")
    for i in range(n + 1):
        filt.append(
            f"[{2 + i}:a]aresample=44100,adelay=400|400,apad,"
            f"atrim=0:{durations[i]:.3f}[a{i}]")
    filt.append("".join(f"[a{i}]" for i in range(n + 1))
                + f"concat=n={n + 1}:v=0:a=1[voice]")
    filt.append(f"[{2 + n + 1}:a]aresample=44100,volume=0.55[mus]")
    filt.append("[mus][voice]sidechaincompress=threshold=0.03:ratio=8"
                ":attack=80:release=600[ducked]")
    filt.append("[voice][ducked]amix=inputs=2:duration=first"
                ":dropout_transition=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]")

    out_mp4 = os.path.join(PUB, "videos", "tutorial-full.mp4")
    run(["ffmpeg", "-y", "-v", "error", *inputs,
         "-filter_complex", ";".join(filt),
         "-map", "[v]", "-map", "[a]", "-t", f"{acc:.3f}",
         "-r", "30", "-c:v", "libx264", "-profile:v", "high",
         "-level", "4.0", "-pix_fmt", "yuv420p", "-crf", "23",
         "-preset", "veryfast", "-c:a", "aac", "-b:a", "160k", "-ac", "2",
         "-movflags", "+faststart", out_mp4])
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{starts[1] + 4:.2f}",
         "-i", out_mp4, "-frames:v", "1", "-vf", "format=yuvj420p",
         os.path.join(PUB, "videos", "tutorial-full-poster.jpg")])
    print(json.dumps({"duration": round(acc, 2), "chapter_starts": starts,
                      "bytes": os.path.getsize(out_mp4)}))


if __name__ == "__main__":
    main()
