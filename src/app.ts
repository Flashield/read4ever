/* 主应用状态与动作 */
import { api } from "./api";
import * as reader from "./reader";
import * as plugins from "./plugins/registry";
import { applyTheme, findThemeByName, normalizeFontFamily, FONT_SONG, systemDark } from "./themes";
import { convertDisplay, type DisplayMode } from "./simp_trad";
import { showDropdown, initDropdown, type MenuItemDef } from "./dropdown";
import { iconHtml } from "./icons";
import { setKeepAwakeEnabled } from "./keepawake";
import * as fullscreen from "./fullscreen";
import * as tabs from "./tabs";
import { detectPlatform, isDesktop, isMobile, isTouch } from "./platform";
import type { Bookshelf, BookshelfItem, FileContent, StoreData } from "./types";

/* 路径文件名（含 smb:// 的 / 分隔）；viewName 额外剥掉 zip 复合路径的条目部分 */
const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() || p;
const viewName = (path: string): string => baseName(path.split("::").pop() || path);

export const state = {
  store: null as unknown as StoreData,
  filePath: "", // 后端返回的 filePath（zip 形式为 zip::entry）
  realPath: "", // 文件系统路径（zip 条目则为 zip 自身路径）
  zipEntry: "",
  isZip: false,
  fileName: "",
  raw: "", // 打开时解码得到的原文
  encoding: "",
  modified: false,
  isHardLines: false,
  displayMode: "auto" as DisplayMode,
  prevPositions: [] as number[], // Ctrl+Z 回退栈
  readSeconds: 0,
};

function defaultStore(): StoreData {
  return {
    settings: {
      themeName: "白纸",
      customThemes: [],
      customBg: "#ffffff",
      customText: "#000000",
      shellMode: "theme", // 外壳/主题明暗模式（ADR 0005）
      lightThemeName: "", // 跟随系统模式亮色槽（首切 system 时播种）
      systemDarkTheme: "夜间黑", // 跟随系统模式暗色槽
      fontFamily: FONT_SONG,
      fontSize: 18,
      lineSpacing: 1.8,
      readerPadX: 2.2, // 阅读区水平页边距（em；#22 修订：行宽上限取消后用户可调，2.2em ≈ 旧 40px）
      scrollSpeed: 135, // 滚屏速度（像素/秒）
      scrollMode: "continuous",
      pageInterval: 10,
      displayMode: "auto",
      dualPage: false,
      lastFilePath: "",
      lastScroll: 0,
      autoRestore: true,
      keepAwake: true,
      playBorderless: false, // 播放/滚屏开始时自动进入无边框模式
      pauseKeepBorderless: false, // 暂停时保持无边框模式（真实结束仍自动退出还原）
      playLandscapeImmersive: true, // 移动端横屏播放自动全屏沉浸（回竖屏还原）
      playOnTop: false, // 旧双开关残留：仅供迁移读取
      onTopMode: "never", // 窗口置顶三态："never" | "play" | "always"
      activeKeywordGroupId: "",
      lastFolderPath: "",
      folderRoots: [], // 文件夹栏根文件夹列表（本地多根）
      folderAutoOpen: true,
      folderListRecursive: false,
      smbListRecursive: false,
      smbListDepth: 0,
      naturalSort: true,
      plugins: {},
      pluginSettings: {},
      folderTab: "",
      bookshelfActiveId: "",
      openInNewTab: true,
      tabSwitchPlayback: "pause",
      tabLimit: 20,
      allowMultipleInstances: false,
      tabs: [],
      activeTabIndex: 0,
    },
    bookmarks: [],
    history: [],
    bookshelves: [{ id: "shelf-default", name: "默认书架", items: [] }],
    keywordGroups: [],
    smbServers: [],
  };
}

/* 补齐缺失字段（旧版本配置兼容），并把旧配置里的裸 Windows 字体名换成跨平台字体栈 */
function mergeDefaults(data: StoreData): StoreData {
  const def = defaultStore();
  const merged: StoreData = { ...def, ...data, settings: { ...def.settings, ...data.settings } };
  // 旧配置的 scrollSpeed 是 1–9 档位；速度模型改为像素/秒后按 ×45 迁移
  // （新模型下限 10 像素/秒，不会把新值误判为档位）
  const sp = merged.settings.scrollSpeed;
  if (sp > 0 && sp <= 9) merged.settings.scrollSpeed = sp * 45;
  merged.settings.fontFamily = normalizeFontFamily(merged.settings.fontFamily);
  // 置顶三态：非法值兜底 "never"；旧「播放时在最顶端」开过的迁为 "play"，旧字段清零
  if (merged.settings.onTopMode !== "play" && merged.settings.onTopMode !== "always") {
    merged.settings.onTopMode = "never";
  }
  if (merged.settings.playOnTop && merged.settings.onTopMode === "never") {
    merged.settings.onTopMode = "play";
    merged.settings.playOnTop = false;
  }
  // 多根迁移：旧配置只有 lastFolderPath——播种为唯一根。folderRoots 非空说明已是新配置
  // （或本来就没开过文件夹），不播；移除全部根时 folder.ts 会连 lastFolderPath 一起清，
  // 所以这里不会把用户刻意移除的根复活
  if (!merged.settings.folderRoots.length && merged.settings.lastFolderPath) {
    merged.settings.folderRoots = [merged.settings.lastFolderPath];
  }
  // 插件 id 迁移：pdf → pdf-viewer（与 epub-viewer 命名齐整）。续读进度（pluginSettings）
  // 与显式禁用状态（plugins）都按 id 键存储，不迁则更新后静默丢进度。新键已有值说明
  // 新旧插件曾并存（各自写过），保新弃旧；迁移后旧键清掉，防永远背着两份数据
  const ps = merged.settings.pluginSettings;
  if (ps?.pdf && !ps["pdf-viewer"]) ps["pdf-viewer"] = ps.pdf;
  if (ps?.pdf) delete ps.pdf;
  if (merged.settings.plugins?.pdf !== undefined) {
    if (merged.settings.plugins["pdf-viewer"] === undefined) {
      merged.settings.plugins["pdf-viewer"] = merged.settings.plugins.pdf;
    }
    delete merged.settings.plugins.pdf;
  }
  merged.settings.customThemes = (merged.settings.customThemes || []).map((t) => ({
    ...t,
    fontFamily: normalizeFontFamily(t.fontFamily),
  }));
  // 明暗模式（ADR 0005）：非法值兜底 "theme"；跟随系统模式下槽名失效重置
  // （亮槽清空即派生回退 themeName，暗槽回默认「夜间黑」）。须在 customThemes 规范化之后——校验依赖规范化后的主题列表
  if (merged.settings.shellMode !== "system") merged.settings.shellMode = "theme";
  if (merged.settings.shellMode === "system") {
    if (
      merged.settings.lightThemeName &&
      !findThemeByName(merged.settings.lightThemeName, merged.settings.customThemes)
    ) {
      merged.settings.lightThemeName = "";
    }
    if (!findThemeByName(merged.settings.systemDarkTheme, merged.settings.customThemes)) {
      merged.settings.systemDarkTheme = "夜间黑";
    }
  }
  // 书架：旧扁平列表迁入默认书架，条目补 tags，保证至少一个书架、activeId 有效
  merged.bookshelves = migrateBookshelves(data);
  delete (merged as StoreData & { bookshelf?: BookshelfItem[] }).bookshelf;
  if (!merged.bookshelves.some((s) => s.id === merged.settings.bookshelfActiveId)) {
    merged.settings.bookshelfActiveId = merged.bookshelves[0].id;
  }
  return merged;
}

/* 书架数据迁移/清洗（兼容旧形状：扁平 bookshelf、条目缺 tags、缺 bookshelves） */
function migrateBookshelves(data: StoreData): Bookshelf[] {
  const legacy = ((data as StoreData & { bookshelf?: BookshelfItem[] }).bookshelf || []).map((it) => ({
    ...it,
    tags: it.tags || [],
  }));
  let shelves = (data.bookshelves || []).map((s) => ({
    id: s.id || "shelf-default",
    name: s.name || "默认书架",
    items: (s.items || []).map((it) => ({ ...it, tags: it.tags || [] })),
  }));
  if (shelves.length === 0 && legacy.length > 0) {
    shelves = [{ id: "shelf-default", name: "默认书架", items: legacy }];
  }
  if (shelves.length === 0) {
    shelves = [{ id: "shelf-default", name: "默认书架", items: [] }];
  }
  return shelves;
}

/* ========== 持久化 ========== */

let persistTimer = 0;
export function persist(): void {
  state.store.settings.tabs = tabs.descriptors();
  state.store.settings.activeTabIndex = Math.max(0, tabs.activeIndex());
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    api.saveStore(state.store).catch(() => {});
  }, 400);
}

function persistNow(): void {
  window.clearTimeout(persistTimer);
  api.saveStore(state.store).catch(() => {});
}

/* ========== 外观 ========== */

/* 跟随系统（ADR 0005）生效主题派生：system 模式按系统明暗取对应槽。
   「自定义」是显式精确色选择，恒生效不参与派生（否则暗态拖色会被槽值顶回）。
   themeName 恒镜像生效主题（既有读写点零改动）。 */
function effectiveThemeName(): string {
  const s = state.store.settings;
  if (s.themeName === "自定义") return s.themeName;
  if (s.shellMode === "system") {
    return systemDark() ? s.systemDarkTheme || "夜间黑" : s.lightThemeName || s.themeName;
  }
  return s.themeName;
}

