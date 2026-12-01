#!/usr/bin/env python3
"""跟随系统外观回归（ADR 0005 双槽派生）：外壳/主题跟随系统全链路。
覆盖：theme 模式对系统翻转零反应；切 system 播种亮槽+暗槽即效；系统翻转切槽；
手动选主题写当前态槽；双槽直改（匹配态即效/异态记录）；localStorage 分态缓存与模式标记。
mock 后端 save_store 只存内存——重启恢复断言不在本脚本（见 verify README 人工关卡）。
用法：dev 服务器(1420) 运行中，uv run --with playwright python3 -I scripts/verify/verify_follow_system_theme.py
退出码 0 = 全绿。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"

# 主题背景色锚点（themes.ts BUILT_IN_THEMES；mock 初始主题=羊皮纸）
BG = {
    "白纸": "rgb(255, 255, 255)",
    "羊皮纸": "rgb(245, 240, 224)",
    "夜间黑": "rgb(26, 26, 26)",
    "深蓝夜读": "rgb(13, 27, 42)",
}

results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def probe(page):
    """外壳明暗 + 阅读区背景 + 三个下拉值 + localStorage 键，一次取回"""
    return page.evaluate(
        """() => ({
        shell: document.documentElement.dataset.shell,
        bg: getComputedStyle(document.getElementById('reader-content')).backgroundColor,
        mode: document.getElementById('shell-mode-select').value,
        light: document.getElementById('light-theme-select').value,
        dark: document.getElementById('dark-theme-select').value,
        lightHidden: document.getElementById('light-theme-group').classList.contains('hidden'),
        darkHidden: document.getElementById('dark-theme-group').classList.contains('hidden'),
        follow: localStorage.getItem('rb-shell-follow'),
        cacheLight: localStorage.getItem('rb-shell-mode-light'),
        cacheDark: localStorage.getItem('rb-shell-mode-dark'),
    })"""
    )


def set_select(page, sel, value):
    page.eval_on_selector(
        sel,
        "(el, v) => { el.value = v; el.dispatchEvent(new Event('change', {bubbles: true})); }",
        value,
    )


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page()
    page.emulate_media(color_scheme="light")
    page.goto(URL)
    page.wait_for_timeout(1500)  # boot + settings 异步加载

    st = probe(page)
    check("1 初始 theme 模式：mock 默认羊皮纸亮壳", st["shell"] == "light" and st["bg"] == BG["羊皮纸"], st)
    check("1b 槽组隐藏（theme 模式）", st["lightHidden"] and st["darkHidden"], st)

    page.emulate_media(color_scheme="dark")
    page.wait_for_timeout(300)
    st = probe(page)
    check("2 theme 模式系统翻暗：零反应", st["shell"] == "light" and st["bg"] == BG["羊皮纸"], st)

    set_select(page, "#shell-mode-select", "system")
    page.wait_for_timeout(300)
    st = probe(page)
    check(
        "3 切 system（系统暗）：夜间黑即效+暗壳+亮槽播种羊皮纸",
        st["bg"] == BG["夜间黑"] and st["shell"] == "dark"
        and st["light"] == "羊皮纸" and st["dark"] == "夜间黑"
        and not st["lightHidden"] and not st["darkHidden"],
        st,
    )
    check("3b localStorage：follow=system + 分态缓存", st["follow"] == "system" and st["cacheLight"] == "light" and st["cacheDark"] == "dark", st)

    set_select(page, "#dark-theme-select", "深蓝夜读")
    page.wait_for_timeout(300)
    st = probe(page)
    check("4 暗态改暗槽：选择即生效", st["bg"] == BG["深蓝夜读"] and st["shell"] == "dark", st)

    page.emulate_media(color_scheme="light")
    page.wait_for_timeout(300)
    st = probe(page)
    check("5 系统回亮：亮槽羊皮纸生效+亮壳", st["bg"] == BG["羊皮纸"] and st["shell"] == "light" and st["dark"] == "深蓝夜读", st)

    set_select(page, "#light-theme-select", "白纸")
    page.wait_for_timeout(300)
    st = probe(page)
    check("6 亮态改亮槽：白纸即效", st["bg"] == BG["白纸"] and st["shell"] == "light", st)

    page.emulate_media(color_scheme="dark")
    page.wait_for_timeout(300)
    st = probe(page)
    check("7 再翻暗：暗槽深蓝夜读生效", st["bg"] == BG["深蓝夜读"] and st["shell"] == "dark", st)

    set_select(page, "#shell-mode-select", "theme")
    page.wait_for_timeout(300)
    st = probe(page)
    check("8 退回 theme 模式：槽组隐藏+follow 清空", st["lightHidden"] and st["darkHidden"] and st["follow"] == "", st)

    page.emulate_media(color_scheme="light")
    page.wait_for_timeout(300)
    st = probe(page)
    check("9 theme 模式系统翻亮：零反应（维持当前主题）", st["bg"] == BG["深蓝夜读"], st)

    # 预绘防闪色（间接验证）：reload 后 mock 设置复位（follow 回默认空），
    # 预绘脚本走 rb-shell-mode 分支；boot 后 applyAppearance 重写缓存键
    page.reload()
    page.wait_for_timeout(800)
    st = probe(page)
    check("10 reload 后 follow 复位、缓存键仍被维护", (st["follow"] is None or st["follow"] == "") and st["cacheLight"] == "light", st)

    browser.close()

ok = all(results)
print(f"\n{'ALL GREEN' if ok else 'RED'}  {sum(results)}/{len(results)}")
sys.exit(0 if ok else 1)
