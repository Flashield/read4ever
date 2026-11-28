#!/usr/bin/env python3
"""插件查看器触屏手势（票 18，D11）—— 浏览器验收。用法：先起**全新**的 dev 服务器（见 README），
再 `python3 -I scripts/verify/verify_plugin_touch_gestures.py`
（无 playwright 时 `uv run --with playwright python3 -I …`）。全部 PASS 退出码 0。

覆盖（D11 三项验收）：
①图片查看器双指捏合缩放（以双指中点为焦点、倍率随距离比平滑变化、种子=当前显示倍率）
  + 双击切换适应窗口/放大；
②音频播放列表长按拖动重排（目录队列只读、播放列表可拖、插入位与提交口径、误触让路/
  touchcancel 中止/越界钳位）+ 桌面 HTML5 DnD 回归；
③面板拖宽触屏命中：iPad（≥768 桌面布局 + 触屏）手柄加宽 + touch-action:none 且可拖宽、
  手机移动块隐藏保持（票 16 口径）、桌面 7px 与 touch-action 零变化。
真机/模拟器原生手感（惯性滚动、长按系统标注抑制）由人工复核承担。"""
import base64
import json
import math
import re
import struct
import sys
import time

from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)
PANE = ".plugin-view-pane:not(.hidden)"
ZIP_IMG = "C:\\demo\\西游记合集.zip::插画/插图01.png"

results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def wav_b64():
    """最小可解码 WAV（440Hz 正弦 3s，PCM16 单声道 8kHz）——足够长，测试窗口内不播完自动切曲"""
    sr, n = 8000, 24000
    data = b"".join(
        struct.pack("<h", int(12000 * math.sin(2 * math.pi * 440 * i / sr))) for i in range(n)
    )
    hdr = (
        b"RIFF"
        + struct.pack("<I", 36 + len(data))
        + b"WAVEfmt "
        + struct.pack("<IHHIIHH", 16, 1, 1, sr, sr * 2, 2, 16)
        + b"data"
        + struct.pack("<I", len(data))
    )
    return "data:audio/wav;base64," + base64.b64encode(hdr + data).decode()


TOUCH_JS = """
(args) => {
  const el = document.querySelector(args.sel);
  if (!el) return "no-el";
  const touches = args.pts.map(([x, y], i) =>
    new Touch({ identifier: args.base + i, target: el, clientX: x, clientY: y }));
  const empty = args.type === "end" || args.type === "cancel";
  el.dispatchEvent(new TouchEvent("touch" + args.type, {
    bubbles: true, cancelable: true,
    touches: empty ? [] : touches,
    targetTouches: empty ? [] : touches,
    changedTouches: touches,
  }));
  return "ok";
}
"""

DROP_JS = """
(name) => {
  const dt = new DataTransfer();
  dt.items.add(new File(["x"], name));
  const opts = { bubbles: true, cancelable: true, dataTransfer: dt };
  document.dispatchEvent(new DragEvent("dragenter", opts));
  document.dispatchEvent(new DragEvent("dragover", opts));
  document.dispatchEvent(new DragEvent("drop", opts));
}
"""

POINTER_JS = """
(args) => {
  const el = document.querySelector(args.sel);
  if (!el) return "no-el";
  const mk = (type, x) => new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 42, pointerType: "touch",
    isPrimary: true, clientX: x, clientY: args.y,
  });
  el.dispatchEvent(mk("pointerdown", args.x0));
  for (const x of args.xs) el.dispatchEvent(mk("pointermove", x));
  el.dispatchEvent(mk(args.end, args.xs.length ? args.xs[args.xs.length - 1] : args.x0));
  return "ok";
}
"""

DND_JS = """
(args) => {
  const rows = [...document.querySelectorAll('%s .av-row')];
  const from = rows[args.from], to = rows[args.to];
  from.dispatchEvent(new DragEvent("dragstart", { bubbles: true }));
  to.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true }));
  to.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true }));
  return "ok";
}
""" % PANE


def touch(page, sel, type_, pts, base=0):
    return page.evaluate(TOUCH_JS, {"sel": sel, "type": type_, "pts": pts, "base": base})