export function applyAppearance(): void {
  const s = state.store.settings;
  const name = effectiveThemeName();
  if (s.themeName !== name) s.themeName = name; // 镜像生效主题（ADR 0005）
  const t = findThemeByName(name, s.customThemes);
  if (t) {
    // 字体三要素以设置为准（用户可单独调整）
    applyTheme({ ...t, fontFamily: s.fontFamily, fontSize: s.fontSize, lineSpacing: s.lineSpacing });
  } else if (name === "自定义") {
    // 尚未保存为方案的自定义配色：沿用最近一次选择的背景/文字颜色
    applyTheme({
      name,
      bg: s.customBg || "#ffffff",
      text: s.customText || "#000000",
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      lineSpacing: s.lineSpacing,
    });
  } else {
    applyTheme({ name, bg: "#ffffff", text: "#000000", fontFamily: s.fontFamily, fontSize: s.fontSize, lineSpacing: s.lineSpacing });
  }
  // 页边距 var（#22 修订）：行宽上限取消后水平边距用户可调（外观面板滑杆落
  // settings.readerPadX），em 制随字号缩放；非法值兜底默认
  const padX = Number.isFinite(s.readerPadX) && s.readerPadX >= 0.5 ? s.readerPadX : 2.2;
  document.documentElement.style.setProperty("--reader-pad-x", padX + "em");
  // 跟随系统模式标记（ADR 0005）：预绘脚本见 "system" 即现判系统明暗取分态缓存
  try {
    localStorage.setItem("rb-shell-follow", s.shellMode === "system" ? "system" : "");
  } catch {
    /* 存储不可用时跳过 */
  }
  document.dispatchEvent(new CustomEvent("rb-theme-changed"));
}

export function applyThemeByName(name: string): void {
  const s = state.store.settings;
  const t = findThemeByName(name, s.customThemes);
  if (!t) return;
  // ADR 0005：跟随系统模式下手动选择同时写入当前系统态对应槽（暗态选=暗槽、亮态选=亮槽），
  // 选择即生效；「自定义」不入槽
  if (s.shellMode === "system") {
    if (systemDark()) s.systemDarkTheme = name;
    else s.lightThemeName = name;
  }
  s.themeName = name;
  s.fontFamily = t.fontFamily;
  s.fontSize = t.fontSize;
  s.lineSpacing = t.lineSpacing;
  applyAppearance();
  persist();
}

export function applyCustomLook(bg: string, text: string): void {
  const s = state.store.settings;
  s.themeName = "自定义";
  s.customBg = bg;
  s.customText = text;
  applyTheme({ name: "自定义", bg, text, fontFamily: s.fontFamily, fontSize: s.fontSize, lineSpacing: s.lineSpacing });
  persist();
}

/* ========== 显示（简繁转换） ========== */

/* 网文/电子书常残留未解码的 HTML 实体（&quot; 等），打开时统一还原为字符 */
const HTML_ENTITIES: Record<string, string> = {
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  middot: "·",
  bull: "•",
  deg: "°",
  times: "×",
  divide: "÷",
  copy: "©",
  reg: "®",
  trade: "™",
};

const ENTITY_RE = /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z][a-zA-Z0-9]*));/g;

