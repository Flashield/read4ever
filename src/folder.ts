/* 左侧文件夹侧栏：多根并列树状浏览（懒展开）+ 文件列表（递归/过滤）+ 文件操作 */
import { api } from "./api";
import * as app from "./app";
import { showDropdown, type MenuItemDef } from "./dropdown";
import { iconHtml } from "./icons";
import { canOpenFile } from "./plugins/registry";
import { applyPanelWidth, initPanelResize, panelWidth } from "./panels";
import { isMobile } from "./platform";
import type { FileEntry } from "./types";

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

const SCAN_CAP = 2000; // 递归扫描文件数上限

/** 书库根存储令牌（票 14）：get_library_dir 移动端返回值，abs_in(".") 即书库根。
 *  "." 非空，roots 含它即有根；显示名按 rootNameOf 特判 */
const LIBRARY_TOKEN = ".";

let roots: string[] = []; // 根文件夹列表（本地多根并列，按添加顺序；移动端恒为书库单根）
let open = false;
let expanded = new Set<string>();
const childrenCache = new Map<string, FileEntry[]>();
const nodeRows = new Map<string, HTMLElement>(); // 目录路径 → 树节点元素（行内编辑定位用）
let lastLoadFailed = false; // 最近一次目录读取失败（定位时据此区分「目录读不出来」与「文件不在列表里」）
let listRecursive = false;
let filterText = "";

const panelEl = () => $("folder-panel");

/* ========== 本地 / 远程标签页 ========== */

/** 切换左侧面板标签（本地/远程）；远程首切时渲染服务器树。持久化到 settings.folderTab */
export async function switchSideTab(tab: "local" | "smb"): Promise<void> {
  $("lptab-local").classList.toggle("active", tab === "local");
  $("lptab-smb").classList.toggle("active", tab === "smb");
  $("folder-local").classList.toggle("hidden", tab !== "local");
  $("folder-smb").classList.toggle("hidden", tab !== "smb");
  app.state.store.settings.folderTab = tab === "smb" ? "smb" : "";
  app.persist();
  if (tab === "smb") {
    await import("./smb").then((m) => m.ensureRendered());
  }
}

/* ========== 打开 / 关闭 ========== */

export async function openFolderPanel(): Promise<void> {
  if (open) {
    await renderAll();
    return;
  }
  open = true;
  applyPanelWidth("folder-panel", panelWidth("folder-panel"), "left");
  panelEl().classList.remove("hidden");
  document.body.classList.add("folder-open");
  const s = app.state.store.settings;
  listRecursive = !!s.folderListRecursive;
  ($("folder-recursive") as HTMLInputElement).checked = listRecursive;
  // 恢复上次使用的标签（本地/远程）
  await switchSideTab(s.folderTab === "smb" ? "smb" : "local");
  if (!roots.length) {
    roots = s.folderRoots.filter(Boolean);
    // 移动端没有「选择任意目录」：根即书库（目录选择 iOS 硬性不支持，ADR 0002）
    if (!roots.length && isMobile()) roots = [LIBRARY_TOKEN];
  }
  await renderAll();
}

/** 打开文件夹侧栏并切到远程标签（SMB 入口统一缝）：菜单项、Ctrl+Alt+O、
 *  远程定位共用；与工具栏按钮（恢复上次标签）有意不同 */
export async function openSmbPanel(): Promise<void> {
  await openFolderPanel();
  await switchSideTab("smb");
}

function closeFolderPanel(): void {
  if (!open) return;
  open = false;
  panelEl().classList.add("hidden");
  document.body.classList.remove("folder-open");
}

/** 根文件夹显示名：书库令牌显示「书库」，其余取路径末段 */
function rootNameOf(p: string): string {
  return p === LIBRARY_TOKEN ? "书库" : pathToName(p);
}

/** path 落在哪个根内：取匹配的最长根前缀（父子嵌套同时在列时最具体的根胜出）；都不在返回 "" */
function rootOf(path: string): string {
  let hit = "";
  for (const r of roots) {
    if (path.startsWith(r) && r.length > hit.length) hit = r;
  }
  return hit;
}

