#!/usr/bin/env python3
"""标签右键菜单 / 文件夹栏定位 —— 浏览器验收。用法：先起**全新**的 dev 服务器（见 README），再 `python3 -I scripts/verify/verify_tab_menu.py`。
全部 PASS 退出码 0。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
BOOKS = "C:\\demo\\书库"  # 演示后端把拖入的文件按文件名映射到 MOCK_FOLDER 下
SERVER = {"id": "demo", "name": "演示 NAS", "host": "192.168.1.100", "share": "books",
          "workgroup": "", "username": "", "password": ""}

DROP_EVENTS = """
(names) => {
  // 本 Chromium 的合成 DataTransfer 会把连次 items.add(File) 合并成一个逗号名文件，
  // 多文件批量走 DROP_DIRECT 直调 openExternalPaths；此处派发事件（单文件连 drop 走真实适配器）
  const dt = new DataTransfer();
  dt.items.add(new File(["x"], names[0]));
  const opts = { bubbles: true, cancelable: true, dataTransfer: dt };
  document.dispatchEvent(new DragEvent("dragenter", opts));
  document.dispatchEvent(new DragEvent("dragover", opts));
  if (names.length === 1) document.dispatchEvent(new DragEvent("drop", opts));
}
"""
DROP_DIRECT = """
(names) => {
  // 与 mock_backend 的 drop 适配器同款映射；不把 promise 交还给 evaluate（防 zip 弹层死锁）
  import('/src/app.ts').then((m) => {
    m.setDropHint(false);
    void m.openExternalPaths(names.map((n) => "C:\\\\demo\\\\书库\\\\" + n));
  });
}
"""

results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def css(path):
    return path.replace("\\", "\\\\")  # CSS 属性选择器里的转义


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(permissions=["clipboard-read", "clipboard-write"])
    page = ctx.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1500)

    def titles():
        return page.eval_on_selector_all("#tab-bar .tab-title", "els => els.map(e => e.textContent)")

    def active():
        return page.eval_on_selector_all("#tab-bar .tab.active .tab-title", "els => els[0]?.textContent ?? null")

    def toast():
        return page.eval_on_selector_all("#rb-toast", "els => els[0]?.textContent ?? null")

    def menu_items():
        return page.eval_on_selector_all("#dropdown-content .dropdown-item", "els => els.map(e => e.textContent)")

    def open_path(path):
        page.evaluate("(p) => import('/src/app.ts').then((m) => m.openPath(p))", path)
        page.wait_for_timeout(600)

    def rclick_tab(title):
        page.click(f"#tab-bar .tab:has-text('{title}')", button="right")
        page.wait_for_timeout(200)

    def click_item(text):
        page.click(f"#dropdown-content .dropdown-item:has-text('{text}')")
        page.wait_for_timeout(500)

    def clipboard():
        return page.evaluate("() => navigator.clipboard.readText()")

    def located_count(path):
        return page.locator(f"#folder-panel .located[data-path='{css(path)}']").count()

    def side_tab_active(tab):
        return page.eval_on_selector(f"#lptab-{tab}", "e => e.classList.contains('active')")

    page.evaluate(DROP_DIRECT, ["乙.txt", "甲.txt"])
    page.wait_for_timeout(800)

    rclick_tab("乙.txt")
    check("B1 右键菜单三项", menu_items() == ["复制文件路径", "在文件夹栏中定位", "关闭标签页"], menu_items())
    check("B1 右键未激活的标签不切换激活", active() == "甲.txt", active())
    click_item("关闭标签页")
    check("B2 关闭的是被右键的标签", titles() == ["甲.txt"] and active() == "甲.txt", (titles(), active()))

    rclick_tab("甲.txt")
    click_item("复制文件路径")
    clip = clipboard()
    check("B3 复制本地文件路径", clip == f"{BOOKS}\\甲.txt" and toast() == "已复制文件路径", (clip, toast()))

    open_path("smb://demo/books/第1章.txt")
    rclick_tab("第1章.txt")
    click_item("复制文件路径")
    clip = clipboard()
    check("B4 远程文件复制系统可用地址", clip == "smb://192.168.1.100/books/第1章.txt", clip)

    open_path("C:\\demo\\西游记合集.zip::小说/西游记上卷.txt")
    rclick_tab("西游记上卷.txt")
    click_item("复制文件路径")
    clip = clipboard()
    check("B5 压缩包内条目复制压缩包路径", clip == "C:\\demo\\西游记合集.zip", clip)

    open_path(f"{BOOKS}\\封面图片.png")  # 插件视图标签页
    rclick_tab("封面图片.png")
    click_item("复制文件路径")
    clip = clipboard()
    check("B6 插件视图标签页同样有菜单、复制其路径", clip == f"{BOOKS}\\封面图片.png", clip)

    page.evaluate(DROP_EVENTS, ["西游记选段.txt"])
    page.wait_for_timeout(800)
    rclick_tab("西游记选段.txt")
    click_item("在文件夹栏中定位")
    check(
        "B7 本地定位：打开文件夹栏并高亮",
        page.eval_on_selector("#folder-panel", "e => !e.classList.contains('hidden')")
        and side_tab_active("local")
        and located_count(f"{BOOKS}\\西游记选段.txt") == 1,
    )

    rclick_tab("第1章.txt")
    click_item("在文件夹栏中定位")
    check(
        "B8 远程定位：自动切到远程标签并高亮",
        side_tab_active("smb") and located_count("smb://demo/books/第1章.txt") == 1,
    )

    rclick_tab("西游记选段.txt")
    click_item("在文件夹栏中定位")
    check(
        "B9 文件夹栏停在远程时定位本地文件：切回本地标签并高亮",
        side_tab_active("local") and located_count(f"{BOOKS}\\西游记选段.txt") == 1,
    )

    page.evaluate("(s) => import('/src/app.ts').then((m) => { m.state.store.smbServers = []; })", SERVER)
    rclick_tab("第1章.txt")
    click_item("在文件夹栏中定位")
    check("B10 服务器已移除时提示", toast() == "文件所属的服务器已移除", toast())
    page.evaluate("(s) => import('/src/app.ts').then((m) => { m.state.store.smbServers = [s]; })", SERVER)

    # 连不上服务器：让演示后端的远程列目录一律失败，并记录期间弹出的每一条轻提示
    page.evaluate(
        "() => { const w = window; const orig = w.__TAURI_INTERNALS__.invoke;"
        " w.__SMB_OFFLINE__ = false;"
        " w.__TAURI_INTERNALS__.invoke = (cmd, args) =>"
        " cmd === 'smb_list_dir' && w.__SMB_OFFLINE__ ? Promise.reject('连接超时') : orig(cmd, args);"
        " const el = document.getElementById('rb-toast'); window.__TOASTS = [];"
        " new MutationObserver(() => window.__TOASTS.push(el.textContent)).observe(el,"
        " { childList: true, characterData: true, subtree: true }); }"
    )
    deep = "smb://demo/books/文集/传统/传统小说.txt"
    open_path(deep)
    page.evaluate("() => { window.__SMB_OFFLINE__ = true; window.__TOASTS = []; }")
    rclick_tab("传统小说.txt")
    click_item("在文件夹栏中定位")
    seen = page.evaluate("() => window.__TOASTS")
    check("B11 连不上服务器：只提示一条、不逐级弹报错", seen == ["无法连接服务器"], seen)
    page.evaluate("() => { window.__SMB_OFFLINE__ = false; }")

    rclick_tab("甲.txt")
    click_item("在文件夹栏中定位")
    check("B12 本地定位不到时提示", toast() == "未找到该文件，可能已被移动或删除", toast())

    x, y = page.eval_on_selector(
        "#tab-bar", "e => { const r = e.getBoundingClientRect(); return [r.right - 5, r.top + 15]; }"
    )
    page.mouse.click(x, y, button="right")
    page.wait_for_timeout(200)
    check(
        "B13 标签栏空白处右键不弹菜单",
        page.eval_on_selector("#menu-dropdown", "e => e.classList.contains('hidden')"),
    )
    check("B14 页面无未捕获异常", not errors, errors)
    browser.close()

print(f"\n{sum(results)}/{len(results)} 通过")
sys.exit(0 if all(results) else 1)