def new_page(browser, w, h, ua, has_touch):
    kw = {"viewport": {"width": w, "height": h}}
    if ua:
        kw["user_agent"] = ua
    if has_touch:
        kw["has_touch"] = True
    ctx = browser.new_context(**kw)
    page = ctx.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1500)
    return page, errors


# ---------- 图片查看器取值 ----------

def fit_label(page):
    return page.eval_on_selector(
        f"{PANE} button[data-act='fitmenu']", "e => e.textContent"
    )


def zoom_pct(page):
    t = page.eval_on_selector(f"{PANE} .imgv-zoom", "e => e.textContent")
    m = re.search(r"(\d+)%", t or "")
    return int(m.group(1)) if m else None


def stage_rect(page):
    return page.evaluate(
        """(sel) => { const r = document.querySelector(sel).getBoundingClientRect();
           return { x: r.x, y: r.y, w: r.width, h: r.height }; }""",
        f"{PANE} .imgv-stage",
    )


def touch_action(page, sel):
    return page.eval_on_selector(sel, "e => getComputedStyle(e).touchAction")


# ---------- 音频列表取值 ----------

def av_titles(page):
    return page.eval_on_selector_all(f"{PANE} .av-row .av-title", "els => els.map(e => e.textContent)")


def av_rects(page):
    return page.evaluate(
        """(sel) => [...document.querySelectorAll(sel + ' .av-row')].map(e => {
             const r = e.getBoundingClientRect();
             return { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top, bottom: r.bottom };
           })""",
        f"{PANE} .av-list",
    )


def drag_classes(page):
    return page.evaluate(
        """(sel) => [...document.querySelectorAll(sel + ' .av-row')].map(e =>
             [...e.classList].filter(c => c.startsWith('av-drag') || c.startsWith('av-drop')).join('|'))""",
        f"{PANE} .av-list",
    )


def av_name(page):
    return page.eval_on_selector(f"{PANE} .av-name", "e => e.textContent")


def open_audio(page, errors):
    wav = wav_b64()
    for n in ("a.wav", "b.wav", "c.wav"):
        page.evaluate("([n, d]) => window.__RB_MOCK_SETFILE__(n, d)", [n, wav])
    page.evaluate(DROP_JS, "a.wav")
    page.wait_for_selector(f"{PANE} .av-list .av-row")
    page.wait_for_timeout(500)


def pinch(page, r, d0, d1, steps=6):
    cx, cy = r["x"] + r["w"] / 2, r["y"] + r["h"] / 2
    pts0 = [[cx - d0 / 2, cy], [cx + d0 / 2, cy]]
    pts1 = [[cx - d1 / 2, cy], [cx + d1 / 2, cy]]
    touch(page, f"{PANE} .imgv-stage", "start", pts0, base=10)
    for i in range(1, steps + 1):
        f = i / steps
        pts = [
            [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f] for a, b in zip(pts0, pts1)
        ]
        touch(page, f"{PANE} .imgv-stage", "move", pts, base=10)
    touch(page, f"{PANE} .imgv-stage", "end", pts1, base=10)


def double_tap(page, r):
    cx, cy = r["x"] + r["w"] / 2, r["y"] + r["h"] / 2
    sel = f"{PANE} .imgv-stage"
    for _ in range(2):
        touch(page, sel, "start", [[cx, cy]], base=20)
        touch(page, sel, "end", [[cx, cy]], base=20)
        page.wait_for_timeout(120)
    page.wait_for_timeout(200)