/** 弹出目录选择框并把所选文件夹追加为根（可多个）。移动端没有目录选择（iOS 硬性不支持，
 *  ADR 0002）：改为把根重置回书库 */
export async function pickFolder(): Promise<void> {
  if (isMobile()) {
    await openFolderPanel();
    await setRoot(await api.getLibraryDir());
    app.toast("已回到书库根目录");
    return;
  }
  let dir: string | null;
  try {
    dir = await api.pickDirectory();
  } catch {
    app.toast("目录选择不可用");
    return;
  }
  if (!dir) return;
  await openFolderPanel();
  await addRoot(dir);
}

/** roots 的唯一落盘点：写回设置并持久化。根列表清空时连 lastFolderPath 一起清，
 *  防止下次启动 mergeDefaults 又把刻意移除的根播种回来 */
function persistRoots(): void {
  const s = app.state.store.settings;
  s.folderRoots = [...roots];
  if (!roots.length) s.lastFolderPath = "";
  app.persist();
}

/** 移动端专用：根恒为单数（书库令牌/定位所在目录），替换制（与旧单根行为一致） */
async function setRoot(path: string): Promise<void> {
  roots = path ? [path] : [];
  expanded = new Set(roots);
  childrenCache.clear();
  app.state.store.settings.lastFolderPath = path;
  persistRoots();
  await renderAll();
}

/** 桌面端：追加一个根（精确去重）；新根自动展开，既有根保持各自展开态 */
async function addRoot(path: string): Promise<void> {
  if (!path) return;
  if (roots.includes(path)) {
    app.toast(`「${rootNameOf(path)}」已在文件夹列表中`);
    return;
  }
  roots.push(path);
  expanded.add(path);
  app.state.store.settings.lastFolderPath = path; // 记「最近添加的根」
  persistRoots();
  await renderAll();
}

/** 桌面端：把根移出列表（不动磁盘文件），并清掉它名下的展开态与条目缓存 */
async function removeRoot(path: string): Promise<void> {
  if (!roots.includes(path)) return;
  roots = roots.filter((r) => r !== path);
  expanded = new Set([...expanded].filter((p) => p !== path && !p.startsWith(path)));
  for (const key of [...childrenCache.keys()]) {
    if (key === path || key.startsWith(path)) childrenCache.delete(key);
  }
  persistRoots();
  await renderAll();
}

async function refresh(): Promise<void> {
  childrenCache.clear();
  await renderAll();
}

/** 展开从根 base 到文件的所有祖先目录并刷新（定位在根内的共用后半段） */
async function expandTo(base: string, sep: string, dirPath: string): Promise<void> {
  const relDir = dirPath.slice(base.length).replace(/^[/\\]+/, "");
  let acc = base.replace(/[/\\]+$/, "");
  for (const part of relDir.split(/[/\\]+/).filter(Boolean)) {
    acc = acc + sep + part;
    expanded.add(acc);
  }
  await refresh();
}

/** 在文件夹栏中定位文件：在根内则跨根逐级展开，不在任何根内（桌面）把所在目录追加为新根；
 *  滚动到位并短暂高亮。文件夹栏可能停在远程标签：先切回本地，否则高亮藏在后面看不见。
 *  找不到时轻提示；目录读不出来的情况 loadChildren 已弹过原始报错，不重复 */
