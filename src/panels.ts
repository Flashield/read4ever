/* 侧边面板：书签、收藏书架、历史记录、外观方案 */
import * as app from "./app";
import { BUILT_IN_THEMES, findThemeByName, getAllThemeNames, FONT_OPTIONS, systemDark } from "./themes";
import { showDropdown } from "./dropdown";
import { iconEl } from "./icons";
import type { BookshelfItem, CustomTheme } from "./types";

function $(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}

const PANELS = ["bookmark-panel", "bookshelf-panel", "history-panel", "theme-panel", "keyword-panel", "plugin-panel"];

const PANEL_MIN_W = 240;
const PANEL_MAX_W = 720;

function widthVar(side: "left" | "right"): string {
  return side === "left" ? "--panel-w-left" : "--panel-w";
}

export function panelWidth(id: string): number {
  let w = 0;
  try {
    w = parseInt(localStorage.getItem("rb-panel-w-" + id) || "", 10) || 0;
  } catch {
    /* localStorage 不可用时用默认宽度 */
  }
  if (w < PANEL_MIN_W) w = id === "keyword-panel" ? 360 : 300;
  return Math.min(PANEL_MAX_W, Math.max(PANEL_MIN_W, w));
}

export function applyPanelWidth(id: string, w: number, side: "left" | "right" = "right"): void {
  const panel = document.getElementById(id);
  if (panel) panel.style.width = w + "px";
  // 阅读区让位与查找栏避让共用这些变量
  document.documentElement.style.setProperty(widthVar(side), w + "px");
}

function clampPanelWidth(w: number): number {
  return Math.min(PANEL_MAX_W, Math.max(PANEL_MIN_W, Math.min(w, window.innerWidth - 280)));
}

/* 面板边缘拖拽调宽（宽度按面板分别记忆；side 决定手柄与拖动方向） */
export function initPanelResize(panel: HTMLElement, side: "left" | "right" = "right"): void {
  const handle = document.createElement("div");
  handle.className = "panel-resize" + (side === "left" ? " at-right" : "");
  handle.title = "拖拽调整面板宽度";
  panel.appendChild(handle);
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = panel.getBoundingClientRect().width;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      /* 指针已失效（合成事件/极快点抬）：触屏本有隐式捕获、鼠标路径不受影响 */
    }
    document.body.classList.add("resizing");
    const move = (ev: PointerEvent) => {
      const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
      applyPanelWidth(panel.id, clampPanelWidth(startW + delta), side);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing");
      try {
        localStorage.setItem("rb-panel-w-" + panel.id, panel.style.width);
      } catch {
        /* 忽略 */
      }
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  });
}

function openPanel(id: string): void {
  PANELS.forEach((p) => $(p).classList.add("hidden"));
  applyPanelWidth(id, panelWidth(id));
  $(id).classList.remove("hidden");
  document.body.classList.add("panel-open");
  if (id === "bookmark-panel") renderBookmarks();
  if (id === "bookshelf-panel") renderBookshelf();
  if (id === "history-panel") renderHistory();
  if (id === "theme-panel") syncThemeControls();
}

function closeAllPanels(): void {
  PANELS.forEach((p) => $(p).classList.add("hidden"));
  document.body.classList.remove("panel-open");
}

/* ========== 列表渲染 ========== */

/* 书架面板状态：行内编辑的书架 / 标签选中集 / 搜索词 / 行内标签编辑的条目 */
let shelfEdit: { mode: "create" } | { mode: "rename"; id: string } | null = null;
let bsTagFilter = new Set<string>();
let bsSearch = "";
let tagEditPath: string | null = null;

function rowEl(name: string, desc: string, onDelete?: () => void, onClick?: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "list-item";
  const info = document.createElement("div");
  info.className = "list-item-info";
  const n = document.createElement("div");
  n.className = "item-name";
  n.textContent = name;
  const d = document.createElement("div");
  d.className = "item-desc";
  d.textContent = desc;
  info.appendChild(n);
  info.appendChild(d);
  row.appendChild(info);
  if (onClick) {
    info.addEventListener("click", onClick);
  } else {
    row.style.cursor = "default";
  }
  if (onDelete) {
    const btn = document.createElement("button");
    btn.className = "item-delete";
    btn.replaceChildren(iconEl("i-x"));
    btn.title = "删除";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onDelete();
    });
    row.appendChild(btn);
  }
  return row;
}

function fmtTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟`;
  return `${Math.floor(sec / 3600)} 小时 ${Math.floor((sec % 3600) / 60)} 分`;
}

function renderBookmarks(): void {
  const list = $("bookmark-list");
  list.innerHTML = "";
  const all = app.state.store.bookmarks;
  if (all.length === 0) {
    list.innerHTML = '<div style="padding:16px;font-size:12px;color:var(--ui-text-faint)">暂无书签。按 Ctrl+B 在当前位置快速添加。</div>';
    return;
  }
  all.forEach((b, i) => {
    const isCurrent = b.filePath === app.state.filePath;
    list.appendChild(
      rowEl(
        b.description,
        `${isCurrent ? "本书" : b.filePath.split(/[\\/:]/).pop() || b.filePath} · ${fmtTime(b.created)} · ${Math.round(b.position * 100)}%`,
        () => app.deleteBookmarkAt(i),
        () => app.jumpBookmark(b.filePath, b.position)
      )
    );
  });
}

function renderBookshelf(): void {
  renderShelfBar();
  renderTagFilter();
  renderBookshelfList();
}

/* 书架行：chips 切换 + 行内新建/重命名 + 下拉确认删除 */
function renderShelfBar(): void {
  const bar = $("bookshelf-shelf-bar");
  bar.innerHTML = "";
  const editing = shelfEdit;
  if (editing) {
    const row = document.createElement("div");
    row.className = "shelf-edit";
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = editing.mode === "create" ? "新书架名称…" : "书架新名称…";
    input.value =
      editing.mode === "rename"
        ? app.state.store.bookshelves.find((s) => s.id === editing.id)?.name ?? ""
        : "";
    const ok = document.createElement("button");
    ok.textContent = "确定";
    const cancel = document.createElement("button");
    cancel.textContent = "取消";
    row.append(input, ok, cancel);
    bar.appendChild(row);
    input.focus();
    input.select();
    const confirmEdit = () => {
      const edit = shelfEdit;
      shelfEdit = null;
      if (edit?.mode === "create") app.addShelf(input.value);
      else if (edit?.mode === "rename") app.renameShelf(edit.id, input.value);
      renderBookshelf();
    };
    const closeEdit = () => {
      shelfEdit = null;
      renderBookshelf();
    };
    ok.addEventListener("click", confirmEdit);
    cancel.addEventListener("click", closeEdit);
    input.addEventListener("keydown", (e) => {
      e.stopPropagation(); // 防止 Esc 顺带关掉整个面板
      if (e.key === "Enter") confirmEdit();
      if (e.key === "Escape") closeEdit();
    });
    return;
  }
  const shelves = app.state.store.bookshelves;
  const active = app.activeShelf();
  shelves.forEach((s) => {
    const chip = document.createElement("button");
    chip.className = "shelf-chip" + (s.id === active.id ? " active" : "");
    chip.textContent = s.name;
    chip.title = s.name;
    chip.addEventListener("click", () => {
      if (s.id === active.id) return;
      bsTagFilter = new Set(); // 标签集随书架变化，清空选中
      tagEditPath = null;
      app.setActiveShelf(s.id);
    });
    bar.appendChild(chip);
  });
  const add = document.createElement("button");
  add.className = "shelf-chip shelf-new";
  add.textContent = "＋";
  add.title = "新建书架";
  add.addEventListener("click", () => {
    shelfEdit = { mode: "create" };
    renderBookshelf();
  });
  bar.appendChild(add);
  const ops = document.createElement("span");
  ops.className = "shelf-ops";
  const rn = document.createElement("button");
  rn.replaceChildren(iconEl("i-pencil"));
  rn.title = "重命名当前书架";
  rn.addEventListener("click", () => {
    shelfEdit = { mode: "rename", id: active.id };
    renderBookshelf();
  });
  const del = document.createElement("button");
  del.replaceChildren(iconEl("i-trash-2"));
  del.title = shelves.length <= 1 ? "至少保留一个书架" : "删除当前书架（条目随之删除）";
  if (shelves.length <= 1) del.disabled = true;
  del.addEventListener("click", (e) => {
    if (app.state.store.bookshelves.length <= 1) return;
    showDropdown(
      [
        { label: `删除书架「${active.name}」？${active.items.length} 个条目将一并删除`, disabled: true },
        { label: "删除", action: () => app.removeShelf(active.id) },
        { label: "取消", action: () => {} },
      ],
      (e as MouseEvent).clientX,
      (e as MouseEvent).clientY
    );
  });
  ops.append(rn, del);
  bar.appendChild(ops);
}

/* 标签筛选行：当前书架出现过的标签（多选并集），「全部」一键清除 */
function renderTagFilter(): void {
  const box = $("bookshelf-tag-filter");
  box.innerHTML = "";
  const tags = [...new Set(app.activeShelf().items.flatMap((it) => it.tags))];
  bsTagFilter = new Set([...bsTagFilter].filter((t) => tags.includes(t))); // 剪枝：切书架后清掉无效选中
  if (tags.length === 0) {
    box.classList.add("hidden");
    return;
  }
  box.classList.remove("hidden");
  const all = document.createElement("button");
  all.className = "bs-tag-filter-chip" + (bsTagFilter.size === 0 ? " on" : "");
  all.textContent = "全部";
  all.addEventListener("click", () => {
    bsTagFilter = new Set();
    renderBookshelf();
  });
  box.appendChild(all);
  tags.forEach((t) => {
    const on = bsTagFilter.has(t);
    const c = document.createElement("button");
    c.className = "bs-tag-filter-chip" + (on ? " on" : "");
    c.textContent = t;
    c.title = on ? "取消筛选该标签" : "按该标签筛选";
    c.addEventListener("click", () => {
      if (bsTagFilter.has(t)) bsTagFilter.delete(t);
      else bsTagFilter.add(t);
      renderBookshelf();
    });
    box.appendChild(c);
  });
}

/* 书架条目行：名称 + 标签 chips + 标签编辑 + 删除按钮（不用通用 rowEl，需塞标签） */
function renderBookshelfItemRow(item: BookshelfItem): HTMLElement {
  const shelfId = app.activeShelf().id;
  const row = document.createElement("div");
  row.className = "list-item";
  const info = document.createElement("div");
  info.className = "list-item-info";
  const n = document.createElement("div");
  n.className = "item-name";
  n.textContent = item.name;
  const d = document.createElement("div");
  d.className = "item-desc";
  d.textContent = `加入于 ${fmtTime(item.added)}`;
  info.append(n, d);
  if (item.tags.length > 0) {
    const tagRow = document.createElement("div");
    tagRow.className = "bs-tags";
    item.tags.forEach((t) => {
      const c = document.createElement("span");
      c.className = "bs-tag";
      c.textContent = t;
      tagRow.appendChild(c);
    });
    info.appendChild(tagRow);
  }
  info.addEventListener("click", () => app.openPath(item.filePath));
  row.appendChild(info);
  const tagBtn = document.createElement("button");
  tagBtn.className = "item-tag-edit";
  tagBtn.replaceChildren(iconEl("i-tag"));
  tagBtn.title = "编辑标签";
  tagBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    tagEditPath = tagEditPath === item.filePath ? null : item.filePath;
    renderBookshelfList();
  });
  row.appendChild(tagBtn);
  const del = document.createElement("button");
  del.className = "item-delete";
  del.replaceChildren(iconEl("i-x"));
  del.title = "删除";
  del.addEventListener("click", (e) => {
    e.stopPropagation();
    app.deleteBookshelfItem(shelfId, item.filePath);
  });
  row.appendChild(del);
  return row;
}

/* 行内标签编辑器：输入框（回车/逗号提交，可一次多个）+ 全局标签建议 chips */
function buildTagEditor(item: BookshelfItem): HTMLElement {
  const shelfId = app.activeShelf().id;
  const box = document.createElement("div");
  box.className = "bs-tag-editor";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "输入标签，回车添加（可逗号/空格分隔多个）";
  const close = document.createElement("button");
  close.className = "bs-tag-close";
  close.replaceChildren(iconEl("i-x"));
  close.title = "收起";
  const chips = document.createElement("div");
  chips.className = "bs-tag-editor-chips";
  const setTags = (tags: string[]) => {
    app.setBookshelfItemTags(shelfId, item.filePath, tags);
    renderBookshelf(); // 刷新行内 chips、编辑器开关态与筛选行
  };
  const addFromInput = () => {
    const parts = input.value.split(/[,，、\s]+/).filter(Boolean);
    if (parts.length) setTags([...item.tags, ...parts]);
    else input.focus();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation(); // 防止 Esc 顺带关掉面板
    if (e.key === "Enter") {
      e.preventDefault();
      addFromInput();
    }
    if (e.key === "Escape") {
      tagEditPath = null;
      renderBookshelf();
    }
  });
  close.addEventListener("click", () => {
    tagEditPath = null;
    renderBookshelf();
  });
  app.allShelfTags().forEach((t) => {
    const on = item.tags.includes(t);
    const c = document.createElement("button");
    c.className = "bs-tag-suggest" + (on ? " on" : "");
    c.replaceChildren(iconEl(on ? "i-check" : "i-plus"), document.createTextNode(" " + t));
    c.addEventListener("click", () => {
      setTags(on ? item.tags.filter((x) => x !== t) : [...item.tags, t]);
    });
    chips.appendChild(c);
  });
  const inputRow = document.createElement("div");
  inputRow.className = "bs-tag-input-row";
  inputRow.append(input, close);
  box.append(inputRow, chips);
  return box;
}

/* 过滤 + 排序：命中任一选中标签即显示（并集），按命中标签数降序（sort 稳定，同数保持原顺序） */
function visibleBookshelfItems(): { item: BookshelfItem; hits: number }[] {
  const shelf = app.activeShelf();
  const out: { item: BookshelfItem; hits: number }[] = [];
  for (const it of shelf.items) {
    const nameOk =
      !bsSearch || it.name.toLowerCase().includes(bsSearch) || it.filePath.toLowerCase().includes(bsSearch);
    if (!nameOk) continue;
    if (bsTagFilter.size === 0) {
      out.push({ item: it, hits: 0 });
      continue;
    }
    const hits = it.tags.filter((t) => bsTagFilter.has(t)).length;
    if (hits > 0) out.push({ item: it, hits });
  }
  if (bsTagFilter.size > 0) out.sort((a, b) => b.hits - a.hits);
  return out;
}

function renderBookshelfList(): void {
  const list = $("bookshelf-list");
  list.innerHTML = "";
  const shelf = app.activeShelf();
  if (shelf.items.length === 0) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:16px;font-size:12px;color:var(--ui-text-faint)";
    empty.textContent = `「${shelf.name}」空空如也。打开一本书后点「添加当前」收进来。`;
    list.appendChild(empty);
    return;
  }
  const visible = visibleBookshelfItems();
  if (tagEditPath && !visible.some((v) => v.item.filePath === tagEditPath)) tagEditPath = null;
  if (visible.length === 0) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:16px;font-size:12px;color:var(--ui-text-faint)";
    empty.textContent = "没有匹配的收藏，试试调整搜索词或标签筛选。";
    list.appendChild(empty);
    return;
  }
  visible.forEach(({ item }) => {
    list.appendChild(renderBookshelfItemRow(item));
    if (tagEditPath === item.filePath) list.appendChild(buildTagEditor(item));
  });
}

function renderHistory(): void {
  const list = $("history-list");
  list.innerHTML = "";
  const all = app.state.store.history;
  if (all.length === 0) {
    list.innerHTML = '<div style="padding:16px;font-size:12px;color:var(--ui-text-faint)">暂无阅读记录。</div>';
    return;
  }
  all.forEach((h, i) => {
    list.appendChild(
      rowEl(
        h.fileName,
        `${fmtTime(h.lastRead)} · 读过 ${fmtDuration(h.readSeconds)} · ${Math.round(h.position * 100)}%`,
        () => app.deleteHistoryAt(i),
        () => app.openPath(h.filePath)
      )
    );
  });
}

/* ========== 外观方案面板 ========== */

function rebuildThemeSelect(): void {
  const sel = $("theme-select") as HTMLSelectElement;
  const s = app.state.store.settings;
  sel.innerHTML = "";
  for (const name of getAllThemeNames(s.customThemes)) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    sel.appendChild(opt);
  }
  sel.value = s.themeName;
  if (sel.value !== s.themeName && sel.options.length) {
    const custom = document.createElement("option");
    custom.value = s.themeName;
    custom.textContent = s.themeName;
    sel.appendChild(custom);
    sel.value = s.themeName;
  }
}

/* ADR 0005 跟随系统：槽位下拉（内置+已保存自定义方案；不含「自定义」临态） */
function rebuildSlotSelect(sel: HTMLSelectElement, value: string): void {
  const s = app.state.store.settings;
  sel.innerHTML = "";
  const names = getAllThemeNames(s.customThemes);
  for (const name of names) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    sel.appendChild(opt);
  }
  sel.value = value;
  if (sel.value !== value && names.length) sel.value = names[0];
}

function syncShellFollowControls(): void {
  const s = app.state.store.settings;
  const isSystem = s.shellMode === "system";
  ($("shell-mode-select") as HTMLSelectElement).value = s.shellMode;
  $("light-theme-group").classList.toggle("hidden", !isSystem);
  $("dark-theme-group").classList.toggle("hidden", !isSystem);
  if (isSystem) {
    rebuildSlotSelect($("light-theme-select") as HTMLSelectElement, s.lightThemeName || s.themeName);
    rebuildSlotSelect($("dark-theme-select") as HTMLSelectElement, s.systemDarkTheme);
  }
}

/* 删除自定义方案的两段式武装状态：首点变「确认删除？」，再点执行；
   syncThemeControls（换选方案/面板重开）一律解除武装防误删 */
let deleteThemeArmed = false;

function disarmDeleteTheme(): void {
  deleteThemeArmed = false;
  ($("delete-custom-theme") as HTMLElement).textContent = "删除方案";
}

function syncThemeControls(): void {
  const s = app.state.store.settings;
  const t = findThemeByName(s.themeName, s.customThemes);
  const isCustom = !t && s.themeName === "自定义";
  rebuildThemeSelect();
  ($("bg-color") as HTMLInputElement).value = t?.bg ?? (isCustom ? s.customBg || "#ffffff" : "#ffffff");
  ($("text-color") as HTMLInputElement).value = t?.text ?? (isCustom ? s.customText || "#000000" : "#000000");
  const fontSel = $("font-family") as HTMLSelectElement;
  fontSel.value = s.fontFamily;
  if (fontSel.value !== s.fontFamily) {
    const opt = document.createElement("option");
    opt.value = s.fontFamily;
    opt.textContent = s.fontFamily;
    fontSel.appendChild(opt);
    fontSel.value = s.fontFamily;
  }
  ($("font-size") as HTMLInputElement).value = String(s.fontSize);
  $("font-size-val").textContent = String(s.fontSize);
  ($("line-spacing") as HTMLInputElement).value = String(s.lineSpacing);
  $("line-spacing-val").textContent = String(s.lineSpacing);
  ($("reader-pad-x") as HTMLInputElement).value = String(s.readerPadX);
  $("reader-pad-x-val").textContent = String(s.readerPadX);
  document.querySelectorAll(".size-preset").forEach((b) => {
    b.classList.toggle("active", Number((b as HTMLElement).dataset.size) === s.fontSize);
  });
  // 删除方案只对自定义方案可见（内置 12 例不可删）；换选即解除两段式武装
  $("delete-custom-theme").classList.toggle("hidden", !s.customThemes.some((t) => t.name === s.themeName));
  disarmDeleteTheme();
  syncShellFollowControls();
}

function reapplyLook(): void {
  const s = app.state.store.settings;
  const bg = ($("bg-color") as HTMLInputElement).value;
  const text = ($("text-color") as HTMLInputElement).value;
  const t = findThemeByName(s.themeName, s.customThemes);
  // 先落账再应用（顺序病根修复，2026-12-01 用户实测报病）：applyAppearance /
  // applyCustomLook 会同步派发 rb-theme-changed，面板开着时监听里 syncThemeControls
  // 以 settings 回填控件——旧顺序「先应用后落账」让回填把滑杆弹回旧值、随后的赋值
  // 读到的正是被弹回的值，字号/行距/页边距拖动永不生效
  s.fontFamily = ($("font-family") as HTMLSelectElement).value;
  s.fontSize = Number(($("font-size") as HTMLInputElement).value);
  s.lineSpacing = Number(($("line-spacing") as HTMLInputElement).value);
  s.readerPadX = Number(($("reader-pad-x") as HTMLInputElement).value) || s.readerPadX;
  if (t && t.bg === bg && t.text === text) {
    app.applyAppearance();
  } else {
    app.applyCustomLook(bg, text);
    app.applyAppearance(); // applyCustomLook 落 customBg/Text 后按 settings 全量重应用
  }
  $("font-size-val").textContent = String(s.fontSize);
  $("line-spacing-val").textContent = String(s.lineSpacing);
  $("reader-pad-x-val").textContent = String(s.readerPadX);
  document.querySelectorAll(".size-preset").forEach((b) => {
    b.classList.toggle("active", Number((b as HTMLElement).dataset.size) === s.fontSize);
  });
  document.dispatchEvent(new CustomEvent("rb-theme-changed"));
}

function initThemePanel(): void {
  // 字体下拉改为跨平台字体栈选项（Windows/macOS 各有对应字体）
  const fontSel = $("font-family") as HTMLSelectElement;
  fontSel.innerHTML = "";
  for (const f of FONT_OPTIONS) {
    const opt = document.createElement("option");
    opt.value = f.value;
    opt.textContent = f.label;
    fontSel.appendChild(opt);
  }

  $("theme-select").addEventListener("change", () => {
    const name = ($("theme-select") as HTMLSelectElement).value;
    app.applyThemeByName(name);
    syncThemeControls();
  });
  // ADR 0005 跟随系统：模式切换（首切 system 播种亮槽）+ 双槽选择（匹配当前系统态即生效）
  $("shell-mode-select").addEventListener("change", () => {
    const s = app.state.store.settings;
    s.shellMode = ($("shell-mode-select") as HTMLSelectElement).value;
    if (s.shellMode === "system" && !s.lightThemeName) {
      s.lightThemeName = findThemeByName(s.themeName, s.customThemes) ? s.themeName : "白纸";
    }
    app.applyAppearance();
    app.persist();
    syncShellFollowControls();
  });
  const slotHandler = (key: "lightThemeName" | "systemDarkTheme", selId: string) => () => {
    const s = app.state.store.settings;
    s[key] = ($(selId) as HTMLSelectElement).value;
    if ((key === "lightThemeName") !== systemDark()) {
      app.applyAppearance(); // 与当前系统态匹配的槽：立即生效；另一槽只记录待翻转
    }
    app.persist();
  };
  $("light-theme-select").addEventListener("change", slotHandler("lightThemeName", "light-theme-select"));
  $("dark-theme-select").addEventListener("change", slotHandler("systemDarkTheme", "dark-theme-select"));
  $("bg-color").addEventListener("input", reapplyLook);
  $("text-color").addEventListener("input", reapplyLook);
  $("font-family").addEventListener("change", reapplyLook);
  $("font-size").addEventListener("input", () => {
    $("font-size-val").textContent = ($("font-size") as HTMLInputElement).value;
    reapplyLook();
  });
  $("line-spacing").addEventListener("input", () => {
    $("line-spacing-val").textContent = ($("line-spacing") as HTMLInputElement).value;
    reapplyLook();
  });
  $("reader-pad-x").addEventListener("input", () => {
    $("reader-pad-x-val").textContent = ($("reader-pad-x") as HTMLInputElement).value;
    reapplyLook();
  });
  // 删除当前选中的自定义方案（#22 修订）：两段式确认——首点武装（文案变「确认删除？」），
  // 再点执行；换选方案/面板重开由 syncThemeControls → disarmDeleteTheme 解除武装。
  // 删除时清扫全部引用：当前主题回退白纸，跟随系统双槽指向被删方案一并回内置默认
  $("delete-custom-theme").addEventListener("click", () => {
    if (!deleteThemeArmed) {
      deleteThemeArmed = true;
      $("delete-custom-theme").textContent = "确认删除？";
      return;
    }
    disarmDeleteTheme();
    const s = app.state.store.settings;
    const name = s.themeName;
    if (!s.customThemes.some((t) => t.name === name)) return; // 内置方案不可删
    s.customThemes = s.customThemes.filter((t) => t.name !== name);
    if (s.lightThemeName === name) s.lightThemeName = "白纸";
    if (s.systemDarkTheme === name) s.systemDarkTheme = "夜间黑";
    if (s.themeName === name) s.themeName = "白纸";
    app.applyAppearance();
    app.persist();
    syncThemeControls();
  });
  document.querySelectorAll(".size-preset").forEach((b) => {
    b.addEventListener("click", () => {
      ($("font-size") as HTMLInputElement).value = (b as HTMLElement).dataset.size || "18";
      reapplyLook();
    });
  });
  $("save-custom-theme").addEventListener("click", () => {
    const s = app.state.store.settings;
    const nameInput = $("custom-theme-name") as HTMLInputElement;
    const name = nameInput.value.trim() || `自定义${s.customThemes.length + 1}`;
    if ([...BUILT_IN_THEMES.map((t) => t.name)].includes(name)) {
      app.toast("不能使用内置方案名称");
      return;
    }
    const cur = findThemeByName(name, s.customThemes);
    const theme: CustomTheme = {
      name,
      bg: ($("bg-color") as HTMLInputElement).value,
      text: ($("text-color") as HTMLInputElement).value,
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      lineSpacing: s.lineSpacing,
    };
    if (cur) {
      s.customThemes[s.customThemes.indexOf(cur)] = theme;
    } else {
      s.customThemes.push(theme);
    }
    s.themeName = name;
    nameInput.value = "";
    app.persist();
    app.toast(`已保存方案「${name}」`);
    rebuildThemeSelect();
    syncThemeControls(); // 保存即选中（themeName=name）：删除按钮显隐等控件态跟着刷新
  });
}

/* ========== 初始化 ========== */

export function initPanels(): void {
  document.querySelectorAll(".side-panel .panel-close").forEach((btn) => {
    btn.addEventListener("click", closeAllPanels);
  });
  PANELS.forEach((id) => {
    const panel = document.getElementById(id);
    if (panel) initPanelResize(panel);
  });

  $("bookmark-add").addEventListener("click", () => {
    const desc = ($("bookmark-desc") as HTMLInputElement).value.trim();
    app.addBookmark(desc || undefined);
    ($("bookmark-desc") as HTMLInputElement).value = "";
    renderBookmarks();
  });
  $("bookmark-desc").addEventListener("keydown", (e) => {
    if (e.key === "Enter") ($("bookmark-add") as HTMLButtonElement).click();
  });

  $("bookshelf-search").addEventListener("input", () => {
    bsSearch = ($("bookshelf-search") as HTMLInputElement).value.trim().toLowerCase();
    renderBookshelfList();
  });

  $("bookshelf-add").addEventListener("click", () => {
    const name = ($("bookshelf-name") as HTMLInputElement).value.trim();
    app.addToBookshelf(name || undefined);
    ($("bookshelf-name") as HTMLInputElement).value = "";
    renderBookshelf();
  });
  $("bookshelf-name").addEventListener("keydown", (e) => {
    if (e.key === "Enter") ($("bookshelf-add") as HTMLButtonElement).click();
  });

  $("history-clear").addEventListener("click", () => app.clearHistory());

  initThemePanel();

  // 跨模块事件
  document.addEventListener("rb-open-panel", (e) => openPanel((e as CustomEvent).detail as string));
  document.addEventListener("rb-escape", () => closeAllPanels());
  document.addEventListener("rb-store-changed", () => {
    if (!$("bookmark-panel").classList.contains("hidden")) renderBookmarks();
    if (!$("bookshelf-panel").classList.contains("hidden")) renderBookshelf();
    if (!$("history-panel").classList.contains("hidden")) renderHistory();
  });
  document.addEventListener("rb-theme-changed", () => {
    if (!$("theme-panel").classList.contains("hidden")) syncThemeControls();
  });
}
