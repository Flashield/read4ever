#!/usr/bin/env python3
"""阅读排版精修回归（2026-12-01 #22）。

验什么：
- 页边距 em 化：默认 18px 字号 computed padding ≈ 30/40px（像素级迁移）；字号改 28 后
  ≈ 46.7/62.2（随字号缩放，走 applyAppearance 同一接线）
- 行宽上限：42em 盒宽居中（1280 视口下左右留白相等、滚动容器盒宽 756px）；
  字号 28 时 max-width = 1176px 仍居中；窄视口自然失效（盒宽贴满视口）
- 移动布局边距收紧：12/18px 固定值（媒体查询覆写）
- 页模式翻页页栅步进：scrollTop 步进 = clientHeight − 上下内边距（旧实现 clientHeight
  在 30px 上下边距下每页漏一条 padding 带的内容）
- 双页列栅步进：scrollLeft 步进 = clientWidth − 左右内边距 + 列距（旧实现 clientWidth
  每次多走一个列距、文字相对列栅逐页错位）

跑法：npm run dev 后 python3 -I scripts/verify/verify_reading_typography.py
（跑前重启 dev 服务器——HMR ?t= 分实例坑见 verify/README）
"""
import math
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
          const r = e.getBoundingClientRect();
          return {
            padTop: parseFloat(cs.paddingTop), padBottom: parseFloat(cs.paddingBottom),
            padLeft: parseFloat(cs.paddingLeft), padRight: parseFloat(cs.paddingRight),
            gap: parseFloat(cs.columnGap) || 0,
            maxWidth: parseFloat(cs.maxWidth), fontSize: parseFloat(cs.fontSize),
            left: r.left, width: r.width,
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
    check("D1 默认 18px 字号 padding ≈ 30/40（em 迁移像素级）",
          approx(m["padTop"], 30, 0.5) and approx(m["padLeft"], 40, 0.5),
          f"padTop={m['padTop']} padLeft={m['padLeft']}")
    check("D2 默认 max-width = 42em = 756px", approx(m["maxWidth"], 756, 0.5),
          f"maxWidth={m['maxWidth']}")
    check("D3 盒居中：左右留白相等（1280 视口）", approx(m["left"], (1280 - m["width"]) / 2, 2),
          f"left={m['left']} width={m['width']}")

    open_book(page)
    m = content_metrics(page)
    set_font_size(page, 28)
    m28 = content_metrics(page)
    check("D4 字号 28 时 padding 随字号缩放（≈46.7/62.2）",
          approx(m28["padTop"], 1.667 * 28, 0.6) and approx(m28["padLeft"], 2.222 * 28, 0.6),
          f"padTop={m28['padTop']} padLeft={m28['padLeft']}")
    check("D5 字号 28 时 max-width = 1176px 仍居中",
          approx(m28["maxWidth"], 42 * 28, 0.5) and approx(m28["left"], (1280 - m28["width"]) / 2, 2),
          f"maxWidth={m28['maxWidth']} left={m28['left']}")
    set_font_size(page, 18)  # 还原，后续几何按 18px 口径

    # 页模式页栅步进：步进 = clientHeight − 上下 padding（旧实现 = clientHeight 漏行）
    page.evaluate("() => { document.getElementById('reader-content').scrollTop = 0; }")
    st0 = page.evaluate("() => document.getElementById('reader-content').scrollTop")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.pageDown())")
    page.wait_for_timeout(400)  # 翻页已补间化（#26）：等 280ms 补间走完再断言终位
    st1 = page.evaluate("() => document.getElementById('reader-content').scrollTop")
    expect1 = m["clientH"] - m["padTop"] - m["padBottom"]
    check("D6 页模式步进 = 视口 − 上下边距（不漏行）", approx(st1, expect1, 1.5),
          f"scrollTop {st0}→{st1} 期望 {expect1}")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.pageDown())")
    page.wait_for_timeout(400)
    st2 = page.evaluate("() => document.getElementById('reader-content').scrollTop")
    max_scroll = m["scrollH"] - m["clientH"]
    expect2 = min(max_scroll, 2 * expect1)
    check("D7 连续翻页步进一致（或末页钳制）", approx(st2, expect2, 2),
          f"scrollTop {st1}→{st2} 期望 {expect2}")

    # 双页列栅步进：步进 = clientWidth − 左右 padding + 列距
    page.evaluate("() => import('/src/reader.ts').then((r) => r.setDual(true))")
    page.wait_for_timeout(100)
    md = content_metrics(page)
    check("D8 双页合计上限 82em = 1476px（超视口则贴满）",
          md["maxWidth"] > 1400 or approx(md["maxWidth"], 82 * 18, 0.5),
          f"maxWidth={md['maxWidth']}")
    page.evaluate("() => { const e = document.getElementById('reader-content'); e.scrollLeft = 0; }")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.pageDown())")
    page.wait_for_timeout(400)
    sl1 = page.evaluate("() => document.getElementById('reader-content').scrollLeft")
    expect_sl = md["clientW"] - md["padLeft"] - md["padRight"] + md["gap"]
    check("D9 双页列步进 = 视口 − 左右边距 + 列距（不错位）", approx(sl1, expect_sl, 1.5),
          f"scrollLeft→{sl1} 期望 {expect_sl}")
    page.evaluate("() => import('/src/reader.ts').then((r) => r.setDual(false))")
    d.close()

    # ===== 移动布局上下文（390×844，宽 < 768 即移动块） =====
    c = browser.new_context(viewport={"width": 390, "height": 844})
    mp = c.new_page()
    mp.goto(BASE)
    mp.wait_for_timeout(1300)
    mm = content_metrics(mp)
    check("M1 移动布局边距收紧 12/18px 固定值",
          approx(mm["padTop"], 12, 0.5) and approx(mm["padLeft"], 18, 0.5),
          f"padTop={mm['padTop']} padLeft={mm['padLeft']}")
    check("M2 行宽上限窄视口自然失效（盒宽贴满视口）", approx(mm["width"], 390, 1),
          f"width={mm['width']}")
    c.close()
    browser.close()

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} PASS")
sys.exit(1 if failed else 0)

# 注：翻页断言等待 400ms 是 #26 补间化后的适配（280ms 补间走完再取终位）。
