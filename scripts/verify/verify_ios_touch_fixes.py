#!/usr/bin/env python3
"""iOS 触屏修复批（票 20）—— 浏览器验收。用法：先起**全新**的 dev 服务器（见 README），
再 `uv run --with playwright python3 -I scripts/verify/verify_ios_touch_fixes.py`。全部 PASS 退出码 0。

覆盖：①抽屉子菜单可达可点（票 20 时以递归平铺修复无动作死行「点了只关抽屉」，
8ea4d6f 演进为手风琴二级展开——分组头渲染、点开展开可见二级条目）；
②视频/图片媒体画面点按=播放/停止（触屏；图片保留双击缩放优先）；
③触屏沉浸全屏：热区轻点呼出+自动收回（此前触屏热区被禁、文字视图零出口）、
插件工具条与媒体坞沉浸即藏（横屏体验优化：此前触屏特意常显，轻点上/下缘呼出）；
④桌面回归守卫（热区仍纯 hover 语义）。
"""
import base64
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)
ZIP_IMG = "C:\\demo\\西游记合集.zip::插画/插图01.png"

results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


TOUCH_JS = """
(args) => {
  const el = document.querySelector(args.sel);
  if (!el) return "no-el";
  const touches = args.pts.map(([x, y], i) =>
    new Touch({ identifier: args.base + i, target: el, clientX: x, clientY: y }));
  const empty = args.type === "end" || args.type === "cancel";
  el.dispatchEvent(new TouchEvent("touch" + args.type, {
    bubbles: true, cancelable: true,
    touches: empty ? [] : touches,
    targetTouches: empty ? [] : touches,
    changedTouches: touches,
  }));
  return "ok";
}
"""

DROP_JS = """
(name) => {
  const dt = new DataTransfer();
  dt.items.add(new File(["x"], name));
  const opts = { bubbles: true, cancelable: true, dataTransfer: dt };
  document.dispatchEvent(new DragEvent("dragenter", opts));
  document.dispatchEvent(new DragEvent("dragover", opts));
  document.dispatchEvent(new DragEvent("drop", opts));
}
"""


def tap(page, sel, x, y):
    touch(page, sel, "start", [[x, y]])
    touch(page, sel, "end", [[x, y]])


def touch(page, sel, type_, pts, base=0):
    return page.evaluate(TOUCH_JS, {"sel": sel, "type": type_, "pts": pts, "base": base})


def mobile_page(browser):
    ctx = browser.new_context(
        viewport={"width": 390, "height": 844}, user_agent=MOBILE_UA,
        has_touch=True, is_mobile=True,
    )
    page = ctx.new_page()
    page.set_default_timeout(8000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1500)
    return page, errors


def drawer_open(page, tab_text):
    page.click("#btn-hamburger")
    page.wait_for_selector("#menu-drawer:not(.hidden)")
    page.evaluate(
        """(t) => {
            const tabs = [...document.querySelectorAll('.drawer-tab')];
            const el = tabs.find(x => x.textContent.includes(t));
            if (el) el.click();
        }""",
        tab_text,
    )
    page.wait_for_timeout(200)


def drawer_rows(page):
    return page.evaluate(
        """() => [...document.querySelectorAll('#drawer-body .drawer-subhead, #drawer-body .dropdown-item')]
            .map(el => ({cls: el.className, text: el.textContent.trim()}))"""
    )


def drawer_texts(page):
    """行文本（剥 ✓ 前缀，便于断言条目存在性）"""
    return [r["text"].replace("✓ ", "") for r in drawer_rows(page)]


def drawer_click_row(page, text):
    return page.evaluate(
        """(t) => {
            const rows = [...document.querySelectorAll('#drawer-body .dropdown-item')];
            const r = rows.find(x => x.textContent.trim() === t);
            if (!r) return false;
            r.click();
            return true;
        }""",
        text,
    )


def status_display(page):
    return page.evaluate("() => document.getElementById('status-display')?.textContent ?? ''")


