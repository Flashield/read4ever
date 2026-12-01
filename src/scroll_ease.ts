/* 滚屏动效共享助手（#26）：文本引擎（reader.ts）与宿主插件引擎（plugins/autoscroll.ts）
   共用同一曲线与时长，一处调两处生效。reduced-motion 由本模块显式短路——styles.css 的
   CSS 全局杀（transition/animation 近零时长）够不到 rAF 补间，JS 动效必须自查。 */

/** 系统「减弱动态」开启时全部 JS 补间直跳（与 CSS 全局杀同口径） */
export function motionOK(): boolean {
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** ease-out cubic：起步/翻页/滑行包络曲线（快速逼近目标、尾段渐缓） */
export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/** 起步包络时长（毫秒）：0→全速渐进 */
export const RAMP_MS = 400;
/** 人手停止滑行时长（毫秒）：全速→0 减速 */
export const GLIDE_MS = 300;

/**
 * 停止滑行（人手停止的纯视觉 coast）：状态已即时停（按钮/常亮/状态栏先正确），
 * 位置按 ease-out 减速续走 GLIDE_MS 后收尾 done。返回取消函数——任何再启/挂起/导航
 * 都该调用它掐掉滑行。reduced-motion 或零速直接收尾。write 收每帧位移像素，
 * 滚动轴向由调用方闭包定（文本纵滚 / 双页横滚 / 插件容器）。
 */
export function coast(
  write: (px: number) => void,
  v0: number,
  done: () => void
): () => void {
  if (!motionOK() || v0 <= 0) {
    done();
    return () => {};
  }
  let raf = 0;
  let last = 0;
  const t0 = performance.now();
  const step = (ts: number): void => {
    const dt = Math.min(100, ts - (last || ts));
    last = ts;
    const t = Math.min(1, (ts - t0) / GLIDE_MS);
    write((v0 * (1 - easeOutCubic(t)) * dt) / 1000);
    if (t < 1) raf = requestAnimationFrame(step);
    else {
      raf = 0;
      done();
    }
  };
  raf = requestAnimationFrame(step);
  return () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
}
