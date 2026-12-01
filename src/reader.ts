/* 阅读区：内容渲染、连续滚屏引擎、页模式翻页、双页模式 */
import { holdAwake } from "./keepawake";
import { isMobile } from "./platform";
import { coast, easeOutCubic, motionOK, RAMP_MS } from "./scroll_ease";

export type ScrollMode = "continuous" | "page";

export interface ReaderHooks {
  /** 滚动位置变化（更新状态栏 / 保存进度） */
  onProgress: () => void;
  /** 滚动到文末（自动停止滚屏） */
  onPageEnd: () => void;
}

let hooks: ReaderHooks = { onProgress: () => {}, onPageEnd: () => {} };

let scrolling = false;
let mode: ScrollMode = "continuous";
let speed = 135; // 滚屏速度（像素/秒）
let pageInterval = 10; // 页模式间隔（秒）
let dual = false;

let rafId = 0;
let lastTs = 0;
let pageTimer = 0;
let cursorTimer = 0;
let flipRaf = 0; // 翻页补间在途 rAF（#26）
let cancelCoast: () => void = () => {}; // 人手停止滑行的取消柄（#26）
let rampT0 = 0; // 起步包络起点（0=满速直起；#26）

const el = () => document.getElementById("reader-content") as HTMLElement;

/* 欢迎页公共壳，按平台出主指引句（票 16：移动端无键盘无拖拽，
   指引走汉堡菜单与 Files.app 打开；桌面保持 Ctrl+O/拖拽文案） */
const welcomeHtml = (lead: string): string => `
<div class="welcome-screen">
  <h1><svg class="icon welcome-ico"><use href="#i-book-open" /></svg>Read4Ever</h1>
  <p>${lead}</p>
  <p class="welcome-tip">支持 TXT 文件和 ZIP 压缩包内的 TXT 文件</p>
</div>`;
const WELCOME_DESKTOP_LEAD = "文本阅读器 — 按 Ctrl+O 打开文件，或拖拽文件到窗口";
const WELCOME_MOBILE_LEAD = "文本阅读器 — 点菜单按钮打开文件，或从「文件」App 用本应用打开";

export function init(h: ReaderHooks): void {
  hooks = h;
  el().addEventListener("scroll", () => {
    captureAnchor();
    hooks.onProgress();
  });
  window.addEventListener("resize", onResize);
  window.addEventListener("mousemove", onMouseMove);
}

/* 滚屏时移动鼠标临时显示光标（1.2 秒后隐藏） */
function onMouseMove(): void {
  if (!scrolling) return;
  el().classList.remove("scroll-hidden");
  window.clearTimeout(cursorTimer);
  cursorTimer = window.setTimeout(() => {
    if (scrolling) el().classList.add("scroll-hidden");
  }, 1200);
}

/* ========== 内容 ========== */

export function setContent(text: string): void {
  // 裸文本渲染是刻意架构（#22 裁决）：段间空行/段首缩进依赖源文本，「重新排版」（F5）
  // 是既有解法；勿轻率 <p> 化——查找高亮/双页分栏/选区/触屏手势全依赖此模型
  cancelFlipTween(); // 换内容弃在途动效（#26）
  cancelCoast();
  const e = el();
  e.textContent = text;
  e.scrollTop = 0;
  e.scrollLeft = 0;
}

export function setContentHTML(html: string): void {
  cancelFlipTween();
  cancelCoast();
  const e = el();
  e.innerHTML = html;
}

export function showWelcome(): void {
  setContentHTML(welcomeHtml(isMobile() ? WELCOME_MOBILE_LEAD : WELCOME_DESKTOP_LEAD));
}

/* ========== 位置 ========== */

export function getRatio(): number {
  const e = el();
  if (dual) {
    const max = e.scrollWidth - e.clientWidth;
    return max > 0 ? e.scrollLeft / max : 0;
  }
  const max = e.scrollHeight - e.clientHeight;
  return max > 0 ? e.scrollTop / max : 0;
}

export function setRatio(r: number): void {
  cancelFlipTween(); // 跳转/恢复弃在途动效（#26）
  cancelCoast();
  const e = el();
  r = Math.min(1, Math.max(0, r));
  if (dual) e.scrollLeft = r * (e.scrollWidth - e.clientWidth);
  else e.scrollTop = r * (e.scrollHeight - e.clientHeight);
}

