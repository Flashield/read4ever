#!/usr/bin/env python3
"""移动布局与汉堡菜单抽屉（票 16）—— 浏览器验收。用法：先起**全新**的 dev 服务器（见 README），
再 `python3 -I scripts/verify/verify_mobile_layout.py`。全部 PASS 退出码 0。

覆盖（6 接缝）：①断点=尺寸双条件矩阵（D7）；②抽屉桌面专属项过滤（D8，含桌面专属组整组消失）；
③欢迎文案按平台；④抽屉交互（开/组切换/执行即收/✕/Esc/分组手风琴二级展开：分组行展开收起、
同层独占、切标签页重置）；⑤移动布局要素
（菜单栏隐/合并顶条/浮层状态栏/面板全屏 overlay/输入框≥16px/overscroll/margin 清零）；
⑥横屏自动全屏联动（播放中转横屏自动进、手动退出防拉锯、回竖屏还原）。
横屏体验优化（2026-11-30）：顶条+工具栏合并行 40px、六核心按钮移入、
状态栏浮层毛玻璃、插件条触屏沉浸也藏（另见 verify_ios_touch_fixes.py）。"""
import base64
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)

# mock 合成投放（与 verify_ios_touch_fixes.py 同款；单文件无多文件合并坑）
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

results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def menubar_display(page):
    return page.evaluate("() => getComputedStyle(document.getElementById('menu-bar')).display")


def layout_is_mobile(page):
    """布局范式观察点：桌面菜单栏 display:none 即移动布局（CSS 媒体查询唯一驱动，D3）"""
    return menubar_display(page) == "none"


