/* 菜单栏下拉定义与工具栏绑定 */
import * as app from "./app";
import * as reader from "./reader";
import * as folder from "./folder";
import { api } from "./api";
import * as registry from "./plugins/registry";
import { isMobile } from "./platform";
import { showDropdown, hideDropdown, isOpen, type MenuItemDef } from "./dropdown";
import { iconEl } from "./icons";

const MENUS: Record<string, () => MenuItemDef[]> = {
  file: () => [
    { label: "打开文件…", shortcut: "Ctrl+O", action: () => app.openFileDialog() },
    { label: "添加文件夹…", shortcut: "Ctrl+Shift+O", action: () => void folder.pickFolder() },
    {
      label: "浏览 SMB 远程共享…",
      shortcut: "Ctrl+Alt+O",
      action: () => void folder.openSmbPanel(),
    },
    { sep: true },
    { label: "上一个文件", shortcut: "Ctrl+PgUp", action: () => app.gotoPrevFile(), disabled: !app.state.filePath && !registry.isActive() },
    { label: "下一个文件", shortcut: "Ctrl+PgDn", action: () => app.gotoNextFile(), disabled: !app.state.filePath && !registry.isActive() },
    { sep: true },
    { label: "另存为…", shortcut: "Ctrl+S", action: () => app.saveAs(), disabled: !app.state.filePath },
    { label: "关闭标签页", shortcut: "Ctrl+W", action: () => app.closeFile(), disabled: !app.state.filePath && !registry.isActive() },
    { sep: true },
    { label: "隐藏到托盘", shortcut: "T", action: () => app.hideToTray(), desktopOnly: true },
    { label: "退出", shortcut: "Ctrl+Q", action: () => app.exitApp(), desktopOnly: true },
  ],
  view: () => [
    { label: "外观方案…", action: () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "theme-panel" })) },
    { sep: true },
    {
      label: "简繁显示",
      children: () => [
        { label: "简体显示", checked: () => app.state.displayMode === "simplified", action: () => app.setDisplayMode("simplified") },
        { label: "繁体显示", checked: () => app.state.displayMode === "traditional", action: () => app.setDisplayMode("traditional") },
        { label: "原码显示", checked: () => app.state.displayMode === "auto", action: () => app.setDisplayMode("auto") },
      ],
    },
    { sep: true },
    { label: "双页模式", shortcut: "Ctrl+D", checked: () => reader.isDual(), action: () => app.toggleDual() },
    { label: "全屏阅读", shortcut: "F11", checked: () => app.isFullscreen(), action: () => app.toggleFullscreen() },
    { label: "无边框模式", shortcut: "F9", checked: () => app.isBorderless(), action: () => void app.toggleBorderless(), desktopOnly: true },
    { sep: true },
    {
      label: "窗口置顶",
      desktopOnly: true,
      children: () => [
        { label: "从不置顶", checked: () => app.getOnTopMode() === "never", action: () => app.setOnTop("never") },
        { label: "播放时置顶", checked: () => app.getOnTopMode() === "play", action: () => app.setOnTop("play") },
        { label: "总是置顶", checked: () => app.getOnTopMode() === "always", action: () => app.setOnTop("always") },
      ],
    },
  ],
  read: () => [
    {
      label: registry.isActive()
        ? app.isPlaying() ? "停止播放" : "开始播放"
        : app.isPlaying() ? "停止滚屏" : "开始滚屏",
      shortcut: "Space",
      action: () => app.togglePlayback(),
      disabled: !app.state.filePath && !registry.isActive(),
    },
    { label: "页模式翻页", shortcut: "P", checked: () => reader.getMode() === "page", action: () => app.toggleScrollMode() },
    { sep: true },
    {
      label: "滚屏速度",
      children: () => [
        { label: "加速", shortcut: "+", action: () => app.adjustSpeed(1) },
        { label: "减速", shortcut: "-", action: () => app.adjustSpeed(-1) },
        { label: "滚屏速度…", action: () => app.showSpeedPicker() },
      ],
    },
    { sep: true },
    {
      label: "跳转",
      children: () => [
        { label: "翻到下页", shortcut: "PgDn", action: () => reader.pageDown() },
        { label: "翻到上页", shortcut: "PgUp", action: () => reader.pageUp() },
        { label: "回到上次位置", shortcut: "Ctrl+Z", action: () => app.goBack() },
        {
          label: "回到顶部",
          shortcut: "Home",
          action: () => {
            app.jumpToRatio(0);
          },
        },
        {
          label: "跳到文末",
          shortcut: "End",
          action: () => {
            app.jumpToRatio(1);
          },
        },
      ],
    },
    { sep: true },
    { label: "添加书签", shortcut: "Ctrl+B", action: () => app.addBookmark(), disabled: !app.state.filePath },
    { label: "书签列表…", action: () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "bookmark-panel" })) },
  ],
  tool: () => [
    { label: "查找…", shortcut: "Ctrl+F", action: () => document.dispatchEvent(new CustomEvent("rb-open-find")), disabled: !app.state.filePath },
    { label: "关键词检索与统计…", shortcut: "Ctrl+K", action: () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "keyword-panel" })) },
    {
      label: "文本工具",
      children: () => [
        { label: "重新排版", shortcut: "F5", action: () => app.doReorder(), disabled: !app.state.filePath },
        { label: "局部编辑…", shortcut: "Ctrl+E", action: () => app.openEditor(), disabled: !app.state.filePath || app.state.isZip },
        { label: "以指定编码重新打开…", action: () => app.pickEncoding(), disabled: !app.state.filePath },
      ],
    },
    { sep: true },
    { label: "插件管理…", action: () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "plugin-panel" })) },
    { sep: true },
    {
      label: "收藏与历史",
      children: () => [
        { label: "加入收藏书架", shortcut: "Ctrl+Shift+S", action: () => app.addToBookshelf(), disabled: !app.state.filePath && !registry.isActive() },
        { label: "收藏书架…", action: () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "bookshelf-panel" })) },
        { label: "历史记录…", action: () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "history-panel" })) },
        { sep: true },
        { label: "清除历史记录", action: () => app.clearHistory() },
      ],
    },
    { sep: true },
    { label: "设置…", shortcut: "Ctrl+,", action: () => void import("./settings").then((m) => m.openSettings()) },
  ],
  plugin: () => [
    { label: "打开插件管理…", action: () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "plugin-panel" })) },
    { sep: true },
    ...registry.pluginMenuItems(),
  ],
  help: () => [
    { label: "快捷键列表…", shortcut: "F1", action: showShortcuts },
    { label: "关于 Read4Ever…", action: () => void showAbout() },
  ],
};

