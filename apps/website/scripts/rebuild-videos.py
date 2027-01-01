#!/usr/bin/env python3
"""Rebuild promo.mp4 (48s, upbeat 120 BPM BGM + live cursor follow) and
tutorial-full.mp4 (10 chapters, narration only + WebVTT captions).

Uses:
  - Live Vite video studio (http://127.0.0.1:3099) + Playwright Chromium
  - edge-tts (zh-CN-XiaoxiaoNeural) Chinese narration
  - compose_bgm.py (120 BPM upbeat Cmaj9->G/B->Am7->Fmaj7 track for promo)
  - ffmpeg (H.264 High level 4.0, yuv420p, AAC, +faststart)

Optional:
  --flow-dir DIR  If s1-a.mp4 / s5-b.mp4 / s6-b.mp4 exist, use them for promo S1/S5/S6.
"""
import argparse
import asyncio
import json
import os
import shutil
import subprocess
import tempfile
import time
from typing import Any

import edge_tts
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(ROOT, "public", "videos")
STUDIO_URL = "http://127.0.0.1:3099/"
VOICE = "zh-CN-XiaoxiaoNeural"
W, H, FPS = 1280, 720, 30
XF = 0.35

# ---- Promo script (exact 48.0s) ----
PROMO_SLOTS = [
    ("s1", 5.2, 0.30, "为牙周检查打造的记录与统计工具，快人一步。"),
    ("s2", 10.5, 0.30, "八项指标一张表录完。键盘、触摸随手切换，游标实时高亮整牙列与当前指标行，所见即所得。"),
    ("s3", 7.5, 0.28, "内置 PerioDSL 2.0，几行紧凑文本，严格校验、精确无损落表。"),
    ("s4", 9.2, 0.30, "自动汇总当次统计与 PRA 参考分层；复查双栏工作台点选单牙，历次变化一目了然。"),
    ("s5", 9.8, 0.28, "A4 一页打印，支持网页、桌面离线或同步、安卓扫码与内网自部署，也提供组件包与开发文档。"),
    ("s6", 5.8, 0.30, "PerioChart，让每一次牙周记录更高效、更清晰。"),
]

# ---- Tutorial script (10 chapters, narration only, zero BGM) ----
TUTORIAL_SEGMENTS = [
    ("intro", None, "欢迎观看 PerioChart 2.0 使用指导。本片共十章，带你掌握游标快录、自定义走位、PerioDSL、统计趋势、打印与备份。本工具用于检查数据记录与统计，非医疗器械，画面均为虚拟示例。"),
    ("ch1", "注册登录与新建检查表", "第一章，注册登录与新建检查表。打开工作台注册普通医生账号即可使用。新增检查表时，选「新建」只带入最近一次的牙齿类型，各项指标空白；选「复制」则整表复制。"),
    ("ch2", "键盘快录与游标跟随高亮", "第二章，键盘快录与游标跟随高亮。录入时蓝色游标框会实时包裹当前整牙列与指标行，数字键直接输入探诊深度与龈缘位置，Ctrl 加数字可录十以上深度。BOP、SUP 与 PI 单击仅聚焦防误触，按空格键切换阴阳性，退格键清空为未查态。"),
    ("ch3", "自定义录入顺序与走位", "第三章，自定义录入顺序与走位。在个人设置中可自由切换按指标蛇形、按颌先上后下、按象限顺时针、按牙连续或同向抄表。可以看到检查表游标会严格按你的走位习惯跳跃，并支持跳过已填格。"),
    ("ch4", "触摸键盘与八项指标勾选", "第四章，触摸键盘与八项指标勾选。手指或触控笔点击格子会弹出自动避让的数字键盘，支持单侧无溢脓并跳至下一侧。新建表默认六项指标，勾选 KTW 与 SUP 后即可显现粉色虚线膜龈联合与黄色菱形溢脓标记。"),
    ("ch5", "PerioDSL 2.0 快录与签名扩展", "第五章，PerioDSL 2.0 快速录表。每输入一行紧凑文本都会即时解析并更新牙位图，strict 严格模式会拦截越界数值与旧别名，并严守空值不等于零。可选的签名扩展包仅供教学、演示与模拟，严禁冒充真实病历。"),
    ("ch6", "自动保存、撤销、合并检查与同步", "第六章，自动保存、撤销重做、合并检查与桌面同步。每次录入自动落盘保存，支持逐步撤销与整批扫码撤销。多次检查可合并为独立视图，冲突默认取最严重值且可微调。桌面端可纯离线使用，也可登录自部署服务器双向增量同步。"),
    ("ch7a", "当次统计、PRA 参考分层与双栏趋势", "第七章，当次统计与 PRA 参考分层。录完自动汇总探诊深度四色分布、BOP 与菌斑率、KTW 统计及简化 PSR 六分区。右侧 PRA 蛛网图按文献阈值给出参考分层，不构成诊断或治疗建议。"),
    ("ch7b", None, "切到双栏指标变化工作台，顶部精简指标带汇总历次变化，左侧切换检查日期，右侧点击十六号牙即可高亮游标框，并展开八到六到五毫米的历次对比。"),
    ("ch8", "A4 一页打印 v4", "第八章，A4 一页打印。打印排版将检查表、推导 CAL 行、当次统计与 PRA 蛛网图自适应排入纯白 A4 一页，空患者字段打印为未知。桌面端采用自绘预览单弹窗控制打印机与份数，PDF 不落盘。"),
    ("ch9", "移动端二维码交换与扫码枪", "第九章，移动端二维码交换与扫码枪。安卓端支持本机离线中文语音转写，经自配大模型转为 PerioDSL 2.0 填表指令。现行二维码输出 PC1 第四版，无损保留未查态语义，桌面端也支持 USB 扫码枪直接读入。"),
    ("ch10", ".perio 档案包、后台管理与开发文档", "第十章，档案包导出、后台管理与开发文档。批量导出默认生成 .perio 档案包，临床正文为可读 DSL，五个隐私键口令加密并带校验和。管理员账号仅能进入独立 /admin 管理台备份恢复，开发者可前往官网 /docs 查看 npm 包、DSL 与插件文档。"),
    ("outro", None, "感谢观看。你可以立即打开网页工作台体验，或下载桌面端、安卓端与内网自部署包。"),
]


