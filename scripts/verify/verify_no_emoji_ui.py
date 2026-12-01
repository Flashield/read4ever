#!/usr/bin/env python3
"""UI 彩 emoji 禁令守卫（issue #24 的机器执法，与 #25 色值守卫同风格）。

背景：视觉现代化三期把数据区 emoji（文件夹树/文件列表/面板条目/插件工具条/文案内嵌）
全量替换为 lucide SVG 线性图标（index.html sprite + src/icons.ts 助手）。emoji 兜底体系
（emoji_fallback.ts + @font-face + public/emoji-fb TTF）随之整体拆除——其存在理由就是
「UI emoji 在坏 runtime 上豆腐」，UI 不再有 emoji 后不再需要。

本脚本验证（纯静态，无需 dev 服务器）：
  src/**/*.ts、index.html、src/styles.css 不得出现彩 emoji 或变体选择符：
    - U+1F000–U+1FAFF（符号/图形表意文字，含 📁📄🎬🎵 等）
    - U+2600–U+26FF（杂项符号，⚠⚡☰ 等在 iOS 常渲成彩 emoji）
    - U+2700–U+27BF（杂锦符号，✓✔✕🗑 等）
    - U+2300–U+23FF 中媒体控制段 U+23E9–U+23FA（⏮⏸⏭，Emoji_Presentation=Yes 默认彩色）
    - U+FE0F（VS16 变体选择符，强制 emoji 呈现）任何位置禁用
  豁免：行注释与 /* */ 块注释里的字符（描述行为不算 UI）；mock_backend.ts 整文件
  （演示后端，含演示书内容——内容 emoji 属阅读内容，不是 UI 图标）。
  注意：单色文本符不在禁令内（←→↑↓⇧Tab 等快捷键名、⋯ 等数学/几何符号在守卫
  范围外；快捷键名是文本不是图标）。UI 图标一律走 iconHtml/iconEl + sprite。

用法：
  python3 -I scripts/verify/verify_no_emoji_ui.py
全部 PASS 退出码 0。"""
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent.parent
results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


# 彩 emoji / 默认 emoji 呈现的码段 + VS16（U+FE0F 任何位置禁用）
EMOJI_RE = re.compile(
    "[\U0001F000-\U0001FAFF☀-⛿✀-➿⏩-⏺️]"
)
TS_EXEMPT_FILES = {"mock_backend.ts"}  # 演示后端：演示书内容里的 emoji 属阅读内容


def strip_comments(text, ts=False):
    """去行注释（TS: //；CSS 无）与块注释 /* */，字符串内容保留（UI 字符串正是要查的）。"""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    if ts:
        text = re.sub(r"//.*", "", text)
    return text


def scan():
    hits = []
    for path in sorted((REPO / "src").rglob("*.ts")) + [REPO / "index.html", REPO / "src" / "styles.css"]:
        if path.name in TS_EXEMPT_FILES:
            continue
        ts = path.suffix == ".ts"
        text = strip_comments(path.read_text(encoding="utf-8"), ts=ts)
        for i, line in enumerate(text.splitlines(), 1):
            m = EMOJI_RE.search(line)
            if m:
                hits.append((str(path.relative_to(REPO)), i, m.group(0), line.strip()[:80]))
    return hits


def main():
    hits = scan()
    check("UI 无彩 emoji/VS16（豁免：注释与 mock_backend.ts 演示内容）", not hits, hits)
    print(f"\n{'全部 PASS' if all(results) else '存在 FAIL'}（{sum(results)}/{len(results)}）")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