/** 单遍解码：&amp; 与其他实体同轮替换，不会二次解码（&amp;quot; 还原为字面 &quot;） */
function decodeHtmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(ENTITY_RE, (whole, hex, dec, name) => {
    if (hex || dec) {
      const cp = parseInt(hex ? hex : dec, hex ? 16 : 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    const mapped = HTML_ENTITIES[name.toLowerCase()];
    return mapped !== undefined ? mapped : whole; // 未知实体原样保留
  });
}

export function currentDisplayText(): string {
  return convertDisplay(state.raw, state.displayMode);
}

export function renderContent(keepRatio?: number): void {
  const r = keepRatio !== undefined ? keepRatio : reader.getRatio();
  const text = currentDisplayText();
  reader.setContent(text);
  if (r > 0) reader.setRatio(r);
  // 立即强制一次排版：大文本在 WebKit 非合成（软件渲染）路径下会把首次
  // 排版推迟到之后的某个事件，导致打开后第一次点菜单/按键卡顿 1~2s；
  // 提前排掉这笔开销，交互保持即时。合成路径下排版本就即时，无副作用。
  void (document.getElementById("reader-content") as HTMLElement).offsetHeight;
}

/* 内容重渲染后通知依赖当前文本的模块（如关键词检索）重建索引 */
function notifyContentChanged(): void {
  document.dispatchEvent(new CustomEvent("rb-content-changed"));
}

export function setDisplayMode(m: DisplayMode): void {
  state.displayMode = m;
  state.store.settings.displayMode = m;
  renderContent();
  updateUI();
  persist();
  notifyContentChanged();
}

export function cycleDisplayMode(): void {
  const order: DisplayMode[] = ["auto", "simplified", "traditional"];
  const idx = order.indexOf(state.displayMode);
  setDisplayMode(order[(idx + 1) % order.length]);
  toast(`显示: ${displayModeLabel()}`);
}

function displayModeLabel(): string {
  return state.displayMode === "auto" ? "原码" : state.displayMode === "simplified" ? "简体" : "繁体";
}

/* ========== 位置栈 ========== */

export function pushPosition(): void {
  state.prevPositions.push(reader.getRatio());
  if (state.prevPositions.length > 50) state.prevPositions.shift();
}

export function goBack(): void {
  const r = state.prevPositions.pop();
  if (r === undefined) {
    toast("没有更早的位置");
    return;
  }
  reader.setRatio(r);
  updateStatus();
}

export function jumpToRatio(r: number): void {
  pushPosition();
  reader.setRatio(r);
  updateStatus();
}

/* ========== 打开文件 ========== */

export interface OpenOpts {
  ratio?: number;
  restoreFromHistory?: boolean;
  /** 手动指定编码重新打开（自动检测误判时的兜底） */
  encoding?: string;
  /** 启动自动恢复等场景：失败只轻提示，不弹错误对话框 */
  quiet?: boolean;
  /** tab 定位："new" 新开（默认按 openInNewTab），"replace" 替换当前 tab（翻页/zip 条目/惰性恢复） */
  tab?: "new" | "replace";
  /** 内部：打开发起时的 tab epoch（跨 await 后校验，过期则丢弃结果） */
  epoch?: number;
  /** 外部批量打开（拖拽 / 系统打开请求）：多条目 zip 的选择弹层期间挂起 openPath 直到弹层关闭，
   *  选中的条目一律开新标签页（不顶替同批已打开的文件） */
  batch?: boolean;
}

/** zip 条目在历史/书签/设置里保存为「zip路径::条目名」的复合路径 */
const ZIP_COMBINED_RE = /^(.+\.zip)::(.+)$/i;

export async function openPath(path: string, opts: OpenOpts = {}): Promise<void> {
  if (!path) return;
  const tabOpt = opts.tab ?? (state.store.settings.openInNewTab ? "new" : "replace");
  // zip 容器：先解出目标条目（可能弹层选择），确定目标后再走 tab 分流——不先建空 tab
  const zm = path.match(ZIP_COMBINED_RE);
  if (!zm && path.toLowerCase().endsWith(".zip")) {
    const entries = await api.listZip(path, state.store.settings.naturalSort);
    // 只列出当前可打开的条目：TXT 恒可；其余取决于启用的插件
    const openable = entries.filter(
      (n) => /\.(txt|zip)$/i.test(n) || plugins.handlerForExt(plugins.extOf(n))
    );
    if (openable.length === 0) {
      showMessage("提示", "该 ZIP 压缩包中没有找到可打开的文件。");
      return;
    }
    if (openable.length === 1) {
      await openPath(`${path}::${openable[0]}`, { ...opts, tab: opts.batch ? "new" : tabOpt });
      return;
    }
    // 多个条目：弹出选择菜单
    const rect = (document.getElementById("reader-container") as HTMLElement).getBoundingClientRect();
    // 文本条目保持当前 tab 接续（决策记录：zip 多条目选择 = 当前 tab）；
    // 插件条目（图片/视频）是独立媒体，按手动打开默认分流（openInNewTab → 新 tab）。
    // 外部批量打开例外：一律开新 tab——同批其他文件刚开在当前 tab，「当前 tab 接续」会把它们顶掉
    const entryTab = (entry: string): "new" | "replace" =>
      opts.batch ? "new" : plugins.handlerForExt(plugins.extOf(entry)) ? tabOpt : "replace";
    const items: MenuItemDef[] = [
      { label: `选择要阅读的文件（共 ${openable.length} 个）：`, disabled: true },
      { sep: true },
      ...openable.map((entry) => ({
        label: entry,
        action: () => void openPath(`${path}::${entry}`, { ...opts, tab: entryTab(entry) }),
      })),
    ];
    const x = rect.left + rect.width / 2 - 150;
    const y = rect.top + 40;
    if (!opts.batch) {
      showDropdown(items, x, y);
      return;
    }
    // 批量：等弹层关闭（选中 / 点空白处）再继续，下一个 zip 的弹层不会顶掉这一个
    await new Promise<void>((resolve) => showDropdown(items, x, y, resolve));
    return;
  }
  // 快照激活 tab 文本位置（tab 分流切换 activeId 之前，比例才归属旧 tab；
  // 插件视图覆盖后 reader 比例不可读，必须赶在打开前抢存）
  tabs.snapshotActiveRatio();
  // —— 目标已确定：同文件跳转 → 新建 tab / 替换当前 tab ——
  // 欢迎态（零 tab）也走新建：replace 分支没有可替换的激活 tab，内容会落进无处安放的状态
  if (tabOpt === "new" || !tabs.activeTab()) {
    const exist = tabs.tabForPath(path);
    if (exist) {
      // 书签/历史跳转到已打开文件：先把目标比例写进快照（切走后需重读的 tab 激活时吸附），再切换
      if (opts.ratio !== undefined) tabs.applyJumpRatio(exist.id, opts.ratio);
      tabs.switchToTab(exist.id);
      // 仍在当前 tab（未重读）时切换后补应用目标位置（插件视图激活时不适用）
      if (opts.ratio !== undefined && !plugins.isActive()) renderContent(opts.ratio);
      return;
    }
    const t = tabs.createTab(viewName(path));
    if (!t) return; // 超出 tabLimit
    t.lazy = { path, ratio: opts.ratio ?? 0 }; // 装载被切换作废时，下次激活自动重试打开（loadFileContent/bindView 成功时清除）
  } else {
    tabs.destroyActiveView(); // 同 tab 换文件：旧视图销毁（翻页/惰性恢复语义）
  }
  reader.stopScroll();
  // 仅在实际换文件时落账：同文件重读/编码切换不把旧 DOM 比例写进同文件历史
  const changing = !!state.filePath && state.filePath.toLowerCase() !== path.toLowerCase();
  if (tabOpt === "replace" && changing) saveCurrentProgress(); // 新 tab 的落账已由 createTab 完成
  const ep = tabs.currentEpoch(); // 此后跨 await 的结果过期即丢
  try {
    if (zm) {
      // 条目扩展名命中启用插件（如图片）→ 插件接管
      if (plugins.handlerForExt(plugins.extOf(zm[2]))) {
        const vid = await plugins.openFile(path);
        if (tabs.currentEpoch() !== ep) {
          if (vid) plugins.closeView(vid); // 打开期间已切 tab：销毁孤儿视图
          return;
        }
        if (vid) tabs.bindView(vid);
        else tabs.markActiveError();
        return;
      }
      await openZipEntry(zm[1], zm[2], { ...opts, epoch: ep });
      return;
    }
    if (plugins.handlerForExt(plugins.extOf(path))) {
      const vid = await plugins.openFile(path);
      if (tabs.currentEpoch() !== ep) {
        if (vid) plugins.closeView(vid); // 打开期间已切 tab：销毁孤儿视图
        return;
      }
      if (vid) tabs.bindView(vid);
      else tabs.markActiveError();
      return;
    }
    const fc = await api.openText(path, opts.encoding);
    loadFileContent(fc, { isZip: false, zipPath: "", zipEntry: "" }, { ...opts, epoch: ep });
  } catch (e) {
    if (tabs.currentEpoch() === ep) tabs.markActiveError(); // 过期失败不打扰新激活 tab
    if (opts.quiet) {
      toast(`未能恢复上次阅读：${String(e).slice(0, 60)}`);
    } else {
      showMessage("打开失败", String(e));
    }
  }
}

/* ========== 外部批量打开（拖拽 / 系统打开请求共用） ========== */

/** 打开一批来自外部的路径。分流与手动打开一致（openInNewTab、同文件已开则跳转、标签页上限）。
 *  可打开的按给定顺序依次打开，最后打开的成为当前标签页；打不开的（文件夹、无扩展名、
 *  陌生扩展名）跳过并轻提示，不建标签页。多条目 zip 排在其余文件之后逐个弹选择。 */
export async function openExternalPaths(paths: string[]): Promise<void> {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return;
  await tabs.settleActivate();
  const skipped: string[] = [];
  const zips: string[] = [];
  const plain: string[] = [];
  for (const p of list) {
    if (!plugins.canOpenFile(baseName(p))) skipped.push(p);
    else if (p.toLowerCase().endsWith(".zip")) zips.push(p);
    else plain.push(p);
  }
  const limit = Math.max(1, state.store.settings.tabLimit || 20);
  const rest = [...plain, ...zips];
  let i = 0;
  for (; i < rest.length; i++) {
    const p = rest[i];
    // 上限只拦「要新开标签页」的：同文件已开的照常跳转已有标签页；
    // 关闭「默认新标签页」时按替换语义不新增标签页，不拦
    if (state.store.settings.openInNewTab && tabs.count() >= limit && !tabs.tabForPath(p)) break;
    try {
      // 只剩一个可打开项（如单独拖入一条目 zip）按手动打开语义：选中条目在当前标签页接续
      await openPath(p, { batch: rest.length > 1 });
    } catch (e) {
      showMessage("打开失败", String(e)); // zip 目录读不出来等：与非 zip 路径的失败提示一致
    }
  }
  const notes: string[] = [];
  if (i < rest.length) notes.push(`标签页已达上限（${limit}），还有 ${rest.length - i} 个未打开`);
  if (skipped.length) {
    const names = skipped.slice(0, 3).map(baseName).join("、");
    notes.push(`已跳过 ${skipped.length} 个无法打开的项：${names}${skipped.length > 3 ? " 等" : ""}`);
  }
  if (notes.length) toast(notes.join("；"));
  // 原地记录可能新增（票 15）：文件夹栏开着时原地文件列表即时补上（与移动端导入同刷新惯例）
  void import("./folder").then((f) => f.refreshPanel());
}

async function openZipEntry(
  zipPath: string,
  entry: string,
  opts: OpenOpts = {}
): Promise<void> {
  try {
    const fc = await api.readZip(zipPath, entry, opts.encoding);
    loadFileContent(fc, { isZip: true, zipPath, zipEntry: entry }, opts);
  } catch (e) {
    if (opts.quiet) throw e; // 惰性恢复场景：上抛给 openPath 统一落 tab 错误态 + 轻提示
    showMessage("打开失败", String(e));
  }
}

export async function openFileDialog(): Promise<void> {
  // 打开对话框的过滤器随启用的插件动态扩展（如图片格式）
  const p = await api.pickOpenFile(plugins.pluginExts());
  if (!p) return;
  if (isMobile()) {
    // 移动端 picker 只给 Caches 副本（可被系统清除）：先导入书库再打开，
    // 杀进程重装后一切照旧（票 14，D2 通道一）
    try {
      openPath(await api.importToLibrary(p));
    } catch (e) {
      showMessage("导入失败", String(e));
      return;
    }
    void import("./folder").then((f) => f.refreshPanel());
  } else {
    openPath(p);
  }
}

/* ========== 关闭标签页（含其插件视图实例） ========== */

/** Ctrl+W：关闭当前标签页（含其插件视图实例）；最后一个关闭回欢迎页 */
export function closeFile(): void {
  tabs.closeActiveTab();
}

/** 全部标签页关完：清空单文件状态与自动恢复锚点（tabs.closeTab 调用） */
export function resetToWelcome(): void {
  if (state.filePath) {
    saveCurrentProgress();
    state.filePath = "";
    state.realPath = "";
    state.zipEntry = "";
    state.isZip = false;
    state.fileName = "";
    state.raw = "";
    state.encoding = "";
    state.modified = false;
    state.isHardLines = false;
    state.prevPositions = [];
    state.readSeconds = 0;
  }
  reader.stopScroll();
  reader.showWelcome();
  state.store.settings.lastFilePath = "";
  state.store.settings.lastScroll = 0;
  persist();
  updateUI();
}

function loadFileContent(
  fc: FileContent,
  src: { isZip: boolean; zipPath: string; zipEntry: string },
  opts: OpenOpts
): void {
  // 跨 await 后 tab 已切换：本次打开过期，内容与 state 一律不写（避免渲染错 tab 的内容）
  if (opts.epoch !== undefined && tabs.currentEpoch() !== opts.epoch) return;
  if (fc.note) toast(fc.note); // SMB 离线兜底等附加提示
  state.filePath = fc.filePath;
  state.realPath = src.isZip ? src.zipPath : fc.filePath;
  state.zipEntry = src.zipEntry;
  state.isZip = src.isZip;
  state.fileName = src.isZip ? src.zipEntry.split("/").pop() || src.zipEntry : fc.fileName;
  state.raw = decodeHtmlEntities(fc.content);
  state.encoding = fc.encoding;
  state.modified = false;
  state.isHardLines = fc.isHardLines;
  state.prevPositions = [];
  state.readSeconds = 0;

  // 恢复位置：显式指定 > 历史记录
  let ratio = opts.ratio;
  if (ratio === undefined) {
    const h = state.store.history.find((x) => x.filePath === fc.filePath);
    if (h && h.position > 0.001 && h.position < 0.999) {
      ratio = h.position;
      toast("已恢复到上次阅读位置");
    }
  }
  renderContent(ratio ?? 0);
  upsertHistory(fc.filePath, state.fileName, fc.encoding, ratio ?? 0);
  state.store.settings.lastFilePath = fc.filePath;
  state.store.settings.lastScroll = ratio ?? 0;
  (document.getElementById("reader-content") as HTMLElement).focus();
  updateUI();
  const at = tabs.activeTab();
  if (at) {
    at.title = state.fileName;
    at.error = false;
    at.lazy = null;
    tabs.adoptActiveText(); // 以装载后的活跃状态建文本快照（descriptors 据此描述本 tab）
  }
  persist(); // 在 tab 同步之后：descriptors 描述的是刚装载的文件，而非旧快照
  tabs.renderTabBar();
  notifyContentChanged();
}

/* 按序号打开上一个/下一个文件；插件视图激活时分发给激活实例的 navFile（图片/视频上一张/下一个） */
export async function gotoNextFile(): Promise<void> {
  const inst = plugins.activeInstance();
  if (inst) {
    try {
      if (inst.navFile) inst.navFile(1);
      else toast("当前插件视图不支持切换文件");
    } catch (e) {
      console.error("[plugin] navFile 失败:", e);
    }
    return;
  }
  if (!state.realPath) return;
  const n = await api.nextFile(state.realPath, state.store.settings.naturalSort);
  if (n) openPath(n, { tab: "replace" });
  else toast("没有下一个文件");
}

export async function gotoPrevFile(): Promise<void> {
  const inst = plugins.activeInstance();
  if (inst) {
    try {
      if (inst.navFile) inst.navFile(-1);
      else toast("当前插件视图不支持切换文件");
    } catch (e) {
      console.error("[plugin] navFile 失败:", e);
    }
    return;
  }
  if (!state.realPath) return;
  const p2 = await api.prevFile(state.realPath, state.store.settings.naturalSort);
  if (p2) openPath(p2, { tab: "replace" });
  else toast("没有上一个文件");
}

/* ========== 阅读进度记录 ========== */

function upsertHistory(filePath: string, fileName: string, encoding: string, position: number): void {
  const list = state.store.history;
  const now = new Date().toISOString();
  const existing = list.find((x) => x.filePath === filePath);
  if (existing) {
    state.readSeconds = existing.readSeconds;
    existing.lastRead = now;
    existing.position = position;
    existing.encoding = encoding;
    list.splice(list.indexOf(existing), 1);
    list.unshift(existing);
  } else {
    state.readSeconds = 0;
    list.unshift({ filePath, fileName, position, encoding, lastRead: now, readSeconds: 0 });
  }
  if (list.length > 100) list.length = 100;
}

/* 切换文件前保存当前进度 */
function saveCurrentProgress(): void {
  if (!state.filePath) return;
  if (plugins.isActive()) return; // 插件视图没有文本位置，避免把旧比例写进记录
  const pos = reader.getRatio();
  const h = state.store.history.find((x) => x.filePath === state.filePath);
  if (h) h.position = pos;
  state.store.settings.lastFilePath = state.filePath;
  state.store.settings.lastScroll = pos;
  persist();
}

let progressRaf = 0;
function onReaderProgress(): void {
  if (progressRaf) return;
  progressRaf = requestAnimationFrame(() => {
    progressRaf = 0;
    updateStatus();
    if (!state.filePath) return;
    const pos = reader.getRatio();
    state.store.settings.lastFilePath = state.filePath;
    state.store.settings.lastScroll = pos;
    const h = state.store.history.find((x) => x.filePath === state.filePath);
    if (h) h.position = pos;
    persist();
  });
}

function onPageEnd(): void {
  toast("已到达文末");
  // 文本滚到文末＝播放真实结束：无边框立即退出还原（插件侧由兜底监视覆盖）
  if (fullscreen.isBorderless()) void toggleBorderless();
}

/* 阅读时长计时（每秒） */
function startReadTicker(): void {
  window.setInterval(() => {
    if (!state.filePath || document.hidden) return;
    state.readSeconds++;
    const h = state.store.history.find((x) => x.filePath === state.filePath);
    if (h) h.readSeconds = state.readSeconds;
    if (state.readSeconds % 15 === 0) persist();
  }, 1000);
}

/* ========== 滚屏/播放（公共入口：按视图类型分发） ========== */

/** 当前视图是否播放中：插件视图看激活实例 isPlaying，文本视图看滚屏状态（按钮高亮/菜单文案用） */
export function isPlaying(): boolean {
  const inst = plugins.activeInstance();
  if (inst) {
    try {
      return inst.isPlaying?.() ?? false;
    } catch (e) {
      console.error("[plugin] isPlaying 失败:", e);
      return false;
    }
  }
  return reader.isScrolling();
}

/** 滚屏/播放公共入口（菜单栏按钮 / Space / 插件经 ctx.togglePlayback 调用）：
 *  插件视图 → 激活实例的 togglePlay（图片按所选滚屏/幻灯模式播放，视频暂停/继续）；
 *  文本视图 → 连续滚屏 / 页模式自动翻页开关 */
export function togglePlayback(): void {
  const inst = plugins.activeInstance();
  if (inst) {
    try {
      if (inst.togglePlay) inst.togglePlay();
      else toast("当前插件视图不支持播放控制");
    } catch (e) {
      console.error("[plugin] togglePlay 失败:", e);
    }
    onPlaybackToggled();
    updateUI();
    return;
  }
  if (!state.filePath) return;
  const on = reader.toggleScroll();
  if (on)
    toast(
      `开始${reader.getMode() === "page" ? "页模式翻页" : "滚屏"}（当前 ${reader.getSpeed()} 像素/秒）`
    );
  onPlaybackToggled();
  updateUI();
}

/** 播放开关联动无边框：开始时按设置自动进入（原生全屏沉浸中不折腾、保持全屏）；
 *  手动停止按「暂停时保持无边框」设置决定退出或保持。引擎级自动停止（文末/插件终章/媒体播完）
 *  不经此入口，由 startPlaybackWatch 兜底；EPUB 跨章续滚的瞬时停止经延时确认忽略。 */

/* 暂停保持标志：手动暂停且设置开启时置位，保持无边框画面。清除时机：恢复播放、
 * 兜底监视观察到播放（防内部恢复后残留，避免后续真实播完被误保）、退出无边框、监视无边框早退分支。 */
let pauseKept = false;

function onPlaybackToggled(): void {
  if (isPlaying()) {
    pauseKept = false;
    const fsActive = fullscreen.isImmersive() && !fullscreen.isBorderless();
    if (state.store.settings.playBorderless && !fsActive && !fullscreen.isBorderless()) {
      void toggleBorderless();
    }
    if (state.store.settings.onTopMode === "play") fullscreen.setPlaybackOnTop(true);
  } else if (fullscreen.isBorderless()) {
    if (state.store.settings.pauseKeepBorderless) {
      pauseKept = true;
      toast("已暂停（保持无边框，Esc/F9 退出）");
    } else {
      void toggleBorderless();
    }
  }
  // 播放置顶的停止还原由 startOnTopWatch 延时确认兜底（与无边框同款）
  syncLandscapeImmersive(); // 横屏+播放中条件可能刚成立（横屏中开始播放也触发）
}

/* ========== 横屏自动全屏（设置 playLandscapeImmersive，仅移动端，横屏体验优化）==========
   移动端+横屏+播放中三条件同时成立即自动进无边框（复用现有沉浸机制与播放联动路径：
   暂停即退/播完由 startPlaybackWatch 兜底退出/文末 onPageEnd 退出均自动覆盖）。
   回竖屏只回收联动自己进入的无边框（手动开的沉浸不受方向影响）；横屏中用户手动退出
  （双击/全屏按钮/Esc——播放仍在即判手动）后本轮横屏不再自动拉回，转回竖屏解除防拉锯。
   桌面（isMobile=false）整段沉默，playBorderless 语义不变。 */
let landscapeAutoActive = false; // 当前无边框由横屏联动进入（方向回收的依据）
let landscapeSuppress = false; // 本轮横屏手动退出后不再自动拉回
let landscapeToasted = false; // 首次自动进入提示退出手势（每会话一次，不逐次打扰）

/** 横屏联动诉求：设置开 + 移动端 + 横屏 + 播放中（GLOSSARY 播放统称口径，isPlaying 同 playBorderless） */
function landscapeImmersiveWanted(): boolean {
  return (
    state.store.settings.playLandscapeImmersive &&
    isMobile() &&
    window.matchMedia("(orientation: landscape)").matches &&
    isPlaying()
  );
}

function syncLandscapeImmersive(): void {
  if (!isMobile()) return;
  if (!window.matchMedia("(orientation: landscape)").matches) {
    // 回竖屏：只回收联动进入的无边框；防拉锯解除
    if (landscapeAutoActive && fullscreen.isBorderless()) void toggleBorderless();
    landscapeAutoActive = false;
    landscapeSuppress = false;
    return;
  }
  if (landscapeSuppress || fullscreen.isImmersive()) return;
  if (landscapeImmersiveWanted()) {
    landscapeAutoActive = true;
    void fullscreen.enterBorderless(); // 免 app.toggleBorderless 的桌面文案 toast
    if (!landscapeToasted) {
      landscapeToasted = true;
      toast("横屏全屏：双击退出，回竖屏还原");
    }
  }
}

/** 沉浸态变化的对账（rb-fullscreen-changed）：联动期间沉浸被退出时区分手动与自然——
 *  播放仍在＝手动退出（防拉锯）；播放已停＝暂停/播完的自然退出（既有路径负责，仅清标志）。
 *  联动自身的 enter/exit 在置位/清位后触发本事件，不会误伤 */
function onFullscreenChangedForLandscape(): void {
  if (!landscapeAutoActive || fullscreen.isImmersive()) return;
  landscapeAutoActive = false;
  if (isPlaying()) landscapeSuppress = true;
}

/** 设置面板开关即时生效（开启时若已横屏+播放中立即进入） */
export function onLandscapeSettingChanged(): void {
  syncLandscapeImmersive();
}

function startLandscapeImmersive(): void {
  window.matchMedia("(orientation: landscape)").addEventListener("change", syncLandscapeImmersive);
  document.addEventListener("rb-fullscreen-changed", onFullscreenChangedForLandscape);
  syncLandscapeImmersive(); // 启动即横屏+自动恢复播放的兜底
}

/* 无边框×播放兜底监视：仅无边框期间生效。播放态 true→false 后延时确认，
 * 确认窗口内复原则不算结束（EPUB 换章 stop→加载下一章→start 的瞬时停止）；
 * 仍未恢复才退出还原。极慢网络的章节加载超过确认窗口会误退出，属已知可接受边界。
 * 播放态看全部实例：isPlaying 只看激活视图，切走标签页后它恒 false，后台还在播的
 * 媒体（连播策略视频/音频豁免）不能被误判成播完。切标签页导致的停止（切走滚屏/
 * 按策略暂停后台媒体）属用户导航，置 tabSwitchKept 跳过本次布防不退出。 */
let watchPrevPlaying = false;
let watchConfirmTimer = 0;
let tabSwitchKept = false;

/** tabs 层切标签页停止播放时调用（滚屏被切走/后台媒体按策略暂停）：本次停止不算
 *  「播完」，无边框不自动退出；任一播放恢复或退出无边框时清除（幂等） */
export function onPlaybackStoppedByTabSwitch(): void {
  if (fullscreen.isBorderless()) tabSwitchKept = true;
}

function startPlaybackWatch(): void {
  window.setInterval(() => {
    if (!fullscreen.isBorderless()) {
      window.clearTimeout(watchConfirmTimer);
      watchPrevPlaying = false;
      pauseKept = false;
      tabSwitchKept = false;
      return;
    }
    const now = isPlaying() || plugins.anyInstancePlaying();
    if (now) {
      window.clearTimeout(watchConfirmTimer);
      pauseKept = false; // 内部恢复（如媒体坞直调）也清标志，防真实播完被误保
      tabSwitchKept = false; // 切 tab 后开始播放（如新 tab 滚屏）：导航保持完成使命
    } else if (pauseKept || tabSwitchKept) {
      // 手动暂停保持中 / 切标签页导致的停止：不布防退出，等恢复播放
      window.clearTimeout(watchConfirmTimer);
    } else if (watchPrevPlaying && !now) {
      window.clearTimeout(watchConfirmTimer);
      watchConfirmTimer = window.setTimeout(() => {
        if (
          fullscreen.isBorderless() &&
          !isPlaying() &&
          !plugins.anyInstancePlaying()
        )
          void toggleBorderless();
      }, 1000);
    }
    watchPrevPlaying = now;
  }, 500);
}

/* 播放置顶兜底监视：引擎级自动停止（文末/插件终章/媒体播完）不经 onPlaybackToggled，
   由本监视比对播放态，停止后延时确认再还原——确认窗口内恢复不算结束
   （EPUB 换章 stop→加载下一章→start 的瞬时停止不闪断置顶）。 */
let onTopPrevPlaying = false;
let onTopConfirmTimer = 0;
function startOnTopWatch(): void {
  window.setInterval(() => {
    if (state.store.settings.onTopMode !== "play") {
      window.clearTimeout(onTopConfirmTimer);
      onTopPrevPlaying = false;
      return;
    }
    const now = isPlaying();
    if (now) {
      window.clearTimeout(onTopConfirmTimer);
      fullscreen.setPlaybackOnTop(true); // 幂等，内部去重
    } else if (onTopPrevPlaying) {
      window.clearTimeout(onTopConfirmTimer);
      onTopConfirmTimer = window.setTimeout(() => {
        if (!isPlaying()) fullscreen.setPlaybackOnTop(false);
      }, 1000);
    }
    onTopPrevPlaying = now;
  }, 500);
}

function setScrollMode(m: reader.ScrollMode): void {
  reader.setMode(m);
  state.store.settings.scrollMode = m;
  persist();
  updateUI();
  toast(m === "page" ? "页模式翻页" : "连续滚屏");
}

export function toggleScrollMode(): void {
  setScrollMode(reader.getMode() === "page" ? "continuous" : "page");
}

function emitSpeedChanged(): void {
  document.dispatchEvent(new CustomEvent("rb-speed-changed"));
}

export function adjustSpeed(d: number): void {
  // 插件视图激活时速度控制落点随视图（票 20 复检）：图片视图调它自己的滚屏速度，
  // 此前只动文本 reader——用户在图片滚屏中用阅读菜单加速/减速毫无反应
  const inst = plugins.activeInstance();
  if (inst?.adjustSpeed) {
    inst.adjustSpeed(d);
    updateUI();
    emitSpeedChanged();
    return;
  }
  reader.adjustSpeed(d);
  state.store.settings.scrollSpeed = reader.getSpeed();
  persist();
  updateUI();
  emitSpeedChanged();
  toast(`速度: ${reader.getSpeed()} 像素/秒`);
}

export function setSpeed(px: number): void {
  const inst = plugins.activeInstance();
  if (inst?.setSpeedPx) {
    inst.setSpeedPx(px);
    updateUI();
    emitSpeedChanged();
    return;
  }
  reader.setSpeed(px);
  state.store.settings.scrollSpeed = reader.getSpeed();
  persist();
  updateUI();
  emitSpeedChanged();
}

/* ========== 滚屏速度选择（具体数值） ========== */

export function showSpeedPicker(): void {
  const rect = document.getElementById("speed-label")?.getBoundingClientRect();
  const x = rect ? rect.left : window.innerWidth / 2 - 120;
  const y = rect ? rect.bottom + 4 : 60;

  // 图片视图激活时弹层作用于图片滚屏速度（像素/秒同单位；票 20 复检），
  // 无档位概念（档位是文本 reader 的），档位行换成图片的常用预设
  const inst = plugins.activeInstance();
  const imgSpeed = inst?.speedPx?.() ?? null;

  const row = document.createElement("div");
  row.className = "speed-picker";
  const slider = document.createElement("input");
  slider.type = "range";
  slider.min = "10";
  slider.max = "1000";
  slider.step = "5";
  const val = document.createElement("span");
  val.className = "speed-picker-value";

  // 手工输入任意像素值（不局限于预设档位）
  const numRow = document.createElement("div");
  numRow.className = "speed-picker";
  const num = document.createElement("input");
  num.type = "number";
  num.min = "10";
  num.max = "2000";
  num.step = "10";
  num.title = "输入滚屏速度（像素/秒，10–2000）";
  const unit = document.createElement("span");
  unit.className = "speed-picker-value";
  unit.textContent = "像素/秒";
  numRow.append(num, unit);
  num.addEventListener("change", () => {
    const v = Number(num.value);
    if (Number.isFinite(v) && v >= 10) setSpeed(Math.min(2000, Math.round(v)));
  });

  const sync = () => {
    const cur = imgSpeed !== null ? (inst?.speedPx?.() ?? imgSpeed) : reader.getSpeed();
    slider.value = String(cur);
    val.textContent = `${cur} 像素/秒`;
    if (document.activeElement !== num) num.value = String(cur);
  };
  sync();
  row.append(slider, val);
  slider.addEventListener("input", () => setSpeed(Number(slider.value)));

  const onSpeedChanged = () => sync();
  document.addEventListener("rb-speed-changed", onSpeedChanged);

  const presetRows: MenuItemDef[] =
    imgSpeed !== null
      ? [50, 100, 200, 400, 800].map((v) => ({
          label: `${v} 像素/秒`,
          checked: () => (inst?.speedPx?.() ?? 0) === v,
          action: () => setSpeed(v),
        }))
      : [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
          label: `${n} 档 · ${n * 45} 像素/秒`,
          checked: () => reader.getSpeed() === n * 45,
          action: () => setSpeed(n * 45),
        }));

  showDropdown(
    [
      { label: imgSpeed !== null ? "图片滚屏速度" : "滚屏速度", disabled: true },
      { customEl: row },
      { customEl: numRow },
      { sep: true },
      ...presetRows,
    ],
    x,
    y,
    () => document.removeEventListener("rb-speed-changed", onSpeedChanged)
  );
}

