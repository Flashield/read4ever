#!/usr/bin/env python3
"""文件 App 集成与导出（票 19）—— 浏览器验收。用法：先起**全新**的 dev 服务器
（见 README），再 `python3 -I scripts/verify/verify_files_app_export.py`。
全部 PASS 退出码 0。

覆盖：移动端另存为走书库 Exports/ 兜底（spec S2 兜底转正——iOS 系统保存面板
不出现且 dialog save() 挂死，移动端不碰 save()）、重名自动编号、导出产物在
文件夹面板书库树内可见可达（「文件」App 可见性的 mock 对应物）、导出内容与
阅读区显示文本一致；桌面端另存为原 dialog 路径零变化、不写 Exports。
真机链路（Files App 可见书库 / AirDrop 投递 / 真实 Exports 目录）由模拟器
人工验收承担，见票 19。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)

results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def vfs(page, p):
    return page.evaluate("(p) => window.__RB_MOCK_VFS(p)", p)


def save_as_pick(page, encoding):
    """触发另存为（menubar 同缝 saveAs）并在编码菜单点选 encoding"""
    page.evaluate("() => import('/src/app.ts').then((m) => m.saveAs())")
    page.wait_for_selector("#dropdown-content .dropdown-item")
    page.click(f"#dropdown-content .dropdown-item:has-text('{encoding}')")
    page.wait_for_timeout(700)


def toast_text(page):
    return page.evaluate("() => document.getElementById('rb-toast')?.textContent ?? ''")


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ===== 移动端上下文（UA 判 mobile）：另存为 = 书库 Exports/ 兜底 =====
    ctx = browser.new_context(user_agent=MOBILE_UA)
    page = ctx.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("#btn-open")
    page.evaluate("() => localStorage.clear()")
    page.reload()
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1500)

    # 打开一本演示书（mock 对话框循环出书：第一本 = 西游记选段）
    page.click("#btn-open")
    page.wait_for_timeout(900)
    tab_title = page.eval_on_selector_all("#tab-bar .tab.active .tab-title", "els => els[0]?.textContent ?? null")
    check("M1 演示书已打开", tab_title == "西游记选段.txt", tab_title)

    save_as_pick(page, "GB18030")
    check("M2 移动端 toast 指引文件 App", toast_text(page) == "已导出到书库 Exports/，可在「文件」App 查看",
          toast_text(page))

    out1 = vfs(page, ".\\Exports\\西游记选段-整理版.txt")
    check("M3 导出落书库 Exports/（令牌可解析）", out1 is not None and not out1["dir"], out1)
    # 导出写的是 currentDisplayText()（displayMode 简繁转换后的显示文本），
    # 比对基线必须同源——拿 state.raw 会在简繁档下把正确行为误判 FAIL
    disp = page.evaluate("() => import('/src/app.ts').then((m) => m.currentDisplayText())")
    check("M4 导出内容与阅读区显示文本一致", out1 is not None and out1["content"] == disp,
          None if out1 is None else (out1["content"] or "")[:40])

    # 重名自动编号：同书再导一次 → 书(1).txt，原导出不动
    save_as_pick(page, "GB18030")
    out2 = vfs(page, ".\\Exports\\西游记选段-整理版(1).txt")
    check("M5 重名导出自动编号 (1)", out2 is not None and not out2["dir"], out2)
    check("M6 首次导出未被覆盖", out1 is not None and out1["content"] == disp, None)

    # 文件夹面板书库树：Exports 可见可达（「文件」App 可见性的 mock 对应物）。
    # 书库根由 setRoot 初始即展开（expanded=Set([root])），被收起才补一次点击
    page.evaluate("() => import('/src/folder.ts').then((m) => m.openFolderPanel())")
    page.wait_for_timeout(700)
    exports_row = page.locator('#folder-tree .ft-row[data-path=".\\\\Exports"]')
    if exports_row.count() == 0:
        page.click('#folder-tree .ft-row[data-path="."]')  # 展开书库根
        page.wait_for_timeout(600)
    check("M7 书库树出现 Exports 目录", exports_row.count() == 1, None)
    exports_row.click()  # 展开 Exports
    page.wait_for_timeout(600)
    file_rows = page.locator('#folder-tree .ft-row[data-path^=".\\\\Exports\\\\"]')
    check("M8 Exports 内两个导出文件可见", file_rows.count() == 2, file_rows.count())

    # 点导出文件行 → 可打开（可达性；精确点首个导出，防 DOM 序吃到 (1) 号）
    page.click('#folder-tree .ft-row[data-path=".\\\\Exports\\\\西游记选段-整理版.txt"]')
    page.wait_for_timeout(900)
    tab_title2 = page.eval_on_selector_all("#tab-bar .tab.active .tab-title", "els => els[0]?.textContent ?? null")
    check("M9 点导出文件行可打开", tab_title2 == "西游记选段-整理版.txt", tab_title2)

    check("M10 页面无未捕获异常（移动端）", not errors, errors)
    ctx.close()

    # ===== 桌面上下文：另存为原 dialog 路径，不写 Exports =====
    ctx2 = browser.new_context()
    page2 = ctx2.new_page()
    page2.set_default_timeout(6000)
    errors2 = []
    page2.on("pageerror", lambda e: errors2.append(str(e)))
    page2.goto(URL)
    page2.wait_for_selector("#btn-open")
    page2.evaluate("() => localStorage.clear()")
    page2.reload()
    page2.wait_for_selector("#btn-open")
    page2.wait_for_timeout(1500)

    page2.click("#btn-open")
    page2.wait_for_timeout(900)

    save_as_pick(page2, "GB18030")
    check("D1 桌面 toast 保持原另存为文案", toast_text(page2) == "已保存为 GB18030 编码文件",
          toast_text(page2))
    check("D2 桌面不写书库 Exports/", vfs(page2, ".\\Exports") is None, None)
    check("D3 页面无未捕获异常（桌面）", not errors2, errors2)
    ctx2.close()

    browser.close()

failed = results.count(False)
print(f"\n{len(results) - failed}/{len(results)} PASS" + ("" if failed == 0 else f"，{failed} FAIL"))
sys.exit(1 if failed else 0)