export async function revealFile(path: string): Promise<void> {
  if (!path) return;
  if (path.startsWith("smb://")) {
    // 远程路径：开侧栏切远程标签，由 smb 模块展开定位
    await openSmbPanel();
    await import("./smb").then((m) => m.revealRemote(path));
    return;
  }
  await openFolderPanel();
  await switchSideTab("local");
  lastLoadFailed = false;
  // 原地文件（票 15）：不在目录树里，直接在「原地文件」列表定位高亮
  if (isMobile()) {
    const row = document.querySelector<HTMLElement>(
      `#folder-inplace-list .fl-row[data-path="${CSS.escape(path)}"]`
    );
    if (row) {
      row.scrollIntoView({ block: "center" });
      row.classList.add("located");
      window.setTimeout(() => row.classList.remove("located"), 2000);
      return;
    }
  }
  const sep = path.includes("\\") ? "\\" : "/";
  const dirPath = path.slice(0, Math.max(path.lastIndexOf(sep), 0));
  const hit = rootOf(path);
  if (hit) {
    await expandTo(hit, sep, dirPath);
  } else if (isMobile()) {
    // 移动端单根替换制（与旧单根行为一致）：不在根内就把根切到文件所在目录
    await setRoot(dirPath);
  } else if (!dirPath) {
    app.toast("未找到该文件，可能已被移动或删除");
  } else {
    // 桌面端不在任何根内：所在目录自动追加为新根（保持「定位总能找到」，可随时移除）
    await addRoot(dirPath);
    app.toast(`已把「${rootNameOf(dirPath)}」加入文件夹列表`);
  }
  const row = rowByPath(path);
  if (row) {
    row.scrollIntoView({ block: "center" });
    row.classList.add("located");
    window.setTimeout(() => row.classList.remove("located"), 2000);
  } else if (!lastLoadFailed) {
    app.toast("未找到该文件，可能已被移动或删除");
  }
}

/* ========== 数据 ========== */

async function loadChildren(dir: string): Promise<FileEntry[]> {
  const cached = childrenCache.get(dir);
  if (cached) return cached;
  try {
    const entries = await api.listDir(dir, app.state.store.settings.naturalSort);
    childrenCache.set(dir, entries);
    return entries;
  } catch (e) {
    lastLoadFailed = true;
    app.toast(String(e).slice(0, 60));
    childrenCache.set(dir, []);
    return [];
  }
}

function pathToName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() || p;
}

interface ListItem {
  path: string;
  name: string;
  rel: string;
  size: number;
  mtime: number;
}

async function collectFiles(): Promise<ListItem[]> {
  const out: ListItem[] = [];
  const seen = new Set<string>(); // 父子根嵌套时会从多棵子树到达同一文件，按路径去重
  const multi = roots.length > 1;
  /** 相对路径显示：单根保持裸相对名（现状）；多根带根显示名前缀防同名歧义 */
  const relOf = (basePath: string, e: FileEntry): string => {
    if (!multi) return e.name;
    const sub = e.path.startsWith(basePath)
      ? e.path.slice(basePath.length).replace(/^[/\\]+/, "")
      : e.name;
    return `${rootNameOf(basePath)}/${sub}`;
  };
  const push = (basePath: string, e: FileEntry): void => {
    if (seen.has(e.path)) return;
    seen.add(e.path);
    out.push({ path: e.path, name: e.name, rel: relOf(basePath, e), size: e.size, mtime: e.mtime });
  };
  if (!listRecursive) {
    for (const r of roots) {
      for (const e of await loadChildren(r)) {
        if (!e.isDir && canOpenFile(e.name)) push(r, e);
      }
    }
    return out;
  }
  const queue: { dir: string; base: string }[] = roots.map((r) => ({ dir: r, base: r }));
  while (queue.length && out.length < SCAN_CAP) {
    const { dir, base } = queue.shift()!;
    for (const e of await loadChildren(dir)) {
      if (out.length >= SCAN_CAP) break;
      if (e.isDir) queue.push({ dir: e.path, base });
      else if (canOpenFile(e.name)) push(base, e);
    }
  }
  return out;
}

/* ========== 原地文件（票 15，仅移动端） ========== */

/** 原地文件列表：list_inplace_files 记录（Files.app「用 Read4Ever 打开」），
 *  与书库并列展示；桌面整区由 CSS 隐藏 */