/* ========== 书签 ========== */

export function addBookmark(desc?: string): void {
  // isActive 守卫必须在前：纯插件会话（如先开视频）state.filePath 恒为空，
  // 先查 filePath 会静默返回，连提示都没有（2026-11-30 iPhone 实测「点 🔖 没反应」）
  if (plugins.isActive()) {
    toast("插件视图中不支持添加书签");
    return;
  }
  if (!state.filePath) return;
  const pos = reader.getRatio();
  const text = currentDisplayText();
  const snippet =
    desc ||
    text.slice(Math.floor(pos * text.length), Math.floor(pos * text.length) + 30).replace(/\s+/g, " ").trim() ||
    state.fileName;
  state.store.bookmarks.unshift({
    filePath: state.filePath,
    position: pos,
    description: snippet,
    created: new Date().toISOString(),
  });
  if (state.store.bookmarks.length > 200) state.store.bookmarks.length = 200;
  persist();
  toast("已添加书签（工具栏书签按钮或「阅读 → 书签列表」查看）");
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
}

export function jumpBookmark(filePath: string, position: number): void {
  if (filePath === state.filePath) {
    jumpToRatio(position);
  } else {
    openPath(filePath, { ratio: position });
  }
}

export function deleteBookmarkAt(idx: number): void {
  state.store.bookmarks.splice(idx, 1);
  persist();
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
}

