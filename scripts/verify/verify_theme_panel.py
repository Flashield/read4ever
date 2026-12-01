#!/usr/bin/env python3
"""外观面板回归（2026-12-01 #22 修订批）。

验什么：
- 字号/行距/页边距滑杆拖动管线（顺序病根回归）：reapplyLook 旧顺序「先应用后落账」
  会在 applyAppearance 内联派发 rb-theme-changed → 面板监听 syncThemeControls 用旧
  settings 回填滑杆 → 落账读到弹回值——拖动永不生效（用户实测报病，探针定案）。
  断言：程序派发 input 事件走真实 handler 管线后，滑杆值不被弹回、settings 落账、
  阅读区 inline 样式即时生效
- 自定义方案删除：保存自定义方案 → 删除按钮可见；选中内置方案 → 隐藏；两段式确认
  （首点武装文案「确认删除？」未删，再点执行）；删除后当前主题回退白纸、
  跟随系统亮槽引用一并清扫、customThemes 移除

跑法：npm run dev 后 python3 -I scripts/verify/verify_theme_panel.py
（跑前重启 dev 服务器——HMR ?t= 分实例坑见 verify/README）
"""
import sys

from playwright.sync_api import sync_playwright

BASE = "http://localhost:1420"

results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(("PASS" if ok else "FAIL") + f"  {name}" + (f"  [{detail}]" if detail and not ok else ""))


def open_panel(page):
    page.evaluate("() => document.dispatchEvent(new CustomEvent('rb-open-panel', { detail: 'theme-panel' }))")
    page.wait_for_timeout(250)


def drag_slider(page, sid, value):
    # 与真实拖动同管线：设值 + 派发 input 事件（走 panels.ts 的 input 监听 → reapplyLook）
    page.evaluate(
        """([sid, value]) => {
          const el = document.getElementById(sid);
          el.value = String(value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }""",
        [sid, value],
    )
    page.wait_for_timeout(300)


with sync_playwright() as p:
    browser = p.chromium.launch()
    d = browser.new_context(viewport={"width": 1280, "height": 800})
    page = d.new_page()
    page.goto(BASE)
    page.wait_for_timeout(1300)
    open_panel(page)

    # ===== 滑杆拖动管线（顺序病根回归） =====
    drag_slider(page, "font-size", 30)
    st = page.evaluate(
        """() => import('/src/app.ts').then((m) => ({
             v: document.getElementById('font-size').value,
             s: m.state.store.settings.fontSize,
             inline: document.getElementById('reader-content').style.fontSize,
           }))"""
    )
    check("T1a 字号滑杆落账不弹回（值/settings/inline 三者一致）",
          st["v"] == "30" and st["s"] == 30 and st["inline"] == "30px", str(st))

    drag_slider(page, "line-spacing", 2.4)
    ls = page.evaluate(
        """() => import('/src/app.ts').then((m) => ({
             v: document.getElementById('line-spacing').value,
             s: m.state.store.settings.lineSpacing,
           }))"""
    )
    check("T1b 行距滑杆落账不弹回", float(ls["v"]) == 2.4 and ls["s"] == 2.4, str(ls))

    drag_slider(page, "font-size", 18)  # 还原字号：页边距是 em 制，随当前字号缩放
    drag_slider(page, "reader-pad-x", 5)
    px = page.evaluate(
        """() => import('/src/app.ts').then((m) => ({
             v: document.getElementById('reader-pad-x').value,
             s: m.state.store.settings.readerPadX,
             pad: parseFloat(getComputedStyle(document.getElementById('reader-content')).paddingLeft),
           }))"""
    )
    check("T1c 页边距滑杆落账（settings + 水平 padding 90px @18px 字号）",
          float(px["v"]) == 5 and px["s"] == 5 and abs(px["pad"] - 90) < 0.5, str(px))
    drag_slider(page, "line-spacing", 1.8)
    drag_slider(page, "reader-pad-x", 2.2)

    # ===== 自定义方案删除 =====
    page.fill("#custom-theme-name", "测试方案甲")
    page.click("#save-custom-theme")
    page.wait_for_timeout(300)
    saved = page.evaluate(
        """() => import('/src/app.ts').then((m) => ({
             names: m.state.store.settings.customThemes.map((t) => t.name),
             cur: m.state.store.settings.themeName,
           }))"""
    )
    check("T2 保存自定义方案入列并生效", "测试方案甲" in saved["names"], str(saved))

    vis = page.evaluate("() => !document.getElementById('delete-custom-theme').classList.contains('hidden')")
    check("T3 选中自定义方案时删除按钮可见", vis)

    page.evaluate("() => import('/src/app.ts').then((m) => m.applyThemeByName('白纸'))")
    page.wait_for_timeout(200)
    open_panel(page)
    vis2 = page.evaluate("() => !document.getElementById('delete-custom-theme').classList.contains('hidden')")
    check("T4 选中内置方案（白纸）时删除按钮隐藏", not vis2)

    # 换回自定义方案，设跟随系统亮槽引用后删除，验引用清扫
    page.evaluate("() => import('/src/app.ts').then((m) => m.applyThemeByName('测试方案甲'))")
    page.wait_for_timeout(200)
    open_panel(page)
    page.evaluate(
        "() => import('/src/app.ts').then((m) => { m.state.store.settings.lightThemeName = '测试方案甲'; })"
    )
    page.click("#delete-custom-theme")  # 首点：武装
    page.wait_for_timeout(150)
    armed = page.evaluate(
        """() => ({
             text: document.getElementById('delete-custom-theme').textContent,
             names: undefined,
           })"""
    )
    kept = page.evaluate(
        "() => import('/src/app.ts').then((m) => m.state.store.settings.customThemes.map((t) => t.name))"
    )
    check("T5 两段式首点武装（文案变、未删）", armed["text"] == "确认删除？" and "测试方案甲" in kept,
          f"{armed['text']} | {kept}")
    page.click("#delete-custom-theme")  # 再点：执行
    page.wait_for_timeout(300)
    after = page.evaluate(
        """() => import('/src/app.ts').then((m) => {
             const s = m.state.store.settings;
             return {
               names: s.customThemes.map((t) => t.name),
               cur: s.themeName, light: s.lightThemeName, dark: s.systemDarkTheme,
               hidden: document.getElementById('delete-custom-theme').classList.contains('hidden'),
             };
           })"""
    )
    check("T6 删除执行：方案移除/主题回退白纸/亮槽清扫/按钮隐藏",
          "测试方案甲" not in after["names"] and after["cur"] == "白纸"
          and after["light"] == "白纸" and after["dark"] == "夜间黑" and after["hidden"],
          str(after))
    d.close()
    browser.close()

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} PASS")
sys.exit(1 if failed else 0)