async function renderInplace(): Promise<void> {
  const box = $("folder-inplace-list");
  box.innerHTML = "";
  if (!isMobile()) return;
  let entries: FileEntry[] = [];
  try {
    entries = await api.listInplaceFiles();
  } catch (e) {
    app.toast(String(e).slice(0, 60));
    return;
  }
  $("folder-inplace-count").textContent = entries.length ? `（${entries.length}）` : "";
  if (entries.length === 0) {
    box.innerHTML = '<div class="kw-empty">暂无原地文件——在文件 App 里「用 Read4Ever 打开」的文件列在这里</div>';
    return;
  }
  const frag = document.createDocumentFragment();
  for (const e of entries) {
    const row = document.createElement("div");
    row.className = "fl-row";
    row.setAttribute("data-path", e.path);
    row.dataset.dir = "0";
    row.title = e.name;
    const nm = document.createElement("span");
    nm.className = "fl-name";
    nm.textContent = e.name;
    const meta = document.createElement("span");
    meta.className = "fl-meta";
    meta.textContent = e.size ? fmtSize(e.size) : "";
    const more = document.createElement("button");
    more.className = "ft-more";
    more.innerHTML = iconHtml("i-ellipsis");
    more.title = "操作菜单";
    row.append(nm, meta, more);
    frag.appendChild(row);
  }
  box.appendChild(frag);
}

/** 原地文件行菜单：打开 / 清除记录（失效记录不再提示后仍在列表，手动清） */
function inplaceMenu(path: string, name: string, x: number, y: number): void {
  showDropdown(
    [
      { label: "打开", action: () => void app.openPath(path) },
      { sep: true },
      {
        label: "清除记录",
        action: async () => {
          try {
            if (await api.forgetInplaceFile(path)) {
              app.toast(`已清除「${name}」的原地记录`);
              await renderAll();
            }
          } catch (e) {
            app.showMessage("清除失败", String(e));
          }
        },
      },
    ],
    x,
    y
  );
}

function bindInplaceEvents(): void {
  const box = $("folder-inplace-list");
  const rowOf = (e: Event): HTMLElement | null =>
    (e.target as HTMLElement).closest(".fl-row") as HTMLElement | null;
  box.addEventListener("click", (e) => {
    const row = rowOf(e);
    if (!row) return;
    const path = row.getAttribute("data-path") || "";
    if ((e.target as HTMLElement).closest(".ft-more")) {
      const r = row.getBoundingClientRect();
      inplaceMenu(path, pathToName(path), r.left + 8, r.bottom + 4);
      return;
    }
    void app.openPath(path);
  });
  box.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const row = rowOf(e);
    if (!row) return;
    const path = row.getAttribute("data-path") || "";
    inplaceMenu(path, pathToName(path), e.clientX, e.clientY);
  });
}

/* ========== 渲染 ========== */

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function renderAll(): Promise<void> {
  const head = $("folder-path");
  if (!roots.length) {
    head.textContent = "未选择文件夹";
    head.title = "";
  } else if (roots.length === 1) {
    head.textContent = rootNameOf(roots[0]);
    head.title = roots[0];
  } else {
    head.textContent = `${roots.length} 个文件夹`;
    head.title = roots.join("\n");
  }
  await renderInplace();
  await renderTree();
  await renderList();
}

async function renderTree(): Promise<void> {
  const box = $("folder-tree");
  const keepScroll = box.scrollTop; // 重建后保持滚动位置（展开/删除/重命名时不跳顶）
  box.innerHTML = "";
  nodeRows.clear();
  if (!roots.length) {
    box.innerHTML = '<div class="kw-empty">点击上方「添加文件夹」，书籍目录可添加多个并列浏览</div>';
    return;
  }
  for (const r of roots) {
    box.appendChild(await buildNode(r, rootNameOf(r), 0, expanded.has(r)));
  }
  box.scrollTop = keepScroll;
}