/* ========== 收藏书架（多书架） ========== */

/** 当前书架（activeId 失效时回退第一个） */
export function activeShelf(): Bookshelf {
  const shelves = state.store.bookshelves;
  return shelves.find((s) => s.id === state.store.settings.bookshelfActiveId) || shelves[0];
}

export function addToBookshelf(name?: string): void {
  // 插件视图（如图片查看）中收藏当前查看的文件（跨容器推进后取当前路径）
  const path = plugins.isActive() ? plugins.activeFilePath() : state.filePath;
  if (!path) return;
  const shelf = activeShelf();
  if (shelf.items.some((b) => b.filePath === path)) {
    toast("已在当前书架中");
    return;
  }
  shelf.items.unshift({
    filePath: path,
    name: name || viewName(path).replace(/\.txt$/i, ""),
    added: new Date().toISOString(),
    tags: [],
  });
  persist();
  toast(`已加入「${shelf.name}」`);
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
}

export function addShelf(name: string): boolean {
  const n = name.trim();
  if (!n) return false;
  const shelf: Bookshelf = { id: crypto.randomUUID(), name: n, items: [] };
  state.store.bookshelves.push(shelf);
  state.store.settings.bookshelfActiveId = shelf.id; // 新建后立即切过去
  persist();
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
  return true;
}

