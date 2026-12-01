#!/usr/bin/env python3
"""文件夹栏多根（本地多文件夹并列浏览）—— 浏览器验收。用法：先起**全新** dev 服务器，再 `python3 -I scripts/verify/verify_folder_multiroot.py`。
全部 PASS 退出码 0。mock 目录选择按 MOCK_DIRS 循环（书库→传统→01组→03组→…），反复「添加文件夹」可累加出多根。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"
BOOKS = "C:\\demo\\书库"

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
    page.wait_for_timeout(1500)  # boot 约需 1 秒

    def header():
        return page.eval_on_selector("#folder-path", "e => e.textContent")

    def header_title():
        return page.eval_on_selector("#folder-path", "e => e.title")

    def root_count():
        return page.locator("#folder-tree > .ft-node").count()

    def tree_row(path):
        return page.locator(f"#folder-tree .ft-row[data-path='{css(path)}']").count()

    def list_names():
        return page.eval_on_selector_all("#folder-list .fl-name", "els => els.map(e => e.textContent)")

    def toast():
        return page.eval_on_selector_all("#rb-toast", "els => els[0]?.textContent ?? null")

    def roots_seam():
        return page.evaluate("() => window.__RB_FOLDER_ROOTS__ ?? null")

    def last_seam():
        return page.evaluate("() => window.__RB_FOLDER_LAST__ ?? null")

    def pick():
        # 工具栏 📁 自 fdb964a（文件夹/SMB 按钮合并）起只开面板恢复上次标签，不再直弹
        # 目录选择；「添加文件夹」入口在面板头 #folder-pick（桌面恒见，移动端被替换为书库）
        page.click("#btn-folder")
        page.click("#folder-pick")  # mock 目录选择循环出下一个目录
        page.wait_for_timeout(400)

    def click_row(path):
        page.click(f"#folder-tree .ft-row[data-path='{css(path)}']")
        page.wait_for_timeout(400)

    def row_menu(path):
        # ⋯ 悬停才可见（坑清单惯例）：直接 DOM 派发 contextmenu
        page.eval_on_selector(
            f"#folder-tree .ft-row[data-path='{css(path)}']",
            "e => e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))",
        )
        page.wait_for_timeout(200)

    def menu_items():
        return page.eval_on_selector_all("#dropdown-content .dropdown-item", "els => els.map(e => e.textContent)")

    def click_item(text):
        page.click(f"#dropdown-content .dropdown-item:has-text('{text}')")
        page.wait_for_timeout(400)

    # A1 首次添加：面板打开、单根显示根名、新根自动展开
    pick()
    check("A1 首次添加=开面板+书库根+显根名",
          page.eval_on_selector("#folder-panel", "e => !e.classList.contains('hidden')")
          and root_count() == 1 and header() == "书库" and tree_row(BOOKS) == 1,
          (root_count(), header()))
    check("A1b 新根自动展开", tree_row(BOOKS + "\\鲁迅杂文.txt") == 1, tree_row(BOOKS + "\\鲁迅杂文.txt"))

    # A2 点根行收起
    click_row(BOOKS)
    check("A2 点根行收起展开", tree_row(BOOKS + "\\鲁迅杂文.txt") == 0, None)

    # A3 第二根：新根自动展开、既有根保持收起；多根头部计数
    pick()  # 传统
    check("A3 多根并列+头部「2 个文件夹」", root_count() == 2 and header() == "2 个文件夹", (root_count(), header()))
    check("A3b 新根展开、旧根保持收起",
          tree_row(BOOKS + "\\传统\\传统小说.txt") == 1 and tree_row(BOOKS + "\\鲁迅杂文.txt") == 0,
          (tree_row(BOOKS + "\\传统\\传统小说.txt"), tree_row(BOOKS + "\\鲁迅杂文.txt")))

    # A4 聚合列表：多根时相对路径带根名前缀、无裸名歧义
    names = list_names()
    check("A4 聚合列表带根名前缀",
          "书库/西游记选段.txt" in names and "传统/传统小说.txt" in names and "传统小说.txt" not in names,
          names[:8])

    # A5 第三/四根入列
    pick()  # 01组
    pick()  # 03组
    check("A5 第三/四根入列", root_count() == 4 and header() == "4 个文件夹", (root_count(), header()))

    # A6 精确去重：第五次循环回书库
    pick()  # 书库（重复）
    check("A6 重复添加去重+提示", root_count() == 4 and toast() == "「书库」已在文件夹列表中", (root_count(), toast()))

    # A7 根行菜单：移除入列、重命名/删除不出根行
    row_menu(BOOKS + "\\传统")
    items = menu_items()
    check("A7 根行菜单含移除、无重命名删除",
          "移除此文件夹" in items and "重命名" not in items and "删除（进回收站）" not in items, items)
    click_item("移除此文件夹")
    check("A7b 移除后 3 根、列表无该根文件",
          root_count() == 3 and header() == "3 个文件夹" and "传统/传统小说.txt" not in list_names(),
          (root_count(), header()))

    # A8 定位自动追加：移除书库根后定位其下文件 → 所在目录自动回列表
    click_row(BOOKS)  # 重新展开书库（嵌套根：书库子树里也有传统行，不影响）
    click_row(BOOKS + "\\西游记选段.txt")  # 真实 UI 打开文件
    row_menu(BOOKS)
    click_item("移除此文件夹")
    check("A8 移除书库后剩 2 根", root_count() == 2 and header() == "2 个文件夹", (root_count(), header()))
    page.click("#tab-bar .tab:has-text('西游记选段.txt')", button="right")
    page.wait_for_timeout(200)
    click_item("在文件夹栏中定位")
    xiyouji = css(BOOKS + "\\西游记选段.txt")
    located = page.locator(f"#folder-panel .located[data-path='{xiyouji}']").count()
    check("A8b 定位自动追加为新根+高亮",
          root_count() == 3 and header() == "3 个文件夹" and toast() == "已把「书库」加入文件夹列表" and located == 1,
          (root_count(), toast(), located))

    # A9 持久化落点：folderRoots 顺序 + lastFolderPath=最近添加的根 + tooltip 列全部
    expect_roots = [BOOKS + "\\01组", BOOKS + "\\03组", BOOKS]
    check("A9 folderRoots 写入存档+lastFolderPath", roots_seam() == expect_roots and last_seam() == BOOKS,
          (roots_seam(), last_seam()))
    check("A9b 多根头部 tooltip 列全部", header_title() == "\n".join(expect_roots), header_title())

    # A10 清空全部根：回未选择状态，且 lastFolderPath 连带清零（防 mergeDefaults 复活）
    for _ in range(3):
        page.eval_on_selector(
            "#folder-tree > .ft-node > .ft-row",
            "e => e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))",
        )
        page.wait_for_timeout(200)
        click_item("移除此文件夹")
    check("A10 清空后回未选择状态",
          root_count() == 0 and header() == "未选择文件夹" and roots_seam() == [] and last_seam() == "",
          (root_count(), header(), roots_seam(), last_seam()))
    tree_text = page.eval_on_selector("#folder-tree", "e => e.textContent")
    list_text = page.eval_on_selector("#folder-list", "e => e.textContent")
    check("A10b 空态文案指向添加", "添加文件夹" in tree_text and "尚未打开文件夹" in list_text, (tree_text, list_text))

    # A11 清空后重新添加（播种防线不复活、新添加正常走）
    pick()  # 第 6 次 → MOCK_DIRS[1]=传统
    check("A11 清空后可重新添加", root_count() == 1 and header() == "传统" and roots_seam() == [BOOKS + "\\传统"],
          (root_count(), header(), roots_seam()))

    check("页面零报错", not errors, errors)

    browser.close()

sys.exit(0 if all(results) else 1)