async function buildNode(
  dirPath: string,
  name: string,
  depth: number,
  isExpanded: boolean
): Promise<HTMLElement> {
  const node = document.createElement("div");
  node.className = "ft-node";
  node.appendChild(treeRow(dirPath, name, depth, true, isExpanded, true));
  nodeRows.set(dirPath, node);
  if (isExpanded) {
    const kids = document.createElement("div");
    kids.className = "ft-kids";
    const entries = await loadChildren(dirPath);
    for (const e of entries) {
      if (e.isDir) {
        kids.appendChild(await buildNode(e.path, e.name, depth + 1, expanded.has(e.path)));
      } else {
        kids.appendChild(treeRow(e.path, e.name, depth + 1, false, false, canOpenFile(e.name)));
      }
    }
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ft-emptyline";
      empty.style.paddingLeft = depth * 14 + 30 + "px";
      empty.textContent = "（空）";
      kids.appendChild(empty);
    }
    node.appendChild(kids);
  }
  return node;
}

function treeRow(
  path: string,
  name: string,
  depth: number,
  isDir: boolean,
  isExpanded: boolean,
  readable: boolean
): HTMLElement {
  const row = document.createElement("div");
  row.className = "ft-row" + (!isDir && !readable ? " dim" : "");
  row.setAttribute("data-path", path);
  row.dataset.dir = isDir ? "1" : "0";
  row.style.paddingLeft = depth * 14 + 4 + "px";
  const arrow = document.createElement("span");
  arrow.className = "ft-arrow";
  arrow.innerHTML = isDir ? iconHtml(isExpanded ? "i-chevron-down" : "i-chevron-right") : "";
  const ico = document.createElement("span");
  ico.className = "ft-ico";
  ico.innerHTML = isDir ? iconHtml("i-folder") : readable ? iconHtml("i-file") : iconHtml("i-file-x");
  const nm = document.createElement("span");
  nm.className = "ft-name";
  nm.textContent = name;
  nm.title = name;
  const more = document.createElement("button");
  more.className = "ft-more";
  more.innerHTML = iconHtml("i-ellipsis");
  more.title = "操作菜单";
  row.append(arrow, ico, nm, more);
  return row;
}

async function renderList(): Promise<void> {
  const box = $("folder-list");
  const keepScroll = box.scrollTop;
  box.innerHTML = "";
  if (!roots.length) {
    $("folder-list-count").textContent = "";
    box.innerHTML = '<div class="kw-empty">尚未打开文件夹</div>';
    return;
  }
  const files = await collectFiles();
  const kw = filterText.trim().toLowerCase();
  const shown = kw ? files.filter((f) => f.name.toLowerCase().includes(kw)) : files;
  $("folder-list-count").textContent = `${shown.length.toLocaleString()} 个文件${files.length !== shown.length ? `（共 ${files.length.toLocaleString()}）` : ""}`;
  if (shown.length === 0) {
    box.innerHTML = '<div class="kw-empty">没有匹配的 TXT/ZIP 文件</div>';
    return;
  }
  const frag = document.createDocumentFragment();
  for (const f of shown) frag.appendChild(listRow(f));
  box.appendChild(frag);
  box.scrollTop = keepScroll;
}

function listRow(f: ListItem): HTMLElement {
  const row = document.createElement("div");
  row.className = "fl-row";
  row.setAttribute("data-path", f.path);
  row.dataset.dir = "0";
  row.title = f.rel;
  const nm = document.createElement("span");
  nm.className = "fl-name";
  nm.textContent = f.rel;
  const meta = document.createElement("span");
  meta.className = "fl-meta";
  meta.textContent = `${fmtSize(f.size)} · ${fmtDate(f.mtime)}`;
  const more = document.createElement("button");
  more.className = "ft-more";
  more.innerHTML = iconHtml("i-ellipsis");
  more.title = "操作菜单";
  row.append(nm, meta, more);
  return row;
}

function rowByPath(path: string): HTMLElement | null {
  const rows = document.querySelectorAll<HTMLElement>("#folder-tree .ft-row, #folder-list .fl-row");
  for (const r of Array.from(rows)) {
    if (r.getAttribute("data-path") === path) return r;
  }
  return null;
}

/* ========== 操作菜单 ========== */

