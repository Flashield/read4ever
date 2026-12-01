/* 触屏阅读手势（票 17，D9）。仅 platform.isTouch 挂载（boot 门控），桌面零变化。
   一次触摸序列内共存三个识别器（点按 / 横滑 / 长按），先到先得互斥：
   - 点按：连续模式任意点按=自动滚屏开/停（走 app.togglePlayback，与桌面按钮同语义，
     联动播放设置）；页模式左/右 1/3=翻/上翻（reader.pageUp/pageDown），中 1/3=开关
     （即「中央点按」在页模式的落点）。选区非空时点按只塌陷选区（交给系统），
     下拉菜单打开时点按=收菜单。
   - 手指滑动（越过位移阈值）期间自动滚屏挂起（reader.stopScroll），全部手指松开恢复；
     引擎已自行停（文末自停）不重启；横滑换文件后不恢复（与桌面换文件停滚屏同语义）。
   - 横滑≥60px 且横向占优（双页模式豁免——横向是原生翻列）= 上/下一个文件：
     右滑上一个、左滑下一个（与页模式右翻/左翻点按方向一致）；长按菜单开着不换文件。
   - 长按≈500ms（未越过位移阈值）+ 原生 contextmenu 双通道 = 阅读区上下文菜单；
     选区非空、无文件、插件视图显示期间忽略。
   - 第二指落下（捏合缩放）取消本次识别，交给系统。 */
import { isOpen, hideDropdown } from "./dropdown";
import * as reader from "./reader";
import * as app from "./app";
import * as fullscreen from "./fullscreen";

const LONGPRESS_MS = 500;
const MOVE_THRESHOLD = 10;
const SWIPE_THRESHOLD = 60;
const END_RATIO = 0.999; // 文末口径，与 reader.isAtEnd 一致
const DOUBLE_TAP_MS = 350; // 双击判定窗（与图片双击缩放同值）
const DOUBLE_TAP_PX = 30;

let startX = 0;
let startY = 0;
let startT = 0;
let longTimer = 0;
let crossed = false; // 已越过位移阈值（点按/长按识别放弃）
let suspended = false; // 本次触摸挂起过滚屏
let navLocked = false; // 已触发横滑换文件
let longFired = false; // 长按已处理（计时器已到点）
let fingers = 0;
let lastTapT = 0; // 上一次点按（双击判定，跨触摸序列）
let lastTapX = 0;
let lastTapY = 0;

function cancelLongTimer(): void {
  if (longTimer) {
    window.clearTimeout(longTimer);
    longTimer = 0;
  }
}

function resetTracking(): void {
  crossed = false;
  suspended = false;
  navLocked = false;
  longFired = false;
  cancelLongTimer();
}

function pluginViewActive(): boolean {
  const host = document.getElementById("plugin-view-host");
  return !!host && !host.classList.contains("hidden");
}

function selectionNonEmpty(): boolean {
  return !!(window.getSelection()?.toString() ?? "").trim();
}

/* 让路判定：选区非空 / 插件视图显示中 / 无打开文件——点按与长按同规 */
function gestureYields(): boolean {
  return selectionNonEmpty() || pluginViewActive() || !app.state.filePath;
}

function suspendScroll(): void {
  if (suspended) return;
  if (reader.isScrolling()) {
    reader.stopScroll();
    suspended = true;
  }
}

function fireLongPress(): void {
  longTimer = 0;
  longFired = true;
  if (crossed || gestureYields()) return;
  app.showReaderContextMenu(startX, startY);
}

function handleTap(x: number, y: number): void {
  if (selectionNonEmpty()) return; // 点按塌陷选区是系统行为，勿抢
  if (isOpen()) {
    hideDropdown(); // 点按空白收菜单
    return;
  }
  if (gestureYields()) return;
  // 双击退出沉浸全屏（票 20 复检：8px 边缘热区手指很难点中，换不限位置的出口；
  // 仅文字视图——插件视图内双击归各自手势（图片双击缩放），媒体视图插件条常显自带 ⛶。
  // 副作用：退出前那一下点按已按原语义开过一次滚屏，可接受）
  const now = Date.now();
  const isDouble =
    lastTapT && now - lastTapT < DOUBLE_TAP_MS && Math.hypot(x - lastTapX, y - lastTapY) < DOUBLE_TAP_PX;
  lastTapT = isDouble ? 0 : now;
  lastTapX = x;
  lastTapY = y;
  if (isDouble && fullscreen.isImmersive()) {
    void fullscreen.toggle();
    return;
  }
  const el = document.getElementById("reader-content");
  if (!el) return;
  const r = el.getBoundingClientRect();
  const rel = (x - r.left) / Math.max(1, r.width);
  if (reader.getMode() === "page") {
    if (rel < 1 / 3) reader.pageUp();
    else if (rel > 2 / 3) reader.pageDown();
    else app.togglePlayback();
  } else {
    app.togglePlayback();
  }
}