def make_demo_pdf(pages: int) -> bytes:
    """最小合法多页 PDF（A4，每页一行文字）：PDF 夹具免外部文件，pdf.js 可直接解析。
    页数给够让总高可滚（自动滚屏有路可走）。"""
    objs = []
    kids = [f"{3 + 2 * i} 0 R".encode() for i in range(pages)]
    font_id = 3 + 2 * pages
    objs.append((1, b"<< /Type /Catalog /Pages 2 0 R >>"))
    objs.append((2, b"<< /Type /Pages /Kids [" + b" ".join(kids) + b"] /Count "
                 + str(pages).encode() + b" >>"))
    for i in range(pages):
        pid, cid = 3 + 2 * i, 4 + 2 * i
        objs.append((pid, (f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
                           f"/Contents {cid} 0 R /Resources << /Font << /F1 {font_id} 0 R >> >> >>").encode()))
        stream = f"BT /F1 24 Tf 60 780 Td (Page {i + 1}) Tj ET".encode()
        objs.append((cid, b"<< /Length " + str(len(stream)).encode()
                     + b" >>\nstream\n" + stream + b"\nendstream"))
    objs.append((font_id, b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"))
    out = bytearray(b"%PDF-1.4\n")
    offsets = {}
    for num, body in objs:
        offsets[num] = len(out)
        out += f"{num} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    n = max(offsets) + 1
    out += f"xref\n0 {n}\n".encode() + b"0000000000 65535 f \n"
    for num in sorted(offsets):
        out += f"{offsets[num]:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {n} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n".encode()
    return bytes(out)


def make_demo_epub() -> bytes:
    """自造长章 EPUB（stored zip，无压缩——epub 插件解析器宽容但 mimetype 须首条）。
    单章 300 段保证在手机视口内可滚（mock 演示书首章不足一屏会让点按播放秒停假红）。"""
    import io
    import zipfile

    para = "这一段正文文字用于把章节撑到足够长，触屏点按播放需要可滚动的页面才能展现效果。"
    ch1 = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head>'
        "<body><h2>第一章 长夜</h2>"
        + "".join(f"<p>{para}</p>" for _ in range(300))
        + "</body></html>"
    )
    container = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" '
        'media-type="application/oebps-package+xml"/></rootfiles></container>'
    )
    opf = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        "<dc:identifier id=\"uid\">urn:uuid:tap-epub</dc:identifier>"
        "<dc:title>点按测试</dc:title><dc:language>zh</dc:language></metadata>"
        '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
        '<item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>'
        '<spine><itemref idref="c1"/></spine></package>'
    )
    nav = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">'
        "<head><title>目录</title></head><body><nav epub:type=\"toc\"><ol>"
        '<li><a href="ch1.xhtml">第一章 长夜</a></li></ol></nav></body></html>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        for name, text in (
            ("META-INF/container.xml", container),
            ("OEBPS/content.opf", opf),
            ("OEBPS/nav.xhtml", nav),
            ("OEBPS/ch1.xhtml", ch1),
        ):
            z.writestr(name, text, compress_type=zipfile.ZIP_STORED)
    return buf.getvalue()


VIDEO_B64 = base64.b64encode(open("/tmp/r4e-fixtures/tap.webm", "rb").read()).decode()
# 夹具生成（/tmp 清理后重造；需带 libvpx 的 ffmpeg，系统 ffmpeg 缺编解码器时可用
# imageio-ffmpeg 自带的：uv run --with imageio-ffmpeg python3 -c "import imageio_ffmpeg,subprocess;
# subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(),'-y','-f','lavfi','-i',
# 'testsrc=duration=12:size=320x240:rate=10','-c:v','libvpx','/tmp/r4e-fixtures/tap.webm'])"
# 注意时长 ≥12s：T13/T14 两次点按往返要落在视频时长内（过短会播完致再点按=▶ 的假失败）