function showShortcuts(): void {
  app.showMessage(
    "快捷键列表",
    [
      "Ctrl+O        打开文件",
      "Ctrl+Shift+O  添加文件夹（左侧栏多根并列浏览）",
      "Ctrl+Alt+O    浏览 SMB 远程共享（左侧栏远程标签）",
      "Ctrl+PgUp/Dn  上一个/下一个文件（图片/视频视图内为上一张/下一个）",
      "Ctrl+Tab/⇧Tab 切换标签页（下一个/上一个）",
      "Space         滚屏/播放（文本滚屏；图片按所选模式播放、视频暂停/继续）",
      "1-9 / + / -   滚屏速度（点工具栏速度标签可输入任意像素值）",
      "P             切换连续滚屏 / 页模式翻页",
      "PgUp / PgDn   翻上一页 / 下一页",
      "Ctrl+Z        回到上次位置",
      "Home / End    回到顶部 / 跳到文末",
      "Ctrl+F        查找（? 通配任意一个字母或汉字）",
      "Ctrl+K        关键词检索与统计（组管理/统计/索引跳转）",
      "F3 / Shift+F3 查找下一个 / 上一个",
      "Ctrl+B        添加书签（书签列表：工具栏书签按钮或阅读菜单）",
      "Ctrl+Shift+S  加入收藏书架",
      "Ctrl+S        另存为（可选编码）",
      "Ctrl+E        局部编辑选中的文字",
      "F5            重新排版（去硬回车）",
      "Ctrl+D        双页模式",
      "F11           全屏阅读（碰屏幕边缘呼出各栏）",
      "F9            无边框模式（窗口化隐藏标题栏与所有界面栏，碰边呼出，按住中央拖动移窗）",
      "Alt+T         窗口置顶三态循环（从不→播放时→总是）",
      "Ctrl+W        关闭当前标签页（含其插件视图；最后一个回欢迎页）",
      "Ctrl+,        设置",
      "T             隐藏到系统托盘",
      "Ctrl+Q        退出",
      "Esc           退出全屏或无边框 / 关闭查找、面板、弹窗",
    ].join("\n")
  );
}