export function renameShelf(id: string, name: string): boolean {
  const n = name.trim();
  const shelf = state.store.bookshelves.find((s) => s.id === id);
  if (!shelf || !n) return false;
  shelf.name = n;
  persist();
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
  return true;
}

export function removeShelf(id: string): void {
  const shelves = state.store.bookshelves;
  if (shelves.length <= 1) return; // 至少保留一个书架
  const idx = shelves.findIndex((s) => s.id === id);
  if (idx < 0) return;
  shelves.splice(idx, 1);
  if (state.store.settings.bookshelfActiveId === id) {
    state.store.settings.bookshelfActiveId = shelves[Math.max(0, idx - 1)].id;
  }
  persist();
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
}

export function setActiveShelf(id: string): void {
  if (!state.store.bookshelves.some((s) => s.id === id)) return;
  state.store.settings.bookshelfActiveId = id;
  persist(); // 启动恢复当前书架
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
}

/** 删除书架条目（filePath 定位，过滤态下索引不稳定故不用索引） */
export function deleteBookshelfItem(shelfId: string, filePath: string): void {
  const shelf = state.store.bookshelves.find((s) => s.id === shelfId);
  if (!shelf) return;
  const i = shelf.items.findIndex((b) => b.filePath === filePath);
  if (i < 0) return;
  shelf.items.splice(i, 1);
  persist();
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
}

/** 设置条目标签（清洗：trim、截断 20 字符、去空、去重） */
export function setBookshelfItemTags(shelfId: string, filePath: string, tags: string[]): void {
  const shelf = state.store.bookshelves.find((s) => s.id === shelfId);
  if (!shelf) return;
  const item = shelf.items.find((b) => b.filePath === filePath);
  if (!item) return;
  const cleaned: string[] = [];
  for (const t of tags) {
    const v = t.trim().slice(0, 20);
    if (v && !cleaned.includes(v)) cleaned.push(v);
  }
  item.tags = cleaned;
  persist();
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
}

/** 全部书架的标签并集（编辑建议词表） */
export function allShelfTags(): string[] {
  const set = new Set<string>();
  for (const s of state.store.bookshelves) for (const it of s.items) for (const t of it.tags) set.add(t);
  return [...set];
}

/* ========== 历史 ========== */

export function clearHistory(): void {
  state.store.history = [];
  persist();
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
  toast("已清除历史记录");
}

export function deleteHistoryAt(idx: number): void {
  state.store.history.splice(idx, 1);
  persist();
  document.dispatchEvent(new CustomEvent("rb-store-changed"));
}

/* ========== 重新排版 ========== */

export async function doReorder(): Promise<void> {
  if (!state.filePath) return;
  const newText = await api.reorder(state.raw);
  if (newText === state.raw) {
    toast("排版无需调整");
    return;
  }
  pushPosition();
  state.raw = newText;
  state.modified = true;
  state.isHardLines = false;
  renderContent();
  updateUI();
  toast("已重新排版，另存为新文件可保留结果");
  notifyContentChanged();
}

/* ========== 另存为 ========== */

const SAVE_ENCODINGS = ["UTF-8", "GB18030", "Big5", "UTF-16LE", "UTF-16BE"];

export function saveAs(): void {
  if (!state.filePath) return;
  showDropdown(
    [{ label: "选择保存编码：", disabled: true }, { sep: true }, ...SAVE_ENCODINGS.map((enc) => ({ label: enc, action: () => pickSaveAs(enc) }))],
    window.innerWidth / 2 - 100,
    window.innerHeight / 2 - 80
  );
}

async function pickSaveAs(encoding: string): Promise<void> {
  const base = state.fileName.replace(/\.txt$/i, "");
  const name = `${base}-整理版.txt`;
  // 移动端（票 19）：iOS 系统保存面板不出现且 dialog save() 会挂死（spec S2
  // 兜底转正）——直接导出书库 Exports/，「文件」App 可见可达
  if (isMobile()) {
    try {
      await api.exportText(name, currentDisplayText(), encoding);
      toast("已导出到书库 Exports/，可在「文件」App 查看");
    } catch (e) {
      showMessage("导出失败", String(e));
    }
    return;
  }
  const p = await api.pickSaveFile(name);
  if (!p) return;
  try {
    await api.saveText(p, currentDisplayText(), encoding);
    toast(`已保存为 ${encoding} 编码文件`);
  } catch (e) {
    showMessage("保存失败", String(e));
  }
}

/* ========== 以指定编码重新打开 ========== */

const OPEN_ENCODINGS: { label: string; value?: string }[] = [
  { label: "自动检测", value: undefined },
  { label: "UTF-8", value: "UTF-8" },
  { label: "GB18030（简体中文）", value: "GB18030" },
  { label: "Big5（繁体中文）", value: "Big5" },
  { label: "UTF-16LE", value: "UTF-16LE" },
  { label: "UTF-16BE", value: "UTF-16BE" },
];

/** 打开乱码时手动切换编码（状态栏「编码」与工具菜单入口） */
export function pickEncoding(): void {
  if (!state.filePath) return;
  showDropdown(
    [
      { label: "以指定编码重新打开：", disabled: true },
      { sep: true },
      ...OPEN_ENCODINGS.map((e) => ({
        label: e.label,
        action: () => reopenWithEncoding(e.value),
      })),
    ],
    window.innerWidth / 2 - 110,
    window.innerHeight / 2 - 100
  );
}

async function reopenWithEncoding(encoding?: string): Promise<void> {
  const ratio = reader.getRatio();
  if (state.isZip) {
    // 复合路径走 openPath：与文本分支同款 tab 分流（销毁旧视图）+ epoch 竞态防护
    await openPath(`${state.realPath}::${state.zipEntry}`, { ratio, encoding, tab: "replace" });
  } else {
    // tab:"replace"：同文件编码重开必须走替换语义（默认 new 会命中同文件跳转而早退）
    await openPath(state.filePath, { ratio, encoding, tab: "replace" });
  }
  toast(encoding ? `已按 ${encoding} 重新打开` : "已按自动检测重新打开");
}

function initEncodingSwitcher(): void {
  const el = document.getElementById("status-encoding");
  if (!el) return;
  el.title = "显示乱码？点击选择编码重新打开";
  el.addEventListener("click", () => pickEncoding());
}

/* ========== 局部编辑 ========== */

let editOriginal = "";

export function openEditor(): void {
  if (!state.filePath) return;
  if (state.isZip) {
    toast("ZIP 内文件为只读，请先另存为后再编辑");
    return;
  }
  if (state.filePath.startsWith("smb://")) {
    toast("远程文件只读，请先另存为后再编辑");
    return;
  }
  const sel = window.getSelection()?.toString() ?? "";
  editOriginal = sel;
  const ta = document.getElementById("edit-textarea") as HTMLTextAreaElement;
  ta.value = sel;
  document.getElementById("edit-modal")?.classList.remove("hidden");
  ta.focus();
}

function closeEditor(): void {
  document.getElementById("edit-modal")?.classList.add("hidden");
}

async function saveEditor(): Promise<void> {
  const ta = document.getElementById("edit-textarea") as HTMLTextAreaElement;
  const newText = ta.value;
  if (!editOriginal) {
    if (newText) showMessage("提示", "请先在正文中选中一段文字（或双击一个词），再打开局部编辑。");
    closeEditor();
    return;
  }
  if (newText === editOriginal) {
    closeEditor();
    return;
  }
  // 从当前阅读位置附近开始查找原文
  let idx = -1;
  const startOff = Math.floor(reader.getRatio() * state.raw.length);
  idx = state.raw.indexOf(editOriginal, startOff);
  if (idx < 0) idx = state.raw.indexOf(editOriginal);
  if (idx < 0) {
    showMessage("提示", "未能在原文中定位所选文字（简繁转换显示的内容不能直接编辑，请切回原码显示）。");
    return;
  }
  pushPosition();
  state.raw = state.raw.slice(0, idx) + newText + state.raw.slice(idx + editOriginal.length);
  renderContent();
  try {
    await api.editSave(state.realPath, state.raw, state.encoding);
    state.modified = false;
    toast("已修改并保存到原文件");
  } catch (e) {
    state.modified = true;
    showMessage("写回原文件失败（内容已在窗口中修改）", String(e));
  }
  closeEditor();
  updateUI();
  notifyContentChanged();
}

function initEditModal(): void {
  document.getElementById("edit-save-btn")?.addEventListener("click", () => saveEditor());
  document.getElementById("edit-cancel-btn")?.addEventListener("click", closeEditor);
  document.getElementById("edit-close")?.addEventListener("click", closeEditor);
  document.getElementById("edit-modal")?.addEventListener("mousedown", (e) => {
    if (e.target === e.currentTarget) closeEditor();
  });
}

/* 双击正文：选中词并打开局部编辑 */
function initDblClickEdit(): void {
  (document.getElementById("reader-content") as HTMLElement).addEventListener("dblclick", () => {
    // 等浏览器完成选词
    window.setTimeout(() => {
      const sel = (window.getSelection()?.toString() ?? "").trim();
      if (sel) openEditor();
    }, 0);
  });
}

/* 阅读区上下文菜单条目（右键与触屏长按双通道共用；插件视图显示期间不弹出） */
export function showReaderContextMenu(x: number, y: number): void {
  const pluginActive = !document.getElementById("plugin-view-host")?.classList.contains("hidden");
  if (!state.filePath || pluginActive) return;
  showDropdown(
    [
      {
        label: "在文件夹栏中定位当前文件",
        action: () => {
          void import("./folder").then((f) => f.revealFile(state.realPath || state.filePath));
        },
      },
    ],
    x,
    y
  );
}

