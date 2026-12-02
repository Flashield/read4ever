/* 文档类插件触屏点按播放（PDF/EPUB/Markdown 单一实现）：宿主 touch.ts 对插件视图整体
   让路（保视频等插件的原生合成点击），文档插件的点按由滚动容器自管。video-viewer 票 20
   同款识别器：点按=ctx.togglePlayback 宿主入口（托盘/无边框/置顶/常亮联动统一生效）。
   仅触屏挂载（platform-touch，桌面零变化）；选区非空让路系统塌陷（点按塌陷选区是系统
   行为，preventDefault 会杀塌陷）；交互元素（链接/按钮/输入框等）让路原生点击——EPUB
   章内链接跳转、Markdown 外链全靠 click 合成；快滑越位移阈值、长按 ≥500ms、双指落下
   均不成点按。挂滚动容器：工具栏/目录浮层在其外，不误触。 */
export function attachTapPlayback(
  scroll: HTMLElement,
  ctx: { togglePlayback(): void },
): void {
  if (!document.body.classList.contains("platform-touch")) return;
  let sx = 0;
  let sy = 0;
  let st = 0;
  scroll.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) {
      st = 0; // 第二指落下（捏合等系统手势）：不成点按
      return;
    }
    const t = e.touches[0];
    sx = t.clientX;
    sy = t.clientY;
    st = Date.now();
  }, { passive: true });
  scroll.addEventListener("touchend", (e) => {
    if (!st || e.touches.length > 0) return;
    const t = e.changedTouches[0];
    if (!t) return; // 异常事件（changedTouches 空）：不成点按，也不抛错
    const tap = Date.now() - st < 500 && Math.hypot(t.clientX - sx, t.clientY - sy) < 10;
    st = 0;
    if (!tap) return;
    if ((window.getSelection()?.toString() ?? "").trim()) return; // 点按塌陷选区，勿抢
    const el = e.target as HTMLElement | null;
    if (el?.closest?.("a, button, input, textarea, select, label, [contenteditable]")) return; // 交互元素让路原生点击
    e.preventDefault(); // 识别吃掉的手势不合成鼠标事件
    ctx.togglePlayback();
  }, { passive: false });
}
