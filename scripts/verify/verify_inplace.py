#!/usr/bin/env python3
"""原地文件（票 15）—— 浏览器验收。用法：先起**全新**的 dev 服务器（见 README），
再 `python3 -I scripts/verify/verify_inplace.py`。全部 PASS 退出码 0。

覆盖：移动端文件夹栏「原地文件」区显隐（桌面隐藏）、拖入注册原地记录、
刷新页面后记录仍在（bookmarks.dat 独立落盘的 localStorage 对应物）、
行点击打开、清除记录、桌面端同存档不显示。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)

DROP_EVENTS = """
(name) => {
  // 单文件派发真实 DragEvent（本 Chromium 多文件合成有缺陷，见 README），
  // 走 mock 的 drop 适配器：打开 + 注册原地记录一并锻炼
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


def inplace_row_count(page):
    return page.locator("#folder-inplace-list .fl-row").count()


def inplace_visible(page):
    return page.evaluate(
        "() => getComputedStyle(document.getElementById('folder-inplace')).display !== 'none'"
    )


def open_folder_panel(page):
    page.evaluate("() => import('/src/folder.ts').then((m) => m.openFolderPanel())")
    page.wait_for_timeout(600)


with sync_playwright() as p:
    browser = p.chromium.launch()

    # ===== 移动端上下文（UA 判 mobile）=====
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

    check("M1 移动端原地文件区可见", inplace_visible(page), None)
    open_folder_panel(page)
    check("M2 空列表有指引文案", inplace_row_count(page) == 0 and "暂无原地文件" in page.inner_text("#folder-inplace-list"))

    page.evaluate(DROP_EVENTS, "甲.txt")
    page.wait_for_timeout(800)
    check("M3 拖入打开且注册原地记录", inplace_row_count(page) == 1,
          page.evaluate("() => localStorage.getItem('rb-mock-inplace')"))
    if inplace_row_count(page) != 1:
        open_folder_panel(page)
    row_path = page.eval_on_selector("#folder-inplace-list .fl-row", "e => e.getAttribute('data-path')")
    check("M4 记录路径为演示库路径", row_path == "C:\\demo\\书库\\甲.txt", row_path)
    check("M5 计数徽标", page.inner_text("#folder-inplace-count") == "（1）", page.inner_text("#folder-inplace-count"))

    # 行点击打开
    page.click("#folder-inplace-list .fl-row")
    page.wait_for_timeout(600)
    tab_title = page.eval_on_selector_all("#tab-bar .tab.active .tab-title", "els => els[0]?.textContent ?? null")
    check("M6 点行打开文件", tab_title == "甲.txt", tab_title)

    # 刷新页面：记录仍在（独立 localStorage 键 = bookmarks.dat 对应物）；
    # mock 存档不跨刷新持久（真实后端的跨启动恢复由模拟器验收承担），故只验记录与可开性
    page.reload()
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1500)
    open_folder_panel(page)
    check("M7 刷新后记录行仍在", inplace_row_count(page) == 1, None)

    # 记录仍可点击打开
    page.click("#folder-inplace-list .fl-row")
    page.wait_for_timeout(600)
    tab_title = page.eval_on_selector_all("#tab-bar .tab.active .tab-title", "els => els[0]?.textContent ?? null")
    check("M8 刷新后点记录仍可打开", tab_title == "甲.txt", tab_title)

    # 清除记录（⋯ 按钮悬停才可见，触屏走长按 contextmenu；脚本直接 DOM click 触发监听器）
    page.evaluate("() => document.querySelector('#folder-inplace-list .fl-row .ft-more').click()")
    page.wait_for_timeout(300)
    page.click("#dropdown-content .dropdown-item:has-text('清除记录')")
    page.wait_for_timeout(600)
    check("M9 清除记录后行消失", inplace_row_count(page) == 0, None)
    check("M10 localStorage 已清空",
          page.evaluate("() => JSON.parse(localStorage.getItem('rb-mock-inplace') || '[]').length") == 0)
    check("M11 页面无未捕获异常（移动端）", not errors, errors)
    ctx.close()

    # ===== 桌面上下文：有记录也不显示原地区 =====
    ctx2 = browser.new_context()
    page2 = ctx2.new_page()
    page2.set_default_timeout(6000)
    errors2 = []
    page2.on("pageerror", lambda e: errors2.append(str(e)))
    page2.goto(URL)
    page2.wait_for_selector("#btn-open")
    page2.evaluate("() => localStorage.setItem('rb-mock-inplace', JSON.stringify(['C:\\\\demo\\\\书库\\\\甲.txt']))")
    page2.reload()
    page2.wait_for_selector("#btn-open")
    page2.wait_for_timeout(1500)
    open_folder_panel(page2)
    check("D1 桌面端原地文件区隐藏", not inplace_visible(page2), None)
    check("D2 页面无未捕获异常（桌面端）", not errors2, errors2)
    ctx2.close()
    browser.close()

print(f"\n{sum(results)}/{len(results)} 通过")
sys.exit(0 if all(results) else 1)