/* 阅读区右键菜单（原生通道；触屏长按通道见 touch.ts） */
function initReaderContextMenu(): void {
  (document.getElementById("reader-content") as HTMLElement).addEventListener("contextmenu", (e) => {
    e.preventDefault();
    showReaderContextMenu(e.clientX, e.clientY);
  });
}

/* ========== 双页 / 全屏 / 托盘 ========== */

let lastSingleRatio = 0; // 切入双页前的单页位置（双页内容不足两列时用于回退）

export function toggleDual(): void {
  const on = !reader.isDual();
  if (on) {
    lastSingleRatio = reader.getRatio();
    reader.setDual(true);
    reader.setRatio(lastSingleRatio);
  } else {
    const r = reader.getRatio();
    reader.setDual(false);
    // 双页里横向比例有效就用它；内容不足两列没有横向滚动时，退回切入前的位置
    reader.setRatio(r > 0 ? r : lastSingleRatio);
  }
  state.store.settings.dualPage = on;
  persist();
  updateUI();
  toast(on ? "双页模式（已保持阅读位置）" : "单页模式（已保持阅读位置）");
}

export function isFullscreen(): boolean {
  // 仅指原生全屏沉浸：无边框期间菜单勾选与工具栏高亮不应落在全屏上
  return fullscreen.isImmersive() && !fullscreen.isBorderless();
}

export async function toggleFullscreen(): Promise<void> {
  const wasFs = fullscreen.isImmersive() && !fullscreen.isBorderless();
  await fullscreen.toggle();
  if (!wasFs) toast("全屏模式：F11/Esc 退出，鼠标碰屏幕边缘呼出各栏");
}

/* ========== 无边框模式（与全屏共用沉浸机制，窗口化 + 隐藏标题栏） ========== */

export function isBorderless(): boolean {
  return fullscreen.isBorderless();
}

export async function toggleBorderless(): Promise<void> {
  await fullscreen.toggleBorderless();
  if (fullscreen.isBorderless()) toast("无边框模式：F9/Esc 退出，碰边呼出各栏，按住中央拖动可移窗");
  else pauseKept = false; // 退出还原时清暂停保持标志（含手动退出与联动退出）
  updateUI();
}

/* ========== 窗口置顶（三态：从不 / 播放时 / 总是） ========== */

const ON_TOP_META: Record<fullscreen.OnTopMode, { label: string; ico: string; tip: string }> = {
  never: { label: "从不", ico: "i-pin-off", tip: "窗口置顶：从不 (Alt+T)：点击循环 从不→播放时→总是" },
  play: { label: "播放时", ico: "i-pin", tip: "窗口置顶：播放时 (Alt+T)：播放/滚屏期间自动置顶，停止还原" },
  always: { label: "总是", ico: "i-map-pin", tip: "窗口置顶：总是 (Alt+T)：窗口保持在最顶端" },
};

export function getOnTopMode(): fullscreen.OnTopMode {
  return fullscreen.getOnTopMode();
}

/** 设置三态（菜单三选一）：显式动作立即生效——播放中改「从不」立即还原、改「播放时」立即置顶
 *  （同旧开关不经监视轮询），改「总是」恒置顶。 */
export function setOnTop(m: fullscreen.OnTopMode): void {
  fullscreen.setOnTopMode(m);
  if (m === "play") fullscreen.setPlaybackOnTop(isPlaying());
  state.store.settings.onTopMode = m;
  persist();
  updateUI();
  toast(`窗口置顶：${ON_TOP_META[m].label}`);
}

/** 工具栏按钮 / Alt+T：三态循环 从不 → 播放时 → 总是 → 从不 */
export function cycleOnTop(): void {
  const next: Record<fullscreen.OnTopMode, fullscreen.OnTopMode> = { never: "play", play: "always", always: "never" };
  setOnTop(next[fullscreen.getOnTopMode()] ?? "never");
}

/** 进入托盘：全部标签页的滚屏与播放暂停（恢复显示后保持暂停，由用户手动继续）。
 *  滚屏引擎是激活 tab 单例，stopScroll 即全覆盖（含页模式定时翻页、释放屏幕常亮）。 */
function pauseAllActivity(): void {
  reader.stopScroll();
  plugins.pauseAllInstances();
}

export function hideToTray(): void {
  if (!isDesktop()) return; // iOS 无托盘（后端亦 no-op，两端一致）
  saveCurrentProgress();
  api.hideToTray();
}

export function exitApp(): void {
  if (!isDesktop()) return; // iOS 无「退出应用」概念（后端亦 no-op，两端一致）
  saveCurrentProgress();
  persistNow();
  api.exitApp();
}

/* ========== Esc 分级关闭 ========== */

export function handleEscape(): void {
  const modal = document.getElementById("edit-modal");
  if (modal && !modal.classList.contains("hidden")) {
    closeEditor();
    return;
  }
  const sm = document.getElementById("settings-modal");
  if (sm && !sm.classList.contains("hidden")) {
    void import("./settings").then((m) => m.closeSettings());
    return;
  }
  // 无边框与全屏同为沉浸层，Esc 一次只退一层（不关面板/插件视图、不停止播放）
  if (fullscreen.isBorderless()) {
    void toggleBorderless();
    return;
  }
  if (fullscreen.isImmersive()) {
    void toggleFullscreen();
    return;
  }
  document.dispatchEvent(new CustomEvent("rb-escape"));
}

/* ========== UI 更新 ========== */

export function updateUI(): void {
  // 右上角文件名与窗口标题 = 打开的文件（zip 内条目显示 zip 自身文件名）
  // 插件视图激活期间以插件上报为准（未上报则退回打开的文件名）
  const pst = plugins.getActiveStatus();
  const fileInfo = document.getElementById("file-info");
  if (pst) {
    const name = pst.title ?? plugins.getActiveOpenedName();
    api.setTitle(`Read4Ever - ${name || "未打开文件"}`);
    if (fileInfo) fileInfo.textContent = name || "未打开文件";
    const vId = plugins.activeViewId();
    if (vId) tabs.setTitleByView(vId, name || "未打开文件");
  } else {
    const modifiedMark = state.modified ? " *" : "";
    const topName = state.realPath ? baseName(state.realPath) : "";
    api.setTitle(`Read4Ever - ${topName || "未打开文件"}${modifiedMark}`);
    if (fileInfo) fileInfo.textContent = topName ? `${topName}${modifiedMark}` : "未打开文件";
  }
  const speedLabel = document.getElementById("speed-label");
  if (speedLabel) {
    // 合并顶条内写紧凑文案（横屏体验优化：40px 行内放不下完整「速度:135px/s」），桌面原样
    if (speedLabel.parentElement?.id === "mobile-topbar")
      speedLabel.innerHTML = iconHtml("i-zap") + String(reader.getSpeed());
    else speedLabel.textContent = `速度:${reader.getSpeed()}px/s`;
  }
  // 移动端紧凑顶条标题与工具栏文件名同源（票 16 D8）
  const mobileTitle = document.getElementById("mobile-title");
  if (mobileTitle && fileInfo) mobileTitle.textContent = fileInfo.textContent;
  const setBtn = (id: string, active: boolean) => {
    const b = document.getElementById(id);
    if (b) b.classList.toggle("active", active);
  };
  setBtn("btn-scroll", isPlaying());
  setBtn("btn-page-mode", reader.getMode() === "page");
  setBtn("btn-dual-page", reader.isDual());
  setBtn("btn-fullscreen", isFullscreen());
  setBtn("btn-borderless", fullscreen.isBorderless());
  const topMode = fullscreen.getOnTopMode();
  setBtn("btn-on-top", topMode !== "never");
  const topBtn = document.getElementById("btn-on-top");
  if (topBtn) {
    // PDF 滚屏期间插件逐帧 setStatus→updateUI：innerHTML 无条件重写会在按下与松开之间
    // 删掉 mousedown 抓住的 use 节点，WebKitGTK 合成不出 click（播放中置顶键点不动）。
    // 内容未变不重写，图标/提示仅在三态真正切换时重建。
    const ico = iconHtml(ON_TOP_META[topMode].ico);
    if (topBtn.dataset.rbIco !== ico) {
      topBtn.innerHTML = ico;
      topBtn.dataset.rbIco = ico;
    }
    if (topBtn.title !== ON_TOP_META[topMode].tip) topBtn.title = ON_TOP_META[topMode].tip;
  }
  const simpBtn = document.getElementById("btn-simp-trad");
  if (simpBtn) simpBtn.textContent = displayModeLabel().slice(0, 1);
  updateStatus();
}

export function updateStatus(): void {
  // 插件视图激活期间：各格显示插件上报的原文（未上报回退宿主默认），未上报为 "-"
  const pst = plugins.getActiveStatus();
  const file = document.getElementById("status-file");
  if (file)
    file.textContent = pst
      ? `文件: ${(pst.file ?? plugins.getActiveFile()) || "-"}`
      : `文件: ${state.fileName || "-"}`;
  const enc = document.getElementById("status-encoding");
  if (enc) enc.textContent = pst ? (pst.encoding ?? "-") : `编码: ${state.encoding || "-"}`;
  const pos = document.getElementById("status-position");
  if (pos) pos.textContent = pst ? (pst.position ?? "-") : `位置: ${Math.round(reader.getRatio() * 100)}%`;
  const mode = document.getElementById("status-mode");
  if (mode) {
    if (pst) {
      mode.textContent = pst.mode ?? "-";
    } else {
      const m = reader.getMode() === "page" ? "页模式" : "连续";
      mode.textContent = `模式: ${reader.isScrolling() ? m + "滚屏中" : m}`;
    }
  }
  const disp = document.getElementById("status-display");
  if (disp) disp.textContent = pst ? (pst.display ?? "-") : `显示: ${displayModeLabel()}`;
}

