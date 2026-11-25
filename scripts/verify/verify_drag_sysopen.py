#!/usr/bin/env python3
"""拖拽打开 / 系统打开请求前端接线 —— 浏览器验收（演示模式：mock 用网页拖拽事件模拟系统拖拽）。
用法：先起**全新**的 dev 服务器（服务器经历过文件编辑会让脚本直调 import 拿到未 boot 的第二实例，见 README），再 `python3 -I scripts/verify/verify_drag_sysopen.py`。全部 PASS 退出码 0。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
# 演示后端把拖入的文件按文件名映射到 MOCK_FOLDER 下
BOOKS = "C:\\demo\\书库"

DROP_EVENTS = """
(names) => {
  // 本 Chromium 的合成 DataTransfer 把连次 items.add(File) 合并成一个逗号名文件且 files 属性不可遮蔽，
  // 多文件批量走 DROP_DIRECT 直调 openExternalPaths；此处只派发事件（单文件时连 drop 一起走真实适配器）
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
  // 与 mock_backend 的 drop 适配器同款映射：文件名 → 演示目录路径。
  // 不把 promise 交还给 evaluate：zip 弹层要等本脚本点击，evaluate 等它就死锁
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


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page()
    page.set_default_timeout(6000)
    errors, unimplemented = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: unimplemented.append(m.text) if "未实现的命令" in m.text else None)
    page.goto(URL)
    page.wait_for_selector("#btn-open")
    page.wait_for_timeout(1500)  # boot 约 1 秒

    def titles():
        return page.eval_on_selector_all("#tab-bar .tab-title", "els => els.map(e => e.textContent)")

    def active():
        return page.eval_on_selector_all("#tab-bar .tab.active .tab-title", "els => els[0]?.textContent ?? null")

    def hint_hidden():
        return page.locator("#drop-hint").evaluate_all(
            "els => els.length === 0 || els[0].classList.contains('hidden')"
        )

    def toast():
        return page.eval_on_selector_all("#rb-toast", "els => els[0]?.textContent ?? null")

    def set_setting(key, value):
        page.evaluate(
            "([k, v]) => import('/src/app.ts').then((m) => { m.state.store.settings[k] = v; })",
            [key, value],
        )
        page.wait_for_timeout(200)

    page.evaluate(
        "() => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'a.txt'));"
        " document.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt })); }"
    )
    check("A1 拖着文件进入窗口显示悬停提示", not hint_hidden())

    page.evaluate(DROP_DIRECT, ["乙.txt", "photos", "setup.exe", "甲.txt", "README"])
    page.wait_for_timeout(800)
    check("A2 松手后悬停提示隐藏", hint_hidden())
    t = titles()
    check("A2 只打开可打开的 2 个，按给定顺序", t == ["乙.txt", "甲.txt"], t)
    check("A2 最后打开的成为当前标签页", active() == "甲.txt", active())
    check(
        "A2 跳过提示给出数量与名称",
        toast() == "已跳过 3 个无法打开的项：photos、setup.exe、README",
        toast(),
    )

    page.evaluate(DROP_EVENTS, ["乙.txt"])
    page.wait_for_timeout(500)
    check(
        "A3 已打开的文件再拖入只跳转、不新开",
        titles() == ["乙.txt", "甲.txt"] and active() == "乙.txt",
        (titles(), active()),
    )

    page.evaluate(DROP_DIRECT, ["合集.zip", "a.zip"])
    page.wait_for_selector("#dropdown-content .dropdown-item:not(.disabled)")
    page.click("#dropdown-content .dropdown-item:not(.disabled)")
    page.wait_for_selector("#dropdown-content .dropdown-item:not(.disabled)")
    page.click("#dropdown-content .dropdown-item:not(.disabled)")
    page.wait_for_timeout(800)
    t = titles()
    check(
        "A4 两个多条目 zip 逐个弹选择，选中条目各开新标签页、原有标签页保留",
        t[:2] == ["乙.txt", "甲.txt"] and len(t) == 4,
        t,
    )

    n = len(titles())
    set_setting("openInNewTab", False)
    page.evaluate(DROP_DIRECT, ["丙.txt", "丁.txt"])
    page.wait_for_timeout(800)
    check(
        "A5 关闭「默认新标签页」时按替换语义：只留最后打开的",
        len(titles()) == n and active() == "丁.txt",
        (titles(), active()),
    )

    set_setting("openInNewTab", True)  # 上限只拦新开语义：恢复默认再验上限
    set_setting("tabLimit", n)
    page.evaluate(DROP_DIRECT, ["新.txt"])
    page.wait_for_timeout(800)
    check(
        "A6 标签页已满时停下并提示",
        len(titles()) == n and toast().startswith(f"标签页已达上限（{n}），还有 1 个未打开"),
        (titles(), toast()),
    )
    set_setting("tabLimit", 20)  # 恢复上限，免得后续拖入被拦

    page.evaluate(
        "() => { const dt = new DataTransfer(); dt.setData('text/plain', 'x');"
        " const opts = { bubbles: true, cancelable: true, dataTransfer: dt };"
        " document.dispatchEvent(new DragEvent('dragenter', opts));"
        " document.dispatchEvent(new DragEvent('drop', opts)); }"
    )
    check("A7 应用内部的拖动（不带文件）不显示悬停提示", hint_hidden())

    page.evaluate(DROP_EVENTS, ["合集.zip"])
    page.wait_for_selector("#dropdown-content .dropdown-item:not(.disabled)")
    page.click("#dropdown-content .dropdown-item:not(.disabled)")
    page.wait_for_timeout(800)
    check(
        "A10 单独拖入一条目 zip：选中条目在当前标签页接续，不新开",
        len(titles()) == n and active() == "西游记上卷.txt",
        (titles(), active()),
    )

    check("A8 页面无未捕获异常", not errors, errors)
    check("A9 前端新调用的命令 mock 都已实现", not unimplemented, unimplemented)
    browser.close()

print(f"\n{sum(results)}/{len(results)} 通过")
sys.exit(0 if all(results) else 1)
