/* 播放窗口缩放引擎（公共功能）：靠调整应用窗口，让某个显示区恰好以「内容原生尺寸 × 倍数」
   的物理像素显示——100% 即内容像素与屏幕像素一一对应（高分屏按缩放比换算）。
   窗口借用：首次缩放时记下借用前的窗口（尺寸/位置/是否最大化），离开借用者时还原；
   借用期间用户手动改动窗口尺寸即视为收回——不再还原，并回调借用者切回适应窗口。
   尺寸算法：目标客户区 = 内容 × 倍数 + 界面占位（客户区 − 显示区，现量现加——标题栏、
   菜单栏、媒体坞、侧栏面板全在内）；外框钳到屏幕工作区，左上角不动，出屏才平移回来。
   对账（防抖）：窗口尺寸或显示区大小一变就重算——进出无边框、侧栏开合、连播换分辨率、
   缩放比变化都走这一条路，显示区不是目标尺寸就补一次；窗口尺寸不是本引擎落定的值，
   则判为用户接管。全屏期间挂起（窗口尺寸归系统管），退出全屏自动续上。
   浏览器演示无窗口概念：全部空转。不 import app.ts（避免循环依赖）。 */
import { PhysicalPosition, PhysicalSize, currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import type { Monitor } from "@tauri-apps/api/window";
import { isBorderless, isImmersive } from "./fullscreen";

const SETTLE_MS = 120; // 窗口/显示区停止变化多久后对账（过渡动画期间持续顺延）
const FORCE_MS = 800;  // 本引擎改动窗口或显示形态变化后的这段时间内，尺寸变化按对账重算处理，不判为用户接管
const MAX_AUTO = 4;    // 一轮触发内自动改动窗口的次数上限（窗口管理器修正请求值时不至于打转）

function isBrowserDemo(): boolean {
  return !!(window as { __RB_BROWSER_DEMO__?: boolean }).__RB_BROWSER_DEMO__;
}

/* ========== 纯计算（无窗口/DOM 依赖） ========== */

/** 屏幕上的矩形（物理像素） */
export interface FitRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FitInput {
  contentW: number; // 内容原生尺寸（像素）
  contentH: number;
  factor: number; // 缩放倍数（1 = 像素 1:1）
  dpr: number; // 显示区 CSS 像素 → 物理像素的缩放比
  win: FitRect; // 窗口客户区尺寸与外框左上角
  stageW: number; // 显示区当前大小（CSS 像素）
  stageH: number;
  decoW: number; // 窗框 = 外框 − 客户区（标题栏/边框）
  decoH: number;
  work?: FitRect; // 所在屏幕的工作区（不含任务栏）；缺省不钳制
}

export interface FitResult extends FitRect {
  clamped: boolean; // 是否因超出工作区而缩小
}

/** 目标窗口：客户区尺寸与外框左上角（物理像素）。
 *  界面占位 = 客户区 − 显示区，原样加到「内容 × 倍数」上；
 *  外框（客户区 + 窗框）钳到工作区；左上角不动，右/下出屏才平移回工作区内。 */
export function computeFit(i: FitInput): FitResult {
  const extraW = i.win.w - i.stageW * i.dpr;
  const extraH = i.win.h - i.stageH * i.dpr;
  let w = i.contentW * i.factor + extraW;
  let h = i.contentH * i.factor + extraH;
  let x = i.win.x;
  let y = i.win.y;
  let clamped = false;
  if (i.work) {
    const maxW = Math.max(1, i.work.w - i.decoW);
    const maxH = Math.max(1, i.work.h - i.decoH);
    if (w > maxW) {
      w = maxW;
      clamped = true;
    }
    if (h > maxH) {
      h = maxH;
      clamped = true;
    }
    const right = i.work.x + i.work.w - (w + i.decoW);
    const bottom = i.work.y + i.work.h - (h + i.decoH);
    x = Math.min(Math.max(x, i.work.x), Math.max(right, i.work.x));
    y = Math.min(Math.max(y, i.work.y), Math.max(bottom, i.work.y));
  }
  return { x: Math.round(x), y: Math.round(y), w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)), clamped };
}

/* ========== 引擎 ========== */

/** 借用窗口的请求：token 标识借用者（通常是一个视图实例） */
export interface FitRequest {
  token: object;
  /** 显示区：窗口调整后它恰好是「内容 × 倍数」 */
  stage: HTMLElement;
  /** 内容原生尺寸（像素） */
  contentW: number;
  contentH: number;
  /** 缩放倍数（1 = 像素 1:1） */
  factor: number;
  /** 用户手动改动了窗口尺寸（借用被收回）时回调——借用者据此切回适应窗口 */
  onTakeover(): void;
}

export interface FitOutcome {
  clamped: boolean;
  applied: boolean;
}

interface WinInfo {
  x: number; // 外框左上角
  y: number;
  innerW: number; // 客户区
  innerH: number;
  decoW: number; // 窗框 = 外框 − 客户区
  decoH: number;
  fullscreen: boolean;
  maximized: boolean;
  work?: FitRect;
}

