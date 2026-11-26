#!/usr/bin/env python3
"""视图打开即落账（启动恢复存档）—— 浏览器验收（演示模式）。
背景：插件视图打开路径（openFile→bindView）原本不 persist，存档停在打开前快照；
唯一兜底是文本读秒 ticker（15s 且要求 state 里有文本文件）——纯视频会话里新开的视频
永远进不了存档，关掉重开恢复出「之前那个文件」。

两段式模拟「关闭 → 重开」（mock 存档在页面重载后会重置，故用存档搬运代替）：
  会话1：打开文件 → 读 load_store 得到「关机落盘存档」（含 beforeunload 兜底）
  会话2：新页面（boot 完、默认空存档）→ save_store 喂入落盘存档 → 重放 boot 恢复段
        （app.ts: filter(d=>d&&d.path) + tabs.restoreFrom(ds, activeTabIndex||0)）
用法：先起**全新**的 dev 服务器，再 `python3 -I scripts/verify/verify_view_open_persist.py`。全部 PASS 退出码 0。"""
import json
import sys

from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
MP4 = "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc29tMm1wNDE="

# 与 mock_backend 拖拽适配器同款：走真实 drop 事件打开文件（单文件）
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


def snap(page, tag):
    s = page.evaluate("() => window.__TAURI_INTERNALS__.invoke('load_store')")
    st = s.get("settings", {})
    print(f"[存档 {tag}] tabs={json.dumps(st.get('tabs', []), ensure_ascii=False)} activeTabIndex={st.get('activeTabIndex')}")
    return s


def replay_restore(b, saved):
    """会话2：新页面（重启）→ 喂入落盘存档 → 重放 boot 恢复段 → 返回 (tabs, active)"""
    pg = b.new_page()
    pg.set_default_timeout(8000)
    pg.goto(URL)
    pg.wait_for_selector("#btn-open")
    pg.wait_for_timeout(1500)
    pg.evaluate("(d) => window.__TAURI_INTERNALS__.invoke('save_store', { data: d })", saved)
    st = saved.get("settings", {})
    ds = st.get("tabs") or []
    idx = st.get("activeTabIndex") or 0
    pg.evaluate(
        """([ds, idx]) => import('/src/tabs.ts').then(t => t.restoreFrom(ds.filter(d => d && d.path), idx || 0))""",
        [ds, idx],
    )
    pg.wait_for_timeout(2500)
    # zip 视频的 tab 标题恒为 zip 名：恢复的是 A 还是 B 看视图分页计数器（A=1/2，B=2/2）
    vvpage = ""
    try:
        vvpage = pg.eval_on_selector('.plugin-view-pane:not(.hidden) .vv-page', "e => e.textContent")
    except Exception:
        pass
    out = (
        pg.eval_on_selector_all("#tab-bar .tab-title", "els => els.map(e => e.textContent)"),
        pg.eval_on_selector_all("#tab-bar .tab.active .tab-title", "els => els[0]?.textContent ?? null"),
        vvpage,
    )
    pg.close()
    return out


def open_video(page, name):
    page.evaluate("([n, d]) => window.__RB_MOCK_SETFILE__(n, d)", [name, MP4])
    page.evaluate(DROP, name)
    page.wait_for_timeout(1200)  # > persist 防抖 400ms：saveStore 应已落 storeData