def run(cmd: list[str]):
    subprocess.run(cmd, check=True)


def probe_duration(path: str) -> float:
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "csv=p=0", path,
    ])
    return float(out.strip())


def fmt_vtt(sec: float) -> str:
    ms = int(round((sec - int(sec)) * 1000))
    s = int(sec)
    if ms >= 1000:
        s += 1
        ms -= 1000
    h, m, s = s // 3600, (s % 3600) // 60, s % 60
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def write_vtt(path: str, cues: list[tuple[float, float, str]]):
    lines = ["WEBVTT", ""]
    for i, (s, e, txt) in enumerate(cues, 1):
        lines.append(str(i))
        lines.append(f"{fmt_vtt(s)} --> {fmt_vtt(e)}")
        lines.append(txt)
        lines.append("")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


async def synth_all(items: list[tuple[str, str]], rate: str = "+4%"):
    sem = asyncio.Semaphore(3)

    async def one(text: str, out_path: str):
        if os.path.exists(out_path) and os.path.getsize(out_path) > 1000:
            return
        async with sem:
            last_err = None
            for attempt in range(4):
                try:
                    comm = edge_tts.Communicate(text, VOICE, rate=rate)
                    await asyncio.wait_for(comm.save(out_path), timeout=40)
                    if os.path.getsize(out_path) > 500:
                        return
                except Exception as exc:  # noqa: BLE001
                    last_err = exc
                    await asyncio.sleep(1.0 * (attempt + 1))
            raise RuntimeError(f"TTS failed for {out_path}: {last_err}")

    await asyncio.gather(*(one(t, p) for t, p in items))


