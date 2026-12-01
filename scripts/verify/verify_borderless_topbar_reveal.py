#!/usr/bin/env python3
"""无边框/沉浸顶栏收回时序回归（2026-12-01 诊断：收回太快点不中播放按钮）。

用户症状：无边框模式下鼠标碰窗口上缘呼出菜单栏/工具栏，瞄准 #btn-scroll（播放按钮）
途中稍有停顿（>300ms，HIDE_DELAY），栏就收走，点击落空（按钮随 180ms 滑出动画移位）。

验什么：
- M1 机制 sanity：碰边呼出、移开收回（等价 ios_touch_fixes D2/D3 语义）
- M2 收回延时实测：移开顶栏后 show-top 存续时长 ≥ 750ms（修复前 ~300ms → 红）
- M3 瞄准穿越：呼出 → 向播放按钮移动 → 在栏下方停 650ms（修复前 300+180=480ms
  后栏已完全收走，确定性红）→ 回到按钮坐标点击 → 断言播放开启（#btn-scroll.active）
- M4 收回语义仍在：移开 1300ms 后 show-top 必须清除（不许常驻）
- D1a/D1b 下拉生命周期：悬停下拉静止读菜单 2.5s 栏不收、菜单不成孤儿（收回定时器
  下拉开着自顺延）；关菜单后栏正常收回

跑法：npm run dev 后 python3 -I scripts/verify/verify_borderless_topbar_reveal.py
（跑前重启 dev 服务器——HMR ?t= 分实例坑见 verify/README）
"""
import sys
import time

from playwright.sync_api import sync_playwright

BASE = "http://localhost:1420"
BOOK = "C:\\\\demo\\\\书库\\\\长行测试.txt"

results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(("PASS" if ok else "FAIL") + f"  {name}" + (f"  [{detail}]" if detail and not ok else ""))


def show_top(page):
    return page.evaluate("() => document.body.classList.contains('show-top')")


def open_book(page):
    page.evaluate("() => import('/src/app.ts').then((m) => m.openExternalPaths(['%s']))" % BOOK)
    page.wait_for_timeout(700)


def btn_center(page):
    return page.evaluate(
        """() => { const b = document.getElementById('btn-scroll').getBoundingClientRect();
             return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }"""
    )