function menuFor(
  targetPath: string,
  isDir: boolean,
  name: string,
  isRoot: boolean,
  x: number,
  y: number
): void {
  const items: MenuItemDef[] = [];
  if (!isDir && canOpenFile(name)) {
    items.push({ label: "打开", action: () => app.openPath(targetPath) });
  }
  items.push({
    label: "新建文件夹",
    action: () => startMkdir(isDir ? targetPath : rootOf(targetPath) || roots[0]),
  });
  if (isRoot) {
    items.push({ sep: true });
    items.push({ label: "移除此文件夹", action: () => void removeRoot(targetPath) });
  }
  if (!isRoot) {
    items.push({ label: "重命名", action: () => startRename(targetPath, name) });
  }
  if (!isDir) {
    items.push({ label: "移动到…（归档）", action: () => moveToDir(targetPath) });
  }
  if (!isRoot) {
    items.push({ sep: true });
    items.push({
      label: "删除（进回收站）",
      action: () => confirmDelete(targetPath, name, x, y),
    });
  }
  showDropdown(items, x, y);
}

/** 删除两段式确认：二级菜单里再点一次「删除」才真正执行 */
function confirmDelete(path: string, name: string, x: number, y: number): void {
  showDropdown(
    [
      { label: `确认删除「${name}」？（进回收站，可恢复）`, disabled: true },
      {
        label: "删除",
        action: async () => {
          try {
            const isCurrent = app.state.filePath === path || app.state.realPath === path;
            // 删除前记录列表顺序：删除的是当前阅读文件时，用来接续下一个
            const orderBefore = [...document.querySelectorAll("#folder-list .fl-row")].map((r) =>
              r.getAttribute("data-path")
            );
            await api.trashPath(path);
            app.toast(`已删除「${name}」${isCurrent ? "（正在阅读，自动接续下一个文件）" : ""}`);
            await refresh();
            if (isCurrent) await openNextAfterDeletion(path, orderBefore);
          } catch (e) {
            app.showMessage("删除失败", String(e));
          }
        },
      },
      { label: "取消", action: () => {} },
    ],
    x,
    y
  );
}

/** 删除的是当前阅读的文件：自动打开列表中它原位置的下一个文件，保持阅读连续 */
async function openNextAfterDeletion(deletedPath: string, orderBefore: (string | null)[]): Promise<void> {
  const after = [...document.querySelectorAll("#folder-list .fl-row")].map((r) =>
    r.getAttribute("data-path")
  );
  if (after.length === 0) {
    app.toast("文件夹中已没有可打开的文件");
    return;
  }
  const idx = orderBefore.indexOf(deletedPath);
  const nextPath = after[Math.min(Math.max(idx, 0), after.length - 1)];
  if (nextPath) await app.openPath(nextPath, { tab: "replace" }); // 阅读连续性：当前 tab 接续，不新开
}

async function moveToDir(path: string): Promise<void> {
  const toDir = await api.pickDirectory();
  if (!toDir) return;
  try {
    await api.moveTo(path, toDir);
    app.toast(`已归档到「${pathToName(toDir)}」`);
    await refresh();
  } catch (e) {
    app.showMessage("移动失败", String(e));
  }
}

/* ========== 行内重命名 / 新建文件夹 ========== */

function startRename(path: string, oldName: string): void {
  const row = rowByPath(path);
  const nameEl = row?.querySelector(".ft-name, .fl-name") as HTMLElement | null;
  if (!nameEl || nameEl.querySelector("input")) return;
  const input = document.createElement("input");
  input.className = "ft-rename-input";
  input.value = oldName;
  input.maxLength = 100;
  nameEl.textContent = "";
  nameEl.appendChild(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (save: boolean): void => {
    if (done) return;
    done = true;
    const newName = input.value.trim();
    if (!save || !newName || newName === oldName) {
      void refresh(); // 还原显示
      return;
    }
    void (async () => {
      try {
        await api.renamePath(path, newName);
        app.toast(`已重命名为「${newName}」`);
      } catch (e) {
        app.showMessage("重命名失败", String(e));
      }
      await refresh();
    })();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation(); // 防止全局快捷键（Esc 关面板等）打断
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));
}