/* 视口重排防假末尾（#22）：旋转/缩放视口会等比改写可滚动高度，浏览器把超出新上限的
   scrollTop 钳到末尾——滚屏引擎下一帧即误判「文末」自停（verify_mobile_layout X7 实证：
   横屏播放中转竖屏，旧 30px 边距恰好躲过钳位、收紧到 12px 后确定性触发假停机）。
   滚动时随记内容比例，resize 发现被钳到（假）末尾即按重排前比例回锚，旋转不丢位置；
   真读到底（比例 ≥0.999 与 isAtEnd 同口径）不干预。程序化写 scrollTop 会触发 scroll
   事件，captureAnchor 挂在滚动监听即覆盖引擎逐帧写入 */
let anchorRatio = 0;

function captureAnchor(): void {
  const e = el();
  const max = dual ? e.scrollWidth - e.clientWidth : e.scrollHeight - e.clientHeight;
  if (max > 0) anchorRatio = (dual ? e.scrollLeft : e.scrollTop) / max;
}

function onResize(): void {
  cancelFlipTween(); // 翻页补间目标位基于旧几何，随重排即弃（#26）
  cancelCoast();
  const e = el();
  const max = dual ? e.scrollWidth - e.clientWidth : e.scrollHeight - e.clientHeight;
  if (max <= 0) return;
  const pos = dual ? e.scrollLeft : e.scrollTop;
  if (pos >= max - 1 && anchorRatio < 0.999) {
    if (dual) e.scrollLeft = anchorRatio * max;
    else e.scrollTop = anchorRatio * max;
  }
}

function isAtEnd(): boolean {
  return getRatio() >= 0.999;
}

/* ========== 翻页 ========== */

/* 页栅步进（#22 漏行修复）：一页 = 视口高扣去上下内边距——旧步进 clientHeight 在上下
   padding 存在时每页漏一条 padding 带的内容（约一行字）。页边距已 em 化随字号变，
   每翻现读 computed 值（页模式翻页每秒一次、手动翻页按键级，开销可忽略） */