/* ========== 提示 ========== */

let toastTimer = 0;
export function toast(text: string): void {
  let t = document.getElementById("rb-toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "rb-toast";
    document.body.appendChild(t);
  }
  t.textContent = text;
  t.classList.add("show");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove("show"), 2200);
}

export function showMessage(title: string, text: string): void {
  const m = document.createElement("div");
  m.className = "modal";
  m.innerHTML = `
    <div class="modal-content">
      <div class="modal-header"><span></span><button>${iconHtml("i-x")}</button></div>
      <div class="modal-body" style="padding:16px;font-size:13px;line-height:1.7;white-space:pre-wrap;max-height:60vh;overflow:auto"></div>
      <div class="modal-footer"><button class="msg-ok">确定</button></div>
    </div>`;
  (m.querySelector(".modal-header span") as HTMLElement).textContent = title;
  (m.querySelector(".modal-body") as HTMLElement).textContent = text;
  const close = () => m.remove();
  m.querySelector(".modal-header button")?.addEventListener("click", close);
  m.querySelector(".msg-ok")?.addEventListener("click", close);
  m.addEventListener("mousedown", (e) => {
    if (e.target === m) close();
  });
  document.body.appendChild(m);
}

/** 确认对话框：确定返回 true，取消/关闭返回 false（浏览器 mock 与 Tauri 同形） */
export function showConfirm(title: string, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const m = document.createElement("div");
    m.className = "modal";
    m.innerHTML = `
      <div class="modal-content">
        <div class="modal-header"><span></span><button>${iconHtml("i-x")}</button></div>
        <div class="modal-body" style="padding:16px;font-size:13px;line-height:1.7;white-space:pre-wrap;max-height:60vh;overflow:auto"></div>
        <div class="modal-footer"><button class="msg-cancel">取消</button><button class="msg-ok">确定</button></div>
      </div>`;
    (m.querySelector(".modal-header span") as HTMLElement).textContent = title;
    (m.querySelector(".modal-body") as HTMLElement).textContent = text;
    const done = (ok: boolean) => {
      m.remove();
      resolve(ok);
    };
    m.querySelector(".modal-header button")?.addEventListener("click", () => done(false));
    m.querySelector(".msg-ok")?.addEventListener("click", () => done(true));
    m.querySelector(".msg-cancel")?.addEventListener("click", () => done(false));
    m.addEventListener("mousedown", (e) => {
      if (e.target === m) done(false);
    });
    document.body.appendChild(m);
  });
}

/* ========== 启动 ========== */

export async function boot(): Promise<void> {
  await detectPlatform(); // 首行：确定平台（body 类 + 行为门控依据）
  try {
    state.store = mergeDefaults(await api.loadStore());
  } catch {
    state.store = defaultStore();
  }
  const s = state.store.settings;

  reader.init({ onProgress: onReaderProgress, onPageEnd });
  reader.setSpeed(s.scrollSpeed);
  reader.setMode(s.scrollMode === "page" ? "page" : "continuous");
  reader.setPageInterval(s.pageInterval);
  if (s.dualPage) reader.setDual(true);
  // 窗口置顶三态同步进 fullscreen 模块（迁移与非法值兜底已在 mergeDefaults 完成）
  fullscreen.setOnTopMode(s.onTopMode as fullscreen.OnTopMode);
  state.displayMode = (s.displayMode as DisplayMode) || "auto";

  applyAppearance();

  // 跟随系统（ADR 0005）：系统明暗翻转时按新态重派生效主题；theme 模式不动作（现状零变化）
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state.store.settings.shellMode !== "system") return;
    applyAppearance();
    persist();
  });

  // SMB 服务器表推给后端（会话建立/失效的依据；避免读到防抖 save_store 的旧数据）
  void api.smbPutServers(state.store.smbServers).catch(() => {});

  const { initMenubar } = await import("./menubar");
  const { initPanels } = await import("./panels");
  const { initFindbar } = await import("./findbar");
  const { initShortcuts } = await import("./shortcut");
  const { initKeywords } = await import("./keywords");
  const { initFolderPanel, openFolderPanel } = await import("./folder");
  const { initSmbPanel } = await import("./smb");
  const { imageViewerPlugin } = await import("./plugins/image-viewer");
  plugins.register(imageViewerPlugin);
  const { videoViewerPlugin } = await import("./plugins/video-viewer");
  plugins.register(videoViewerPlugin);
  const { audioViewerPlugin } = await import("./plugins/audio-viewer");
  plugins.register(audioViewerPlugin);
  plugins.setEnabledMap(s.plugins);
  // 外部插件（.rbplugin 包）在内置插件注册完成后加载；失败只记入插件管理面板
  const { loadExternalPlugins, initPluginLoader } = await import("./plugins/loader");
  await loadExternalPlugins();
  initPluginLoader();
  plugins.initPluginSystem((id, on) => {
    const map = { ...(state.store.settings.plugins || {}) };
    map[id] = on;
    state.store.settings.plugins = map;
    persist();
    plugins.setEnabledMap(map);
    // 能力变化 → 文件夹栏的可打开集合与"插件"菜单立即刷新
    document.dispatchEvent(new CustomEvent("rb-plugins-changed"));
    void import("./folder").then((f) => f.refreshPanel());
  });
  initMenubar();
  initPanels();
  initFindbar();
  initShortcuts();
  initKeywords();
  initFolderPanel();
  initSmbPanel();
  const { initSettingsModal } = await import("./settings");
  initSettingsModal();
  initDropdown();
  initEditModal();
  initDblClickEdit();
  initReaderContextMenu();
  if (isTouch()) {
    // 触屏阅读手势（票 17，D9）：动态引入，桌面连模块都不拉
    const { initTouchGestures } = await import("./touch");
    initTouchGestures();
  }
  initEncodingSwitcher();
  if (!isMobile()) initDragDrop(); // 移动端无系统拖拽（iOS 文件经 picker/Files.app 进入）
  fullscreen.initFullscreen();
  document.addEventListener("rb-fullscreen-changed", updateUI);
  document.addEventListener("rb-dock-focus", (e) => tabs.switchToView(String((e as CustomEvent).detail)));

  // 滚屏/播放保持屏幕常亮：初始同步用户设置（关闭时聚合器直接短路）
  setKeepAwakeEnabled(s.keepAwake);

  // 进入托盘 → 全部标签页滚屏/播放暂停（Rust hide_main_to_tray emit；浏览器 mock 后端走同名 DOM 事件）
  window.addEventListener("rb-tray-hidden", pauseAllActivity);
  if ("__TAURI_INTERNALS__" in window) {
    const { listen } = await import("@tauri-apps/api/event");
    await listen("rb-tray-hidden", pauseAllActivity);
    // 系统打开请求：前端就绪后到达的经此推送（就绪前排队的由 takePendingOpens 取走）
    await listen("rb-open-paths", (e) => void openExternalPaths(e.payload as string[]));
  }

  updateUI();
  startReadTicker();
  startPlaybackWatch();
  startOnTopWatch();
  startLandscapeImmersive(); // 横屏自动全屏（移动端）：方向监听 + 沉浸态对账 + 启动兜底

  window.addEventListener("beforeunload", () => persistNow());
  // iOS 无可靠 beforeunload（杀进程不触发）：退后台时立即落盘（票 14），
  // 与 400ms 防抖 persist 并存——后台化的那一刻数据必须是齐的
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) persistNow();
  });

  // 欢迎页按平台渲染（票 16）：静态 HTML 是桌面文案，boot 先换成平台文案；
  // 有恢复时随即被恢复内容覆盖
  reader.showWelcome();

  // 启动自动恢复：tab 描述优先；无描述沿用旧单文件锚点（作为一个 tab 恢复）
  if (s.autoRestore) {
    const ds = (s.tabs || []).filter((d) => d && d.path);
    if (ds.length) {
      tabs.restoreFrom(ds, s.activeTabIndex || 0);
    } else if (s.lastFilePath) {
      tabs.restoreFrom([{ path: s.lastFilePath, ratio: s.lastScroll }], 0);
    }
  }

  // 启动自动打开文件夹侧栏（恢复全部根文件夹；旧配置已由 mergeDefaults 播种）
  if (s.folderAutoOpen && s.folderRoots.length) {
    void openFolderPanel();
  }

  // 系统打开请求（冷启动）：取走启动恢复完成前排队的路径，此后的走 rb-open-paths 事件
  api
    .takePendingOpens()
    .then((paths) => openExternalPaths(paths))
    .catch(() => {});
}

/* 拖拽打开：拖着文件悬在窗口上时显示整窗提示，松手后整批交给 openExternalPaths。
   只响应系统级拖拽——应用内部的网页拖动（如音频列表排序）不产生这些事件 */
async function initDragDrop(): Promise<void> {
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    await getCurrentWebview().onDragDropEvent((ev) => {
      if (ev.payload.type === "enter") setDropHint(true);
      else if (ev.payload.type !== "over") setDropHint(false); // drop / leave
      if (ev.payload.type === "drop" && ev.payload.paths.length) void openExternalPaths(ev.payload.paths);
    });
  } catch {
    /* 拖拽不可用时忽略 */
  }
}

/** 拖拽悬停提示：拖着文件在窗口上时显示，移出或松手后隐藏 */
export function setDropHint(on: boolean): void {
  document.getElementById("drop-hint")?.classList.toggle("hidden", !on);
}