async function startMkdir(dirPath: string): Promise<void> {
  expanded.add(dirPath);
  await renderTree();
  const node = nodeRows.get(dirPath);
  if (!node) return;
  const kids = node.querySelector(":scope > .ft-kids") as HTMLElement | null;
  const row = document.createElement("div");
  row.className = "ft-row ft-mkdir";
  row.style.paddingLeft = 18 + "px";
  const input = document.createElement("input");
  input.className = "ft-rename-input";
  input.value = "新建文件夹";
  input.maxLength = 100;
  row.appendChild(input);
  if (kids) kids.insertBefore(row, kids.firstChild);
  else node.appendChild(row);
  input.focus();
  input.select();

  let done = false;
  const finish = (save: boolean): void => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (!save || !name) {
      void renderTree();
      return;
    }
    void (async () => {
      try {
        await api.makeDir(dirPath, name);
        app.toast(`已创建「${name}」`);
      } catch (e) {
        app.showMessage("创建失败", String(e));
      }
      await refresh();
    })();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));
}

/** 插件启停、排序开关等变化后刷新面板（面板未打开时只清缓存不重渲染） */
export async function refreshPanel(): Promise<void> {
  childrenCache.clear(); // 侧栏未开也要清：开关切换后重开面板不能命中旧序缓存
  if (!open) return;
  await refresh();
}

/* ========== 交互事件 ========== */

function showMenuForRow(row: HTMLElement, x: number, y: number): void {
  const path = row.getAttribute("data-path") || "";
  const isDir = row.dataset.dir === "1";
  const isRoot = roots.includes(path);
  menuFor(path, isDir, pathToName(path), isRoot, x, y);
}

function bindRowEvents(container: HTMLElement): void {
  container.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const row = t.closest(".ft-row, .fl-row") as HTMLElement | null;
    if (!row) return;
    const path = row.getAttribute("data-path") || "";
    if (t.closest(".ft-more")) {
      const r = row.getBoundingClientRect();
      showMenuForRow(row, r.left + 8, r.bottom + 4);
      return;
    }
    if (container.id === "folder-tree") {
      if (row.dataset.dir === "1") {
        if (expanded.has(path)) expanded.delete(path);
        else expanded.add(path);
        void renderTree();
      } else if (canOpenFile(path)) {
        void app.openPath(path);
      }
    } else {
      void app.openPath(path);
    }
  });
  container.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const row = (e.target as HTMLElement).closest(".ft-row, .fl-row") as HTMLElement | null;
    if (!row) return;
    showMenuForRow(row, e.clientX, e.clientY);
  });
}

export function initFolderPanel(): void {
  initPanelResize(panelEl(), "left");
  $("lptab-local").addEventListener("click", () => void switchSideTab("local"));
  $("lptab-smb").addEventListener("click", () => void switchSideTab("smb"));
  // 移动端按钮语义不同：没有目录选择，按钮=回到书库根
  if (isMobile()) $("folder-pick").innerHTML = iconHtml("i-library") + "书库";
  $("folder-pick").addEventListener("click", () => void pickFolder());
  $("folder-refresh").addEventListener("click", () => void refresh());
  $("folder-recursive").addEventListener("change", () => {
    listRecursive = ($("folder-recursive") as HTMLInputElement).checked;
    app.state.store.settings.folderListRecursive = listRecursive;
    app.persist();
    void renderList();
  });
  $("folder-filter").addEventListener("input", () => {
    filterText = ($("folder-filter") as HTMLInputElement).value;
    void renderList();
  });
  panelEl().querySelector(".panel-close")?.addEventListener("click", closeFolderPanel);
  bindRowEvents($("folder-tree"));
  bindRowEvents($("folder-list"));
  bindInplaceEvents();
  document.addEventListener("rb-escape", () => closeFolderPanel());
}
