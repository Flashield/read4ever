#!/usr/bin/env python3
"""触屏阅读手势（票 17，D9）—— 浏览器验收。用法：先起**全新**的 dev 服务器（见 README），
再 `python3 -I scripts/verify/verify_touch_gestures.py`（无 playwright 时 `uv run --with playwright python3 -I …`）。
全部 PASS 退出码 0。

覆盖（D9 五项验收）：①中央点按=自动滚屏开/停（滑动期间挂起、松手恢复）；
②页模式左/右 1/3 点按翻/上翻、中 1/3=开关；③横滑≈60px=上/下一个文件；
④长按≈500ms（位移阈值、空选区）+ 原生 contextmenu 双通道；⑤仅触屏挂载、桌面零变化。
真机/模拟器上的原生手势手感（惯性滚动、-webkit-touch-callout）由人工复核承担。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)
MENU_ITEM = "在文件夹栏中定位当前文件"

# 合成 TouchEvent（识别器走 JS 派发通道；可信注入用 touchscreen.tap）
TOUCH_JS = """
(args) => {
  const rc = document.getElementById("reader-content");
  const touches = args.pts.map(([x, y], i) =>
    new Touch({ identifier: i, target: rc, clientX: x, clientY: y }));
  const ev = new TouchEvent("touch" + args.type, {
    bubbles: true, cancelable: true,
    touches: args.type === "end" || args.type === "cancel" ? [] : touches,
    targetTouches: args.type === "end" || args.type === "cancel" ? [] : touches,
    changedTouches: touches,
  });
  rc.dispatchEvent(ev);
}
"""

DROP_EVENTS = """
(name) => {
  const dt = new DataTransfer();
  dt.items.add(new File(["x"], name));
  const opts = { bubbles: true, cancelable: true, dataTransfer: dt };
  document.dispatchEvent(new DragEvent("dragenter", opts));
  document.dispatchEvent(new DragEvent("dragover", opts));
  document.dispatchEvent(new DragEvent("drop", opts));
}
"""

results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def rc(page):
    return page.evaluate(
        "() => { const e = document.getElementById('reader-content');"
        " const r = e.getBoundingClientRect();"
        " return { x: r.x, y: r.y, w: r.width, h: r.height,"
        " top: e.scrollTop, max: e.scrollHeight - e.clientHeight,"
        " ch: e.clientHeight, sh: e.scrollHeight }; }"
    )


def scroll_hidden(page):
    return page.evaluate(
        "() => document.getElementById('reader-content').classList.contains('scroll-hidden')"
    )


def sample(page):
    return page.evaluate("() => document.getElementById('reader-content').scrollTop")


def menu_open(page):
    return page.evaluate(
        "() => { const d = document.getElementById('menu-dropdown');"
        " return d && !d.classList.contains('hidden'); }"
    )


def menu_text(page):
    return page.inner_text("#dropdown-content")


def tab_title(page):
    return page.evaluate(
        "() => document.querySelector('#tab-bar .tab.active .tab-title')?.textContent ?? null"
    )


def touch(page, type_, pts):
    page.evaluate(TOUCH_JS, {"type": type_, "pts": pts})


def tap(page, x, y):
    page.touchscreen.tap(x, y)


def swipe(page, x, y, dx, steps=8):
    """合成横滑手势：start → 逐帧 move → end（recognizer 走 JS 派发通道）"""
    touch(page, "start", [(x, y)])
    for i in range(1, steps + 1):
        touch(page, "move", [(x + dx * i / steps, y)])
    touch(page, "end", [(x + dx, y)])


def new_page(browser, mobile, has_touch):
    kw = {"viewport": {"width": 390, "height": 844} if mobile else {"width": 1000, "height": 700}}
    if mobile:
        kw["user_agent"] = MOBILE_UA
    if has_touch:
        kw["has_touch"] = True
    ctx = browser.new_context(**kw)
    page = ctx.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1500)
    return page, errors


def open_books(page, n):
    for _ in range(n):
        page.click("#btn-open")
        page.wait_for_timeout(700)


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ===== 触屏上下文（UA 判 mobile + hasTouch 走 isTouch 挂载门）=====
    page, errors = new_page(browser, mobile=True, has_touch=True)
    open_books(page, 4)  # 演示书按序循环：第 4 本 长行测试 足够长
    check("T0 打开长行测试且可滚", tab_title(page) == "长行测试.txt" and rc(page)["max"] > 1500,
          f"title={tab_title(page)} {rc(page)}")
    r = rc(page)
    cx, cy = r["x"] + r["w"] / 2, r["y"] + r["h"] / 2

    # --- ① 中央点按=自动滚屏开/停 ---
    tap(page, cx, cy)
    page.wait_for_timeout(150)
    check("T1 中央点按开滚屏（scroll-hidden 挂上）", scroll_hidden(page), scroll_hidden(page))
    s1, s1b = sample(page), None
    page.wait_for_timeout(500)
    s1b = sample(page)
    check("T1b 滚屏在推进（500ms ≥25px）", s1b - s1 >= 25, f"{s1} -> {s1b}")
    tap(page, cx, cy)
    page.wait_for_timeout(150)
    s2, s2b = sample(page), None
    page.wait_for_timeout(500)
    s2b = sample(page)
    check("T2 再点按停滚屏（不推进、隐藏类摘除）",
          (not scroll_hidden(page)) and abs(s2b - s2) < 10, f"{s2} -> {s2b} hidden={scroll_hidden(page)}")

    # --- ①b 手指滑动期间挂起、松手恢复 ---
    tap(page, cx, cy)  # 开滚屏
    page.wait_for_timeout(150)
    touch(page, "start", [(cx, cy)])
    touch(page, "move", [(cx + 6, cy)])
    touch(page, "move", [(cx + 16, cy)])  # 越过位移阈值 → 挂起
    page.wait_for_timeout(300)
    s3 = sample(page)
    page.wait_for_timeout(400)
    s3b = sample(page)
    check("T3 手指滑动期间滚屏挂起（400ms ≤5px）", abs(s3b - s3) <= 5, f"{s3} -> {s3b}")
    touch(page, "end", [(cx + 16, cy)])
    page.wait_for_timeout(600)
    s3c = sample(page)
    check("T3b 松手滚屏恢复（600ms ≥25px）", s3c - s3b >= 25, f"{s3b} -> {s3c}")
    tap(page, cx, cy)  # 关滚屏
    page.wait_for_timeout(150)
    check("T3c 再点按关滚屏", not scroll_hidden(page), scroll_hidden(page))

    # --- ② 页模式：左/右 1/3 翻/上翻、中 1/3=开关 ---
    page.click("#btn-hamburger")
    page.wait_for_timeout(200)
    page.click("#drawer-tabs .drawer-tab:nth-child(3)")  # 阅读
    page.wait_for_timeout(150)
    page.click("#drawer-body .dropdown-item:has-text('页模式翻页')")
    page.wait_for_timeout(300)
    page.evaluate("() => { const e = document.getElementById('reader-content'); e.scrollTop = 1000; }")
    mid = sample(page)
    tap(page, r["x"] + r["w"] * 0.85, cy)
    page.wait_for_timeout(200)
    after_next = sample(page)
    check("T4 右 1/3 点按翻下页（≈+clientHeight）",
          after_next - mid >= r["ch"] * 0.7, f"{mid} -> {after_next} (ch={r['ch']})")
    tap(page, r["x"] + r["w"] * 0.15, cy)
    page.wait_for_timeout(200)
    after_prev = sample(page)
    check("T4b 左 1/3 点按翻上页（≈-clientHeight）",
          after_next - after_prev >= r["ch"] * 0.7, f"{after_next} -> {after_prev}")
    tap(page, cx, cy)
    page.wait_for_timeout(200)
    check("T4c 页模式中 1/3 点按=开关（开）", scroll_hidden(page), scroll_hidden(page))
    tap(page, cx, cy)
    page.wait_for_timeout(200)
    check("T4d 页模式中 1/3 点按=开关（关）", not scroll_hidden(page), scroll_hidden(page))
    # 恢复连续模式
    page.click("#btn-hamburger")
    page.wait_for_timeout(200)
    page.click("#drawer-tabs .drawer-tab:nth-child(3)")
    page.wait_for_timeout(150)
    page.click("#drawer-body .dropdown-item:has-text('页模式翻页')")
    page.wait_for_timeout(300)

    # --- ③ 横滑≈60px=上/下一个文件 ---
    # mock 演示书在移动端经 import 进 Inbox/（票 14 流程），邻接域=Inbox 真实子节点；
    # 自然序（码点）=[传统小说, 西游记选段, 长行测试, 鲁迅杂文] → prev(鲁迅杂文)=长行测试
    page.click("#tab-bar .tab:has-text('鲁迅杂文.txt')")
    page.wait_for_timeout(400)
    check("T5 切到鲁迅杂文", tab_title(page) == "鲁迅杂文.txt", tab_title(page))

    swipe(page, cx, cy, 80)
    page.wait_for_timeout(900)
    check("T5b 右滑（dx=+80）=上一个文件", tab_title(page) == "长行测试.txt", tab_title(page))
    swipe(page, cx, cy, -80)
    page.wait_for_timeout(900)
    check("T5c 左滑（dx=-80）=下一个文件", tab_title(page) == "鲁迅杂文.txt", tab_title(page))

    # --- ④ 长按≈500ms + 原生 contextmenu 双通道 ---
    touch(page, "start", [(cx, cy)])
    page.wait_for_timeout(700)
    check("T6 长按≈500ms 弹上下文菜单", menu_open(page) and MENU_ITEM in menu_text(page),
          f"open={menu_open(page)} text={menu_text(page)[:60]!r}")
    touch(page, "end", [(cx, cy)])
    page.wait_for_timeout(200)
    check("T6b 菜单保持（松手不关）", menu_open(page), menu_open(page))
    # 菜单开着继续横滑：不得换文件
    title_before = tab_title(page)
    swipe(page, cx, cy, 80)
    page.wait_for_timeout(600)
    check("T6d 菜单开着横滑不换文件", tab_title(page) == title_before,
          f"{title_before} -> {tab_title(page)}")
    tap(page, cx, cy)  # 点按空白收菜单（handleTap 的 isOpen 分支）
    page.wait_for_timeout(200)
    check("T6c 点按收菜单", not menu_open(page), menu_open(page))

    touch(page, "start", [(cx, cy)])
    touch(page, "move", [(cx + 30, cy)])
    page.wait_for_timeout(700)
    touch(page, "end", [(cx + 30, cy)])
    page.wait_for_timeout(200)
    check("T7 长按位移超阈值不弹菜单", not menu_open(page), menu_open(page))

    # 快速小幅拖动（<500ms 且位移>10px）：不得误判为点按开/关滚屏
    touch(page, "start", [(cx, cy)])
    touch(page, "move", [(cx + 20, cy)])
    touch(page, "end", [(cx + 20, cy)])
    page.wait_for_timeout(150)
    check("T7c 快速小幅拖动不触发滚屏", not scroll_hidden(page), scroll_hidden(page))

    page.evaluate(
        "() => { const e = document.getElementById('reader-content');"
        " window.getSelection().setBaseAndExtent(e.firstChild, 0, e.firstChild, 10); }")
    touch(page, "start", [(cx, cy)])
    page.wait_for_timeout(700)
    touch(page, "end", [(cx, cy)])
    page.wait_for_timeout(200)
    check("T8 选区非空时长按忽略", not menu_open(page), menu_open(page))
    page.evaluate("() => window.getSelection().removeAllRanges()")

    page.evaluate(
        "(p) => { const rc = document.getElementById('reader-content');"
        " rc.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y })); }",
        {"x": cx, "y": cy},
    )
    page.wait_for_timeout(200)
    check("T9 原生 contextmenu 通道仍通", menu_open(page) and MENU_ITEM in menu_text(page),
          f"open={menu_open(page)} text={menu_text(page)[:60]!r}")
    tap(page, cx, cy)
    page.wait_for_timeout(200)
    check("T9b 点按收菜单", not menu_open(page), menu_open(page))

    check("M99 触屏会话无页面异常", not errors, errors)
    page.context.close()

    # ===== 桌面回归（无触控：零变化）=====
    page, errors = new_page(browser, mobile=False, has_touch=False)
    open_books(page, 1)
    r = rc(page)
    cx, cy = r["x"] + r["w"] / 2, r["y"] + r["h"] / 2
    page.mouse.click(cx, cy)
    page.wait_for_timeout(600)
    check("D1 桌面鼠标点按不触发滚屏", (not scroll_hidden(page)) and abs(sample(page) - r["top"]) < 5,
          f"hidden={scroll_hidden(page)} {r['top']} -> {sample(page)}")
    page.evaluate(
        "(p) => { const rc = document.getElementById('reader-content');"
        " rc.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y })); }",
        {"x": cx, "y": cy},
    )
    page.wait_for_timeout(200)
    check("D2 桌面右键菜单不受影响", menu_open(page) and MENU_ITEM in menu_text(page),
          f"open={menu_open(page)} text={menu_text(page)[:60]!r}")
    page.keyboard.press("Escape")
    check("D3 桌面会话无页面异常", not errors, errors)
    page.context.close()

    browser.close()

print()
if all(results):
    print(f"ALL PASS ({sum(results)}/{len(results)})")
    sys.exit(0)
print(f"FAILED ({sum(results)}/{len(results)})")
sys.exit(1)
