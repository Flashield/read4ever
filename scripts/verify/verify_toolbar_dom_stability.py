#!/usr/bin/env python3
"""工具栏 DOM 稳定性与轻提示可读性——浏览器验收（演示模式）。

背景（bug 报告：PDF 滚屏播放中点置顶图标无反应 + 亮色主题下置顶提示全黑）：
  ① PDF 插件滚屏期间逐帧 syncStatus→setStatus→app.updateUI()，而 updateUI 无条件
     `topBtn.innerHTML = iconHtml(...)` 重建置顶键图标——mousedown 抓住的 use 节点在
     mouseup 前被删，WebKitGTK 的 click 合成（要求双端目标有共同祖先）失败，
     播放中置顶键永远点不动（Chromium 沿仍挂着的父链派发，浏览器里测不出来，
     只能测「updateUI 不得重建交互控件 DOM」这一层契约）。
  ② toast 背景恒定深色（覆盖层明暗共值）但文字用 --ui-text（亮色壳翻黑）→黑底黑字。
     契约：亮色壳下 toast 文字/背景对比度 ≥ 3。

用法：先起**全新**的 dev 服务器，再 `python3 -I scripts/verify/verify_toolbar_dom_stability.py`。
全部 PASS 退出码 0。"""
import base64
import sys

from playwright.sync_api import sync_playwright


def make_pdf(n_pages: int = 30) -> bytes:
    """最小多页 PDF（Helvetica 基础字体）：多页保证滚屏采样窗内不会到末尾自停。"""
    bodies = []
    page_ids, content_ids = [], []
    next_id = 4  # 1=catalog 2=pages 3=font
    for _ in range(n_pages):
        page_ids.append(next_id)
        next_id += 1
        content_ids.append(next_id)
        next_id += 1
    bodies.append((1, b"<< /Type /Catalog /Pages 2 0 R >>"))
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    bodies.append((2, f"<< /Type /Pages /Count {n_pages} /Kids [{kids}] >>".encode()))
    bodies.append((3, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"))
    for i, (pid, cid) in enumerate(zip(page_ids, content_ids)):
        content = f"BT /F1 24 Tf 72 700 Td (Page {i + 1} / {n_pages}) ET".encode()
        bodies.append(
            (
                pid,
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {cid} 0 R >>".encode(),
            )
        )
        bodies.append((cid, f"<< /Length {len(content)} >>\nstream\n{content.decode()}\nendstream".encode()))
    bodies.sort(key=lambda t: t[0])
    out = bytearray(b"%PDF-1.4\n")
    offsets = {}
    for num, body in bodies:
        offsets[num] = len(out)
        out += f"{num} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_pos = len(out)
    size = len(bodies) + 1
    out += f"xref\n0 {size}\n".encode()
    out += b"0000000000 65535 f \n"
    for num in range(1, size):
        out += f"{offsets[num]:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode()
    return bytes(out)

URL = "http://localhost:1420"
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


def lum(c):
    def f(v):
        v /= 255.0
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = c
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)


def contrast(c1, c2):
    l1, l2 = sorted([lum(c1), lum(c2)], reverse=True)
    return (l1 + 0.05) / (l2 + 0.05)


def parse_rgb(s):
    nums = s[s.index("(") + 1 : s.index(")")].split(",")
    return tuple(int(x) for x in nums[:3])


with sync_playwright() as p:
    b = p.chromium.launch()
    errs = []
    pg = b.new_page()
    pg.set_default_timeout(12000)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL)
    pg.wait_for_selector("#btn-open")
    pg.wait_for_timeout(1500)  # boot 约 1 秒

    # 打开 PDF（mock setfile + 真实 drop），开始滚屏 → 插件逐帧 setStatus→updateUI
    pdf_url = "data:application/pdf;base64," + base64.b64encode(make_pdf(30)).decode()
    pg.evaluate("([n, d]) => window.__RB_MOCK_SETFILE__(n, d)", ["测试.pdf", pdf_url])
    pg.evaluate(DROP, "测试.pdf")
    pg.wait_for_timeout(3000)
    host_hidden = pg.eval_on_selector("#plugin-view-host", "e => e.classList.contains('hidden')")
    check("PDF 插件视图已打开", not host_hidden, f"host hidden={host_hidden}")

    # 挂 MutationObserver：统计置顶键子树 childList 变异次数
    pg.evaluate(
        """() => {
          window.__churn = 0;
          const b = document.getElementById('btn-on-top');
          new MutationObserver(ms => { window.__churn += ms.length; })
            .observe(b, { childList: true, subtree: true });
        }"""
    )
    pg.click("#btn-scroll")  # 滚屏开始（真实 UI 路径）
    pg.wait_for_timeout(2000)  # 采样窗：滚屏期间 updateUI 应逐帧驱动
    churn = pg.evaluate("() => window.__churn")
    check("滚屏期间置顶键 DOM 零重替换（updateUI 幂等）", churn == 0, f"2s 内 childList 变异 {churn} 次")

    # 滚屏中点击置顶键：模式必须真正切换（图标 href 变化），且 toast 文案出现
    ico_before = pg.eval_on_selector("#btn-on-top use", "e => e.getAttribute('href')")
    pg.click("#btn-on-top")
    pg.wait_for_timeout(300)
    ico_after = pg.eval_on_selector("#btn-on-top use", "e => e.getAttribute('href')")
    check("滚屏中点击置顶键三态循环仍生效（图标切换）",
          ico_before == "#i-pin-off" and ico_after == "#i-pin",
          f"{ico_before} -> {ico_after}")

    # 亮色壳（默认白纸主题）下 toast 文字/背景对比度
    shell = pg.evaluate("() => document.documentElement.dataset.shell")
    t = pg.evaluate(
        """() => { const e = document.getElementById('rb-toast');
            if (!e) return null; const s = getComputedStyle(e);
            return { bg: s.backgroundColor, color: s.color, show: e.classList.contains('show') }; }"""
    )
    check("当前为亮色外壳", shell == "light", shell)
    if t and t["show"]:
        ct = contrast(parse_rgb(t["bg"]), parse_rgb(t["color"]))
        check(f"toast 文字/背景对比度 ≥ 3（实测 {ct:.2f}）", ct >= 3.0, t)
    else:
        check("toast 已显示", False, t)

    # 再点两次：三态循环回来且图标同步（守卫不得冻结图标更新）
    pg.click("#btn-on-top")
    pg.wait_for_timeout(200)
    pg.click("#btn-on-top")
    pg.wait_for_timeout(300)
    ico_back = pg.eval_on_selector("#btn-on-top use", "e => e.getAttribute('href')")
    check("连点两次循环回「从不」且图标同步", ico_back == "#i-pin-off", ico_back)

    print("pageerrors:", errs if errs else "无")
    b.close()

sys.exit(0 if all(results) else 1)