def longpress_drag(page, from_row, target_y, steps=6, cancel=False):
    """start 必须落在行元素上（识别器用 e.target.closest('.av-row') 找行，
    真实触摸 target 是行内最深元素；move/end 走列表冒泡即可）"""
    sel = f"{PANE} .av-list"
    sel_row = f"{sel} .av-row:nth-child({from_row + 1})"
    rects = av_rects(page)
    p0 = [rects[from_row]["x"], rects[from_row]["y"]]
    touch(page, sel_row, "start", [p0], base=30)
    page.wait_for_timeout(700)  # 长按 ≈500ms 武装
    ys = [p0[1] + (target_y - p0[1]) * i / steps for i in range(1, steps + 1)]
    for y in ys:
        touch(page, sel, "move", [[p0[0], y]], base=30)
    touch(page, sel, "cancel" if cancel else "end", [[p0[0], ys[-1]]], base=30)
    page.wait_for_timeout(300)


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ================================================================
    # 上下文 1：iPad（834×1194 桌面布局 + 触屏）——图片手势 / 音频重排 / 面板拖宽
    # ================================================================
    page, errors = new_page(browser, 834, 1194, MOBILE_UA, True)
    check("S0 触屏类已挂（platform-touch）",
          page.evaluate("() => document.body.classList.contains('platform-touch')"))

    # ---------- ① 图片查看器：捏合缩放 + 双击适应 ----------
    page.evaluate(
        "(p) => import('/src/app.ts').then(a => a.openExternalPaths([p]))", ZIP_IMG
    )
    page.wait_for_selector(f"{PANE} .imgv-stage")
    page.wait_for_timeout(600)
    check("V1 打开图片：初始适应窗口", fit_label(page) == "适应窗口", fit_label(page))
    check("V2 触屏 stage touch-action=pan-x pan-y（双指归手势、单指原生滚）",
          touch_action(page, f"{PANE} .imgv-stage") == "pan-x pan-y",
          touch_action(page, f"{PANE} .imgv-stage"))

    r = stage_rect(page)
    pct0 = zoom_pct(page)
    pinch(page, r, 200, 340)
    page.wait_for_timeout(300)
    pct1 = zoom_pct(page)
    check("V3 双指张开：倍率放大且进自定义模式",
          pct1 is not None and pct0 is not None and pct1 > pct0 * 1.3 and fit_label(page) != "适应窗口",
          f"{pct0}% -> {pct1}% label={fit_label(page)}")

    double_tap(page, r)
    page.wait_for_timeout(200)
    check("V4 双击一：回到适应窗口", fit_label(page) == "适应窗口", fit_label(page))

    double_tap(page, r)
    page.wait_for_timeout(200)
    pct2 = zoom_pct(page)
    check("V5 双击二：适应窗口 → 放大（自定义）",
          fit_label(page) != "适应窗口" and pct2 is not None,
          f"label={fit_label(page)} pct={pct2}")

    pinch(page, r, 340, 170)
    page.wait_for_timeout(300)
    pct3 = zoom_pct(page)
    check("V6 双指捏拢：倍率缩小", pct3 is not None and pct2 is not None and pct3 < pct2 * 0.8,
          f"{pct2}% -> {pct3}%")

    double_tap(page, r)
    page.wait_for_timeout(200)
    check("V7 双击三：回到适应窗口（还原态干净）", fit_label(page) == "适应窗口", fit_label(page))

    # ---------- ② 音频播放列表：长按拖动重排 ----------
    open_audio(page, errors)
    check("A0 打开音频：目录队列 3 行 a/b/c", av_titles(page) == ["a.wav", "b.wav", "c.wav"],
          av_titles(page))

    rects = av_rects(page)
    longpress_drag(page, 0, rects[2]["y"])
    check("A1 目录队列只读：长按拖动不改序", av_titles(page) == ["a.wav", "b.wav", "c.wav"],
          av_titles(page))

    page.click(f"{PANE} button[data-act='saveq']")
    page.wait_for_timeout(300)
    draggable = page.eval_on_selector(f"{PANE} .av-row", "e => e.draggable")
    check("A2 存为列表：进入播放列表模式（行可拖）", draggable is True, draggable)

    # 拖行 0 到行 2 下方：期望 [b, c, a]；拖动中应有视觉反馈，提交后清干净
    rects = av_rects(page)
    sel = f"{PANE} .av-list"
    sel_row = f"{sel} .av-row:nth-child(1)"
    p0 = [rects[0]["x"], rects[0]["y"]]
    touch(page, sel_row, "start", [p0], base=30)
    page.wait_for_timeout(700)
    armed = "av-drag-src" in drag_classes(page)[0]
    check("A3a 长按武装：源行挂拖动态", armed, drag_classes(page))
    touch(page, sel, "move", [[p0[0], rects[2]["y"]]], base=30)
    markers = [c for c in drag_classes(page) if c]
    check("A3b 拖动中：落点指示可见", any("av-drop" in c for c in markers), markers)
    touch(page, sel, "move", [[p0[0], rects[2]["y"] + 12]], base=30)
    touch(page, sel, "end", [[p0[0], rects[2]["y"] + 12]], base=30)
    page.wait_for_timeout(400)
    check("A3c 提交：顺序 [b,c,a]，无残留类，未误触播放",
          av_titles(page) == ["b.wav", "c.wav", "a.wav"]
          and not any(drag_classes(page))
          and av_name(page) == "a.wav",
          f"titles={av_titles(page)} classes={drag_classes(page)} name={av_name(page)}")

    page.wait_for_timeout(1500)  # persist 防抖
    stored = page.evaluate("() => window.__TAURI_INTERNALS__.invoke('load_store')")
    pl = (stored.get("settings", {}).get("pluginSettings", {}).get("audio-viewer", {})
          .get("playlists", ""))
    items = []
    if pl:
        lists = json.loads(pl).get("lists", [])
        if lists:
            items = lists[0].get("items", [])
    names = [i.split("/")[-1].split("\\")[-1] for i in items]
    check("A4 重排已持久化到存档（播放列表 items=[b,c,a]）",
          names == ["b.wav", "c.wav", "a.wav"], names)

    # 快速滑动（<500ms 内移动 >10px）：让路原生滚动，不武装、不改序
    rects = av_rects(page)
    touch(page, f"{sel} .av-row:nth-child(1)", "start", [[rects[0]["x"], rects[0]["y"]]], base=40)
    touch(page, sel, "move", [[rects[0]["x"], rects[0]["y"] + 16]], base=40)
    touch(page, sel, "end", [[rects[0]["x"], rects[0]["y"] + 16]], base=40)
    page.wait_for_timeout(300)
    check("A5 快速滑动不武装：顺序不变", av_titles(page) == ["b.wav", "c.wav", "a.wav"],
          av_titles(page))

    # 拖到列表末端之外：钳位到末位
    rects = av_rects(page)
    longpress_drag(page, 0, rects[2]["bottom"] + 40)
    check("A6 越界钳位：行 0 拖到末位 → [c,a,b]",
          av_titles(page) == ["c.wav", "a.wav", "b.wav"], av_titles(page))

    # touchcancel：拖动中止，序不变、类清干净
    rects = av_rects(page)
    p0 = [rects[0]["x"], rects[0]["y"]]
    touch(page, f"{sel} .av-row:nth-child(1)", "start", [p0], base=50)
    page.wait_for_timeout(700)
    touch(page, sel, "move", [[p0[0], rects[1]["y"]]], base=50)
    touch(page, sel, "cancel", [[p0[0], rects[1]["y"]]], base=50)
    page.wait_for_timeout(300)
    check("A7 touchcancel 中止：顺序不变、无残留类",
          av_titles(page) == ["c.wav", "a.wav", "b.wav"] and not any(drag_classes(page)),
          f"titles={av_titles(page)} classes={drag_classes(page)}")

    # ---------- ③ 面板拖宽（iPad 桌面布局保留拖宽） ----------
    page.evaluate(
        "() => document.dispatchEvent(new CustomEvent('rb-open-panel', { detail: 'bookmark-panel' }))"
    )
    page.wait_for_timeout(300)
    hsel = "#bookmark-panel .panel-resize"
    metrics = page.evaluate(
        """(sel) => { const e = document.querySelector(sel);
             if (!e) return null;
             const cs = getComputedStyle(e); const r = e.getBoundingClientRect();
             return { visible: r.width > 0, w: r.width, ta: cs.touchAction }; }""",
        hsel,
    )
    check("P1 手柄可见、命中加宽 ≥20px、touch-action=none",
          metrics and metrics["visible"] and metrics["w"] >= 20 and metrics["ta"] == "none",
          metrics)

    pw0 = page.eval_on_selector("#bookmark-panel", "e => e.getBoundingClientRect().width")
    page.evaluate(
        """(a) => {
             const el = document.querySelector(a.sel);
             const mk = (type, x) => new PointerEvent(type, {
               bubbles: true, cancelable: true, pointerId: 42, pointerType: 'touch',
               isPrimary: true, clientX: x, clientY: a.y });
             el.dispatchEvent(mk('pointerdown', a.x0));
             el.dispatchEvent(mk('pointermove', a.x0 - 40));
             el.dispatchEvent(mk('pointermove', a.x0 - 80));
           }""",
        {"sel": hsel, "x0": r["x"] + 5, "y": 400},
    )
    resizing = page.evaluate("() => document.body.classList.contains('resizing')")
    page.evaluate(
        """(a) => document.querySelector(a.sel).dispatchEvent(new PointerEvent('pointerup', {
             bubbles: true, cancelable: true, pointerId: 42, pointerType: 'touch',
             isPrimary: true, clientX: a.x0 - 80, clientY: a.y }))""",
        {"sel": hsel, "x0": r["x"] + 5, "y": 400},
    )
    page.wait_for_timeout(200)
    pw1 = page.eval_on_selector("#bookmark-panel", "e => e.getBoundingClientRect().width")
    saved_w = page.evaluate("() => localStorage.getItem('rb-panel-w-bookmark-panel')")
    check("P2 触屏 pointer 拖宽生效（+80px、resizing 反馈、宽度落 localStorage）",
          abs((pw1 - pw0) - 80) <= 4 and resizing and saved_w,
          f"{pw0} -> {pw1} resizing={resizing} saved={saved_w}")

    lsel = "#folder-panel .panel-resize.at-right, .side-panel.panel-left .panel-resize"
    lmetrics = page.evaluate(
        """(sel) => { const e = document.querySelector(sel);
             return e ? getComputedStyle(e).touchAction : "no-el"; }""",
        lsel,
    )
    check("P3 左侧栏手柄同享触屏命中（touch-action=none）", lmetrics == "none", lmetrics)

    check("S1 全程无页面错误", not errors, errors)

    # ================================================================
    # 上下文 2：桌面（无触屏）——零变化回归
    # ================================================================
    dpage, derrors = new_page(browser, 1000, 700, None, False)
    dpage.evaluate(
        "() => document.dispatchEvent(new CustomEvent('rb-open-panel', { detail: 'bookmark-panel' }))"
    )
    dpage.wait_for_timeout(300)
    dmetrics = dpage.evaluate(
        """() => { const e = document.querySelector('#bookmark-panel .panel-resize');
             const cs = getComputedStyle(e);
             return { w: e.getBoundingClientRect().width, ta: cs.touchAction }; }"""
    )
    check("D1 桌面手柄 7px、touch-action 不设（零变化）",
          dmetrics and abs(dmetrics["w"] - 7) <= 1 and dmetrics["ta"] == "auto", dmetrics)

    dpage.evaluate("(p) => import('/src/app.ts').then(a => a.openExternalPaths([p]))", ZIP_IMG)
    dpage.wait_for_selector(f"{PANE} .imgv-stage")
    dpage.wait_for_timeout(500)
    check("D2 桌面 stage touch-action=auto（桌面零变化）",
          touch_action(dpage, f"{PANE} .imgv-stage") == "auto",
          touch_action(dpage, f"{PANE} .imgv-stage"))

    open_audio(dpage, derrors)
    dpage.click(f"{PANE} button[data-act='saveq']")  # 先进入播放列表模式（目录队列只读）
    dpage.wait_for_timeout(300)
    dpage.evaluate(DND_JS, {"from": 0, "to": 2})
    dpage.wait_for_timeout(300)
    check("D3 桌面 HTML5 DnD 重排回归：[b,c,a]",
          av_titles(dpage) == ["b.wav", "c.wav", "a.wav"], av_titles(dpage))
    check("S2 桌面全程无页面错误", not derrors, derrors)

    # ================================================================
    # 上下文 3：手机（390×844 移动块）——手柄隐藏保持（票 16 口径）
    # ================================================================
    mpage, _ = new_page(browser, 390, 844, MOBILE_UA, True)
    mmetrics = mpage.evaluate(
        """() => { const e = document.querySelector('#bookmark-panel .panel-resize');
             return e ? getComputedStyle(e).display : "no-el"; }"""
    )
    check("M1 手机手柄隐藏保持（display:none）", mmetrics == "none", mmetrics)

    browser.close()

print()
if all(results):
    print(f"全部 {len(results)} 项 PASS")
    sys.exit(0)
print(f"{results.count(False)}/{len(results)} 项 FAIL")
sys.exit(1)