function onTouchStart(e: TouchEvent): void {
  fingers++;
  if (fingers > 1) {
    lastTapT = 0; // 捏合不成双击
    resetTracking(); // 捏合缩放交给系统
    return;
  }
  const t = e.changedTouches[0];
  startX = t.clientX;
  startY = t.clientY;
  startT = Date.now();
  resetTracking();
  longTimer = window.setTimeout(fireLongPress, LONGPRESS_MS);
}

function onTouchMove(e: TouchEvent): void {
  if (fingers !== 1) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - startX;
  const dy = t.clientY - startY;
  if (!crossed && Math.hypot(dx, dy) > MOVE_THRESHOLD) {
    crossed = true;
    cancelLongTimer();
    suspendScroll();
  }
  if (
    crossed &&
    !navLocked &&
    !longFired &&
    !isOpen() && // 上下文菜单开着不再换文件
    !pluginViewActive() && // 插件视图让路（容器级监听后事件会流经这里，#22）
    Math.abs(dx) >= SWIPE_THRESHOLD &&
    Math.abs(dx) >= Math.abs(dy) &&
    !reader.isDual()
  ) {
    navLocked = true;
    if (dx > 0) void app.gotoPrevFile();
    else void app.gotoNextFile();
  }
}

/* 抬指收尾：end 带事件做识别判定，cancel 只中止 */
function liftFinger(e: TouchEvent | null): void {
  fingers = Math.max(0, fingers - 1);
  if (fingers > 0) return; // 还有手指未松开
  cancelLongTimer();
  // 松手恢复滚屏：引擎未自行停（文末自停不重启）、未换文件（换文件停滚屏与桌面同语义）
  if (suspended && !navLocked && !longFired && reader.getRatio() < END_RATIO) {
    reader.toggleScroll();
  }
  if (!e) {
    resetTracking(); // touchcancel：识别中止，无收尾动作
    return;
  }
  const isTap = !crossed && !navLocked && !longFired && Date.now() - startT < LONGPRESS_MS;
  // 容器级监听（#22 行宽上限后阅读区两侧留白同为点按面）：插件视图显示期间整体让路——
  // 不拦不判。旧挂 reader-content 时事件根本不流经这里；preventDefault 会杀合成 click，
  // 破坏视频单击播放等插件的原生点击行为
  if (pluginViewActive()) {
    resetTracking();
    return;
  }
  if (isTap && selectionNonEmpty()) return; // 有选区：不拦原生点按塌陷选区
  if (navLocked || longFired || crossed || isTap) {
    e.preventDefault(); // 识别吃掉的手势不再合成鼠标事件（防误触穿到下拉/双击编辑）
    if (isTap) {
      const t = e.changedTouches[0];
      handleTap(t.clientX, t.clientY);
    }
  }
  resetTracking();
}

function onTouchEnd(e: TouchEvent): void {
  liftFinger(e);
}

function onTouchCancel(): void {
  liftFinger(null);
}

export function initTouchGestures(): void {
  // 容器级挂载（#22 行宽上限后阅读区两侧留白同为点按面——iPad 桌面布局触屏的
  // 两侧留白不能成死区）；插件视图（宿主子元素）整体让路见 liftFinger/onTouchMove
  const host = document.getElementById("reader-container");
  if (!host) return;
  host.addEventListener("touchstart", onTouchStart, { passive: true });
  host.addEventListener("touchmove", onTouchMove, { passive: true });
  host.addEventListener("touchend", onTouchEnd, { passive: false });
  host.addEventListener("touchcancel", onTouchCancel, { passive: true });
  // 原生 contextmenu 通道：平台真弹了就让它弹（app.ts 监听器负责显示），
  // 撤掉我方长按计时器，双通道不重复
  host.addEventListener("contextmenu", cancelLongTimer);
}
