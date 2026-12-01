#!/usr/bin/env python3
"""视频查看「播放窗口缩放」前端接线 —— 浏览器验收（演示模式）。
验的是插件侧状态与界面：顶栏下拉、插件菜单、未就绪提示、切标签页保留档位、重新打开回适应窗口、
全屏下禁用。窗口尺寸本身由 src/windowfit.ts 管，见 verify_windowfit.mjs 与桌面端手测。
用法：先起**全新**的 dev 服务器，再 `python3 -I scripts/verify/verify_video_winsize.py`。全部 PASS 退出码 0。

本机 Chromium 不带 H.264，演示视频出不了元数据——「未就绪」场景正好用它；
其余场景在 <video> 实例上注入 videoWidth/videoHeight（不改产品代码）。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
DEMO_DIR = "C:\\\\demo\\\\书库"

# 与 mock_backend 的拖拽适配器同款映射：文件名 → 演示目录路径（走真实 drop 事件，单文件）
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

# 多个视频视图并存时只有激活视图的面板可见：一律取可见的那个
BTN_ALL = 'button[data-act="winsize"]'
BTN = '.plugin-view-pane:not(.hidden) button[data-act="winsize"]'
results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1500)  # boot 约 1 秒

    label = lambda: page.eval_on_selector(BTN, "e => e.textContent")
    # 提示元素常驻，显示与否看 .show
    toast = lambda: page.eval_on_selector_all("#rb-toast", "els => (els[0]?.classList.contains('show') ? els[0].textContent : null)")
    no_toast = "() => !document.getElementById('rb-toast')?.classList.contains('show')"
    tabs = lambda: page.eval_on_selector_all("#tab-bar .tab-title", "els => els.map(e => e.textContent)")
    active_tab = lambda: page.eval_on_selector_all("#tab-bar .tab.active .tab-title", "els => els[0]?.textContent ?? null")

    def inject(name):
        # 往演示文件系统塞一个 .mp4（内容是垃圾字节：出不了元数据）
        page.evaluate(
            "([n, d]) => window.__RB_MOCK_SETFILE__(n, d)",
            [name, "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc29tMm1wNDE="],
        )

    def dismiss():
        """点舞台空白处收下拉。不能用 Esc：它不收下拉，而是落到 rb-escape 把视频视图关掉（既有行为）"""
        page.mouse.click(5, page.evaluate("() => window.innerHeight - 5"))

    def items():
        # #24 起勾选标记是 SVG（use href="#i-check"），不再有 "✓ " 文本前缀
        return page.eval_on_selector_all(
            "#dropdown-content .dropdown-item",
            "els => els.map(e => [e.textContent.trim(), e.classList.contains('disabled'), !!e.querySelector(\"use[href='#i-check']\")])",
        )

    def reveal_top():
        """全屏下各栏藏在窗顶：鼠标碰顶边才呼出"""
        if page.evaluate("() => document.body.classList.contains('fs-immersive')"):
            page.mouse.move(page.evaluate("() => window.innerWidth") / 2, 3)
            page.wait_for_timeout(400)

    def open_menu():
        reveal_top()
        page.click('.menu-item[data-menu="plugin"]')
        page.wait_for_selector("#menu-dropdown:not(.hidden)")
        page.locator("#dropdown-content .dropdown-item", has_text="视频查看").hover()
        sub = page.locator(".dropdown-sub .dropdown-item")
        sub.first.wait_for()
        return sub

    def pick(row_text):
        """顶层下拉里点一项（按文字精确匹配，忽略 ✓ 前缀）"""
        for el in page.locator("#dropdown-content .dropdown-item").all():
            if el.inner_text().replace("✓ ", "") == row_text:
                el.click()
                return True
        return False

    # ---------- 打开视频 ----------
    inject("甲.mp4")
    page.evaluate(DROP, "甲.mp4")
    page.wait_for_selector(BTN)
    page.wait_for_selector(".vv-error:not(.hidden)")  # 确认元数据出不来
    check("A1 打开视频：默认适应窗口", label() == "适应窗口", label())

    page.click(BTN)
    page.wait_for_selector("#menu-dropdown:not(.hidden)")
    got = items()
    check(
        "A2 顶栏下拉五项、勾选在适应窗口",
        got == [["播放窗口", True, False], ["适应窗口", False, True], ["50%", False, False], ["100%（原始大小）", False, False], ["150%", False, False], ["200%", False, False]],
        got,
    )

    check("A3a 元数据未就绪点 50%：提示", pick("50%") and page.wait_for_timeout(150) is None and toast() == "视频尺寸未就绪，稍后再试", toast())
    check("A3b 档位不变", label() == "适应窗口", label())
    page.click(BTN)
    page.wait_for_selector("#menu-dropdown:not(.hidden)")
    check("A3c 勾选仍在适应窗口", [t for t, _, c in items() if c] == ["适应窗口"], items())
    page.wait_for_function(no_toast)  # 等上一条提示消失
    page.click(BTN)
    page.wait_for_selector("#menu-dropdown:not(.hidden)")
    check("A3d 点 100% 同样提示", pick("100%（原始大小）") and page.wait_for_timeout(150) is None and toast() == "视频尺寸未就绪，稍后再试", toast())

    # ---------- 注入原生尺寸 ----------
    page.wait_for_function(no_toast)
    page.evaluate(
        """() => {
          const v = document.querySelector('.vv-video');
          Object.defineProperty(v, 'videoWidth', { get: () => 1280 });
          Object.defineProperty(v, 'videoHeight', { get: () => 720 });
        }"""
    )
    page.click(BTN)
    page.wait_for_selector("#menu-dropdown:not(.hidden)")
    check("A4a 选 100%：按钮显示档位", pick("100%（原始大小）") and page.wait_for_timeout(100) is None and label() == "100%", label())
    check("A4b 无提示（演示模式不动窗口）", toast() is None, toast())
    check("A4c 按钮提示语带上当前档位", "100%（原始大小）" in page.eval_on_selector(BTN, "e => e.title"), page.eval_on_selector(BTN, "e => e.title"))
    page.click(BTN)
    page.wait_for_selector("#menu-dropdown:not(.hidden)")
    check("A4d 勾选在 100%", [t for t, _, c in items() if c] == ["100%（原始大小）"], items())
    check(
        "A4e 画面随舞台放大（上限=档位）",
        page.eval_on_selector(".vv-video", "v => [v.classList.contains('vv-video-scaled'), v.style.maxWidth]") == [True, "1280px"],
        page.eval_on_selector(".vv-video", "v => [v.className, v.style.maxWidth]"),
    )
    dismiss()

    # ---------- 插件菜单 ----------
    sub = open_menu()
    texts = [t.replace("✓ ", "").replace("▸", "").strip() for t in sub.all_inner_texts()]
    check("A5a 插件菜单「视频查看」下有「播放窗口」", texts == ["自动连播", "默认倍速", "播放窗口", "最小化托盘仍播放"], texts)
    row = page.locator(".dropdown-sub .dropdown-item", has_text="播放窗口").first
    row.hover()
    page.wait_for_timeout(150)
    deep = page.locator(".dropdown-sub").nth(1).locator(".dropdown-item")
    deep_texts = [t.replace("✓ ", "") for t in deep.all_inner_texts()]
    check(
        "A5b 子菜单五项",
        deep_texts == ["适应窗口", "50%", "100%（原始大小）", "150%", "200%"],
        deep_texts,
    )
    check("A5c 菜单勾选与顶栏同步", deep.evaluate_all("els => els.filter(e => e.querySelector(\"use[href='#i-check']\")).map(e => e.textContent.trim())") == ["100%（原始大小）"], deep.all_inner_texts())
    for el in deep.all():
        if el.inner_text().replace("✓ ", "") == "适应窗口":
            el.click()
            break
    page.wait_for_timeout(150)
    check("A5d 菜单选适应窗口：立即复位", label() == "适应窗口", label())
    check("A5e 适应窗口恢复默认样式", page.eval_on_selector(".vv-video", "v => [v.classList.contains('vv-video-scaled'), v.style.maxWidth]") == [False, ""], page.eval_on_selector(".vv-video", "v => [v.className, v.style.maxWidth]"))

    # ---------- 档位随视图保留；重新打开回适应窗口 ----------
    page.click(BTN)
    page.wait_for_selector("#menu-dropdown:not(.hidden)")
    pick("150%")
    page.wait_for_timeout(100)
    check("A6a 选 150%", label() == "150%", label())
    check("A6a2 150% 上限 = 视频宽 × 1.5", page.eval_on_selector(".vv-video", "v => v.style.maxWidth") == "1920px", page.eval_on_selector(".vv-video", "v => v.style.maxWidth"))
    page.evaluate(DROP, "甲.txt")  # 演示书：新标签页
    page.wait_for_timeout(600)
    check("A6b 切到别的标签页", active_tab() and "甲.txt" in active_tab(), (tabs(), active_tab()))
    page.locator("#tab-bar .tab", has_text="甲.mp4").click()
    page.wait_for_timeout(200)
    check("A6c 切回视频：档位保留", label() == "150%", label())

    inject("乙.mp4")
    page.evaluate(DROP, "乙.mp4")
    page.wait_for_timeout(600)
    check("A7a 新开另一个视频：从适应窗口开始", label() == "适应窗口", label())
    page.keyboard.press("Control+w")  # 关掉它（回到相邻的文本标签页）
    page.wait_for_timeout(300)
    check("A7b 关闭后只剩原视频", page.eval_on_selector_all(BTN_ALL, "els => els.length") == 1)
    page.locator("#tab-bar .tab", has_text="甲.mp4").click()
    page.wait_for_timeout(200)
    check("A7c 原视频档位仍是 150%", label() == "150%", label())

    # ---------- 全屏下不可用 ----------
    page.keyboard.press("F11")
    page.wait_for_timeout(500)
    fs = page.evaluate("() => document.body.classList.contains('fs-immersive') && !document.body.classList.contains('borderless')")
    if not fs:
        check("A8 全屏进入（演示模式）", False, "F11 未进入全屏")
    else:
        # 全屏下呼出的菜单/工具/标签栏盖在插件顶栏上面（既有布局），指针点不到按钮：直接触发它的点击
        page.eval_on_selector(BTN, "b => b.click()")
        page.wait_for_selector("#menu-dropdown:not(.hidden)")
        got = items()
        check(
            "A8a 全屏：选项全部禁用并说明（当前档位照常勾选）",
            got == [["播放窗口", True, False], ["适应窗口", True, False], ["50%", True, False], ["100%（原始大小）", True, False], ["150%", True, True], ["200%", True, False], ["全屏下不可用", True, False]],
            got,
        )
        dismiss()
        sub = open_menu()
        page.locator(".dropdown-sub .dropdown-item", has_text="播放窗口").first.hover()
        page.wait_for_timeout(150)
        deep = page.locator(".dropdown-sub").nth(1).locator(".dropdown-item")
        check("A8b 插件菜单同样禁用", [d for _, d in deep.evaluate_all("els => els.map(e => [e.textContent, e.classList.contains('disabled')])")] and all(d for _, d in deep.evaluate_all("els => els.map(e => [e.textContent, e.classList.contains('disabled')])")), deep.all_inner_texts())
        dismiss()
        page.keyboard.press("Escape")  # 退出全屏（一次只退一层，不关视频视图）
        page.wait_for_timeout(400)
        check("A8c 退出全屏后视频视图仍在、档位保留", page.eval_on_selector_all(BTN_ALL, "els => els.length") == 1 and label() == "150%", label())
        page.click(BTN)
        page.wait_for_selector("#menu-dropdown:not(.hidden)")
        check("A8d 退出全屏后选项恢复可用", all(not d for _, d, _ in items()[1:]), items())

    # ---------- 关闭视频视图 ----------
    dismiss()
    page.click('.vv-bar button[data-act="close"]')
    page.wait_for_timeout(300)
    check("A9 关闭视频视图", page.eval_on_selector_all(BTN_ALL, "els => els.length") == 0)

    check("A10 全程无页面异常", errors == [], errors)
    browser.close()

print(f"\n{sum(results)}/{len(results)} 项通过")
sys.exit(0 if all(results) else 1)