def new_page(browser, w, h, ua=None):
    ctx = browser.new_context(viewport={"width": w, "height": h}, user_agent=ua)
    page = ctx.new_page()
    page.set_default_timeout(6000)
    page.goto(URL)
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1200)
    return page


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ===== 接缝①：断点矩阵（数值规则：宽≥768 且 高≥600 = 桌面，其余移动；2026-11-28 裁决 900→768）=====
    cases = [
        ("M1 iPhone 竖屏 390×844 = 移动", 390, 844, None, True),
        ("M1b iPhone 横屏 844×390 = 移动（高<600 拦住）", 844, 390, None, True),
        ("M2 边界 768×600 = 桌面（双条件含等号）", 768, 600, None, False),
        ("M3 宽差一像素 767×600 = 移动", 767, 600, None, True),
        ("M4 高差一像素 1000×599 = 移动", 1000, 599, None, True),
        ("M6 iPad 横屏 1024×768 = 桌面（UA 是 iOS 但尺寸管布局）", 1024, 768, MOBILE_UA, False),
        ("M7 iPad Pro 11 竖屏 834×1194 = 桌面（裁决后全 iPad 全方向桌面）", 834, 1194, MOBILE_UA, False),
        ("M7b iPad mini 竖屏 768×1024 = 桌面", 768, 1024, MOBILE_UA, False),
        ("M8 桌面默认 1000×700 = 桌面", 1000, 700, None, False),
    ]
    for name, w, h, ua, want_mobile in cases:
        page = new_page(browser, w, h, ua)
        got_mobile = layout_is_mobile(page)
        check(name, got_mobile == want_mobile, f"menu-bar display={menubar_display(page)}")
        page.context.close()

    # ===== 接缝⑤：移动布局要素 =====
    def vis(page, sel):
        # 穿透祖先 display:none（computed display 不反映祖先隐藏，用布局矩形判断）
        return page.evaluate(
            "(s) => { const e = document.querySelector(s); if (!e) return false;"
            " const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }",
            sel,
        )

    def fs(page, sel):
        return page.evaluate(
            "(s) => getComputedStyle(document.querySelector(s)).fontSize", sel
        )

    def rect(page, sel):
        return page.evaluate(
            "(s) => { const r = document.querySelector(s).getBoundingClientRect();"
            " return { x: r.x, y: r.y, w: r.width, h: r.height }; }",
            sel,
        )

    page = new_page(browser, 390, 844, MOBILE_UA)
    hide_on_mobile = ["#btn-smb", "#btn-page-mode", "#btn-keyword", "#btn-bookmark-list",
                      "#btn-bookshelf", "#btn-history", "#btn-reorder", "#btn-simp-trad",
                      "#btn-dual-page", "#btn-on-top", "#btn-hide",
                      "#btn-folder", "#btn-prev-file", "#btn-next-file", "#file-info"]
    keep_on_mobile = ["#btn-open", "#btn-scroll", "#speed-label", "#btn-find",
                      "#btn-bookmark", "#btn-fullscreen"]
    check("L1 桌面专属/抽屉可达/手势可达按钮隐藏", all(not vis(page, s) for s in hide_on_mobile),
          str([s for s in hide_on_mobile if vis(page, s)]))
    check("L2 合并行六核心按钮保留", all(vis(page, s) for s in keep_on_mobile),
          str([s for s in keep_on_mobile if not vis(page, s)]))
    tb = rect(page, "#mobile-topbar")
    tb_scrollw = page.evaluate("() => document.getElementById('mobile-topbar').scrollWidth")
    check("L3 合并顶条无横向溢出", tb["w"] >= tb_scrollw, f"rect={tb} scrollW={tb_scrollw}")

    # 合并行（横屏体验优化）：按钮真在顶条内（移动复用非复制）、速度紧凑文案
    in_bar = page.evaluate(
        """() => ['btn-open','btn-scroll','speed-label','btn-find','btn-bookmark','btn-fullscreen']
             .map((s) => document.getElementById(s)?.parentElement?.id === 'mobile-topbar')"""
    )
    check("L12 六核心按钮移入顶条（DOM 移动复用）", all(in_bar), str(in_bar))
    sp = page.inner_text("#speed-label")
    sp_ico = page.eval_on_selector("#speed-label", "e => e.querySelector('use')?.getAttribute('href') ?? ''")
    check("L17 速度标签顶条内紧凑文案（zap 图标+数值）", sp_ico == "#i-zap" and sp.strip().isdigit(), f"{sp_ico} {sp!r}")

    # 状态栏浮层毛玻璃（横屏体验优化）：fixed 贴底 + blur + 删「文件:」+ 阅读区到屏幕底
    sb_pos = page.evaluate("() => getComputedStyle(document.getElementById('status-bar')).position")
    blur = page.evaluate("() => getComputedStyle(document.getElementById('status-bar')).backdropFilter")
    sb = rect(page, "#status-bar")
    rc = rect(page, "#reader-container")
    check("L13 状态栏浮层 fixed 贴底", sb_pos == "fixed" and sb["y"] + sb["h"] >= 843, f"pos={sb_pos} rect={sb}")
    check("L14 状态栏毛玻璃 blur", "blur" in blur, blur)
    check("L15 「文件:」移动端隐藏", not vis(page, "#status-file"), None)
    check("L16 阅读区延伸到屏幕底（省状态栏槽）", abs(rc["y"] + rc["h"] - 844) < 1, str(rc))

    # 输入框 ≥16px（防 iOS 聚焦缩放）
    for sel in ["#find-input", "#bookmark-desc", "#folder-filter"]:
        check(f"L4 输入框≥16px {sel}", float(fs(page, sel).rstrip("px")) >= 16, fs(page, sel))

    # overscroll 收敛
    ob_reader = page.evaluate("() => getComputedStyle(document.querySelector('.reader-content')).overscrollBehavior")
    ob_body = page.evaluate("() => getComputedStyle(document.body).overscrollBehavior")
    check("L5 阅读区 overscroll contain", ob_reader == "contain", ob_reader)
    check("L6 body overscroll none", ob_body == "none", ob_body)

    # 右面板全屏 overlay：打开书签面板 → 铺满视口、阅读区 margin 清零
    page.evaluate("() => document.dispatchEvent(new CustomEvent('rb-open-panel', { detail: 'bookmark-panel' }))")
    page.wait_for_timeout(300)
    r = rect(page, "#bookmark-panel")
    check("L7 右面板全屏 overlay（铺满视口）",
          r["x"] == 0 and r["y"] == 0 and r["w"] == 390 and r["h"] == 844, str(r))
    mr = page.evaluate("() => getComputedStyle(document.getElementById('reader-container')).marginRight")
    check("L8 panel-open 阅读区 margin 清零", mr == "0px", mr)
    page.evaluate("() => document.dispatchEvent(new CustomEvent('rb-escape'))")
    page.wait_for_timeout(200)

    # 左侧文件夹栏全屏 overlay
    page.evaluate("() => import('/src/folder.ts').then((m) => m.openFolderPanel())")
    page.wait_for_timeout(600)
    r = rect(page, "#folder-panel")
    check("L9 文件夹栏全屏 overlay", r["x"] == 0 and r["y"] == 0 and r["w"] == 390 and r["h"] == 844, str(r))
    ml = page.evaluate("() => getComputedStyle(document.getElementById('reader-container')).marginLeft")
    check("L10 folder-open 阅读区 margin 清零", ml == "0px", ml)
    # 面板头不进刘海：样式表须真实声明 safe-area padding（全屏 overlay 直达屏幕边缘）
    header_rule = page.evaluate("""() => {
      for (const sh of document.styleSheets) {
        let rules; try { rules = sh.cssRules } catch { continue }
        const walk = (rs) => { for (const r of rs) {
          // 先判样式规则再递归：新版 Chromium 所有 CSSRule 都挂空 cssRules（真值）
          if (r.selectorText && r.style) {
            if (r.selectorText === '.side-panel .panel-header'
                && (r.style.paddingTop || '').includes('env(safe-area-inset-top)')) return r.style.paddingTop;
          }
          if (r.cssRules && r.cssRules.length) { const hit = walk(r.cssRules); if (hit) return hit; }
        }; return null }
        const hit = walk(rules);
        if (hit) return hit;
      }
      return null;
    }""")
    check("L11 面板头声明安全区 padding", header_rule is not None, header_rule)
    page.evaluate("() => document.dispatchEvent(new CustomEvent('rb-escape'))")
    page.context.close()

    # 桌面回归：同存档下桌面布局一切如旧
    page = new_page(browser, 1000, 700)
    check("D10 桌面菜单栏在", not layout_is_mobile(page))
    check("D11 桌面工具栏按钮全在", all(vis(page, s) for s in hide_on_mobile),
          str([s for s in hide_on_mobile if not vis(page, s)]))
    check("D12 桌面输入框保持 13px", fs(page, "#find-input") == "13px", fs(page, "#find-input"))
    page.evaluate("() => document.dispatchEvent(new CustomEvent('rb-open-panel', { detail: 'bookmark-panel' }))")
    page.wait_for_timeout(300)
    mr = page.evaluate("() => getComputedStyle(document.getElementById('reader-container')).marginRight")
    check("D13 桌面 panel-open margin 让位不变", mr == "300px", mr)
    r = rect(page, "#bookmark-panel")
    check("D14 桌面右面板仍是 300px 侧栏", r["w"] == 300 and r["x"] == 700, str(r))
    page.context.close()

    # ===== 接缝④：紧凑顶条与汉堡全屏抽屉（D8）=====
    def drawer_open(page):
        return page.evaluate(
            "() => { const d = document.getElementById('menu-drawer');"
            " return d && !d.classList.contains('hidden'); }"
        )

    page = new_page(browser, 390, 844, MOBILE_UA)
    check("M20 移动端紧凑顶条可见", vis(page, "#mobile-topbar"), None)
    check("M21 汉堡按钮可见", vis(page, "#btn-hamburger"), None)
    tb_r = rect(page, "#mobile-topbar")
    check("M22 顶条贴顶占首行", tb_r["y"] == 0 and tb_r["h"] <= 56 and tb_r["w"] == 390, str(tb_r))

    page.click("#btn-hamburger")
    # 等抽屉入场动画（视觉现代化一期 r4e-drawer-in 200ms）落定后再测矩形，避免采到中途态
    page.wait_for_timeout(400)
    check("M23 点汉堡开全屏抽屉", drawer_open(page), None)
    r = rect(page, "#menu-drawer")
    check("M24 抽屉铺满视口", r["x"] == 0 and r["y"] == 0 and r["w"] == 390 and r["h"] == 844, str(r))
    tab_n = page.evaluate("() => document.querySelectorAll('#drawer-tabs .drawer-tab').length")
    check("M25 六个菜单组标签", tab_n == 6, tab_n)
    page.click("#drawer-tabs .drawer-tab:nth-child(3)")  # 阅读
    page.wait_for_timeout(150)
    body_txt = page.inner_text("#drawer-body")
    check("M26 组切换渲染分组与一级条目",
          all(s in body_txt for s in ["跳转", "滚屏速度", "添加书签"]), body_txt[:80])
    check("M26b 组内条目收起不可见", "翻到下页" not in body_txt, body_txt[:80])
    ih = page.evaluate(
        "() => { const it = document.querySelector('#drawer-body .dropdown-item');"
        " return it ? it.getBoundingClientRect().height : 0; }")
    check("M30 抽屉条目触控目标足够高", ih >= 36, ih)

    # 分组手风琴（对应桌面子菜单）：分组行展开/收起，同层独占，切组标签重置
    def group_hidden(page, label):
        return page.evaluate(
            """(label) => { const h = [...document.querySelectorAll('#drawer-body .drawer-group')]
                   .find((e) => e.textContent.trim() === label);
                 return h ? h.nextElementSibling.classList.contains('hidden') : null; }""",
            label,
        )

    page.click("#drawer-body .drawer-group:has-text('跳转')")
    page.wait_for_timeout(150)
    body_txt = page.inner_text("#drawer-body")
    check("M31 展开分组见组内条目",
          "翻到下页" in body_txt and group_hidden(page, "跳转") is False, body_txt[:80])
    page.click("#drawer-body .drawer-group:has-text('滚屏速度')")
    page.wait_for_timeout(150)
    check("M32 同层独占（开新组自动收旧组）",
          group_hidden(page, "跳转") is True and group_hidden(page, "滚屏速度") is False, None)
    page.click("#drawer-tabs .drawer-tab:nth-child(2)")  # 视图
    page.wait_for_timeout(150)
    page.click("#drawer-tabs .drawer-tab:nth-child(3)")  # 回阅读
    page.wait_for_timeout(150)
    check("M33 切组标签重置全部收起", group_hidden(page, "滚屏速度") is True, None)
    page.click("#drawer-tabs .drawer-tab:nth-child(2)")  # 视图
    page.wait_for_timeout(150)
    page.click("#drawer-body .dropdown-item", timeout=2000)  # 首条 = 外观方案…
    page.wait_for_timeout(300)
    panel_open = page.evaluate("() => document.body.classList.contains('panel-open')")
    check("M27 点条目执行动作并收抽屉", (not drawer_open(page)) and panel_open,
          f"drawer_open={drawer_open(page)} panel_open={panel_open}")
    page.evaluate("() => document.dispatchEvent(new CustomEvent('rb-escape'))")
    page.wait_for_timeout(150)

    # 分组内条目执行动作并收抽屉（回归平铺时代「死行」家族：二级条目必须可选）
    page.click("#btn-hamburger")
    page.wait_for_timeout(200)
    page.click("#drawer-tabs .drawer-tab:nth-child(4)")  # 工具
    page.wait_for_timeout(150)
    page.click("#drawer-body .drawer-group:has-text('收藏与历史')")
    page.wait_for_timeout(150)
    page.click("#drawer-body .dropdown-item:has-text('历史记录…')")
    page.wait_for_timeout(300)
    panel_open = page.evaluate("() => document.body.classList.contains('panel-open')")
    check("M34 组内条目执行动作并收抽屉", (not drawer_open(page)) and panel_open,
          f"drawer_open={drawer_open(page)} panel_open={panel_open}")
    page.evaluate("() => document.dispatchEvent(new CustomEvent('rb-escape'))")
    page.wait_for_timeout(150)

    # Esc 与 ✕ 关闭
    page.click("#btn-hamburger")
    page.wait_for_timeout(150)
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)
    check("M28 Esc 关抽屉", not drawer_open(page), None)
    page.click("#btn-hamburger")
    page.wait_for_timeout(150)
    page.click("#drawer-close")
    page.wait_for_timeout(150)
    check("M29 ✕ 关抽屉", not drawer_open(page), None)
    page.context.close()

    # ===== 接缝⑥：横屏自动全屏联动（横屏体验优化）=====
    page = new_page(browser, 390, 844, MOBILE_UA)
    page.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
        ["横屏.txt", "data:text/plain;base64," + base64.b64encode("横屏自动全屏验收文本。".encode()).decode()],
    )
    page.evaluate(DROP_JS, "横屏.txt")
    page.wait_for_timeout(700)
    tabh = rect(page, "#tab-bar")
    check("X0 标签栏压缩到 28px", abs(tabh["h"] - 28) < 1, str(tabh))

    # 新设置默认开：抽屉 → 工具 → 设置…，勾选框应勾上
    page.click("#btn-hamburger")
    page.wait_for_timeout(200)
    page.click("#drawer-tabs .drawer-tab:nth-child(4)")  # 工具
    page.wait_for_timeout(150)
    page.click("#drawer-body .dropdown-item:has-text('设置…')")
    page.wait_for_timeout(300)
    chk = page.evaluate("() => { const el = document.getElementById('set-play-landscape-immersive'); return el ? el.checked : null; }")
    check("X9 横屏自动全屏设置默认开", chk is True, chk)
    page.keyboard.press("Escape")
    page.wait_for_timeout(150)

    # 竖屏播放：不自动全屏（顶条内播放按钮，顺带验证移动复用后绑定有效）
    page.click("#btn-scroll")
    page.wait_for_timeout(300)
    check("X1 播放进行中（滚屏）",
          page.evaluate("() => document.getElementById('btn-scroll').classList.contains('active')"), None)
    check("X2 竖屏播放不自动全屏",
          not page.evaluate("() => document.body.classList.contains('borderless')"), None)

    # 转横屏（播放中）：自动进入沉浸（复用无边框路径），顶条滑出
    page.set_viewport_size({"width": 844, "height": 390})
    page.wait_for_timeout(500)
    check("X3 横屏自动全屏（borderless+immersive）",
          page.evaluate("() => document.body.classList.contains('borderless')")
          and page.evaluate("() => document.body.classList.contains('fs-immersive')"), None)
    check("X4 顶条滑出（含六核心按钮整行隐藏）",
          page.evaluate("() => getComputedStyle(document.getElementById('mobile-topbar')).transform")
          not in ("none", "matrix(1, 0, 0, 1, 0, 0)"), None)

    # 手动退出（Esc=手动出口）：播放仍在 → 防拉锯，本轮横屏不再拉回
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    check("X5 手动退出沉浸",
          not page.evaluate("() => document.body.classList.contains('fs-immersive')"), None)
    page.wait_for_timeout(800)
    check("X6 防拉锯：播放中手动退出不再自动进入",
          not page.evaluate("() => document.body.classList.contains('fs-immersive')"), None)

    # 转竖屏再转横屏：防拉锯解除，重新自动进入；回竖屏联动退出还原
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(300)
    page.set_viewport_size({"width": 844, "height": 390})
    page.wait_for_timeout(500)
    check("X7 转竖屏再转横屏恢复自动进入",
          page.evaluate("() => document.body.classList.contains('fs-immersive')"), None)
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(500)
    check("X8 回竖屏自动还原",
          not page.evaluate("() => document.body.classList.contains('fs-immersive')")
          and not page.evaluate("() => document.body.classList.contains('borderless')"), None)
    page.context.close()

    # ===== 接缝⑦：沉浸滑出安全区补偿（2026-11-30 探针定案回归守卫）=====
    # 桌面浏览器 env() 恒 0：改写 :root 的 --safe-top/--safe-bottom 模拟刘海机
    # （iPhone 竖屏 59/34）。此前滑出位移漏算安全区，沉浸下标签栏整条卡在刘海下方。
    page = new_page(browser, 390, 844, MOBILE_UA)
    page.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
        ["安全区.txt", "data:text/plain;base64," + base64.b64encode("沉浸滑出安全区守卫。".encode()).decode()],
    )
    page.evaluate(DROP_JS, "安全区.txt")
    page.wait_for_timeout(700)
    page.evaluate(
        "() => { const s = document.documentElement.style;"
        " s.setProperty('--safe-top','59px'); s.setProperty('--safe-bottom','34px'); }"
    )
    page.click("#btn-fullscreen")
    # 点击后把鼠标挪到阅读区中央：滑出动画途中各栏会「路过」静止光标下，Chromium 对
    # 布局变化重发合成 mouseover → hover 通道判为顶边呼出 → show-top 粘连（桌面既有
    # 行为，鼠标移开 300ms 自动收回；触屏 hover:none 双通道全关不受影响）。
    # 移开 + 等收回（HIDE_DELAY 300ms + 过渡 180ms + 余量）再断言滑出终态。
    page.mouse.move(195, 420)
    page.wait_for_timeout(800)
    tb = rect(page, "#tab-bar")
    check("S1 模拟刘海沉浸：标签栏全隐（滑出含安全区补偿，且非 display:none 假绿）",
          tb["y"] + tb["h"] <= 0.5 and tb["h"] > 0, str(tb))
    tp = rect(page, "#mobile-topbar")
    check("S2 模拟刘海沉浸：顶条全隐", tp["y"] + tp["h"] <= 0.5 and tp["h"] > 0, str(tp))
    page.mouse.click(195, 843)  # 轻点下缘呼出
    page.wait_for_timeout(300)
    sb = rect(page, "#status-bar")
    check("S3 呼出的状态栏玻璃高度含安全区（≥文本+34）", sb["h"] >= 45, str(sb))
    dk = rect(page, "#media-dock")
    check("S3b 无媒体会话时坞仍隐藏（display:none，rect 全 0）", dk["h"] == 0 and dk["y"] == 0, str(dk))
    page.context.close()

    # S4/S5 桌面规则同源守卫：iPad 横屏桌面布局（inset-top≈24）走 #menu-bar/#toolbar/
    # #tab-bar 桌面滑出补偿——同一漏算家族，独立断言
    page = new_page(browser, 1000, 700)
    page.evaluate(
        "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
        ["桌面安全区.txt", "data:text/plain;base64," + base64.b64encode("桌面滑出安全区守卫。".encode()).decode()],
    )
    page.evaluate(DROP_JS, "桌面安全区.txt")
    page.wait_for_timeout(700)
    page.evaluate(
        "() => { const s = document.documentElement.style;"
        " s.setProperty('--safe-top','24px'); s.setProperty('--safe-bottom','20px'); }"
    )
    page.click("#btn-fullscreen")
    page.mouse.move(500, 350)  # 鼠标挪离顶带：同 S1 注，等 show-top 粘连自愈再断言
    page.wait_for_timeout(800)
    mb = rect(page, "#menu-bar")
    tw = rect(page, "#toolbar")
    tb2 = rect(page, "#tab-bar")
    check("S4 模拟 iPad 横屏沉浸：菜单栏全隐", mb["y"] + mb["h"] <= 0.5 and mb["h"] > 0, str(mb))
    check("S5 模拟 iPad 横屏沉浸：工具栏与标签栏全隐（滑出含安全区补偿）",
          tw["y"] + tw["h"] <= 0.5 and tb2["y"] + tb2["h"] <= 0.5 and tb2["h"] > 0, str(tw) + str(tb2))
    page.context.close()

    page = new_page(browser, 1000, 700)
    check("D15 桌面无顶条无汉堡", (not vis(page, "#mobile-topbar")) and (not vis(page, "#btn-hamburger")), None)
    check("D16 桌面抽屉不可见", not drawer_open(page), None)
    page.context.close()

    # ===== 接缝②：抽屉桌面专属项过滤（D8）=====
    page = new_page(browser, 390, 844, MOBILE_UA)
    page.click("#btn-hamburger")
    page.wait_for_timeout(200)
    page.click("#drawer-tabs .drawer-tab:nth-child(1)")  # 文件
    page.wait_for_timeout(150)
    ftxt = page.inner_text("#drawer-body")
    check("M40a 文件组无隐藏到托盘/退出", ("隐藏到托盘" not in ftxt) and ("退出" not in ftxt), ftxt[:120])
    page.click("#drawer-tabs .drawer-tab:nth-child(2)")  # 视图
    page.wait_for_timeout(150)
    vtxt = page.inner_text("#drawer-body")
    check("M40b 视图组无边框/置顶（含整组过滤）",
          all(s not in vtxt for s in ["无边框模式", "窗口置顶", "从不置顶", "播放时置顶", "总是置顶"]), vtxt[:120])
    page.click("#drawer-body .drawer-group:has-text('简繁显示')")
    page.wait_for_timeout(150)
    vtxt2 = page.inner_text("#drawer-body")
    check("M40c 简繁分组展开见三态（非桌面专属组保留）",
          all(s in vtxt2 for s in ["简体显示", "繁体显示", "原码显示"]), vtxt2[:120])
    sep_ok = page.evaluate(
        "() => { const kids = [...document.getElementById('drawer-body').children];"
        " if (kids.length && kids[0].classList.contains('dropdown-sep')) return 'head-sep';"
        " if (kids.length && kids[kids.length-1].classList.contains('dropdown-sep')) return 'tail-sep';"
        " for (let i = 1; i < kids.length; i++)"
        "   if (kids[i].classList.contains('dropdown-sep') && kids[i-1].classList.contains('dropdown-sep'))"
        "     return 'adj-sep@' + i;"
        " return true; }")
    check("M41 分隔线塌缩（无首尾/连续 sep）", sep_ok is True, sep_ok)
    page.context.close()

    # 纯函数直测（合成分隔线模式）
    page = new_page(browser, 390, 844, MOBILE_UA)
    got = page.evaluate("""() => import('/src/menubar.ts').then((m) => {
      const items = [
        { label: 'A' },
        { sep: true },
        { label: 'T1', desktopOnly: true },
        { sep: true },
        { label: 'T2', desktopOnly: true },
        { sep: true },
        { label: 'C' },
        { sep: true },
      ];
      const desk = m.filterDrawerItems(items, false);
      const mob = m.filterDrawerItems(items, true);
      return { dLen: desk.length, mLabels: mob.map((i) => i.sep ? '<sep>' : i.label) };
    })""")
    check("M42a 桌面原样返回", got["dLen"] == 8, got)
    check("M42b 移动剔除桌面项并塌缩 sep", got["mLabels"] == ["A", "<sep>", "C"], got["mLabels"])
    page.context.close()

    # 桌面下拉不受影响
    page = new_page(browser, 1000, 700)
    page.click('.menu-item[data-menu="file"]')
    page.wait_for_timeout(200)
    dtxt = page.inner_text("#dropdown-content")
    check("D17 桌面下拉仍含隐藏到托盘/退出", ("隐藏到托盘" in dtxt) and ("退出" in dtxt), dtxt[:120])
    page.mouse.click(500, 400)  # 点空白收下拉（Esc 不收桌面下拉——既有行为，Xvfb 验证已记）
    page.wait_for_timeout(150)

    # 桌面子菜单（分组）：视图菜单点简繁显示展开下级、勾选随选择即时求值
    page.click('.menu-item[data-menu="view"]')
    page.wait_for_timeout(200)
    page.click("#dropdown-content .dropdown-item:has-text('简繁显示')")
    page.wait_for_timeout(200)
    sub = page.evaluate(
        "() => { const s = document.querySelector('.dropdown-sub:not(.hidden) .dropdown-content');"
        " return s ? [...s.querySelectorAll('.dropdown-item')].map((e) => e.textContent.trim()) : []; }")
    check("D18 桌面简繁显示子菜单展开", sub == ["简体显示", "繁体显示", "原码显示"], str(sub))
    page.click(".dropdown-sub:not(.hidden) .dropdown-item:has-text('繁体显示')")
    page.wait_for_timeout(200)
    page.mouse.click(500, 400)  # 执行即自收，再点空白防残留，之后重开视图菜单
    page.wait_for_timeout(150)
    page.click('.menu-item[data-menu="view"]')
    page.wait_for_timeout(200)
    page.click("#dropdown-content .dropdown-item:has-text('简繁显示')")
    page.wait_for_timeout(200)
    chk = page.evaluate(
        "() => { const rows = [...document.querySelectorAll('.dropdown-sub:not(.hidden) .dropdown-item')];"
        " const row = rows.find((e) => e.textContent.includes('繁体显示'));"
        " return row ? row.querySelector('use')?.getAttribute('href') ?? '' : 'missing'; }")
    check("D19 子菜单勾选态随选择更新", chk == "#i-check", str(chk))
    page.mouse.click(500, 400)
    page.context.close()

    # ===== 接缝③：欢迎文案按平台 + 字体栈（2026-11-29 定案：阅读区栈禁 -apple-system/system-ui，
    # 该 iOS 26.3.1 模拟器 runtime 下这俩关键字 CJK 回退坏死全豆腐；详见 verify_font_stacks.py） =====
    page = new_page(browser, 390, 844, MOBILE_UA)
    wtxt = page.inner_text(".welcome-screen")
    check("W1 移动欢迎文案无 Ctrl+O/拖拽", ("Ctrl+O" not in wtxt) and ("拖拽" not in wtxt), wtxt)
    check("W2 移动欢迎文案有触屏指引", ("☰" in wtxt) or ("文件" in wtxt), wtxt)
    rf = page.evaluate("() => getComputedStyle(document.getElementById('reader-content')).fontFamily")
    check("F1 阅读区字体栈无毒令牌且以泛型兜底",
          ("-apple-system" not in rf) and ("system-ui" not in rf) and ("serif" in rf), rf)
    bf = page.evaluate("() => getComputedStyle(document.body).fontFamily")
    check("F2 移动 UI 字体栈含 -apple-system", "-apple-system" in bf, bf)
    page.context.close()

    page = new_page(browser, 1000, 700)
    wtxt = page.inner_text(".welcome-screen")
    check("W3 桌面欢迎文案不变", ("Ctrl+O" in wtxt) and ("拖拽" in wtxt), wtxt)
    bf = page.evaluate("() => getComputedStyle(document.body).fontFamily")
    check("F3 桌面 UI 字体栈不变（无 -apple-system）", "-apple-system" not in bf, bf)
    rf = page.evaluate("() => getComputedStyle(document.getElementById('reader-content')).fontFamily")
    check("F4 桌面阅读区字体栈无毒令牌且以泛型兜底",
          ("-apple-system" not in rf) and ("system-ui" not in rf) and ("serif" in rf), rf)
    page.context.close()

    browser.close()

print()
if all(results):
    print(f"ALL PASS ({sum(results)}/{len(results)})")
    sys.exit(0)
print(f"FAILED ({sum(results)}/{len(results)})")
sys.exit(1)