with sync_playwright() as p:
    b = p.chromium.launch()
    errs = []

    # ---- 场景 B：纯视频会话（state 里没有文本，ticker 永不兜底）----
    pg = b.new_page()
    pg.set_default_timeout(8000)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL)
    pg.wait_for_selector("#btn-open")
    pg.wait_for_timeout(1500)  # boot 约 1 秒
    open_video(pg, "乙.mp4")
    sb = snap(pg, "B 视频打开后即时")
    pg.evaluate("() => window.dispatchEvent(new Event('beforeunload'))")
    pg.wait_for_timeout(300)
    sb = snap(pg, "B 关机兜底后")
    b_tabs, b_active, _ = replay_restore(b, sb)
    print("B 重开后 UI tabs:", b_tabs, "active:", b_active)
    bds = json.dumps(sb.get("settings", {}).get("tabs", []), ensure_ascii=False)
    check("B1 纯视频：存档即时含视频且指向它", "mp4" in bds and sb.get("settings", {}).get("activeTabIndex") == 0, bds)
    check("B2 纯视频：重开激活 tab 是视频", b_tabs and "乙.mp4" in b_tabs and b_active == "乙.mp4", (b_tabs, b_active))

    # ---- 场景 C：文本 + 视频（视频打开后 15s 内关机的窗口）----
    pg = b.new_page()
    pg.set_default_timeout(8000)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL)
    pg.wait_for_selector("#btn-open")
    pg.wait_for_timeout(1500)
    pg.evaluate(DROP, "甲.txt")
    pg.wait_for_timeout(800)
    open_video(pg, "乙.mp4")
    sc = snap(pg, "C 视频打开后即时(<15s)")
    pg.evaluate("() => window.dispatchEvent(new Event('beforeunload'))")
    pg.wait_for_timeout(300)
    sc = snap(pg, "C 关机兜底后")
    c_tabs, c_active, _ = replay_restore(b, sc)
    print("C 重开后 UI tabs:", c_tabs, "active:", c_active)
    cset = sc.get("settings", {})
    ctabsl = cset.get("tabs", [])
    check("C1 文本+视频：存档即时含视频且指向它", len(ctabsl) == 2 and "mp4" in json.dumps(ctabsl, ensure_ascii=False) and cset.get("activeTabIndex") == 1, ctabsl)
    check("C2 <15s 关机重开：激活 tab 是视频", c_tabs and "乙.mp4" in c_tabs and c_active == "乙.mp4", (c_tabs, c_active))
    # ---- 场景 D：视频推进（下一个/连播）后关机：同视图换文件，bindView 不再触发。
    #      用演示 zip 的两个视频条目（siblings 固定两个），顺带覆盖 zip 复合路径 ----
    pg = b.new_page()
    pg.set_default_timeout(8000)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL)
    pg.wait_for_selector("#btn-open")
    pg.wait_for_timeout(1500)
    pg.evaluate(
        """() => import('/src/app.ts').then(a => a.openExternalPaths(["C:\\\\demo\\\\西游记合集.zip::视频/演示A.mp4"]))"""
    )
    pg.wait_for_selector('.plugin-view-pane:not(.hidden) button[data-act="next"]')
    pg.wait_for_timeout(800)
    pg.click('.plugin-view-pane:not(.hidden) button[data-act="next"]')  # 推进到下一个视频（同压缩包 siblings）
    pg.wait_for_timeout(1200)
    # zip 条目下 tab 标题恒显示 zip 名（设计如此）；推进观测用分页计数器 1/2 → 2/2
    adv = pg.eval_on_selector('.plugin-view-pane:not(.hidden) .vv-page', "e => e.textContent")
    check("D0 推进已发生（分页计数器走到 2/2）", adv == "2/2", adv)
    sd = snap(pg, "D 推进后即时")
    pg.evaluate("() => window.dispatchEvent(new Event('beforeunload'))")
    pg.wait_for_timeout(300)
    sd = snap(pg, "D 关机兜底后")
    d_tabs, d_active, d_page = replay_restore(b, sd)
    print("D 重开后 UI tabs:", d_tabs, "active:", d_active, "分页:", d_page)
    dtabsl = sd.get("settings", {}).get("tabs", [])
    check("D1 视频推进后：存档即时含新视频（zip::条目）", "演示B.mp4" in json.dumps(dtabsl, ensure_ascii=False), dtabsl)
    check("D2 推进后关机重开：恢复出的是新视频（分页 2/2）", d_page == "2/2", (d_tabs, d_page))
    # ---- 场景 E：图片容器内翻页后关机（跨容器接续走同一 setter，此场景量同容器步进）----
    pg = b.new_page()
    pg.set_default_timeout(8000)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL)
    pg.wait_for_selector("#btn-open")
    pg.wait_for_timeout(1500)
    pg.evaluate(
        """() => import('/src/app.ts').then(a => a.openExternalPaths(["C:\\\\demo\\\\西游记合集.zip::插画/插图01.png"]))"""
    )
    pg.wait_for_selector('.plugin-view-pane:not(.hidden) button[data-act="next"]')
    pg.wait_for_timeout(800)
    pg.click('.plugin-view-pane:not(.hidden) button[data-act="next"]')  # 翻到下一张（同容器 siblings）
    pg.wait_for_timeout(1000)
    ep = ""
    try:
        ep = pg.eval_on_selector('.plugin-view-pane:not(.hidden) .imgv-page', "e => e.textContent")
    except Exception:
        pass
    check("E0 翻页已发生（分页计数器 2/2）", ep == "2/2", ep)
    se = snap(pg, "E 翻页后即时")
    pg.evaluate("() => window.dispatchEvent(new Event('beforeunload'))")
    pg.wait_for_timeout(300)
    se = snap(pg, "E 关机兜底后")
    e_tabs, e_active, _ = replay_restore(b, se)
    print("E 重开后 UI tabs:", e_tabs, "active:", e_active)
    etabsl = se.get("settings", {}).get("tabs", [])
    check("E1 图片翻页后：存档即时含当前图", "插图02.png" in json.dumps(etabsl, ensure_ascii=False), etabsl)

    # ---- 场景 F：PDF / EPUB 开档即落账（两插件无文件推进，量 tab 描述是否进存档）----
    pg = b.new_page()
    pg.set_default_timeout(8000)
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL)
    pg.wait_for_selector("#btn-open")
    pg.wait_for_timeout(1500)
    pg.evaluate(
        """() => import('/src/app.ts').then(a => a.openExternalPaths(["C:\\\\demo\\\\书库\\\\示例文档.pdf", "C:\\\\demo\\\\书库\\\\演示之书.epub"]))"""
    )
    pg.wait_for_timeout(2500)
    sf = snap(pg, "F 开档后即时")
    ftabs = sf.get("settings", {}).get("tabs", [])
    fj = json.dumps(ftabs, ensure_ascii=False)
    check("F1 PDF tab 进存档", "示例文档.pdf" in fj, ftabs)
    check("F2 EPUB tab 进存档", "演示之书.epub" in fj, ftabs)
    check("R 全程无页面异常", errs == [], errs)
    b.close()

print(f"\n{sum(results)}/{len(results)} 项通过")
sys.exit(0 if all(results) else 1)
