#!/usr/bin/env python3
"""外壳硬编码色值禁令守卫（issue #25，ADR 0003「新样式不得新增硬编码色值」的机器执法）。

背景：视觉现代化一期建立外壳设计令牌层（styles.css :root），二期 #25 把正文残留
41 行硬编码色值全量收编（三档：等值直换 / 近似收编 / 独特晋升令牌）。阅读区观感由
阅读主题驱动（GLOSSARY「界面分层」），其专属色不进外壳令牌、原地保留。

本脚本验证（纯静态，无需 dev 服务器）：
  1) styles.css 正文（令牌定义区之外）不得新增硬编码色值；令牌定义区 = :root（深色）
     与 html[data-shell="light"]（亮色覆盖块，ADR 0004 外壳明暗联动）；
     阅读区专属块豁免：.find-highlight（查找高亮芯片，自带配色不随外壳换肤）、
     .reader-content::-webkit-scrollbar（阅读区滚动条随主题亮底用暗色拇指）、
     mark.kw-flash 与 @keyframes kw-flash（正文跳转闪示）
  2) styles.css 不得出现 var() 带硬编码色回退值（var(--x, #888) 这类僵尸回退——
     一期令牌改名后 --ui-dim 回退曾静默生效，issue #25 修复的案中案）
  3) src/**/*.ts（豁免文件外）不得新增硬编码色值；panels.ts 的自定义阅读主题
     取色器默认值 #ffffff/#000000 属阅读主题体系，按字面量豁免
  豁免名单：themes.ts / app.ts / mock_backend.ts（阅读主题定义、阅读主题默认值、
  浏览器演示后端）。新 TS 文件默认受检，确需色值（如画布绘制）时在此登记并注释理由。

用法：
  python3 -I scripts/verify/verify_no_hardcoded_colors.py
全部 PASS 退出码 0。"""
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent.parent
results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


COLOR_RE = re.compile(r"#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])|rgba?\(")
VAR_FALLBACK_RE = re.compile(r"var\([^)]*#[0-9a-fA-F]")

# 阅读区专属豁免：拥有者选择器含这些子串的块（或位于豁免 @keyframes 内）允许色值
EXEMPT_OWNER_SUBSTR = (
    ".find-highlight",
    ".reader-content::-webkit-scrollbar",
    "mark.kw-flash",
)
EXEMPT_KEYFRAMES = "@keyframes kw-flash"
# 令牌定义区：:root（深色）与 html[data-shell="light"]（亮色覆盖块，ADR 0004）整体豁免
TOKEN_DEF_OWNERS = (":root", 'html[data-shell="light"]')
# TS 整文件豁免 + 按文件字面量豁免（自定义阅读主题取色器默认值，阅读主题体系）
TS_EXEMPT_FILES = {"themes.ts", "app.ts", "mock_backend.ts"}
TS_LITERAL_ALLOW = {"panels.ts": {'"#ffffff"', '"#000000"'}}


def css_owners(css_text):
    """逐行标注所属块拥有者。返回 [(行号, 拥有者栈快照, 是否块内声明行)]。

    拥有者栈：遇 '{' 压入其前文本（无前文本则继承 '内部块'），遇 '}' 弹出。
    块内声明行 = 深度≥1 且含 ':'（跳过选择器行与 @keyframes 百分比行）。"""
    depth = 0
    stack = []
    out = []
    for i, raw in enumerate(css_text.splitlines(), 1):
        line = re.sub(r"/\*.*?\*/", "", raw)  # 去行内注释，注释文案不算色值
        stripped = line.strip()
        if stripped.endswith("{"):
            owner = stripped[: -1].strip() or "内部块"
            stack.append(owner)
            depth += 1
            out.append((i, tuple(stack), False))
        elif stripped.startswith("}") or stripped == "}":
            depth = max(0, depth - 1)
            if stack:
                stack.pop()
            out.append((i, tuple(stack), False))
        else:
            out.append((i, tuple(stack), depth >= 1 and ":" in stripped))
    return out


def owner_exempt(stack):
    return any(
        o in TOKEN_DEF_OWNERS
        or o.startswith(EXEMPT_KEYFRAMES)
        or any(s in o for s in EXEMPT_OWNER_SUBSTR)
        for o in stack
    )


def check_styles_css():
    css = (REPO / "src" / "styles.css").read_text(encoding="utf-8")
    body_hits, fallback_hits = [], []
    for i, stack, is_decl in css_owners(css):
        line = re.sub(r"/\*.*?\*/", "", css.splitlines()[i - 1])
        if VAR_FALLBACK_RE.search(line):
            fallback_hits.append((i, line.strip()))
        if not is_decl or owner_exempt(stack):
            continue
        m = COLOR_RE.search(line)
        if m:
            body_hits.append((i, stack[-1], m.group(0), line.strip()))
    check("styles.css 正文无新增硬编码色值（豁免令牌定义区:root/亮色块/阅读区专属块）",
          not body_hits, body_hits)
    check("styles.css 无 var() 硬编码色回退（僵尸回退禁令）",
          not fallback_hits, fallback_hits)


def check_ts():
    hits = []
    for path in sorted((REPO / "src").rglob("*.ts")):
        if path.name in TS_EXEMPT_FILES:
            continue
        text = path.read_text(encoding="utf-8")
        for lit in TS_LITERAL_ALLOW.get(path.name, set()):
            text = text.replace(lit, "")
        rel = path.relative_to(REPO)
        for i, line in enumerate(text.splitlines(), 1):
            code = re.sub(r"//.*", "", line)  # 去行注释
            m = COLOR_RE.search(code)
            if m:
                hits.append((str(rel), i, m.group(0), line.strip()))
    check("外壳 TS 无新增硬编码色值（豁免名单制）", not hits, hits)


def main():
    check_styles_css()
    check_ts()
    print(f"\n{'全部 PASS' if all(results) else '存在 FAIL'}（{sum(results)}/{len(results)}）")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
