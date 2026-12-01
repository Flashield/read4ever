#!/usr/bin/env python3
"""阅读区过渡动效回归（2026-12-01 #26）。

验什么：
- 主题切换渐变：.reader-content computed transition 声明含 background-color/color 280ms；
  切主题后 ~100ms 采样背景色 strictly between 起止两色（插值进行中）
- 页模式翻页补间：pageDown 后 ~80ms 采样 scrollTop strictly between 0 与终栅位；
  补间终了 scrollTop = clientHeight − 上下 padding（#22 页栅口径，动效不改落点）
- 滚屏起步包络：toggleScroll 开后前 100ms 位移 < 次一个 100ms 窗（渐进起步）
- 人手停止滑行：toggleScroll 停后位置续走（coast），500ms 后归停
- 程序性停止立即停：stopScroll 后两个 100ms 采样相等（不留滑行尾）
- reduced-motion 模拟（独立 context）：翻页瞬时落位、启停无滑行

跑法：npm run dev 后 python3 -I scripts/verify/verify_reading_transitions.py
（跑前重启 dev 服务器——HMR ?t= 分实例坑见 verify/README）
"""
import sys

from playwright.sync_api import sync_playwright

BASE = "http://localhost:1420"
BOOK = "C:\\\\demo\\\\书库\\\\长行测试.txt"

results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(("PASS" if ok else "FAIL") + f"  {name}" + (f"  [{detail}]" if detail and not ok else ""))


def open_book(page):
    page.evaluate("() => import('/src/app.ts').then((m) => m.openExternalPaths(['%s']))" % BOOK)
    page.wait_for_timeout(700)


def scroll_metrics(page):
    return page.evaluate(
        """() => {
          const e = document.getElementById("reader-content");
          const cs = getComputedStyle(e);
          return {
            st: e.scrollTop, ch: e.clientHeight, sh: e.scrollHeight,
            padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
            transProp: cs.transitionProperty, transDur: cs.transitionDuration,
            bg: cs.backgroundColor,
          };
        }"""
    )