async function showAbout(): Promise<void> {
  let version = "";
  try {
    version = await api.getAppVersion();
  } catch {
    // 拿不到版本号（如浏览器 mock 异常）就不显示版本行，不弹错误
  }
  // mock 兜底返回「开发版」：直接标注开发版，避免「版本 开发版」的语义重复
  const vLine = !version ? "" : version === "开发版" ? "（开发版）" : `（版本 ${version}）`;
  app.showMessage(
    "关于 Read4Ever",
    `Read4Ever - 文本阅读器${vLine}\n\n` +
      "复刻自经典阅读软件 ReadBook 的便携功能：\n" +
      "· 打开 TXT 与 ZIP 内的 TXT，自动识别编码\n" +
      "· 十余种阅读配色方案，字体字号行距可调\n" +
      "· 连续滚屏 / 页模式自动翻页\n" +
      "· 书签、收藏书架、历史记录与启动自动恢复\n" +
      "· 查找（? 通配符）、重新排版、简繁显示切换\n" +
      "· 双页模式、全屏阅读、最小化到系统托盘\n\n" +
      "基于 Tauri 2 构建。"
  );
}

/* ========== 移动端全屏菜单抽屉（票 16，D8）========== */

/** 抽屉过滤（纯函数）：移动端剔除桌面专属项（隐藏到托盘/退出/无边框/置顶——窗口概念），
    并塌缩首尾/连续分隔线。桌面端原样返回。 */
export function filterDrawerItems(items: MenuItemDef[], mobile: boolean): MenuItemDef[] {
  if (!mobile) return items;
  const out: MenuItemDef[] = [];
  for (const item of items) {
    if (item.desktopOnly) continue;
    if (item.sep && (out.length === 0 || out[out.length - 1].sep)) continue;
    out.push(item);
  }
  while (out.length > 0 && out[out.length - 1].sep) out.pop();
  return out;
}

/* 菜单组标签：取桌面菜单栏现成文案并剥去 (F) 助记后缀 */
function menuLabel(key: string): string {
  const raw = document.querySelector(`#menu-bar .menu-item[data-menu="${key}"]`)?.textContent ?? "";
  return raw.replace(/\(.\)$/, "") || key;
}

let drawerTab: string | null = null;

function appendDrawerRow(body: HTMLElement, item: MenuItemDef, depth: number): void {
  if (item.customEl) {
    const row = document.createElement("div");
    row.className = "dropdown-item dropdown-custom";
    row.addEventListener("click", (e) => e.stopPropagation());
    row.appendChild(item.customEl);
    body.appendChild(row);
    return;
  }
  const row = document.createElement("div");
  row.className = "dropdown-item" + (item.disabled ? " disabled" : "");
  if (depth > 0) row.style.paddingLeft = `${18 + 16 * depth}px`;
  const label = document.createElement("span");
  if (item.checked?.()) label.appendChild(iconEl("i-check"));
  label.appendChild(document.createTextNode(item.label ?? ""));
  row.appendChild(label);
  if (!item.disabled) {
    row.addEventListener("click", () => {
      closeMenuDrawer();
      item.action?.();
    });
  }
  body.appendChild(row);
}

