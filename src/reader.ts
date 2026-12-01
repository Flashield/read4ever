/* 阅读区：内容渲染、连续滚屏引擎、页模式翻页、双页模式 */
import { holdAwake } from "./keepawake";
import { isMobile } from "./platform";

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
  el().addEventListener("scroll", () => hooks.onProgress());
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
  const e = el();
  e.textContent = text;
  e.scrollTop = 0;
  e.scrollLeft = 0;
}

export function setContentHTML(html: string): void {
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
  const e = el();
  r = Math.min(1, Math.max(0, r));
  if (dual) e.scrollLeft = r * (e.scrollWidth - e.clientWidth);
  else e.scrollTop = r * (e.scrollHeight - e.clientHeight);
}

function isAtEnd(): boolean {
  return getRatio() >= 0.999;
}

/* ========== 翻页 ========== */

export function pageDown(): void {
  const e = el();
  if (dual) e.scrollLeft += e.clientWidth;
  else e.scrollTop += e.clientHeight;
  hooks.onProgress();
}

export function pageUp(): void {
  const e = el();
  if (dual) e.scrollLeft -= e.clientWidth;
  else e.scrollTop -= e.clientHeight;
  hooks.onProgress();
}

/* ========== 滚屏引擎 ========== */

function loop(ts: number): void {
  if (!scrolling || mode !== "continuous") return;
  const dt = Math.min(100, ts - lastTs);
  lastTs = ts;
  const px = (speed * dt) / 1000;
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
  if (!scrolling) return;
  scrolling = false;
  holdAwake("reading", false);
  cancelAnimationFrame(rafId);
  window.clearInterval(pageTimer);
  el().classList.remove("scroll-hidden");
}

export function toggleScroll(): boolean {
  if (scrolling) stopScroll();
  else startScroll();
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
  dual = b;
  const e = el();
  e.classList.toggle("dual-page", b);
  if (!b) e.scrollLeft = 0;
}

export function isDual(): boolean {
  return dual;
}