function pageStep(): number {
  const e = el();
  const cs = getComputedStyle(e);
  return Math.max(1, e.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
}

/* 双页列栅步进：两列 + 列距合计（视口宽 − 左右内边距 + 列距）——旧步进 clientWidth
   每次多走一个列距，文字相对列栅逐页错位（列布局在 padding 内侧起排） */
function dualStep(e: HTMLElement): number {
  const cs = getComputedStyle(e);
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const gap = parseFloat(cs.columnGap) || 0;
  return Math.max(1, e.clientWidth - padX + gap);
}

/* 翻页补间（#26）：280ms ease-out cubic——scroll-behavior:smooth 不可用（引擎逐帧写
   scrollTop 会被排队延迟，卡死滚屏）；目标位钳在可滚动范围（末页与旧瞬跳同落点）；
   连点从现位重定目标；reduced-motion 直跳。页模式间隔（≥1s）远长于补间无重叠，
   onProgress 移到补间终帧（进度保存口径不变） */
const FLIP_MS = 280; // 与 --dur-slow 同值（JS 读不到 var()，改令牌时两处同步）

function cancelFlipTween(): void {
  if (flipRaf) {
    cancelAnimationFrame(flipRaf);
    flipRaf = 0;
  }
}

function tweenScroll(axis: "top" | "left", delta: number): void {
  const e = el();
  const from = axis === "top" ? e.scrollTop : e.scrollLeft;
  const max =
    axis === "top" ? e.scrollHeight - e.clientHeight : e.scrollWidth - e.clientWidth;
  const to = Math.min(max, Math.max(0, from + delta));
  cancelFlipTween();
  if (!motionOK() || to === from) {
    if (axis === "top") e.scrollTop = to;
    else e.scrollLeft = to;
    hooks.onProgress();
    return;
  }
  const t0 = performance.now();
  const step = (ts: number): void => {
    const t = Math.min(1, (ts - t0) / FLIP_MS);
    const pos = from + (to - from) * easeOutCubic(t);
    if (axis === "top") e.scrollTop = pos;
    else e.scrollLeft = pos;
    if (t < 1) flipRaf = requestAnimationFrame(step);
    else {
      flipRaf = 0;
      hooks.onProgress();
    }
  };
  flipRaf = requestAnimationFrame(step);
}

export function pageDown(): void {
  const e = el();
  if (dual) tweenScroll("left", dualStep(e));
  else tweenScroll("top", pageStep());
}

export function pageUp(): void {
  const e = el();
  if (dual) tweenScroll("left", -dualStep(e));
  else tweenScroll("top", -pageStep());
}

/* ========== 滚屏引擎 ========== */

/* 起步包络系数（0→1，ease-out cubic 渐进；reduced-motion 恒 1 直起） */
function rampValue(now: number): number {
  if (!rampT0 || !motionOK()) return 1;
  const t = (now - rampT0) / RAMP_MS;
  if (t >= 1) {
    rampT0 = 0;
    return 1;
  }
  return easeOutCubic(t);
}

function loop(ts: number): void {
  if (!scrolling || mode !== "continuous") return;
  const dt = Math.min(100, ts - lastTs);
  lastTs = ts;
  const px = (speed * rampValue(ts) * dt) / 1000;
  const e = el();
  if (dual) e.scrollLeft += px;
  else e.scrollTop += px;
  if (isAtEnd()) {
    stopScroll();
    hooks.onProgress();
    hooks.onPageEnd();
    return;
  }
  rafId = requestAnimationFrame(loop);
}

function startScroll(): void {
  if (scrolling) return;
  scrolling = true;
  cancelCoast(); // 快速再启掐掉滑行（#26）
  rampT0 = motionOK() ? performance.now() : 0; // 渐进起步（#26）
  holdAwake("reading", true); // 滚屏/页模式定时翻页期间保持屏幕常亮
  el().classList.add("scroll-hidden");
  if (mode === "continuous") {
    lastTs = performance.now();
    rafId = requestAnimationFrame(loop);
  } else {
    // 页模式：到点整页翻动
    pageDown();
    pageTimer = window.setInterval(() => {
      if (isAtEnd()) {
        stopScroll();
        hooks.onPageEnd();
        return;
      }
      pageDown();
    }, Math.max(1, pageInterval) * 1000);
  }
}

export function stopScroll(): void {
  cancelFlipTween(); // 翻页补间随停即弃（#26）
  cancelCoast(); // 挂起/导航立即定格，滑行不留尾（#26）
  if (!scrolling) return;
  scrolling = false;
  rampT0 = 0;
  holdAwake("reading", false);
  cancelAnimationFrame(rafId);
  window.clearInterval(pageTimer);
  el().classList.remove("scroll-hidden");
}

export function toggleScroll(): boolean {
  if (scrolling) {
    // 人手停止（#26）：状态即停（按钮/常亮/状态栏立即正确），视觉滑行减速 300ms——
    // 「缓出只给人手停止」；触屏挂起与导航走 stopScroll 立即停，任何再启掐掉滑行
    const v0 = speed * rampValue(performance.now());
    stopScroll();
    const e = el();
    cancelCoast = coast(
      (px) => {
        if (dual) e.scrollLeft += px;
        else e.scrollTop += px;
      },
      v0,
      () => {
        cancelCoast = () => {};
        hooks.onProgress();
      }
    );
    return false;
  }
  startScroll();
  return scrolling;
}

export function isScrolling(): boolean {
  return scrolling;
}

/* ========== 模式与速度 ========== */

export function getMode(): ScrollMode {
  return mode;
}

export function setMode(m: ScrollMode): void {
  const was = scrolling;
  if (was) stopScroll();
  mode = m;
  if (was) startScroll();
}

export function getSpeed(): number {
  return speed;
}

/** 设置滚屏速度（像素/秒，10–2000） */
export function setSpeed(px: number): void {
  speed = Math.min(2000, Math.max(10, Math.round(px)));
}

/** 加减速步进（±20 像素/秒，沿用原 0.5 档 ≈ 22.5px 的手感） */
export function adjustSpeed(d: number): void {
  setSpeed(speed + d * 20);
}

export function setPageInterval(sec: number): void {
  pageInterval = Math.max(1, sec);
  if (scrolling && mode === "page") {
    window.clearInterval(pageTimer);
    pageTimer = window.setInterval(() => {
      if (isAtEnd()) {
        stopScroll();
        hooks.onPageEnd();
        return;
      }
      pageDown();
    }, pageInterval * 1000);
  }
}

/* ========== 双页模式 ========== */

export function setDual(b: boolean): void {
  cancelFlipTween(); // 轴切换弃在途动效（#26）
  cancelCoast();
  dual = b;
  const e = el();
  e.classList.toggle("dual-page", b);
  if (!b) e.scrollLeft = 0;
}

export function isDual(): boolean {
  return dual;
}
