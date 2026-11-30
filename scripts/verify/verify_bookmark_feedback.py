#!/usr/bin/env python3
"""反馈回路（诊断中）：iPhone 上视频插件视图中点 🔖 添加书签无反应。
场景 A（纯视频会话）：tap #btn-bookmark → 断言出现任何 toast（用户可见反馈）。
场景 B（对照，先文本后视频）：同一 tap → 应弹「插件视图中不支持添加书签」。
用法：dev 服务器(1420) 运行中，uv run --with playwright python3 -I /tmp/verify_bookmark_video_iphone.py
退出码 0 = 全绿（回路通过）；场景 A FAIL = bug 复现（当前预期为 RED）。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
UA = ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
      "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")
MP4 = "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc29tMm1wNDE="

DROP = """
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


def toast_text(page):
    return page.evaluate(
        "() => { const t = document.getElementById('rb-toast');"
        " return t && t.classList.contains('show') ? t.textContent : null; }")


def tap_btn(page, sel):
    """真实触屏 tap（has_touch touchscreen），坐标取按钮矩形中心；先做命中测试。"""
    box = page.eval_on_selector(
        sel,
        """e => { const r = e.getBoundingClientRect();
           return { x: r.x + r.width/2, y: r.y + r.height/2 }; }""")
    hit = page.evaluate(
        # 顶条按钮内已是 svg 图标（视觉现代化一期）：命中元素爬升到最近带 id 祖先再归因，
        # 保留断言原意「tap 位置落在目标按钮上、无遮挡」
        "([x,y]) => { const el = document.elementFromPoint(x,y);"
        " return (el && el.closest('[id]'))?.id || '?'; }", [box["x"], box["y"]])
    page.touchscreen.tap(box["x"], box["y"])
    return hit


def open_video(page):
    page.evaluate("([n,d]) => window.__RB_MOCK_SETFILE__(n,d)", ["甲.mp4", MP4])
    page.evaluate(DROP, "甲.mp4")
    page.wait_for_selector(".plugin-view-pane:not(.hidden)", timeout=6000)
    page.wait_for_timeout(400)


def scenario_a(page):
    print("--- 场景 A：纯视频会话（先播视频，无任何文本）---")
    open_video(page)
    active = page.evaluate(
        "() => !document.querySelector('.plugin-view-pane.hidden') &&"
        " !!document.querySelector('.plugin-view-pane:not(.hidden)')")
    check("A0 视频插件视图已激活", active)
    hit = tap_btn(page, "#mobile-topbar #btn-bookmark")
    check("A1 tap 命中 #btn-bookmark（无遮挡）", hit == "btn-bookmark", hit)
    page.wait_for_timeout(900)
    check("A2 点 🔖 出现可见反馈（toast）", toast_text(page) is not None, toast_text(page))


def scenario_b(page):
    print("--- 场景 B：对照（先开文本书，再开视频）---")
    page.evaluate(DROP, "西游记选段.txt")
    page.wait_for_timeout(900)
    open_video(page)
    hit = tap_btn(page, "#mobile-topbar #btn-bookmark")
    check("B0 tap 命中 #btn-bookmark（无遮挡）", hit == "btn-bookmark", hit)
    page.wait_for_timeout(900)
    t = toast_text(page)
    check("B1 点 🔖 出现 toast（插件视图不支持）", t is not None, t)


with sync_playwright() as p:
    browser = p.chromium.launch()
    for name, fn in [("A", scenario_a), ("B", scenario_b)]:
        ctx = browser.new_context(user_agent=UA, viewport={"width": 390, "height": 844},
                                  has_touch=True)
        page = ctx.new_page()
        page.set_default_timeout(6000)
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.goto(URL)
        page.wait_for_selector("#btn-hamburger")
        page.wait_for_timeout(1500)  # boot ≈1s
        fn(page)
        if errs:
            check(f"{name}Z 无页面错误", False, errs[:2])
        ctx.close()
    browser.close()

print(("ALL GREEN" if all(results) else "HAS RED") + f"  ({sum(results)}/{len(results)})")
sys.exit(0 if all(results) else 1)