/* 抽屉分组手风琴（对应桌面子菜单）：分组行自身无动作，点击展开/收起其下条目，
   同层独占——展开一组自动收起兄弟组；切标签页/重开抽屉整体重建，天然全部收起。
   子层逐层过滤桌面专属项：整组专属（如「窗口置顶」）在此整体消失，过滤后为空的
   分组不渲染。此前为递归平铺（票 20）——插件二级子菜单曾是无动作死行，平铺修复了
   可选性但列表随分组变长，现改为二级展开（分组术语见 GLOSSARY）。 */
function appendDrawerRows(body: HTMLElement, items: MenuItemDef[], depth: number): void {
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement("div");
      sep.className = "dropdown-sep";
      body.appendChild(sep);
      continue;
    }
    if (item.children) {
      const sub = document.createElement("div");
      sub.className = "drawer-group-body hidden";
      appendDrawerRows(sub, filterDrawerItems(item.children(), isMobile()), depth + 1);
      if (![...sub.children].some((el) => !el.classList.contains("dropdown-sep"))) continue;
      const head = document.createElement("div");
      head.className = "dropdown-item drawer-group";
      if (depth > 0) head.style.paddingLeft = `${18 + 16 * depth}px`;
      const label = document.createElement("span");
      label.appendChild(document.createTextNode(item.label ?? ""));
      const arrow = document.createElement("span");
      arrow.className = "drawer-group-arrow";
      arrow.appendChild(iconEl("i-chevron-right"));
      head.appendChild(label);
      head.appendChild(arrow);
      head.addEventListener("click", () => {
        const opening = sub.classList.contains("hidden");
        for (const child of Array.from(body.children)) {
          if (child.classList.contains("drawer-group")) child.classList.remove("open");
          if (child.classList.contains("drawer-group-body")) child.classList.add("hidden");
        }
        if (opening) {
          head.classList.add("open");
          sub.classList.remove("hidden");
        }
      });
      body.appendChild(head);
      body.appendChild(sub);
      continue;
    }
    appendDrawerRow(body, item, depth);
  }
}

function renderDrawerBody(): void {
  const body = document.getElementById("drawer-body");
  if (!body || !drawerTab) return;
  body.innerHTML = "";
  appendDrawerRows(body, filterDrawerItems(MENUS[drawerTab](), isMobile()), 0);
}

function renderDrawerTabs(): void {
  const tabs = document.getElementById("drawer-tabs");
  if (!tabs) return;
  tabs.innerHTML = "";
  for (const key of Object.keys(MENUS)) {
    const tab = document.createElement("button");
    tab.className = "drawer-tab" + (key === drawerTab ? " active" : "");
    tab.type = "button";
    tab.textContent = menuLabel(key);
    tab.addEventListener("click", () => {
      drawerTab = key;
      renderDrawerTabs();
      renderDrawerBody();
    });
    tabs.appendChild(tab);
  }
}

export function openMenuDrawer(): void {
  const drawer = document.getElementById("menu-drawer");
  if (!drawer) return;
  hideDropdown();
  drawerTab = drawerTab ?? Object.keys(MENUS)[0];
  renderDrawerTabs();
  renderDrawerBody();
  drawer.classList.remove("hidden");
}

export function closeMenuDrawer(): void {
  document.getElementById("menu-drawer")?.classList.add("hidden");
}

/* ========== 菜单栏交互 ========== */

let activeMenuKey: string | null = null;

function menuX(key: string): number {
  const el = document.querySelector(`.menu-item[data-menu="${key}"]`) as HTMLElement | null;
  return el ? el.getBoundingClientRect().left : 8;
}

function openMenu(key: string): void {
  activeMenuKey = key;
  document.querySelectorAll(".menu-item").forEach((m) => m.classList.remove("active"));
  document.querySelector(`.menu-item[data-menu="${key}"]`)?.classList.add("active");
  showDropdown(MENUS[key](), menuX(key), 30);
}