def rgb(s):
    parts = s[s.index("(") + 1 : s.index(")")].split(",")
    return [float(p) for p in parts[:3]]


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ===== T1/T2 主题渐变 =====
    d = browser.new_context(viewport={"width": 1280, "height": 800})
    page = d.new_page()
    page.goto(BASE)
    page.wait_for_timeout(1300)

    m = scroll_metrics(page)
    props = [x.strip() for x in m["transProp"].split(",")]
    durs = [x.strip() for x in m["transDur"].split(",")]
    idx_bg = props.index("background-color") if "background-color" in props else -1
    idx_c = props.index("color") if "color" in props else -1
    ok = idx_bg >= 0 and idx_c >= 0 and any("0.28s" in durs[i] or "280ms" in durs[i] for i in (idx_bg, idx_c))
    check("T1 渐变声明：background-color/color 280ms", ok, f"{m['transProp']} | {m['transDur']}")

    open_book(page)
    bg0 = rgb(scroll_metrics(page)["bg"])  # 白纸系亮背景
    page.evaluate("() => import('/src/app.ts').then((m) => m.applyThemeByName('夜间黑'))")
    page.wait_for_timeout(100)
    bg_mid = rgb(scroll_metrics(page)["bg"])
    page.wait_for_timeout(400)
    bg_end = rgb(scroll_metrics(page)["bg"])
    between = all(min(bg0[i], bg_end[i]) <= bg_mid[i] <= max(bg0[i], bg_end[i]) for i in range(3))
    moved = sum(abs(bg_mid[i] - bg0[i]) for i in range(3)) > 5
    check("T2 切主题 ~100ms 处色彩插值 strictly between 起止",
          between and moved and bg_mid != bg_end, f"{bg0} → {bg_mid} → {bg_end}")
    page.evaluate("() => import('/src/app.ts').then((m) => m.applyThemeByName('白纸'))")
    page.wait_for_timeout(500)

    # ===== T3 翻页补间 =====
    page.evaluate("() => import('/src/reader.ts').then((r) => r.pageDown())")
    page.wait_for_timeout(80)
    mid = scroll_metrics(page)["st"]
    m = scroll_metrics(page)
    expect_end = m["ch"] - m["padTop"] - m["padBottom"]
    check("T3a 翻页 ~80ms 处 scrollTop strictly between 起终", 0.5 < mid < expect_end - 0.5,
          f"mid={mid} 终={expect_end}")
    page.wait_for_timeout(350)
    m = scroll_metrics(page)
    check("T3b 补间终位 = 页栅步进（#22 口径落点不变）",
          abs(m["st"] - expect_end) <= 1.5, f"st={m['st']} 期望 {expect_end}")

    # ===== T4-T6 滚屏启停包络 =====
    page.evaluate("() => import('/src/reader.ts').then((r) => r.setRatio(0.1))")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.toggleScroll())")
    s0 = scroll_metrics(page)["st"]
    page.wait_for_timeout(100)
    s1 = scroll_metrics(page)["st"]
    page.wait_for_timeout(100)
    s2 = scroll_metrics(page)["st"]
    d1, d2 = s1 - s0, s2 - s1
    check("T4 起步包络：前 100ms 位移 < 稳态同窗", 0 < d1 < d2 * 0.95, f"d1={d1:.1f} d2={d2:.1f}")

    page.evaluate("() => import('/src/reader.ts').then((r) => r.toggleScroll())")  # 人手停
    page.wait_for_timeout(60)
    g1 = scroll_metrics(page)["st"]
    page.wait_for_timeout(60)
    g2 = scroll_metrics(page)["st"]
    page.wait_for_timeout(600)
    g3 = scroll_metrics(page)["st"]
    check("T5 人手停止滑行：停后位置续走再归停",
          g2 > g1 + 0.5 and abs(g3 - g2) < 1.5, f"g1={g1:.1f} g2={g2:.1f} g3={g3:.1f}")

    page.evaluate("() => import('/src/reader.ts').then((r) => r.toggleScroll())")
    page.wait_for_timeout(500)  # 过起步包络
    page.evaluate("() => import('/src/reader.ts').then((r) => r.stopScroll())")  # 程序性
    p1 = scroll_metrics(page)["st"]
    page.wait_for_timeout(100)
    p2 = scroll_metrics(page)["st"]
    page.wait_for_timeout(100)
    p3 = scroll_metrics(page)["st"]
    check("T6 程序性停止立即停（不留滑行尾）",
          abs(p2 - p1) < 0.5 and abs(p3 - p2) < 0.5, f"p1={p1:.1f} p2={p2:.1f} p3={p3:.1f}")
    d.close()

    # ===== T7 reduced-motion 模拟 =====
    c = browser.new_context(viewport={"width": 1280, "height": 800}, reduced_motion="reduce")
    rp = c.new_page()
    rp.goto(BASE)
    rp.wait_for_timeout(1300)
    open_book(rp)
    rm = scroll_metrics(rp)
    expect_rm = rm["ch"] - rm["padTop"] - rm["padBottom"]
    rp.evaluate("() => import('/src/reader.ts').then((r) => r.pageDown())")
    rp.wait_for_timeout(40)
    st = scroll_metrics(rp)["st"]
    check("T7a reduced-motion 翻页瞬时落位", abs(st - expect_rm) <= 1.5, f"st={st} 期望 {expect_rm}")

    rp.evaluate("() => import('/src/reader.ts').then((r) => r.setRatio(0.1))")
    rp.evaluate("() => import('/src/reader.ts').then((r) => r.toggleScroll())")
    rp.wait_for_timeout(120)
    q1 = scroll_metrics(rp)["st"]
    rp.evaluate("() => import('/src/reader.ts').then((r) => r.toggleScroll())")
    q2 = scroll_metrics(rp)["st"]
    rp.wait_for_timeout(100)
    q3 = scroll_metrics(rp)["st"]
    check("T7b reduced-motion 启停无包络（即停不再走）",
          q3 - q2 < 1.0, f"停后 100ms 位移 {q3 - q2:.1f}")
    c.close()
    browser.close()

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} PASS")
sys.exit(1 if failed else 0)