def ease_in_out(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return 3 * x * x - 2 * x * x * x


def write_concat_frames(entries: list[tuple[str, float]], out_mp4: str):
    """entries: list of (png_path, duration_sec)."""
    lst = out_mp4 + ".txt"
    with open(lst, "w") as f:
        for p, d in entries:
            f.write(f"file '{p}'\n")
            f.write(f"duration {d:.4f}\n")
        f.write(f"file '{entries[-1][0]}'\n")
    total = sum(d for _, d in entries)
    run([
        "ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
        "-i", lst, "-t", f"{total:.3f}",
        "-vf", f"fps={FPS},scale={W}:{H},format=yuv420p",
        "-c:v", "libx264", "-crf", "19", "-preset", "veryfast", "-an", out_mp4,
    ])


def render_state_png(page, state: dict[str, Any], path: str):
    page.evaluate("s => window.__STUDIO__.setState(s)", state)
    page.screenshot(path=path)


def render_canvas_clip(page, scene: str, dur: float, out_mp4: str, step_fps: int = 15, out_dir: str = ""):
    os.makedirs(out_dir, exist_ok=True)
    n = max(1, int(round(dur * step_fps)))
    entries = []
    per = dur / n
    for i in range(n):
        t = i / step_fps
        p = os.path.join(out_dir, f"{scene}_{i:04d}.png")
        render_state_png(page, {"scene": scene, "t": t}, p)
        entries.append((p, per))
    write_concat_frames(entries, out_mp4)


def mutate_chart(base: dict[str, Any], fdi: int, field: str, idx: int | None, val: Any) -> dict[str, Any]:
    key = str(fdi)
    tooth = base.setdefault(key, {})
    if idx is None:
        tooth[field] = val
    else:
        arr = tooth.get(field)
        if not isinstance(arr, list):
            if field in ("bleeding_buccal", "bleeding_lingual", "suppuration_buccal", "suppuration_lingual"):
                arr = [False, False, False]
            elif field == "plaque":
                arr = [None, None, None, None]
            else:
                arr = [None, None, None]
        else:
            arr = list(arr)
        arr[idx] = val
        tooth[field] = arr
    return base


def make_blank_chart_from_demo(full_chart: dict[str, Any]) -> dict[str, Any]:
    """Keep tooth_type (missing/implant) while clearing metrics for live progressive entry!"""
    out = {}
    for k, t in full_chart.items():
        tt = t.get("tooth_type", "natural")
        out[k] = {
            "tooth_type": tt,
            "probing_depth_buccal": [None, None, None],
            "probing_depth_lingual": [None, None, None],
            "recession_buccal": [None, None, None],
            "recession_lingual": [None, None, None],
            "bleeding_buccal": None,
            "bleeding_lingual": None,
            "suppuration_buccal": None,
            "suppuration_lingual": None,
            "plaque": None,
            "mobility": None,
            "furcation_buccal": None,
            "furcation_lingual": None,
            "keratinized_tissue_width": None,
        }
    return out


def copy_tooth_vals(dst: dict[str, Any], src: dict[str, Any], fdi: int):
    k = str(fdi)
    if k in src:
        dst[k] = json.loads(json.dumps(src[k]))


def build_promo(page, full_chart: dict[str, Any], work: str, flow_dir: str | None):
    print("=== Building promo.mp4 (48.0s) ===")
    durs = [s[1] for s in PROMO_SLOTS]
    total = sum(durs)
    assert abs(total - 48.0) < 0.01, total

    # 1. TTS already synthesized before Playwright launched
    tts_dir = os.path.join(work, "promo_tts")
    for k, dur, dl, _txt in PROMO_SLOTS:
        vd = probe_duration(os.path.join(tts_dir, f"{k}.mp3"))
        print(f"  [promo TTS] {k}: voice={vd:.2f}s / slot={dur:.2f}s (delay={dl:.2f}s)")

    # 2. Compose upbeat 120 BPM BGM
    bgm_wav = os.path.join(work, "promo_bgm.wav")
    run(["python3", os.path.join(SCRIPTS_DIR, "compose_bgm.py"), "--out", bgm_wav, "--duration", f"{total:.2f}"])

    # 3. Render 6 video segments (padded with XF overlap except last)
    segs = []
    fdir = os.path.join(work, "promo_frames")
    os.makedirs(fdir, exist_ok=True)

    # S1: Flow or animated frosted rings
    s1_mp4 = os.path.join(work, "s1.mp4")
    flow_s1 = os.path.join(flow_dir, "s1-a.mp4") if flow_dir else ""
    if flow_s1 and os.path.exists(flow_s1):
        run(["ffmpeg", "-y", "-v", "error", "-ss", "0.5", "-t", f"{durs[0]+XF:.3f}", "-i", flow_s1,
             "-vf", f"fps={FPS},scale={W}:{H},format=yuv420p", "-c:v", "libx264", "-crf", "19", "-an", s1_mp4])
    else:
        render_canvas_clip(page, "ambient_open", durs[0] + XF, s1_mp4, step_fps=12, out_dir=os.path.join(fdir, "s1"))
    segs.append(s1_mp4)

    # S2: LIVE progressive cursor-follow entry with smooth zoom in -> type -> zoom out!
    s2_mp4 = os.path.join(work, "s2.mp4")
    s2_dir = os.path.join(fdir, "s2")
    os.makedirs(s2_dir, exist_ok=True)
    chart_prog = json.loads(json.dumps(full_chart))
    # Clear 17..14 PD & KTW briefly so viewer watches live numbers + cursor move!
    for fdi in [17, 16, 15, 14]:
        chart_prog[str(fdi)]["probing_depth_buccal"] = [None, None, None]
    s2_entries = []
    # Phase A: full 32-tooth overview (1.3s)
    p0 = os.path.join(s2_dir, "full_0.png")
    render_state_png(page, {
        "scene": "cursor_entry",
        "badge": "S2 · 游标连录",
        "title": "全口 32 牙 · 八项指标游标实时跟随",
        "chartData": chart_prog,
        "focusFdi": 17, "focusMetric": "pd", "focusSide": "buccal", "focusSite": 0,
        "zoom": 1.0, "panX": 0, "panY": 0,
        "captionLeft": "全口总览：游标蓝框高亮整牙列与 PD 行",
        "keyBadge": "准备录入",
    }, p0)
    s2_entries.append((p0, 1.3))

    # Phase B: smooth zoom into upper arch (10 steps over 0.9s)
    for zi in range(1, 11):
        e = ease_in_out(zi / 10)
        pz = os.path.join(s2_dir, f"zoom_{zi:02d}.png")
        render_state_png(page, {
            "scene": "cursor_entry",
            "badge": "S2 · 游标连录",
            "title": "全口 32 牙 · 游标实时跟随高亮",
            "chartData": chart_prog,
            "focusFdi": 17, "focusMetric": "pd", "focusSide": "buccal", "focusSite": 0,
            "zoom": 1.0 + 0.62 * e, "panX": 145 * e, "panY": 235 * e,
            "zoomHud": "游标跟随：牙位 17 · PD 颊侧",
            "captionLeft": "键盘连续录入：游标蓝框自动推进",
        }, pz)
        s2_entries.append((pz, 0.09))

    # Phase C: live typing 17 -> 16 -> 15 -> 14 (12 real keystrokes, ~0.46s each = 5.52s)
    seq = [
        (17, 0, 4), (17, 1, 2), (17, 2, 3),
        (16, 0, 5), (16, 1, 3), (16, 2, 4),
        (15, 0, 3), (15, 1, 2), (15, 2, 3),
        (14, 0, 4), (14, 1, 2), (14, 2, 3),
    ]
    site_names = ["近中", "中", "远中"]
    for si, (fdi, site_i, val) in enumerate(seq):
        mutate_chart(chart_prog, fdi, "probing_depth_buccal", site_i, val)
        ps = os.path.join(s2_dir, f"step_{si:02d}.png")
        render_state_png(page, {
            "scene": "cursor_entry",
            "badge": "S2 · 游标连录",
            "title": "全口 32 牙 · 游标实时跟随高亮",
            "chartData": chart_prog,
            "focusFdi": fdi, "focusMetric": "pd", "focusSide": "buccal", "focusSite": site_i,
            "zoom": 1.62, "panX": 145 - si * 8, "panY": 235,
            "zoomHud": f"当前游标：牙位 {fdi} · PD 颊侧{site_names[site_i]}",
            "captionLeft": f"实时录入：牙位 {fdi} · PD 颊侧{site_names[site_i]}",
            "keyBadge": f"按键 {val}",
        }, ps)
        s2_entries.append((ps, 0.46))

    # Phase D: quick KTW & BOP highlight demo on 16 (0.9s) + pull back to full chart (1.73s)
    pbop = os.path.join(s2_dir, "bop_demo.png")
    render_state_png(page, {
        "scene": "cursor_entry",
        "badge": "S2 · 游标连录",
        "title": "BOP / SUP / PI 与 KTW 粉虚线同步呈现",
        "chartData": chart_prog,
        "focusFdi": 16, "focusMetric": "ktw", "focusSide": "buccal", "focusSite": 0,
        "zoom": 1.62, "panX": 110, "panY": 235,
        "zoomHud": "牙位 16 · KTW=1（琥珀警示）· 粉虚线膜龈联合",
        "captionLeft": "KTW 0 红 / 1 琥珀 / ≥2 正常 · 空值≠0",
        "keyBadge": "KTW 1",
    }, pbop)
    s2_entries.append((pbop, 0.9))

    p_end = os.path.join(s2_dir, "full_end.png")
    render_state_png(page, {
        "scene": "cursor_entry",
        "badge": "S2 · 游标连录",
        "title": "全口 32 牙 · 八项指标完整呈现",
        "chartData": full_chart,
        "focusFdi": 14, "focusMetric": "pd", "focusSide": "buccal", "focusSite": 2,
        "zoom": 1.0, "panX": 0, "panY": 0,
        "captionLeft": "所见即所得：PD / GM / KTW / BOP / SUP / PI / MOB / FURC",
    }, p_end)
    s2_entries.append((p_end, max(0.5, durs[1] + XF - sum(d for _, d in s2_entries))))
    write_concat_frames(s2_entries, s2_mp4)
    segs.append(s2_mp4)

    # S3: Live PerioDSL 2.0 typing -> real board updates!
    s3_mp4 = os.path.join(work, "s3.mp4")
    s3_dir = os.path.join(fdir, "s3")
    os.makedirs(s3_dir, exist_ok=True)
    dsl_steps = [
        ["@perio 2"],
        ["@perio 2", "18,28,48,38 missing"],
        ["@perio 2", "18,28,48,38 missing", "16 pd=748/637 gm=202/101 bop=+-+/+-+"],
        ["@perio 2", "18,28,48,38 missing", "16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- mob=1 furc=2/1,_ ktw=2"],
        ["@perio 2", "18,28,48,38 missing", "16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- mob=1 furc=2/1,_ ktw=2", "26 pd=637/536 gm=102/101 bop=+-+/+-- mob=1 furc=2/0,1 ktw=3"],
        ["@perio 2", "18,28,48,38 missing", "16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- mob=1 furc=2/1,_ ktw=2", "26 pd=637/536 gm=102/101 bop=+-+/+-- mob=1 furc=2/0,1 ktw=3", "46 pd=847/636 gm=212/101 bop=+/+-+ sup=+--/- mob=2 furc=3/2 ktw=1"],
        ["@perio 2", "18,28,48,38 missing", "16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- mob=1 furc=2/1,_ ktw=2", "26 pd=637/536 gm=102/101 bop=+-+/+-- mob=1 furc=2/0,1 ktw=3", "46 pd=847/636 gm=212/101 bop=+/+-+ sup=+--/- mob=2 furc=3/2 ktw=1", "preset normal"],
    ]
    s3_durs = [0.7, 0.85, 0.95, 1.0, 1.0, 1.05, durs[2] + XF - 5.55]
    s3_entries = []
    for i, (lines, dd) in enumerate(zip(dsl_steps, s3_durs)):
        p = os.path.join(s3_dir, f"dsl_{i:02d}.png")
        render_state_png(page, {"scene": "dsl_live", "dslLines": lines}, p)
        s3_entries.append((p, dd))
    write_concat_frames(s3_entries, s3_mp4)
    segs.append(s3_mp4)

    # S4: Stats + PRA (4.5s) -> Trends click tooth 16 (5.85s)
    s4_mp4 = os.path.join(work, "s4.mp4")
    s4_dir = os.path.join(fdir, "s4")
    os.makedirs(s4_dir, exist_ok=True)
    ps4a = os.path.join(s4_dir, "stats.png")
    ps4b0 = os.path.join(s4_dir, "trends_before.png")
    ps4b1 = os.path.join(s4_dir, "trends_click.png")
    ps4b2 = os.path.join(s4_dir, "trends_after.png")
    render_state_png(page, {"scene": "stats_pra"}, ps4a)
    render_state_png(page, {"scene": "trends_click", "selectedTooth": None, "clickFlash": False}, ps4b0)
    render_state_png(page, {"scene": "trends_click", "selectedTooth": 16, "clickFlash": True}, ps4b1)
    render_state_png(page, {"scene": "trends_click", "selectedTooth": 16, "clickFlash": False}, ps4b2)
    write_concat_frames([
        (ps4a, 4.5),
        (ps4b0, 1.2),
        (ps4b1, 0.55),
        (ps4b2, durs[3] + XF - 6.25),
    ], s4_mp4)
    segs.append(s4_mp4)

    # S5: Multi-device showcase (Flow or studio AmbientDevices)
    s5_mp4 = os.path.join(work, "s5.mp4")
    render_canvas_clip(page, "ambient_devices", durs[4] + XF, s5_mp4, step_fps=10, out_dir=os.path.join(fdir, "s5"))
    segs.append(s5_mp4)

    # S6: Glowing teal portal closing
    s6_mp4 = os.path.join(work, "s6.mp4")
    render_canvas_clip(page, "ambient_close", durs[5], s6_mp4, step_fps=12, out_dir=os.path.join(fdir, "s6"))
    segs.append(s6_mp4)

    # 4. Assemble xfades + narration + upbeat ducked BGM
    inputs: list[str] = []
    for seg in segs:
        inputs += ["-i", seg]
    inputs += ["-i", bgm_wav]
    for k, _d, _dl, _t in PROMO_SLOTS:
        inputs += ["-i", os.path.join(tts_dir, f"{k}.mp3")]

    vfilt = []
    cur, acc = "[0:v]", durs[0]
    for i in range(1, len(PROMO_SLOTS)):
        out = "[vo]" if i == len(PROMO_SLOTS) - 1 else f"[vx{i}]"
        vfilt.append(f"{cur}[{i}:v]xfade=transition=fade:duration={XF}:offset={acc:.3f}{out}")
        cur, acc = out, acc + durs[i]

    afilt = []
    acc = 0.0
    v_labels = []
    for i, (_k, dur, dl, _t) in enumerate(PROMO_SLOTS):
        ms = int(round((acc + dl) * 1000))
        lbl = f"[vn{i}]"
        afilt.append(
            f"[{len(PROMO_SLOTS)+1+i}:a]aresample=48000,adelay={ms}|{ms},"
            f"apad=whole_dur={total:.3f},atrim=0:{total:.3f},asetpts=PTS-STARTPTS{lbl}"
        )
        v_labels.append(lbl)
        acc += dur

    # Sidechain compress BGM smoothly beneath voice so music stays bright & lively between phrases
    afilt.append("".join(v_labels) + f"amix=inputs={len(PROMO_SLOTS)}:normalize=0,loudnorm=I=-15:TP=-1.5:LRA=9,asplit=2[voice][vkey]")
    afilt.append(f"[{len(PROMO_SLOTS)}:a]aresample=48000,volume=0.46,atrim=0:{total:.3f},asetpts=PTS-STARTPTS[bgm_raw]")
    afilt.append("[bgm_raw][vkey]sidechaincompress=threshold=0.04:ratio=4:attack=80:release=320[bgm]")
    afilt.append("[voice][bgm]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[ao]")

    out_mp4 = os.path.join(OUT_DIR, "promo.mp4")
    run([
        "ffmpeg", "-y", "-v", "error", *inputs,
        "-filter_complex", ";".join(vfilt + afilt),
        "-map", "[vo]", "-map", "[ao]", "-t", f"{total:.3f}",
        "-r", str(FPS), "-c:v", "libx264", "-profile:v", "high", "-level", "4.0",
        "-pix_fmt", "yuv420p", "-crf", "23", "-preset", "medium",
        "-c:a", "aac", "-b:a", "128k", "-ac", "2",
        "-movflags", "+faststart", out_mp4,
    ])

    # Poster from crisp opening S1
    pj = os.path.join(OUT_DIR, "promo-poster.jpg")
    pw = os.path.join(OUT_DIR, "promo-poster.webp")
    run(["ffmpeg", "-y", "-v", "error", "-ss", "3.0", "-i", out_mp4, "-frames:v", "1", "-q:v", "3", pj])
    Image.open(pj).save(pw, "WEBP", quality=85)

    # WebVTT captions
    cues = []
    acc = 0.0
    for _k, dur, dl, txt in PROMO_SLOTS:
        cues.append((acc + dl, acc + dur - 0.12, txt))
        acc += dur
    write_vtt(os.path.join(OUT_DIR, "promo.zh.vtt"), cues)

    print(f"promo.mp4 READY: {total:.2f}s, {os.path.getsize(out_mp4)/(1024*1024):.2f} MB")
    return round(os.path.getsize(out_mp4) / (1024 * 1024), 2)


def build_tutorial(page, full_chart: dict[str, Any], work: str):
    print("=== Building tutorial-full.mp4 (10 chapters, narration only) ===")
    tts_dir = os.path.join(work, "tut_tts")

    fdir = os.path.join(work, "tut_frames")
    os.makedirs(fdir, exist_ok=True)

    v_segs = []
    a_segs = []
    cues = []
    chapters = []
    acc = 0.0

    for idx, (key, ch_title, nar_text) in enumerate(TUTORIAL_SEGMENTS):
        mp3 = os.path.join(tts_dir, f"{key}.mp3")
        vdur = probe_duration(mp3)
        seg_dur = round(vdur + 0.9, 3)
        if ch_title is not None:
            chapters.append({"title": ch_title, "start": round(acc, 2)})
        cues.append((acc + 0.3, acc + seg_dur - 0.25, nar_text))

        v_out = os.path.join(work, f"tv_{idx:02d}_{key}.mp4")
        sd = os.path.join(fdir, key)
        os.makedirs(sd, exist_ok=True)

        if key == "intro":
            p = os.path.join(sd, "f.png")
            render_state_png(page, {
                "scene": "brand_card",
                "kicker": "PerioChart 2.0",
                "title": "使用指导（10 章完整版）",
                "sub": "游标快录 · 自定义走位 · PerioDSL 2.0 · 统计趋势 · 记录与统计工具（非医疗器械）",
            }, p)
            write_concat_frames([(p, seg_dur)], v_out)

        elif key == "outro":
            p = os.path.join(sd, "f.png")
            render_state_png(page, {
                "scene": "brand_card",
                "kicker": "PerioChart 2.0",
                "title": "开始使用",
                "sub": "网页端 · 桌面离线/同步 · Android 辅助 · 内网自部署 · /docs 开发文档",
            }, p)
            write_concat_frames([(p, seg_dur)], v_out)

        elif key == "ch1":
            p = os.path.join(sd, "f.png")
            render_state_png(page, {
                "scene": "info_cards",
                "badge": "第 1 章 · 入门",
                "title": "注册登录与「新建 / 复制」检查表",
                "cols": 3,
                "cards": [
                    {"tag": "Step 1", "title": "登录工作台 /app/", "items": ["普通医生注册登录即用", "支持 Gingiva / Course SSO", "每位医生患者数据严格隔离"]},
                    {"tag": "Step 2", "title": "新建患者档案", "items": ["填写姓名、病历号、基础信息", "病历号唯一，支持多方式查找", "本片示例统一使用 DEMO-001"]},
                    {"tag": "Step 3", "title": "「新建」vs「复制」", "tone": "warn", "items": ["新建：仅带入最近一次牙型（缺失/种植），指标空白", "复制：完整复制整张表", "可按需要切换默认录入指标"]},
                ],
                "captionLeft": "提示：管理员账号仅进入 /admin/，与医生工作台角色互斥",
            }, p)
            write_concat_frames([(p, seg_dur)], v_out)

        elif key == "ch2":
            # REAL live cursor-follow entry demo across PD, GM, KTW, BOP, Backspace!
            chart = json.loads(json.dumps(full_chart))
            for fdi in [17, 16, 15, 14]:
                chart[str(fdi)]["probing_depth_buccal"] = [None, None, None]
            entries = []
            # Full board overview
            pf = os.path.join(sd, "overview.png")
            render_state_png(page, {
                "scene": "cursor_entry", "badge": "第 2 章 · 游标高亮", "title": "键盘快录与游标跟随高亮",
                "chartData": chart, "focusFdi": 17, "focusMetric": "pd", "focusSide": "buccal", "focusSite": 0,
                "zoom": 1.0, "captionLeft": "整牙列 + 当前指标行蓝色联合轮廓实时跟随", "keyBadge": "全口总览",
            }, pf)
            entries.append((pf, 1.8))
            # Zoom in + step across 17, 16, 15, 14, then KTW / BOP / Backspace
            steps = [
                (17, "pd", 0, 4, "数字键 4"), (17, "pd", 1, 2, "数字键 2"), (17, "pd", 2, 3, "数字键 3"),
                (16, "pd", 0, 5, "数字键 5"), (16, "pd", 1, 3, "数字键 3"), (16, "pd", 2, 4, "数字键 4"),
                (15, "pd", 0, 3, "数字键 3"), (15, "pd", 1, 2, "数字键 2"), (15, "pd", 2, 3, "数字键 3"),
                (14, "pd", 0, 4, "数字键 4"), (14, "pd", 1, 2, "数字键 2"), (14, "pd", 2, 3, "数字键 3"),
                (16, "gm", 1, 1, "GM +1"),
                (16, "ktw", 0, 1, "KTW 1"),
                (16, "bop", 0, True, "Space 切阳性"),
                (15, "bop", 0, None, "Backspace 清空"),
            ]
            per = (seg_dur - 1.8) / len(steps)
            for si, (fdi, metric, site_i, val, klabel) in enumerate(steps):
                if metric == "pd":
                    mutate_chart(chart, fdi, "probing_depth_buccal", site_i, val)
                elif metric == "gm":
                    mutate_chart(chart, fdi, "recession_buccal", site_i, val)
                elif metric == "ktw":
                    mutate_chart(chart, fdi, "keratinized_tissue_width", None, val)
                elif metric == "bop":
                    if val is None:
                        chart[str(fdi)]["bleeding_buccal"] = None
                    else:
                        mutate_chart(chart, fdi, "bleeding_buccal", site_i, val)
                ps = os.path.join(sd, f"step_{si:02d}.png")
                render_state_png(page, {
                    "scene": "cursor_entry", "badge": "第 2 章 · 游标高亮", "title": "键盘快录与游标跟随高亮",
                    "chartData": chart, "focusFdi": fdi, "focusMetric": metric, "focusSide": "buccal", "focusSite": site_i,
                    "zoom": 1.56, "panX": 135 - min(si, 11) * 7, "panY": 225,
                    "zoomHud": f"牙位 {fdi} · {metric.upper()} 颊侧",
                    "captionLeft": f"实时演示：牙位 {fdi} · {metric.upper()}（单击仅聚焦防误触）",
                    "keyBadge": klabel,
                }, ps)
                entries.append((ps, per))
            write_concat_frames(entries, v_out)

        elif key == "ch3":
            # Entry order preset jumping demo!
            route_demo = [
                ("metric_snake", 17, "pd", "buccal", "按指标蛇形：先颊侧 17"),
                ("metric_snake", 16, "pd", "buccal", "按指标蛇形：右移 16"),
                ("arch_snake", 15, "gm", "buccal", "按颌先上后下：上颌 GM 15"),
                ("arch_snake", 14, "bop", "buccal", "按颌先上后下：上颌 BOP 14"),
                ("quadrant_cw", 21, "pd", "buccal", "按象限顺时针：进入 Q2 21"),
                ("quadrant_cw", 31, "pd", "buccal", "按象限顺时针：进入 Q3 31"),
                ("tooth_seq", 16, "pd", "buccal", "按牙连续：16 PD"),
                ("tooth_seq", 16, "gm", "buccal", "按牙连续：16 GM"),
                ("tooth_seq", 16, "ktw", "buccal", "按牙连续：16 KTW"),
                ("same_dir", 17, "pd", "lingual", "同向抄表：腭侧仍从左→右"),
            ]
            per = seg_dur / len(route_demo)
            entries = []
            for ri, (preset, fdi, metric, side, note) in enumerate(route_demo):
                pr = os.path.join(sd, f"r_{ri:02d}.png")
                render_state_png(page, {
                    "scene": "cursor_entry", "badge": "第 3 章 · 自定义走位", "title": "自定义录入顺序与游标跳跃演示",
                    "chartData": full_chart, "focusFdi": fdi, "focusMetric": metric, "focusSide": side, "focusSite": 0,
                    "sideMode": "entry_order", "activePreset": preset,
                    "captionLeft": note, "keyBadge": f"牙位 {fdi}",
                }, pr)
                entries.append((pr, per))
            write_concat_frames(entries, v_out)

        elif key == "ch4":
            # TouchKeypad + toggling 6 items -> 8 items (KTW/SUP)
            steps = [
                (["pd", "gm", "bop", "pi", "mob", "furc"], None, "4", 17, "pd", "默认 6 项：触摸点击数字 4"),
                (["pd", "gm", "bop", "pi", "mob", "furc"], None, "5", 16, "pd", "触摸输入 PD 5（自动避开当前行）"),
                (["pd", "gm", "bop", "pi", "mob", "furc", "ktw"], "ktw", "1", 16, "ktw", "勾选 KTW：显现粉色虚线膜龈联合"),
                (["pd", "gm", "bop", "pi", "mob", "furc", "ktw", "sup"], "sup", "阳性", 16, "sup", "勾选 SUP：黄菱形 / 与 BOP 双阳叠标"),
                (["pd", "gm", "bop", "pi", "mob", "furc", "ktw", "sup"], "sup", "下一侧", 16, "sup", "无溢脓并跳转下一侧"),
                (["pd", "gm", "bop", "pi", "mob", "furc", "ktw", "sup"], "bop", "清空", 15, "bop", "整侧清空退回 null 未查态"),
            ]
            per = seg_dur / len(steps)
            entries = []
            for si, (vis, hl, pkey, fdi, metric, note) in enumerate(steps):
                ps = os.path.join(sd, f"tk_{si:02d}.png")
                render_state_png(page, {
                    "scene": "cursor_entry", "badge": "第 4 章 · 触摸与指标", "title": "触摸键盘录入与八项指标勾选",
                    "chartData": full_chart, "visibleItems": vis, "highlightItem": hl, "pressedKey": pkey,
                    "focusFdi": fdi, "focusMetric": metric, "focusSide": "buccal", "focusSite": 0,
                    "sideMode": "touch_keypad", "captionLeft": note, "keyBadge": pkey,
                }, ps)
                entries.append((ps, per))
            write_concat_frames(entries, v_out)

        elif key == "ch5":
            dsl_frames = [
                (["@perio 2", "18,28,48,38 missing"], None, False),
                (["@perio 2", "18,28,48,38 missing", "16 rec=202/101"], "LEGACY_ALIAS_REJECTED：旧别名 REC 已移除，请改用 GM", False),
                (["@perio 2", "18,28,48,38 missing", "16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- mob=1 furc=2/1,_ ktw=2"], None, False),
                (["@perio 2", "18,28,48,38 missing", "16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- mob=1 furc=2/1,_ ktw=2", "26 pd=637/536 gm=102/101 bop=+-+/+-- mob=1 furc=2/0,1 ktw=3", "preset normal"], None, True),
            ]
            per = seg_dur / len(dsl_frames)
            entries = []
            for di, (lines, err, extn) in enumerate(dsl_frames):
                pd = os.path.join(sd, f"dsl_{di:02d}.png")
                render_state_png(page, {
                    "scene": "dsl_live", "badge": "第 5 章 · PerioDSL 2.0", "title": "PerioDSL 2.0 快录、严格校验与签名扩展",
                    "dslLines": lines, "dslError": err, "showExtNote": extn,
                }, pd)
                entries.append((pd, per))
            write_concat_frames(entries, v_out)

        elif key == "ch6":
            ch6_states = [
                ("已自动保存", "17 牙 PD 修改已自动落盘", 17, "pd"),
                ("已撤销 1 步 (Ctrl+Z)", "支持逐步撤销与整批扫码撤销", 16, "pd"),
                ("合并检查视图已派生", "冲突默认取最严重值 · 可逐项微调", 16, "gm"),
                ("桌面 SQLite 双向同步", "离线可用 · 登录自部署服务器增量同步", 15, "ktw"),
            ]
            per = seg_dur / len(ch6_states)
            entries = []
            for ci, (notice, cap, fdi, metric) in enumerate(ch6_states):
                pc = os.path.join(sd, f"c6_{ci:02d}.png")
                render_state_png(page, {
                    "scene": "cursor_entry", "badge": "第 6 章 · 保存与同步", "title": "自动保存、撤销重做、合并检查与桌面同步",
                    "chartData": full_chart, "showToolbar": True, "toolbarNotice": notice,
                    "focusFdi": fdi, "focusMetric": metric, "focusSide": "buccal", "focusSite": 0,
                    "captionLeft": cap,
                }, pc)
                entries.append((pc, per))
            write_concat_frames(entries, v_out)

        elif key == "ch7a":
            p = os.path.join(sd, "f.png")
            render_state_png(page, {"scene": "stats_pra", "badge": "第 7 章 · 当次统计 & PRA", "title": "当次统计（含 KTW/SUP 与简化 PSR）& PRA 参考分层"}, p)
            write_concat_frames([(p, seg_dur)], v_out)

        elif key == "ch7b":
            p0 = os.path.join(sd, "t0.png")
            p1 = os.path.join(sd, "t1.png")
            p2 = os.path.join(sd, "t2.png")
            render_state_png(page, {"scene": "trends_click", "badge": "第 7 章 · 双栏趋势", "title": "双栏指标变化工作台 · 点击单牙 16 历次对比（8→6→5 mm）", "selectedTooth": None}, p0)
            render_state_png(page, {"scene": "trends_click", "badge": "第 7 章 · 双栏趋势", "title": "双栏指标变化工作台 · 点击单牙 16 历次对比（8→6→5 mm）", "selectedTooth": 16, "clickFlash": True}, p1)
            render_state_png(page, {"scene": "trends_click", "badge": "第 7 章 · 双栏趋势", "title": "双栏指标变化工作台 · 点击单牙 16 历次对比（8→6→5 mm）", "selectedTooth": 16, "clickFlash": False}, p2)
            write_concat_frames([(p0, 2.0), (p1, 0.7), (p2, max(1.0, seg_dur - 2.7))], v_out)

        elif key == "ch8":
            p = os.path.join(sd, "f.png")
            render_state_png(page, {"scene": "print_a4"}, p)
            write_concat_frames([(p, seg_dur)], v_out)

        elif key == "ch9":
            p = os.path.join(sd, "f.png")
            render_state_png(page, {
                "scene": "info_cards", "badge": "第 9 章 · 二维码与移动", "title": "移动端二维码交换（PC1: v4）与 USB 扫码枪", "cols": 3,
                "cards": [
                    {"tag": "Android 离线语音", "title": "SenseVoice + 自配 LLM", "items": ["语音转文字在本机离线完成", "LLM 转为 PerioDSL 2.0 指令", "数据存手机本地，不自动上云"]},
                    {"tag": "PC1: v4 二维码", "title": "无损保留未查态", "items": ["编码器统一输出 PC1: v4", "解码向下兼容 v1–v4", "严格区分未查 null 与阴性 false"]},
                    {"tag": "桌面端读入", "title": "USB 扫码枪直读", "items": ["HID 键盘模式即插即用", "整批导入计作一步撤销", "撞病历号弹窗确认不静默覆盖"]},
                ],
                "captionLeft": "提示：合并视图支持导出二维码快照，不支持扫码导入",
            }, p)
            write_concat_frames([(p, seg_dur)], v_out)

        elif key == "ch10":
            p = os.path.join(sd, "f.png")
            render_state_png(page, {
                "scene": "info_cards", "badge": "第 10 章 · 档案与文档", "title": ".perio 档案包、后台管理与开发文档", "cols": 3,
                "cards": [
                    {"tag": ".perio 档案包", "title": "可读 DSL + 隐私加密", "items": ["临床正文为 PerioDSL 2.0 明文", "5 个隐私键 PBKDF2 + AES-GCM 加密", "可选 gzip，附 SHA-256 校验和"], "code": "JSON 导出已下线\n导入兼容 .perio / JSON v1-v4"},
                    {"tag": "独立 /admin/ 后台", "title": "角色互斥 · 备份恢复", "tone": "slate", "items": ["管理员不可登录医生工作台", "管理注册审批、同步开关与扩展目录", "自动备份、选目录与校验后恢复"]},
                    {"tag": "开发者生态", "title": "npm 包与 /docs 文档", "items": ["@kqstone/perio-chart@2.0.0 (MIT)", "新增 /dsl 与 /package 子路径", "官网 /docs 综合全部开发文档"], "code": "periochart.gingiva.top:18443/docs"},
                ],
                "captionLeft": "PerioChart 2.0 · 全部数据留在你自己的设备或服务器",
            }, p)
            write_concat_frames([(p, seg_dur)], v_out)

        v_segs.append(v_out)

        # Narration-only clean WAV segment (zero BGM)
        a_out = os.path.join(work, f"ta_{idx:02d}_{key}.wav")
        run([
            "ffmpeg", "-y", "-v", "error", "-i", mp3,
            "-af", f"aresample=48000,adelay=350|350,apad=whole_dur={seg_dur:.3f},atrim=0:{seg_dur:.3f}",
            "-ac", "2", a_out,
        ])
        a_segs.append(a_out)
        acc += seg_dur
        print(f"  [tutorial] {key}: {seg_dur:.2f}s (cum {acc:.2f}s)")

    vlist = os.path.join(work, "tut_vlist.txt")
    alist = os.path.join(work, "tut_alist.txt")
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

    # Poster from Ch2 live cursor highlight frame!
    pj = os.path.join(OUT_DIR, "tutorial-full-poster.jpg")
    pw = os.path.join(OUT_DIR, "tutorial-full-poster.webp")
    poster_ts = chapters[1]["start"] + 4.5
    run(["ffmpeg", "-y", "-v", "error", "-ss", f"{poster_ts:.2f}", "-i", out_mp4, "-frames:v", "1", "-q:v", "3", pj])
    Image.open(pj).save(pw, "WEBP", quality=85)

    # WebVTT captions
    write_vtt(os.path.join(OUT_DIR, "tutorial-full.zh.vtt"), cues)

    meta = {
        "duration": round(acc, 2),
        "bytes": os.path.getsize(out_mp4),
        "mb": round(os.path.getsize(out_mp4) / (1024 * 1024), 2),
        "chapters": chapters,
    }
    print("TUTORIAL_META:", json.dumps(meta, ensure_ascii=False, indent=2))
    return meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", choices=["promo", "tutorial", "all"], default="all")
    ap.add_argument("--flow-dir", default=None)
    ap.add_argument("--work-dir", default=None)
    args = ap.parse_args()

    os.makedirs(OUT_DIR, exist_ok=True)
    work = args.work_dir or tempfile.mkdtemp(prefix="perio-video-rebuild-")
    os.makedirs(work, exist_ok=True)
    print("Work dir:", work)

    if args.only in ("promo", "all"):
        promo_tts_dir = os.path.join(work, "promo_tts")
        os.makedirs(promo_tts_dir, exist_ok=True)
        print("[TTS] Synthesizing promo narration...")
        asyncio.run(synth_all([(txt, os.path.join(promo_tts_dir, f"{k}.mp3")) for k, _d, _dl, txt in PROMO_SLOTS], rate="+6%"))

    if args.only in ("tutorial", "all"):
        tut_tts_dir = os.path.join(work, "tut_tts")
        os.makedirs(tut_tts_dir, exist_ok=True)
        print("[TTS] Synthesizing tutorial narration...")
        asyncio.run(synth_all([(txt, os.path.join(tut_tts_dir, f"{k}.mp3")) for k, _t, txt in TUTORIAL_SEGMENTS], rate="+3%"))

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": W, "height": H}, device_scale_factor=1)
        page.goto(STUDIO_URL, wait_until="networkidle")
        page.wait_for_function("() => window.__STUDIO__ && window.__STUDIO__.ready", timeout=30000)
        full_chart = page.evaluate("() => window.__STUDIO__.getDemoChart()")

        result: dict[str, Any] = {}
        if args.only in ("promo", "all"):
            result["promo_mb"] = build_promo(page, full_chart, work, args.flow_dir)
        if args.only in ("tutorial", "all"):
            result["tutorial"] = build_tutorial(page, full_chart, work)

        browser.close()

    meta_path = os.path.join(work, "build_meta.json")
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print("ALL DONE! Meta saved ->", meta_path)


if __name__ == "__main__":
    main()