let holder: FitRequest | null = null; // 当前借用窗口的请求
let saved: { rect: FitRect; maximized: boolean } | null = null; // 借用前的窗口（还原依据）
let restorePending = false; // 借用者已离开、还原排队中（期间另有视图借用则直接交接，保留借用前的窗口）
let restoreLater = false; // 该还原时正处于全屏：退出全屏后再还原
let lastSize = { w: 0, h: 0 }; // 本轮借用最近一次落定的客户区尺寸——分辨「用户改动窗口」的基准（0 = 尚未落定）
let lastDpr = 1;
let lastMode = ""; // 最近一次看到的显示形态（普通/全屏/无边框）
let forceUntil = 0; // 此时刻前的尺寸变化按对账重算处理
let autoBudget = 0;
let timer = 0;
let ready = false;
let observer: ResizeObserver | null = null;

/* 操作串行化：被更新的一次取代的在途步骤在下一个检查点退出 */
let serial = 0;
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(op: (s: number) => Promise<T>): Promise<T> {
  const s = ++serial;
  const run = queue.then(() => op(s));
  queue = run.catch(() => {});
  return run;
}

const stale = (s: number): boolean => s !== serial;

function report(e: unknown): void {
  console.error("[windowfit]", e);
}

function touch(): void {
  forceUntil = Date.now() + FORCE_MS;
}

function displayMode(): string {
  return isImmersive() ? (isBorderless() ? "borderless" : "fullscreen") : "normal";
}

/** 显示形态（普通/全屏/无边框）是否刚变：变了则这一轮尺寸变化按对账重算处理 */
function modeChanged(): boolean {
  const mode = displayMode();
  if (mode === lastMode) return false;
  lastMode = mode;
  autoBudget = MAX_AUTO;
  touch();
  if (mode !== "fullscreen" && restoreLater) {
    restoreLater = false;
    void enqueue(restore).catch(report);
  }
  return true;
}

function workAreaOf(m: Monitor | null): FitRect | undefined {
  if (!m) return undefined;
  const wa = m.workArea;
  if (Number.isFinite(wa?.position?.x) && Number.isFinite(wa?.size?.width) && Number.isFinite(wa?.size?.height))
    return { x: wa.position.x, y: wa.position.y, w: wa.size.width, h: wa.size.height };
  return { x: m.position.x, y: m.position.y, w: m.size.width, h: m.size.height }; // 拿不到工作区：退回整屏
}

async function readWindow(): Promise<WinInfo> {
  const win = getCurrentWindow();
  const [pos, inner, outer, fullscreen, maximized, monitor] = await Promise.all([
    win.outerPosition(),
    win.innerSize(),
    win.outerSize(),
    win.isFullscreen(),
    win.isMaximized(),
    currentMonitor().catch(() => null),
  ]);
  return {
    x: pos.x,
    y: pos.y,
    innerW: inner.width,
    innerH: inner.height,
    decoW: Math.max(0, outer.width - inner.width),
    decoH: Math.max(0, outer.height - inner.height),
    fullscreen,
    maximized,
    work: workAreaOf(monitor),
  };
}

/** 显示区当前大小（CSS 像素）；不可见（切走标签页途中）返回 null */
function stageSize(el: HTMLElement): { w: number; h: number } | null {
  const r = el.getBoundingClientRect();
  return r.width >= 1 && r.height >= 1 ? { w: r.width, h: r.height } : null;
}

/** 按请求调整窗口。auto=false 为显式动作（选档位、换视频、切回带档位的视频）；
 *  auto=true 为对账触发的自动重算（受次数上限保护）。 */
async function applyFit(s: number, auto: boolean): Promise<FitOutcome> {
  const none: FitOutcome = { clamped: false, applied: false };
  const req = holder;
  if (!req) return none;
  let w = await readWindow();
  if (stale(s) || holder !== req) return none;
  if (w.fullscreen) return none; // 全屏挂起：退出全屏后对账补上
  const win = getCurrentWindow();
  if (w.maximized) {
    // 最大化的窗口尺寸归系统管：先还原成普通窗口再量；借用前是最大化，记下待还原时恢复
    touch();
    await win.unmaximize();
    if (stale(s) || holder !== req) return none;
    w = await readWindow();
    if (stale(s) || holder !== req) return none;
    if (!saved) saved = { rect: { x: w.x, y: w.y, w: w.innerW, h: w.innerH }, maximized: true };
  }
  if (!saved) saved = { rect: { x: w.x, y: w.y, w: w.innerW, h: w.innerH }, maximized: false };
  const st = stageSize(req.stage);
  if (!st) return none;
  const t = computeFit({
    contentW: req.contentW,
    contentH: req.contentH,
    factor: req.factor,
    dpr: window.devicePixelRatio || 1,
    win: { x: w.x, y: w.y, w: w.innerW, h: w.innerH },
    stageW: st.w,
    stageH: st.h,
    decoW: w.decoW,
    decoH: w.decoH,
    work: w.work,
  });
  let applied = false;
  if (Math.abs(w.innerW - t.w) > 1 || Math.abs(w.innerH - t.h) > 1) {
    if (auto && autoBudget <= 0) return { clamped: t.clamped, applied: false };
    if (auto) autoBudget--;
    touch();
    await win.setSize(new PhysicalSize(t.w, t.h));
    applied = true;
    if (stale(s) || holder !== req) return { clamped: t.clamped, applied };
  }
  if (w.x !== t.x || w.y !== t.y) {
    touch();
    await win.setPosition(new PhysicalPosition(t.x, t.y));
    if (stale(s) || holder !== req) return { clamped: t.clamped, applied };
  }
  // 以落定后的实际尺寸为「用户改动」的分辨基准（窗口管理器可能修正请求值；
  // 改动尚未落地时读到的旧值会在随后的 resize 对账里被纠正）
  const after = await win.innerSize();
  if (!stale(s)) lastSize = { w: after.width, h: after.height };
  return { clamped: t.clamped, applied };
}