with sync_playwright() as p:
    # 合成的 TouchEvent 非可信事件，视频 play() 需放开自动播放策略才能出播放态
    browser = p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])

    # ================================================================
    # 上下文：iPhone 竖屏（移动布局 + 触屏，hover:none 媒体查询生效）
    # ================================================================
    page, errors = mobile_page(browser)

    # ---------- ① 抽屉子菜单递归平铺 + 图片滚屏方向真实生效 ----------
    PNG_B64 = (
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVR4nGP8z8DwnwEPYMInOX"
        "wUAAD2zwxhNze/ugAAAABJRU5ErkJggg=="
    )
    page.evaluate("([n, d]) => window.__RB_MOCK_SETFILE__(n, d)", ["插画.png", PNG_B64])
    page.evaluate(DROP_JS, "插画.png")
    page.wait_for_selector(".imgv-stage")
    page.wait_for_timeout(600)
    check("T1 打开图片：默认方向从上向下（dir-down）",
          page.eval_on_selector(".imgv-strip", "e => e.className") == "imgv-strip dir-down",
          page.eval_on_selector(".imgv-strip", "e => e.className"))

    drawer_open(page, "插件")
    rows = drawer_rows(page)
    texts = drawer_texts(page)
    check("T2 「滚动方向」渲染为手风琴分组头（8ea4d6f 二级展开，非死行）",
          any("drawer-group" in r["cls"] and r["text"] == "滚动方向" for r in rows),
          texts)
    # 手风琴展开=真触屏路径（此前 drawer_click_row 点的是 DOM 隐藏行，手指点不到）：
    # 「滚动方向」组嵌在「图片查看」组内——先展开外层，再点内层组头，三条方向条目真实
    # 可见（offsetParent 非空：祖先 display:none 时为 null）
    check("T2b 两级手风琴点开「图片查看→滚动方向」（三条方向条目真实可见）",
          page.evaluate(
              """() => {
                  const head = (t) => [...document.querySelectorAll('#drawer-body .drawer-group')]
                      .find(x => x.textContent.includes(t));
                  const outer = head('图片查看');
                  if (!outer) return false;
                  outer.click();
                  const h = head('滚动方向');
                  if (!h) return false;
                  h.click();
                  const b = h.nextElementSibling;
                  if (!b || !b.classList.contains('drawer-group-body')
                      || b.classList.contains('hidden')) return {step: 'body', b: !!b};
                  const rows = [...b.querySelectorAll('.dropdown-item')];
                  return rows.length === 3 && rows.every(r => r.offsetParent !== null);
              }""",
          ))
    check("T3 二级子条目齐（从上向下/从左至右/从右至左）",
          all(t in texts for t in ("从上向下", "从左至右", "从右至左")), texts)
    check("T4 其余二级组齐（幻灯间隔/滚屏速度/默认倍速/播放窗口）",
          all(t in texts for t in ("幻灯间隔", "滚屏速度", "默认倍速", "播放窗口")), texts)
    check("T5 二级子条目值齐（10 秒/400 像素/秒）",
          all(t in texts for t in ("10 秒", "400 像素/秒")), texts)

    check("T6 点「从左至右」行存在且可点", drawer_click_row(page, "从左至右"))
    page.wait_for_timeout(500)
    check("T7 动作真实生效：胶片带切 dir-ltr + 抽屉已收",
          page.eval_on_selector(".imgv-strip", "e => e.className") == "imgv-strip dir-ltr"
          and page.evaluate("() => document.getElementById('menu-drawer').classList.contains('hidden')"),
          page.eval_on_selector(".imgv-strip", "e => e.className"))

    # 抽屉「滚屏速度」行真实落值（票 20 复检：只点测过方向，速度行同样验证）
    drawer_open(page, "插件")
    check("T7b 点「400 像素/秒」行存在且可点", drawer_click_row(page, "400 像素/秒"))
    page.wait_for_timeout(400)
    check("T7c 图片滚屏速度落到顶栏输入框（400）",
          page.eval_on_selector(".imgv-speed", "e => e.value") == "400",
          page.eval_on_selector(".imgv-speed", "e => e.value"))

    # 阅读菜单「加速」映射到图片滚屏速度（+50：400 → 450，票 20 复检）
    drawer_open(page, "阅读")
    check("T7d 阅读tab「加速」行可点", drawer_click_row(page, "加速"))
    page.wait_for_timeout(400)
    check("T7e 加速作用于图片滚屏速度（450）",
          page.eval_on_selector(".imgv-speed", "e => e.value") == "450",
          page.eval_on_selector(".imgv-speed", "e => e.value"))

    # ---------- ② 图片画面点按 = 播放/停止（双击缩放优先不触发） ----------
    r = page.eval_on_selector(
        ".imgv-stage",
        """e => { const b = e.getBoundingClientRect();
             return {x: b.x + b.width / 2, y: b.y + b.height / 2}; }""",
    )
    check("T8 初始未播放（状态栏=查看图片）", status_display(page) == "查看图片", status_display(page))
    tap(page, ".imgv-stage", r["x"], r["y"])
    page.wait_for_timeout(600)  # 350ms 双击判定窗 + 状态同步
    check("T9 单击后开始播放（滚屏·从左至右）",
          "滚屏" in status_display(page), status_display(page))
    tap(page, ".imgv-stage", r["x"], r["y"])
    page.wait_for_timeout(600)
    check("T10 再单击停止（查看图片）", status_display(page) == "查看图片", status_display(page))
    # 双击：第一次点按的播放延时被撤销，只缩放
    tap(page, ".imgv-stage", r["x"], r["y"])
    page.wait_for_timeout(120)
    tap(page, ".imgv-stage", r["x"], r["y"])
    page.wait_for_timeout(600)
    check("T11 双击不触发播放（缩放优先，仍=查看图片）",
          status_display(page) == "查看图片", status_display(page))

    # ---------- ③ 视频画面点按 = 播放/暂停 ----------
    page.click('button[data-act="close"]')  # 关图片视图回文本
    page.wait_for_timeout(300)
    page.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)", ["点按.webm", "data:video/webm;base64," + VIDEO_B64]
    )
    page.evaluate(DROP_JS, "点按.webm")
    page.wait_for_selector(".vv-stage")
    page.wait_for_timeout(1500)  # 等元数据 + 自动播放
    playing = lambda: page.eval_on_selector(
        'button[data-act="play"]', "e => e.querySelector('use')?.getAttribute('href') ?? ''"
    )  # #24 起播放按钮是 SVG 图标，以 use href 判播放态（#i-pause=播放中，#i-play=暂停）
    check("T12 打开视频自动播放（i-pause）", playing() == "#i-pause", playing())
    rv = page.eval_on_selector(
        ".vv-stage",
        """e => { const b = e.getBoundingClientRect();
             return {x: b.x + b.width / 2, y: b.y + b.height / 2}; }""",
    )
    tap(page, ".vv-stage", rv["x"], rv["y"])
    page.wait_for_timeout(400)
    check("T13 点按画面暂停（i-play）", playing() == "#i-play", playing())
    tap(page, ".vv-stage", rv["x"], rv["y"])
    page.wait_for_timeout(400)
    check("T14 再点按继续（i-pause）", playing() == "#i-pause", playing())

    # ---------- ④ 触屏沉浸：插件条/媒体坞同样滑出 + 热区轻点呼出 ----------
    page.click('button[data-act="fs"]')
    page.wait_for_timeout(600)
    check("T15 视频视图进入沉浸（fs-immersive）",
          page.evaluate("() => document.body.classList.contains('fs-immersive')"))
    dock = page.evaluate(
        """() => { const d = document.getElementById('media-dock');
             const c = getComputedStyle(d); const b = d.getBoundingClientRect();
             return {pos: c.position, top: b.y, bottom: b.bottom, h: innerHeight,
                     hidden: d.classList.contains('hidden')}; }"""
    )
    # 横屏体验优化：触屏沉浸下媒体坞与桌面一致滑出（此前特意常显钉底的补丁已撤）
    check("T16 媒体坞触屏沉浸下滑出画面（不再常显钉底）",
          dock["pos"] == "fixed" and dock["top"] >= dock["h"] and dock["bottom"] >= dock["h"], dock)
    hz = page.evaluate(
        """() => { const z = document.querySelector('.fs-hotzone-top');
             return {display: getComputedStyle(z).display, h: z.offsetHeight}; }"""
    )
    check("T18 触屏热区不再被禁用且加宽到 28px（指腹可点）",
          hz["display"] == "block" and hz["h"] == 28, hz)
    page.mouse.click(195, 3)  # 轻点顶缘
    page.wait_for_timeout(300)
    check("T19 热区轻点呼出顶栏（show-top + 顶条滑入）",
          page.evaluate("() => document.body.classList.contains('show-top')")
          and page.evaluate(
              "() => getComputedStyle(document.getElementById('mobile-topbar')).transform"
          ) in ("none", "matrix(1, 0, 0, 1, 0, 0)"))
    page.wait_for_timeout(2800)  # TOUCH_HIDE_DELAY 2500 + 余量
    check("T20 呼出后自动收回（show-top 清除）",
          not page.evaluate("() => document.body.classList.contains('show-top')"))
    # 轻点下缘：媒体坞随状态栏一并呼出（show-bottom）
    page.mouse.click(195, 843)  # 竖屏 390×844：底缘 28px 条带
    page.wait_for_timeout(300)
    check("T20b 轻点下缘呼出底栏（媒体坞滑入；移动端贴底接管 bottom=视口底，故取 ≤）",
          page.evaluate("() => document.body.classList.contains('show-bottom')")
          and page.evaluate(
              "() => document.getElementById('media-dock').getBoundingClientRect().bottom <= innerHeight"
          ), None)
    # 模拟刘海机安全区（桌面 env() 恒 0，改写 :root 变量）：竖屏 59/34——
    # 回归 2026-11-30 探针定案：标签栏滑出漏算安全区整条残留刘海下；媒体坞滑入位
    # bottom=24px 是桌面玻璃高度，移动端玻璃实际 54px，滑杆 100% 藏进玻璃后。
    # 修复=滑出补偿含 --safe-top + 沉浸坞贴底接管（z 410>玻璃 400）。
    page.evaluate(
        "() => { const s = document.documentElement.style;"
        " s.setProperty('--safe-top','59px'); s.setProperty('--safe-bottom','34px'); }"
    )
    page.mouse.click(195, 843)  # 再呼出底缘（上一次呼出可能已过 2500ms 自动收回）
    page.wait_for_timeout(300)
    dock2 = page.evaluate(
        """() => { const d = document.getElementById('media-dock');
             const b = d.getBoundingClientRect();
             const e = d.querySelector('.md-progress');
             let hit = false;
             if (e) { const hb = e.getBoundingClientRect();
               const el = document.elementFromPoint(hb.left + hb.width / 2, hb.top + hb.height / 2);
               hit = !!el && (el === e || e.contains(el)); }
             const tb = document.getElementById('tab-bar').getBoundingClientRect();
             return { bottom: b.bottom, ih: innerHeight, hit, tabBottom: tb.bottom, tabH: tb.height }; }"""
    )
    check("T20c 模拟刘海：坞贴底接管（bottom=视口底）",
          abs(dock2["bottom"] - dock2["ih"]) < 1, dock2)
    check("T20d 模拟刘海：进度滑杆可点中（画在玻璃上层，elementFromPoint 命中滑杆）",
          dock2["hit"] is True, dock2)
    check("T20e 模拟刘海：标签栏全隐（滑出含安全区补偿，且非 display:none 假绿）",
          dock2["tabBottom"] <= 0.5 and dock2["tabH"] > 0, dock2)
    # 轻点顶缘呼出顶条：插件条与顶条同落顶带但被顶条盖住（顶条 z-400 > 宿主容器 z-300，
    # 桌面沉浸同款层序）——触屏插件视图的沉浸出口改走汉堡抽屉（与文字视图一致；
    # 曾依赖常显插件条 ⛶，已随「沉浸即藏」统一），此前的顶缘让位热区规则随之撤销
    page.mouse.click(195, 3)
    page.wait_for_timeout(300)
    drawer_open(page, "视图")
    check("T21 抽屉「全屏阅读」退出沉浸（插件视图触屏出口）",
          drawer_click_row(page, "全屏阅读"))
    page.wait_for_timeout(600)
    check("T21b 沉浸已退出",
          not page.evaluate("() => document.body.classList.contains('fs-immersive')"))

    # ---------- ⑤ 文字视图沉浸触屏出口（此前零出口的陷阱场景） ----------
    page.click('button[data-act="close"]')  # 关视频视图，回到文字（双击出口仅文字视图）
    page.wait_for_timeout(400)
    # 手势要求有打开的文件（gestureYields 让路口径）：塞一个真实 txt 并打开
    page.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
        ["双击.txt", "data:text/plain;base64," + base64.b64encode("双击退出全屏的测试文本。".encode()).decode()],
    )
    page.evaluate(DROP_JS, "双击.txt")
    page.wait_for_timeout(600)
    drawer_open(page, "视图")
    check("T22 抽屉「全屏阅读」进入沉浸", drawer_click_row(page, "全屏阅读"))
    page.wait_for_timeout(600)
    check("T23 文字视图沉浸生效",
          page.evaluate("() => document.body.classList.contains('fs-immersive')"))
    # 双击任意处退出（票 20 复检：边缘难点中，换不限位置的出口；文字视图专属）
    rc = page.evaluate(
        """() => { const b = document.getElementById('reader-content').getBoundingClientRect();
             return {x: b.x + b.width / 2, y: b.y + b.height / 2}; }"""
    )
    tap(page, "#reader-content", rc["x"], rc["y"])
    page.wait_for_timeout(120)
    tap(page, "#reader-content", rc["x"], rc["y"])
    page.wait_for_timeout(700)
    check("T23b 双击退出沉浸（不限位置）",
          not page.evaluate("() => document.body.classList.contains('fs-immersive')"))
    # 重新进入走热区路径
    drawer_open(page, "视图")
    drawer_click_row(page, "全屏阅读")
    page.wait_for_timeout(600)
    page.mouse.click(195, 3)  # 轻点顶缘（pointerdown 通道）
    page.wait_for_timeout(300)
    check("T24 热区轻点呼出顶栏（顶条滑入、汉堡可达）",
          page.evaluate("() => document.body.classList.contains('show-top')")
          and page.evaluate(
              "() => getComputedStyle(document.getElementById('mobile-topbar')).transform"
          ) in ("none", "matrix(1, 0, 0, 1, 0, 0)"))
    page.click("#btn-hamburger")
    page.wait_for_selector("#menu-drawer:not(.hidden)")
    check("T25 抽屉「全屏阅读」退出沉浸", drawer_click_row(page, "全屏阅读"))
    page.wait_for_timeout(600)
    check("T26 沉浸已退出（抽屉行点击即收）",
          not page.evaluate("() => document.body.classList.contains('fs-immersive')")
          and page.evaluate("() => document.getElementById('menu-drawer').classList.contains('hidden')"))

    # ---------- ⑥ PDF 阅读区点按 = 滚屏开/停（文档类插件自管点按：宿主 touch.ts 对插件视图整体让路） ----------
    page.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
        ["点按.pdf", "data:application/pdf;base64," + base64.b64encode(make_demo_pdf(5)).decode()],
    )
    page.evaluate(DROP_JS, "点按.pdf")
    page.wait_for_selector(".rbpdf-scroll")
    page.wait_for_timeout(1500)  # 等解析 + 首屏页渲染
    rp = page.eval_on_selector(
        ".rbpdf-scroll",
        """e => { const b = e.getBoundingClientRect();
             return {x: b.x + b.width / 2, y: b.y + b.height / 2}; }""",
    )
    check("T28 打开 PDF：初始未滚屏（显示: -）", status_display(page) == "-", status_display(page))
    tap(page, ".rbpdf-scroll", rp["x"], rp["y"])
    page.wait_for_timeout(400)
    check("T29 点按阅读区开始滚屏（滚屏中 + 播放键高亮）",
          status_display(page) == "滚屏中"
          and page.evaluate("() => document.getElementById('btn-scroll').classList.contains('active')"),
          status_display(page))
    tap(page, ".rbpdf-scroll", rp["x"], rp["y"])
    page.wait_for_timeout(400)
    check("T30 再点按停止（显示: -）", status_display(page) == "-", status_display(page))
    # 快滑（位移越阈值）= 原生滚动，不成点按不触发
    touch(page, ".rbpdf-scroll", "start", [[rp["x"], rp["y"]]])
    for dy in (4, 12, 30, 60):
        touch(page, ".rbpdf-scroll", "move", [[rp["x"], rp["y"] + dy]])
    touch(page, ".rbpdf-scroll", "end", [[rp["x"], rp["y"] + 60]])
    page.wait_for_timeout(400)
    check("T31 快滑不触发滚屏（原生滚动让路）", status_display(page) == "-", status_display(page))

    # ---------- ⑦ EPUB / Markdown 同款点按（_shared attachTapPlayback 单一实现） ----------
    # EPUB 夹具：自造 stored zip（mock 演示书按章渲染、首章不足一屏，autoscroll 秒到末尾
    # 自停会假红——夹具必须可滚）
    page.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
        ["点按.epub", "data:application/epub+zip;base64," + base64.b64encode(make_demo_epub()).decode()],
    )
    page.evaluate(DROP_JS, "点按.epub")
    page.wait_for_selector(".rbepub-scroll")
    page.wait_for_timeout(1000)  # 章节解析 + 渲染
    re_ = page.eval_on_selector(
        ".rbepub-scroll",
        """e => { const b = e.getBoundingClientRect();
             return {x: b.x + b.width / 2, y: b.y + b.height / 2}; }""",
    )
    check("T32 EPUB 初始未滚屏（显示: -）", status_display(page) == "-", status_display(page))
    tap(page, ".rbepub-scroll", re_["x"], re_["y"])
    page.wait_for_timeout(400)
    check("T33 EPUB 点按正文开始滚屏（滚屏中 + 播放键高亮）",
          status_display(page) == "滚屏中"
          and page.evaluate("() => document.getElementById('btn-scroll').classList.contains('active')"),
          status_display(page))
    tap(page, ".rbepub-scroll", re_["x"], re_["y"])
    page.wait_for_timeout(400)
    check("T34 EPUB 再点按停止（显示: -）", status_display(page) == "-", status_display(page))

    # Markdown 自定义夹具带链接：正文点按=开关，链接行点按让路原生点击不触发。
    # 正文足够长（可滚）——短文档 autoscroll 秒到末尾自停会假红
    MD_BODY = "\n\n".join(
        f"第{n}段：这一段正文文字用于撑高页面，让滚屏播放有路可走，点按正文区域应当切换播放状态。"
        for n in range(1, 100)
    )
    MD_B64 = base64.b64encode(
        ("# 点按测试\n\n这是开篇一段。[跳转](#点按测试)\n\n" + MD_BODY + "\n").encode()
    ).decode()
    page.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
        ["点按.md", "data:text/markdown;base64," + MD_B64],
    )
    page.evaluate(DROP_JS, "点按.md")
    page.wait_for_selector(".rbmd-scroll")
    page.wait_for_timeout(600)
    rm = page.eval_on_selector(
        ".rbmd-scroll",
        """e => { const b = e.getBoundingClientRect();
             return {x: b.x + b.width / 2, y: b.y + b.height / 2}; }""",
    )
    tap(page, ".rbmd-scroll", rm["x"], rm["y"])
    page.wait_for_timeout(400)
    check("T35 Markdown 点按正文开始滚屏（滚屏中）", status_display(page) == "滚屏中", status_display(page))
    tap(page, ".rbmd-scroll", rm["x"], rm["y"])
    page.wait_for_timeout(400)
    check("T36 Markdown 再点按停止（显示: -）", status_display(page) == "-", status_display(page))
    ra = page.eval_on_selector(
        ".rbmd-body a",
        """e => { const b = e.getBoundingClientRect();
             return {x: b.x + b.width / 2, y: b.y + b.height / 2}; }""",
    )
    tap(page, ".rbmd-body a", ra["x"], ra["y"])
    page.wait_for_timeout(400)
    check("T37 链接行点按不触发滚屏（交互元素让路原生点击）",
          status_display(page) == "-", status_display(page))

    check("T27 移动上下文零页面错误", not errors, errors)

    # ================================================================
    # 桌面回归守卫：热区保持纯 hover 语义，click 通道不生效
    # ================================================================
    ctx2 = browser.new_context(viewport={"width": 1000, "height": 700})
    page2 = ctx2.new_page()
    page2.set_default_timeout(8000)
    page2.goto(URL)
    page2.wait_for_selector("#btn-open")
    page2.wait_for_timeout(1200)
    page2.keyboard.press("F11")
    page2.wait_for_timeout(400)
    check("D1 桌面进入沉浸", page2.evaluate("() => document.body.classList.contains('fs-immersive')"))
    page2.mouse.move(500, 3)  # 鼠标碰顶边
    page2.wait_for_timeout(300)
    check("D2 桌面 hover 呼出仍工作",
          page2.evaluate("() => document.body.classList.contains('show-top')"))
    page2.mouse.move(500, 350)  # 移开
    page2.wait_for_timeout(1400)  # HIDE_DELAY 800ms（2026-12-01 瞄准修正放宽）+ 过渡 180ms + 余量
    check("D3 桌面移开自动收回（延时语义不变）",
          not page2.evaluate("() => document.body.classList.contains('show-top')"))
    page2.keyboard.press("Escape")
    page2.wait_for_timeout(400)
    check("D4 Esc 退出沉浸",
          not page2.evaluate("() => document.body.classList.contains('fs-immersive')"))
    # 桌面零变化：PDF 点按播放仅触屏挂载（platform-touch 门控），鼠标点阅读区不滚屏
    page2.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
        ["桌面.pdf", "data:application/pdf;base64," + base64.b64encode(make_demo_pdf(3)).decode()],
    )
    page2.evaluate(DROP_JS, "桌面.pdf")
    page2.wait_for_selector(".rbpdf-scroll")
    page2.wait_for_timeout(1200)
    rd = page2.eval_on_selector(
        ".rbpdf-scroll",
        """e => { const b = e.getBoundingClientRect();
             return {x: b.x + b.width / 2, y: b.y + b.height / 2}; }""",
    )
    tap(page2, ".rbpdf-scroll", rd["x"], rd["y"])
    page2.wait_for_timeout(400)
    check("D5 桌面合成点按不触发滚屏（触屏门控零变化）",
          page2.evaluate("() => document.getElementById('status-display')?.textContent") == "-",
          page2.evaluate("() => document.getElementById('status-display')?.textContent"))

    browser.close()

n_pass = sum(results)
print(f"\n{n_pass}/{len(results)} PASS")
sys.exit(0 if n_pass == len(results) else 1)
