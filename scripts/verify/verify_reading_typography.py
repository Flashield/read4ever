#!/usr/bin/env python3
"""阅读排版精修回归（2026-12-01 #22；同日修订：行宽上限居中方案经用户实测否决撤销——
居中把滚动条拉离窗口右缘判为位置不正确。页边距改为用户可调 settings.readerPadX）。

验什么：
- 页边距 em 化：默认 18px 字号 computed padding ≈ 30/39.6（垂直 1.667em / 水平 var 默认 2.2em，
  与旧 30/40px 像素级同口径）；字号 28 → ≈46.7/61.6（随字号缩放）
- 页边距旋钮：settings.readerPadX=5 → applyAppearance → 水平 padding=90px（var 接线）
- 页模式翻页页栅步进：scrollTop 步进 = clientHeight − 上下内边距（旧实现每页漏一行）
- 双页列栅步进：scrollLeft 步进 = clientWidth − 左右内边距 + 列距（旧实现每次错位一列距）
- 移动布局边距收紧：12/18px 固定值（媒体查询覆写，不随 var 放大）

跑法：npm run dev 后 python3 -I scripts/verify/verify_reading_typography.py
（跑前重启 dev 服务器——HMR ?t= 分实例坑见 verify/README）
"""
import sys

from playwright.sync_api import sync_playwright

BASE = "http://localhost:1420"
LONG_BOOK = "C:\\\\demo\\\\书库\\\\长行测试.txt"

results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(("PASS" if ok else "FAIL") + f"  {name}" + (f"  [{detail}]" if detail and not ok else ""))


def approx(a, b, tol):
    return abs(a - b) <= tol


def content_metrics(page):
    return page.evaluate(
        """() => {
          const e = document.getElementById("reader-content");
          const cs = getComputedStyle(e);
          return {
            padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
            padLeft: parseFloat(cs.paddingLeft), padRight: parseFloat(cs.paddingRight),
            gap: parseFloat(cs.columnGap) || 0,
            fontSize: parseFloat(cs.fontSize),
            clientW: e.clientWidth, clientH: e.clientHeight,
            scrollH: e.scrollHeight, scrollW: e.scrollWidth,
          };
        }"""
    )


def set_font_size(page, px):
    # 与外观面板 #font-size input 同一接线（写 settings.fontSize + applyAppearance）
    page.evaluate(
        """(px) => import('/src/app.ts').then((m) => {
             m.state.store.settings.fontSize = px;
             m.applyAppearance();
           })""",
        px,
    )
    page.wait_for_timeout(150)


def set_pad_x(page, em):
    page.evaluate(
        """(em) => import('/src/app.ts').then((m) => {
             m.state.store.settings.readerPadX = em;
             m.applyAppearance();
           })""",
        em,
    )
    page.wait_for_timeout(150)


def open_book(page):
    # promise 别返回给 evaluate（直调约定，见 verify/README）
    page.evaluate(
        """(p) => import('/src/app.ts').then((m) => m.openExternalPaths([p]))""",
        LONG_BOOK,
    )
    page.wait_for_timeout(700)


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ===== 桌面上下文（1280×800，桌面布局） =====
    d = browser.new_context(viewport={"width": 1280, "height": 800})
    page = d.new_page()
    page.goto(BASE)
    page.wait_for_timeout(1300)  # boot 约需 1 秒

    m = content_metrics(page)
    check("D1 默认 18px 字号 padding ≈ 30/39.6（em 迁移同口径）",
          approx(m["padTop"], 1.667 * 18, 0.5) and approx(m["padLeft"], 2.2 * 18, 0.5),
          f"padTop={m['padTop']} padLeft={m['padLeft']}")
    check("D2 阅读区全宽（行宽上限已撤销，滚动条贴窗口右缘）",
          approx(m["clientW"], 1280, 2),
          f"clientW={m['clientW']}")

    open_book(page)
    m = content_metrics(page)
    set_font_size(page, 28)
    m28 = content_metrics(page)
    check("D3 字号 28 时 padding 随字号缩放（≈46.7/61.6）",
          approx(m28["padTop"], 1.667 * 28, 0.6) and approx(m28["padLeft"], 2.2 * 28, 0.6),
          f"padTop={m28['padTop']} padLeft={m28['padLeft']}")
    set_font_size(page, 18)  # 还原，后续几何按 18px 口径

    set_pad_x(page, 5)
    mp5 = content_metrics(page)
    check("D4 页边距旋钮：readerPadX=5 → 水平 padding=90px（var 接线）",
          approx(mp5["padLeft"], 90, 0.5) and approx(mp5["padRight"], 90, 0.5),
          f"padLeft={mp5['padLeft']} padRight={mp5['padRight']}")
    set_pad_x(page, 2.2)  # 还原

    # 页模式页栅步进：步进 = clientHeight − 上下 padding（旧实现 = clientHeight 漏行）
    page.evaluate("() => { document.getElementById('reader-content').scrollTop = 0; }")
    st0 = page.evaluate("() => document.getElementById('reader-content').scrollTop")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.pageDown())")
    page.wait_for_timeout(400)  # 翻页已补间化（#26）：等 280ms 补间走完再断言终位
    st1 = page.evaluate("() => document.getElementById('reader-content').scrollTop")
    expect1 = m["clientH"] - m["padTop"] - m["padBottom"]
    check("D5 页模式步进 = 视口 − 上下边距（不漏行）", approx(st1, expect1, 1.5),
          f"scrollTop {st0}→{st1} 期望 {expect1}")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.pageDown())")
    page.wait_for_timeout(400)
    st2 = page.evaluate("() => document.getElementById('reader-content').scrollTop")
    max_scroll = m["scrollH"] - m["clientH"]
    expect2 = min(max_scroll, 2 * expect1)
    check("D6 连续翻页步进一致（或末页钳制）", approx(st2, expect2, 2),
          f"scrollTop {st1}→{st2} 期望 {expect2}")

    # 双页列栅步进：步进 = clientWidth − 左右 padding + 列距
    page.evaluate("() => import('/src/reader.ts').then((r) => r.setDual(true))")
    page.wait_for_timeout(100)
    md = content_metrics(page)
    page.evaluate("() => { const e = document.getElementById('reader-content'); e.scrollLeft = 0; }")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.pageDown())")
    page.wait_for_timeout(400)
    sl1 = page.evaluate("() => document.getElementById('reader-content').scrollLeft")
    expect_sl = md["clientW"] - md["padLeft"] - md["padRight"] + md["gap"]
    check("D7 双页列步进 = 视口 − 左右边距 + 列距（不错位）", approx(sl1, expect_sl, 1.5),
          f"scrollLeft→{sl1} 期望 {expect_sl}")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.setDual(false))")
    d.close()

    # ===== 移动布局上下文（390×844，宽 < 768 即移动块） =====
    c = browser.new_context(viewport={"width": 390, "height": 844})
    mp = c.new_page()
    mp.goto(BASE)
    mp.wait_for_timeout(1300)
    mm = content_metrics(mp)
    check("M1 移动布局边距收紧 12/18px 固定值（不随 var 放大）",
          approx(mm["padTop"], 12, 0.5) and approx(mm["padLeft"], 18, 0.5),
          f"padTop={mm['padTop']} padLeft={mm['padLeft']}")
    c.close()
    browser.close()

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} PASS")
sys.exit(1 if failed else 0)
