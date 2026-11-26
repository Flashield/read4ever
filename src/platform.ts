/* 平台检测：get_platform 命令是唯一平台事实来源（iOS 移植 Phase 1）。
   浏览器 mock / 命令不可用时用 UA 兜底（设备模拟调试移动布局也走 UA 分支）。
   body 挂平台类 platform-desktop / platform-mobile 与触控类 platform-touch
   供 CSS 使用；行为门控（跳过拖拽、托盘/退出入口）走本模块的判定函数。 */

export type PlatformName = "desktop" | "mobile";

/** get_platform 命令返回（与 commands.rs PlatformInfo 一一对应，camelCase） */
export interface PlatformInfo {
  platform: PlatformName;
  desktop: boolean;
  mobile: boolean;
  documentsDir: string;
}

let platform: PlatformName = "desktop";
let touch = false;

export function isDesktop(): boolean {
  return platform === "desktop";
}
export function isMobile(): boolean {
  return platform === "mobile";
}
export function isTouch(): boolean {
  return touch;
}

/** iOS picker 返回带 file:// 前缀的 URL 串：剥前缀并还原百分号编码（spike a 前按此约定） */
export function stripFileScheme(p: string): string {
  if (!p.startsWith("file://")) return p;
  const path = p.slice("file://".length);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** UA 判移动端：get_platform 不可用时的兜底（mock 后端复用同一判定） */
export const uaSaysMobile = (): boolean => /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent);

/** boot 首行调用：确定平台并挂 body 类 */
export async function detectPlatform(): Promise<void> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const info = await invoke<PlatformInfo>("get_platform");
    platform = info.platform === "mobile" ? "mobile" : "desktop";
  } catch {
    platform = uaSaysMobile() ? "mobile" : "desktop";
  }
  touch = window.matchMedia("(hover: none) and (pointer: coarse)").matches;
  document.body.classList.add(platform === "mobile" ? "platform-mobile" : "platform-desktop");
  if (touch) document.body.classList.add("platform-touch");
}
