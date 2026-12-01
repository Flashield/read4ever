/* 配色方案定义与应用 */

export interface Theme {
  name: string;
  bg: string;
  text: string;
  fontFamily: string;
  fontSize: number;
  lineSpacing: number;
}

/* 跨平台中文字体栈：Windows 字体名在前，macOS 对应字体兜底。
   禁止插 -apple-system / system-ui（2026-11-29 诊断定案）：iOS 26.3.1 模拟器 runtime
   （与 emoji 路径 bug 同族）里这俩关键字解析到的系统字体 CJK 回退坏死，中文落进去
   即豆腐（模拟器 Safari 探针 16 行实证）。它们在桌面量价也为零（Win/macOS 命名字体
   早命中、Linux 不认关键字），删除即桌面像素级零变化；iOS 缺字时泛型关键字兜底健康。
   回归守卫 scripts/verify/verify_font_stacks.py。 */
export const FONT_SONG = `"SimSun","Songti SC",serif`;
const FONT_YAHEI = `"Microsoft YaHei","PingFang SC",sans-serif`;
const FONT_KAI = `"KaiTi","Kaiti SC","STKaiti",serif`;
const FONT_FANGSONG = `"FangSong","STFangsong",serif`;
const FONT_HEI = `"SimHei","Heiti SC",sans-serif`;

/* 外观面板字体下拉选项（跨平台） */
export const FONT_OPTIONS: { label: string; value: string }[] = [
  { label: "宋体 / 明体", value: FONT_SONG },
  { label: "微软雅黑 / 苹方", value: FONT_YAHEI },
  { label: "楷体", value: FONT_KAI },
  { label: "仿宋", value: FONT_FANGSONG },
  { label: "黑体", value: FONT_HEI },
  { label: "系统默认", value: `"Segoe UI",sans-serif` },
  { label: "Times New Roman", value: `"Times New Roman",Times,serif` },
  { label: "Serif", value: `Georgia,"Times New Roman",serif` },
  { label: "Sans-serif", value: `Verdana,Arial,sans-serif` },
];

/* 旧版本配置里存的裸 Windows 字体名 → 跨平台字体栈 */
const LEGACY_FONTS: Record<string, string> = {
  SimSun: FONT_SONG,
  NSimSun: FONT_SONG,
  "Microsoft YaHei": FONT_YAHEI,
  KaiTi: FONT_KAI,
  FangSong: FONT_FANGSONG,
  SimHei: FONT_HEI,
};

/* 旧版本配置可能存过整段带毒令牌的栈（2026-11-29 设备实证：票 16 时代落盘的
   settings.fontFamily 原样含 -apple-system），裸名映射救不了完整栈——一律逐令牌剥除。
   全毒输入兜底「系统默认」值，保证返回非空可用栈。 */
export function sanitizeFontStack(stack: string): string {
  const parts = stack
    .split(",")
    .map((p) => p.trim())
    .filter((p) => {
      const bare = p.replace(/^"([^"]*)"$/, "$1");
      return p !== "" && bare !== "-apple-system" && bare !== "system-ui";
    });
  return parts.join(",") || `"Segoe UI",sans-serif`;
}

export function normalizeFontFamily(f: string): string {
  return sanitizeFontStack(LEGACY_FONTS[f] ?? f);
}

/* 内置十余种配色方案，参考 ReadBook 原版 */
export const BUILT_IN_THEMES: Theme[] = [
  { name: "白纸", bg: "#ffffff", text: "#000000", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "护眼绿", bg: "#c7edcc", text: "#333333", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "羊皮纸", bg: "#f5f0e0", text: "#5b4636", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "米黄", bg: "#faf3e0", text: "#4a4a4a", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "夜间黑", bg: "#1a1a1a", text: "#cccccc", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "深蓝夜读", bg: "#0d1b2a", text: "#b0c4de", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "纯黑夜读", bg: "#000000", text: "#888888", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "灰底", bg: "#d9d9d9", text: "#333333", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "棕褐", bg: "#3e2723", text: "#d7ccc8", fontFamily: FONT_KAI, fontSize: 18, lineSpacing: 1.8 },
  { name: "青瓷", bg: "#e0f2f1", text: "#004d40", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "淡粉", bg: "#fce4ec", text: "#4a4a4a", fontFamily: FONT_SONG, fontSize: 18, lineSpacing: 1.8 },
  { name: "深灰", bg: "#2b2b2b", text: "#b0b0b0", fontFamily: FONT_YAHEI, fontSize: 18, lineSpacing: 1.8 },
];

/** 外壳明暗判定（ADR 0004 外壳明暗联动）：阅读主题背景亮度 (0.299R+0.587G+0.114B)/255 ≥ 0.5 判亮。
 * 12 个内置主题（7 亮 5 暗）全落判据清晰侧；自定义主题用 customBg 同口径现算。
 * 解析失败（非 hex）保守按暗处理。 */
export function isLightBg(bg: string): boolean {
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(bg.trim());
  if (!m) return false;
  let hex = m[1];
  if (hex.length === 3) hex = hex.replace(/./g, (c) => c + c);
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 >= 0.5;
}

/** 系统当前是否深色外观（prefers-color-scheme；ADR 0005 跟随系统的共用判定） */
export function systemDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(theme: Theme): void {
  const content = document.getElementById("reader-content");
  const container = document.getElementById("reader-container");
  if (content) {
    content.style.background = theme.bg;
    content.style.color = theme.text;
    content.style.fontFamily = theme.fontFamily;
    content.style.fontSize = theme.fontSize + "px";
    content.style.lineHeight = String(theme.lineSpacing);
  }
  if (container) {
    container.style.background = theme.bg;
  }
  // 同时更新 CSS 变量供其他地方引用
  document.documentElement.style.setProperty("--reader-bg", theme.bg);
  document.documentElement.style.setProperty("--reader-text", theme.text);
  // 外壳明暗联动（ADR 0004）：判亮即翻亮色令牌块；localStorage 缓存供 index.html
  // 内联预绘脚本在 CSS 加载前设 data-shell，免亮主题用户每次启动先闪深色外壳
  const shell = isLightBg(theme.bg) ? "light" : "dark";
  document.documentElement.dataset.shell = shell;
  try {
    localStorage.setItem("rb-shell-mode", shell);
    // ADR 0005 跟随系统：按当前系统明暗分态缓存壳色，预绘脚本现判系统态后取用
    localStorage.setItem(systemDark() ? "rb-shell-mode-dark" : "rb-shell-mode-light", shell);
  } catch {
    /* 存储不可用（隐私模式等）时跳过缓存，仅当次会话生效 */
  }
}

export function findThemeByName(name: string, customThemes: Theme[] = []): Theme | undefined {
  return [...BUILT_IN_THEMES, ...customThemes].find((t) => t.name === name);
}

export function getAllThemeNames(customThemes: Theme[] = []): string[] {
  return [...BUILT_IN_THEMES, ...customThemes].map((t) => t.name);
}
