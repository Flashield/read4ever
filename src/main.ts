/* Read4Ever 入口 */
import { boot } from "./app";
import { initEmojiFallback } from "./emoji_fallback";

/* 浏览器直接预览（无 Tauri 环境）时启用内置演示后端 */
if (!("__TAURI_INTERNALS__" in window)) {
  await import("./mock_backend");
}

/* emoji 系统栈损坏的环境（iOS 26.3 模拟器 runtime）先挂兜底类，再启动 UI */
initEmojiFallback();
boot();