export function initMenubar(): void {
  const items = document.querySelectorAll<HTMLElement>("#menu-bar .menu-item");
  items.forEach((el) => {
    const key = el.dataset.menu || "";
    el.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      if (isOpen() && activeMenuKey === key) {
        hideDropdown();
        activeMenuKey = null;
      } else {
        openMenu(key);
      }
    });
    // 已有菜单打开时，悬停切换
    el.addEventListener("mouseenter", () => {
      if (isOpen() && activeMenuKey !== key) openMenu(key);
    });
  });

  /* ========== 工具栏 ========== */
  const bind = (id: string, fn: () => void) => {
    document.getElementById(id)?.addEventListener("click", fn);
  };
  bind("btn-open", () => app.openFileDialog());
  // 文件夹按钮：打开左侧栏（本地/远程标签合并入口，恢复上次标签；SMB 按钮已并入）
  bind("btn-folder", () => void folder.openFolderPanel());
  bind("btn-prev-file", () => app.gotoPrevFile());
  bind("btn-next-file", () => app.gotoNextFile());
  bind("btn-scroll", () => app.togglePlayback());
  bind("btn-page-mode", () => app.toggleScrollMode());
  bind("btn-find", () => document.dispatchEvent(new CustomEvent("rb-open-find")));
  bind("btn-keyword", () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "keyword-panel" })));
  bind("btn-bookmark", () => app.addBookmark());
  bind("btn-bookmark-list", () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "bookmark-panel" })));
  bind("btn-bookshelf", () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "bookshelf-panel" })));
  bind("btn-history", () => document.dispatchEvent(new CustomEvent("rb-open-panel", { detail: "history-panel" })));
  bind("btn-reorder", () => app.doReorder());
  bind("btn-simp-trad", () => app.cycleDisplayMode());
  bind("btn-dual-page", () => app.toggleDual());
  bind("btn-fullscreen", () => app.toggleFullscreen());
  bind("btn-borderless", () => void app.toggleBorderless());
  bind("btn-on-top", () => app.cycleOnTop());
  bind("btn-hide", () => app.hideToTray());

  // 状态/工具栏速度标签：点击弹出具体数值的速度选择
  document.getElementById("speed-label")?.addEventListener("click", () => app.showSpeedPicker());

  /* ========== 移动端：汉堡菜单抽屉（D8）========== */
  document.getElementById("btn-hamburger")?.addEventListener("click", () => openMenuDrawer());
  document.getElementById("drawer-close")?.addEventListener("click", () => closeMenuDrawer());
  document.addEventListener("rb-escape", () => closeMenuDrawer());

  /* ========== 移动合并行（横屏体验优化）========== */
  applyMergedBar();
  MERGE_MQ.addEventListener("change", applyMergedBar);
}

/* ========== 移动合并行：顶条+工具栏并成一行（横屏体验优化）==========
   6 个核心入口按移动布局断点移入 #mobile-topbar（断点与 styles.css 移动块同一口径：
   宽<768 或 高<600；窄桌面窗口同受影响，与布局范式判定一致）。按钮元素移动复用
   不复制（menubar 的 ID 绑定在 initMenubar 时已挂好，移动不脱落），桌面恢复时按
   记下的原锚点插回原位，桌面工具栏顺序与外观零变化。速度标签在顶条内由
   app.updateUI 写紧凑文案（⚡135，见 app.ts）。 */
const MERGE_MQ = window.matchMedia("(max-width: 767.98px), (max-height: 599.98px)");
const MERGE_IDS = ["btn-open", "btn-scroll", "speed-label", "btn-find", "btn-bookmark", "btn-fullscreen"];
const mergeAnchors = new Map<string, ChildNode | null>();

function applyMergedBar(): void {
  const bar = document.getElementById("mobile-topbar");
  if (!bar) return;
  for (const id of MERGE_IDS) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (MERGE_MQ.matches) {
      if (!mergeAnchors.has(id)) mergeAnchors.set(id, el.nextSibling); // 原锚点只记首次
      bar.appendChild(el); // 顶条内顺序即数组序：打开/播放/速度/查找/书签/全屏
    } else if (mergeAnchors.has(id)) {
      const anchor = mergeAnchors.get(id) ?? null;
      (anchor ? anchor.parentElement : el.parentElement)?.insertBefore(el, anchor);
    }
  }
  app.updateUI(); // 速度文案随位置切换（顶条内写 ⚡ 紧凑形式）
}
