#!/usr/bin/env python3
"""阅读字体栈毒令牌回归（2026-11-29 中文豆腐诊断票）。

背景：iOS 26.3.1 模拟器 runtime（23D8133，与 emoji 路径 bug 同族）上，-apple-system /
system-ui 解析到的系统字体 CJK 回退坏死，CJK 字形落进去即豆腐（模拟器 Safari 探针
16 行实证：含毒令牌的栈全豆腐，命名字体与泛型关键字全正常）。2026-11-28 票 16 曾往
themes.ts 五个字体栈插 -apple-system 兜底——量价为零（桌面各平台命名字体早命中、
Linux 不认该关键字、真机有泛型兜底）且在该 runtime 上有毒，已移除。

本脚本验证：
  静态段
  1) themes.ts 五个 FONT_* 阅读栈字面量不含 -apple-system / system-ui
  2) FONT_OPTIONS 全部 value（会被选作阅读字体）不含毒令牌（含「系统默认」）
  3) styles.css body.emoji-fb 的 UI 栈：-apple-system 之前必有命名字体
    （Microsoft YaHei / PingFang SC——健康路径守卫，CJK 不许落到毒令牌上）
  接线段（健康 Chromium，真实 DOM 路径，不 import 模块）
  4) 默认主题下 #reader-content computed font-family 不含毒令牌
  5) 外观面板 #font-family 逐项选中（dispatch change）后 computed font-family 均不含毒令牌

用法：先起**全新** dev 服务器（npm run dev），再
  uv run --with playwright -- python3 -I scripts/verify/verify_font_stacks.py
全部 PASS 退出码 0。渲染级验证只能模拟器目视（macOS Chromium 替不了 WebKit，见
verify_emoji_fallback.py 同款限制），本脚本只锁接线。"""
import re
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
REPO = Path(__file__).resolve().parent.parent.parent
POISON = ("-apple-system", "system-ui")
results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def font_stacks_in_themes():
    """themes.ts 里五个 FONT_* 栈字面量 + FONT_OPTIONS 的全部 value（含常量引用解引用）。"""
    text = (REPO / "src" / "themes.ts").read_text(encoding="utf-8")
    consts = {f"FONT_{k}": v for k, v in re.findall(
        r"FONT_(SONG|YAHEI|KAI|FANGSONG|HEI)\s*=\s*`([^`]+)`", text)}
    stacks = dict(consts)
    block = re.search(r"export const FONT_OPTIONS.*?\];", text, re.S)
    assert block, "FONT_OPTIONS 块未找到"
    for v in re.findall(r"value:\s*`([^`]+)`", block.group(0)):
        stacks["FONT_OPTIONS 内联:" + v] = v
    for ref in re.findall(r"value:\s*(FONT_\w+)", block.group(0)):
        assert ref in consts, f"FONT_OPTIONS 引用了未知常量 {ref}"
        stacks["FONT_OPTIONS:" + ref] = consts[ref]
    return stacks


def emoji_fb_ui_stack():
    """styles.css 里 body.emoji-fb 块的 font-family 值（UI 栈健康路径守卫用）。"""
    css = (REPO / "src" / "styles.css").read_text(encoding="utf-8")
    m = re.search(r"body\.emoji-fb\s*\{[^}]*font-family:\s*([^;]+);", css)
    assert m, "body.emoji-fb 的 font-family 未找到"
    return m.group(1)


def static_checks():
    stacks = font_stacks_in_themes()
    for name, stack in stacks.items():
        check(f"静态:{name} 无毒令牌",
              not any(p in stack for p in POISON), stack)
    ui = emoji_fb_ui_stack()
    ya = ui.find("Microsoft YaHei")
    pf = ui.find("PingFang SC")
    ap = ui.find("-apple-system")
    check("静态:body.emoji-fb UI 栈 -apple-system 之前有命名字体",
          ap == -1 or (ya != -1 and ya < ap) or (pf != -1 and pf < ap), ui)


def wiring_checks():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.goto(URL)
        page.wait_for_timeout(1500)  # boot 约 1 秒后监听挂好（AGENTS.md 已知坑）
        default_ff = page.eval_on_selector(
            "#reader-content", "e => getComputedStyle(e).fontFamily")
        check("接线:默认主题阅读区 computed font-family 无毒令牌",
              not any(t in default_ff.lower() for t in POISON), default_ff)
        opts = page.eval_on_selector_all(
            "#font-family option", "os => os.map(o => [o.value, o.textContent])")
        check("接线:字体下拉非空", len(opts) >= 5, len(opts))
        for value, label in opts:
            if not value:
                continue
            page.eval_on_selector(
                "#font-family",
                """(s, v) => { s.value = v;
                     s.dispatchEvent(new Event('change', {bubbles: true})); }""",
                value)
            page.wait_for_timeout(120)
            ff = page.eval_on_selector(
                "#reader-content", "e => getComputedStyle(e).fontFamily")
            check(f"接线:选中「{label}」后阅读区无毒令牌",
                  not any(t in ff.lower() for t in POISON), ff)
        browser.close()


def unit_checks():
    """纯函数单元段：normalizeFontFamily 必须对任意存盘栈剥毒。
    设备实测（2026-11-29）：票 16 时代落盘的 settings.fontFamily 就是完整毒栈
    '"SimSun","Songti SC",-apple-system,serif'，只改 FONT_SONG 常量救不了已存盘配置。
    纯函数无状态，import('/src/themes.ts') 双实例陷阱不适用（AGENTS.md 已知坑只涉共享态）。"""
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto(URL)
        page.wait_for_timeout(1200)
        nf = "async (f) => (await import('/src/themes.ts')).normalizeFontFamily(f)"
        cases = [
            ('"SimSun","Songti SC",-apple-system,serif', '"SimSun","Songti SC",serif',
             "设备实测毒栈"),
            ('system-ui,-apple-system,"Segoe UI",sans-serif', '"Segoe UI",sans-serif',
             "老「系统默认」毒栈"),
            ('SimSun', '"SimSun","Songti SC",serif', "裸名走 LEGACY 映射"),
            ('-apple-system', '"Segoe UI",sans-serif', "全毒栈兜底非空"),
        ]
        for stack, want, note in cases:
            got = page.evaluate(nf, stack)
            check(f"单元:{note}", got == want, f"入 {stack!r} 出 {got!r} 期望 {want!r}")
        browser.close()


def main():
    static_checks()
    unit_checks()
    wiring_checks()
    ok = all(results)
    print(f"\n{'全部 PASS' if ok else '存在 FAIL'}（{sum(results)}/{len(results)}）")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