with sync_playwright() as p:
    browser = p.chromium.launch()
    errors = []
    ctx = browser.new_context(viewport={"width": 1000, "height": 700})
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.set_default_timeout(8000)
    page.goto(BASE)
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1300)
    open_book(page)

    # ===== 进入无边框 =====
    page.keyboard.press("F9")
    page.wait_for_timeout(400)
    check(
        "S0 进入无边框（fs-immersive + borderless）",
        page.evaluate("() => document.body.classList.contains('fs-immersive')")
        and page.evaluate("() => document.body.classList.contains('borderless')"),
    )

    # ===== M1 sanity：碰边呼出 / 移开收回 =====
    page.mouse.move(500, 3)
    page.wait_for_timeout(400)  # 呼出滑入 180ms 完成
    check("M1a 碰边呼出 show-top", show_top(page))
    page.mouse.move(500, 300)
    page.wait_for_timeout(1400)  # HIDE_DELAY 800ms + 过渡 180ms + 余量
    check("M1b 移开收回（机制仍在）", not show_top(page))

    # ===== M2 收回延时实测：移开后 show-top 存续时长 =====
    page.mouse.move(500, 3)
    page.wait_for_timeout(400)
    page.mouse.move(500, 300)  # 离开顶边命中集合 → scheduleHide
    t0 = time.time()
    elapsed = None
    while time.time() - t0 < 2.5:
        if not show_top(page):
            elapsed = (time.time() - t0) * 1000
            break
        page.wait_for_timeout(15)
    if elapsed is None:
        elapsed = 99999
    check("M2 收回延时 ≥ 750ms（修复前 ~300ms 应红）", 750 <= elapsed < 2000, f"实测 {elapsed:.0f}ms")

    # ===== M3 瞄准穿越：呼出 → 栏下停顿 → 回点播放按钮 =====
    page.mouse.move(500, 3)
    page.wait_for_timeout(400)
    c = btn_center(page)
    below_y = c["y"] + 70  # 栏带（菜单+工具+标签）下缘以下，落在阅读区
    page.mouse.move(c["x"], below_y, steps=6)  # 瞄准过冲：滑出顶边集合
    page.wait_for_timeout(650)  # > 300ms 延时 + 180ms 滑出 = 确定性完全收走
    bar_at_aim = show_top(page)
    page.mouse.move(c["x"], c["y"], steps=6)  # 修正回按钮坐标
    page.mouse.click(c["x"], c["y"])
    page.wait_for_timeout(300)
    playing = page.evaluate("() => document.getElementById('btn-scroll').classList.contains('active')")
    check(
        "M3 停顿 650ms 后仍能点中播放按钮（修复前应红）",
        playing,
        f"瞄准时 show-top={bar_at_aim}（True=栏还在），点击后播放={playing}",
    )
    # 复位：把可能误开的播放关掉。注意设计行为：pauseKeepBorderless 默认 false，
    # 手动停止播放会退出无边框（播放联动还原）——复位后重进无边框再继续
    page.keyboard.press("Space")
    page.wait_for_timeout(300)
    if not page.evaluate("() => document.body.classList.contains('borderless')"):
        page.keyboard.press("F9")
        page.wait_for_timeout(400)

    # ===== M4 收回语义仍在（不许常驻）：先验证呼出发生，再验证收回 =====
    page.mouse.move(500, 3)
    page.wait_for_timeout(400)
    check("M4a 再次呼出", show_top(page))
    page.mouse.move(500, 300)
    page.wait_for_timeout(1300)
    check("M4 移开 1300ms 后必收回", not show_top(page))

    # ===== D-1 下拉悬停生命周期：静止读菜单不收栏，关菜单后正常收回 =====
    page.mouse.move(500, 3)
    page.wait_for_timeout(400)
    check("D0 呼出仍工作（防空过）", show_top(page))
    top_item = page.evaluate(
        """() => { const el = document.querySelector('#menu-bar .menu-item[data-menu]');
             const b = el.getBoundingClientRect();
             return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }"""
    )
    page.mouse.click(top_item["x"], top_item["y"])  # mousedown 开下拉
    page.wait_for_timeout(250)
    dd_open = page.evaluate("() => !!document.querySelector('.dropdown')")
    if dd_open:
        # elementFromPoint 找一个真实落在下拉内的点（防探针点在缝隙上误判）
        pt = page.evaluate(
            """() => { const b = document.querySelector('.dropdown').getBoundingClientRect();
                 for (const dy of [12, 20, 28, 36, 44, 52]) {
                   for (const dx of [b.width * 0.3, b.width * 0.6]) {
                     const el = document.elementFromPoint(b.x + dx, b.y + dy);
                     if (el && el.closest('.dropdown')) return { x: b.x + dx, y: b.y + dy };
                   }
                 }
                 return null; }"""
        )
        if pt:
            page.mouse.move(pt["x"], pt["y"], steps=3)
            page.wait_for_timeout(2500)  # 完全静止读菜单 > HOLD_DELAY
            check(
                "D1a 静止读菜单 2.5s 栏不收、菜单不成孤儿",
                show_top(page) and page.evaluate("() => !!document.querySelector('.dropdown')"),
            )
            page.keyboard.press("Escape")  # 关下拉
            page.wait_for_timeout(1800)  # 顺延轮（800/1600ms）到点即清
            check("D1b 关菜单后栏正常收回", not show_top(page))
        else:
            print("诊断 D-1: 下拉内无 elementFromPoint 命中点，跳过")
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
    else:
        print("诊断 D-1: 下拉未打开（选择器不匹配，跳过）")

    check("S9 桌面上下文零页面错误", not errors, str(errors[:3]))
    browser.close()

n_pass = sum(1 for _, ok, _ in results if ok)
print(f"\n{n_pass}/{len(results)} PASS")
sys.exit(0 if n_pass == len(results) else 1)