/** 还原借用前的窗口 */
async function restore(s: number): Promise<void> {
  restorePending = false;
  const keep = saved;
  if (!keep) return;
  const w = await readWindow();
  if (stale(s)) return;
  if (w.fullscreen) {
    restoreLater = true; // 全屏中不改窗口尺寸：退出全屏后再还原
    return;
  }
  saved = null;
  touch();
  const win = getCurrentWindow();
  if (Math.abs(w.innerW - keep.rect.w) > 1 || Math.abs(w.innerH - keep.rect.h) > 1)
    await win.setSize(new PhysicalSize(keep.rect.w, keep.rect.h));
  if (stale(s)) return;
  if (w.x !== keep.rect.x || w.y !== keep.rect.y)
    await win.setPosition(new PhysicalPosition(keep.rect.x, keep.rect.y));
  if (stale(s)) return;
  if (keep.maximized) await win.maximize();
}

function drop(): void {
  holder = null;
  saved = null;
  restoreLater = false;
  lastSize = { w: 0, h: 0 };
  observer?.disconnect();
}

/** 用户手动改动了窗口尺寸：借用被收回 */
function takeover(): void {
  const req = holder;
  drop();
  req?.onTakeover();
}

/** 对账：显示区应当恰为「内容 × 倍数」，不是就补一次；窗口尺寸不是本引擎落定的值则是用户接管 */
async function reconcile(s: number): Promise<void> {
  const req = holder;
  if (!req) return;
  const w = await readWindow();
  if (stale(s) || holder !== req) return;
  if (w.fullscreen) return;
  const dpr = window.devicePixelRatio || 1;
  const rescaled = dpr !== lastDpr; // 跨缩放比不同的屏幕：物理尺寸随之变化，属对账重算而非用户接管
  lastDpr = dpr;
  if (rescaled) autoBudget = MAX_AUTO;
  const forced = rescaled || modeChanged() || Date.now() < forceUntil;
  const settled = lastSize.w > 0 && Math.abs(w.innerW - lastSize.w) <= 1 && Math.abs(w.innerH - lastSize.h) <= 1;
  if (!settled && !forced && lastSize.w > 0) {
    takeover();
    return;
  }
  await applyFit(s, true);
}

function scheduleReconcile(): void {
  if (!holder) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void enqueue(reconcile).catch(report), SETTLE_MS);
}

function ensureListeners(): void {
  if (ready) return;
  ready = true;
  lastDpr = window.devicePixelRatio || 1;
  lastMode = displayMode();
  observer = new ResizeObserver(() => scheduleReconcile());
  window.addEventListener("resize", scheduleReconcile);
  document.addEventListener("rb-fullscreen-changed", () => {
    modeChanged();
    scheduleReconcile();
  });
}

/** 借用窗口并按请求调整（幂等：换档位、换视频、切回带档位的视频都再调一次） */
export function fit(req: FitRequest): Promise<FitOutcome> {
  if (isBrowserDemo()) return Promise.resolve({ clamped: false, applied: false });
  ensureListeners();
  // 待还原的借用直接交接：保留借用前的窗口，不先还原再借用
  const fresh = !holder && !restorePending && !restoreLater;
  restorePending = false;
  restoreLater = false;
  holder = req;
  if (fresh) lastSize = { w: 0, h: 0 };
  observer!.observe(req.stage);
  autoBudget = MAX_AUTO;
  return enqueue((s) => applyFit(s, false));
}

/** 借用者离开（关闭视图/切走标签页）：还原借用前的窗口。
 *  还原延后一拍执行——紧接着另有视图借用时直接交接，窗口不在两个尺寸间跳一下。 */
export function release(token: object): void {
  if (isBrowserDemo() || holder?.token !== token) return;
  holder = null;
  observer?.disconnect();
  restorePending = true;
  serial++; // 在途步骤作废（借用者已离开）
  queueMicrotask(() => {
    if (!restorePending) return;
    void enqueue(restore).catch(report);
  });
}
