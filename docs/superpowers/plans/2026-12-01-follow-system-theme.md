# 外壳/主题跟随系统（双槽派生）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增「跟随系统」模式（ADR 0005）：系统明暗翻转时自动切亮/暗双槽阅读主题，外壳 data-shell 机制照旧联动。

**Architecture:** 双槽派生——`themeName` 恒镜像当前生效主题，新字段 `shellMode`/`lightThemeName`/`systemDarkTheme` 三槽存储；生效主题由 `effectiveThemeName()` 在 `applyAppearance()` 单点派生；`matchMedia("(prefers-color-scheme: dark)")` change 监听驱动翻转；预绘脚本按分态 localStorage 缓存 + 同步 matchMedia 防闪色。设计稿：`docs/superpowers/specs/2026-12-01-follow-system-theme-design.md`。

**Tech Stack:** Tauri 2 + 原生 TypeScript + Rust (serde)；回归用 Playwright（`uv run --with playwright python3 -I`，dev 服务器 1420）。

**约定速览（零上下文工程师必读）：**
- `read4ever/` 是 git 仓库，main 直接提交，中文单行标题，结尾 `Co-Authored-By: Claude Code <noreply@anthropic.com>`；按文件名精确 `git add`。
- `index.html`/`styles.css` 是 CRLF 行尾——用编辑工具改（自动保留），**严禁** python 整文件重写。
- `tsc` 开 noUnusedLocals，未使用导入直接构建失败；每步后跑 `npm run build`（在 `read4ever/` 目录）。
- Settings 前后端结构必须一一对应（`types.ts` ↔ `store.rs`，serde `rename_all = "camelCase"`）；新增字段必须 `#[serde(default)]`。
- 界面与注释全部中文、文案简短。
- Rust 检查：`cd src-tauri && cargo check`（或 `cargo test`）。

---

### Task 1: Rust 字段与 serde 默认值（store.rs）

**Files:**
- Modify: `src-tauri/src/store.rs`（Settings 结构体 ~L97 `custom_text` 之后、默认值函数区 ~L184、`impl Default for Settings` ~L189、tests 模块 ~L416）

- [ ] **Step 1: 写失败测试**

在 `store.rs` 的 `mod tests` 内（`settings_without_allow_multiple_default_false` 测试之后）加：

```rust
    /// 旧版 store（无明暗模式字段）解析 → serde default 生效：theme 模式、暗槽「夜间黑」、亮槽空
    #[test]
    fn settings_without_shell_fields_defaults() {
        let json = format!(r#"{{ {}, "bookmarks": [], "history": [] }}"#, SETTINGS_JSON);
        let store: StoreData = serde_json::from_str(&json).unwrap();
        assert_eq!(store.settings.shell_mode, "theme");
        assert_eq!(store.settings.light_theme_name, "");
        assert_eq!(store.settings.system_dark_theme, "夜间黑");
    }

    /// 新字段序列化为 camelCase（前端 types.ts 一一对应的契约）
    #[test]
    fn shell_fields_serialize_camel_case() {
        let out = serde_json::to_string(&Settings::default()).unwrap();
        assert!(out.contains("\"shellMode\":\"theme\""), "shellMode: {out}");
        assert!(out.contains("\"lightThemeName\":\"\""), "lightThemeName: {out}");
        assert!(out.contains("\"systemDarkTheme\":\"夜间黑\""), "systemDarkTheme: {out}");
    }
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd src-tauri && cargo test settings_without_shell_fields_defaults shell_fields_serialize_camel_case`
Expected: **编译失败**（`shell_mode` 等字段不存在）——这就是红的形态。

- [ ] **Step 3: 最小实现**

3a. Settings 结构体 `custom_text` 字段（`#[serde(default)] pub custom_text: String,` 之后）加：

```rust
    /// 外壳/主题明暗模式："theme" 跟随阅读主题（默认）| "system" 跟随系统（ADR 0005）
    #[serde(default = "default_shell_mode")]
    pub shell_mode: String,
    /// 跟随系统模式的亮色主题槽（空=未播种，派生时回退 themeName）
    #[serde(default)]
    pub light_theme_name: String,
    /// 跟随系统模式的暗色主题槽
    #[serde(default = "default_system_dark_theme")]
    pub system_dark_theme: String,
```

3b. 默认值函数区（`fn default_on_top_mode` 附近）加：

```rust
fn default_shell_mode() -> String {
    "theme".to_string()
}

fn default_system_dark_theme() -> String {
    "夜间黑".to_string()
}
```

3c. `impl Default for Settings` 的 `custom_text: "#000000".to_string(),` 之后加：

```rust
            shell_mode: "theme".to_string(),
            light_theme_name: String::new(),
            system_dark_theme: "夜间黑".to_string(),
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd src-tauri && cargo test`
Expected: 全部 PASS（含既有测试）。

- [ ] **Step 5: 提交**

```bash
git add src-tauri/src/store.rs
git commit -m "跟随系统外观①：Settings 新增 shellMode/lightThemeName/systemDarkTheme 三字段（serde default 兼容旧配置，themeName 语义不变）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 前端类型与默认值（types.ts + app.ts）

**Files:**
- Modify: `src/types.ts:18-58`（Settings 接口）
- Modify: `src/app.ts:35-77`（defaultStore）与 `src/app.ts:87-120`（mergeDefaults）

- [ ] **Step 1: types.ts Settings 接口加字段**

在 `customText: string;` 行后加：

```ts
  shellMode: string; // 外壳/主题明暗模式："theme" 跟随阅读主题 | "system" 跟随系统（ADR 0005）
  lightThemeName: string; // 跟随系统模式亮色主题槽（空=未播种，派生回退 themeName）
  systemDarkTheme: string; // 跟随系统模式暗色主题槽
```

- [ ] **Step 2: defaultStore 补默认值**

`defaultStore()` 的 `customText: "#000000",` 行后加：

```ts
      shellMode: "theme", // 外壳/主题明暗模式（ADR 0005）
      lightThemeName: "", // 跟随系统模式亮色槽（首切 system 时播种）
      systemDarkTheme: "夜间黑", // 跟随系统模式暗色槽
```

- [ ] **Step 3: mergeDefaults 补守卫**

`mergeDefaults` 中 customThemes 规范化块（`merged.settings.customThemes = ...` 之后、书架迁移之前）加（`findThemeByName` 已在 app.ts:5 导入）：

```ts
  // 明暗模式（ADR 0005）：非法值兜底 "theme"；跟随系统模式下槽名失效重置
  // （亮槽清空即派生回退 themeName，暗槽回默认「夜间黑」）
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
```

（注：必须在 customThemes 规范化之后——槽名校验依赖规范化后的主题列表。）

- [ ] **Step 4: 构建验证**

Run: `npm run build`
Expected: tsc + vite 全绿。

- [ ] **Step 5: 提交**

```bash
git add src/types.ts src/app.ts
git commit -m "跟随系统外观②：前端类型/默认值/mergeDefaults 守卫（非法模式兜底 theme，槽名失效重置）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: 派生核心（themes.ts + app.ts）

**Files:**
- Modify: `src/themes.ts`（systemDark 助手 + applyTheme 分态缓存）
- Modify: `src/app.ts:159-202`（applyAppearance/applyThemeByName/applyCustomLook）+ boot（~L1648 后加监听）

- [ ] **Step 1: themes.ts 加 systemDark 助手**

`isLightBg` 函数之后加：

```ts
/** 系统当前是否深色外观（prefers-color-scheme；ADR 0005 跟随系统的共用判定） */
export function systemDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}
```

- [ ] **Step 2: applyTheme 分态缓存**

`applyTheme` 末尾 localStorage 块改为（原块只有 `setItem("rb-shell-mode", shell)`）：

```ts
  try {
    localStorage.setItem("rb-shell-mode", shell);
    // ADR 0005 跟随系统：按当前系统明暗分态缓存壳色，预绘脚本现判系统态后取用
    localStorage.setItem(systemDark() ? "rb-shell-mode-dark" : "rb-shell-mode-light", shell);
  } catch {
    /* 存储不可用（隐私模式等）时跳过缓存，仅当次会话生效 */
  }
```

- [ ] **Step 3: app.ts 派生函数 + applyAppearance 改造**

app.ts 顶部 themes 导入补 `systemDark`：

```ts
import { applyTheme, findThemeByName, normalizeFontFamily, FONT_SONG, systemDark } from "./themes";
```

`applyAppearance` 上方加派生函数，`applyAppearance` 整体替换为：

```ts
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
  // 跟随系统模式标记（ADR 0005）：预绘脚本见 "system" 即现判系统明暗取分态缓存
  try {
    localStorage.setItem("rb-shell-follow", s.shellMode === "system" ? "system" : "");
  } catch {
    /* 存储不可用时跳过 */
  }
  document.dispatchEvent(new CustomEvent("rb-theme-changed"));
}
```

- [ ] **Step 4: applyThemeByName 槽位写入**

`applyThemeByName` 替换为：

```ts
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
```

（`applyCustomLook` 不动——themeName="自定义" 走 effectiveThemeName 的恒生效分支。）

- [ ] **Step 5: boot 注册 matchMedia 监听**

boot 中 `applyAppearance();`（~L1648）之后加：

```ts
  // 跟随系统（ADR 0005）：系统明暗翻转时按新态重派生效主题；theme 模式不动作（现状零变化）
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state.store.settings.shellMode !== "system") return;
    applyAppearance();
    persist();
  });
```

- [ ] **Step 6: 构建验证**

Run: `npm run build`
Expected: 全绿。

- [ ] **Step 7: 提交**

```bash
git add src/themes.ts src/app.ts
git commit -m "跟随系统外观③：双槽派生核心——effectiveThemeName 单点派生、themeName 镜像、手动选择写当前态槽、matchMedia 翻转监听、分态壳色缓存

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: 预绘脚本 + 面板 HTML（index.html）

**Files:**
- Modify: `index.html`（头部内联脚本 L7-14；外观面板 L300-303 后插三组控件）

**注意：CRLF 行尾，用编辑工具改，勿整文件重写。**

- [ ] **Step 1: 预绘脚本替换**

头部内联脚本（`<!-- 外壳明暗预绘 ... -->` 注释 + `<script>...</script>` 整块）替换为：

```html
    <!-- 外壳明暗预绘（ADR 0004/0005）：CSS 加载前设 data-shell 免闪色。
         跟随系统模式（rb-shell-follow=system）以同步 matchMedia 现判系统明暗、
         取分态缓存 rb-shell-mode-light/dark（缺失回退 rb-shell-mode）；
         其余按上次 rb-shell-mode。无缓存按深色（深色=既有观感） -->
    <script>
      try {
        var mode = localStorage.getItem("rb-shell-mode") === "light" ? "light" : "dark";
        if (localStorage.getItem("rb-shell-follow") === "system") {
          var cached = matchMedia("(prefers-color-scheme: dark)").matches
            ? localStorage.getItem("rb-shell-mode-dark")
            : localStorage.getItem("rb-shell-mode-light");
          if (cached === "light" || cached === "dark") mode = cached;
        }
        document.documentElement.dataset.shell = mode;
      } catch (e) {
        document.documentElement.dataset.shell = "dark";
      }
    </script>
```

- [ ] **Step 2: 外观面板加三组控件**

`<div class="setting-group">`（预设方案组，含 `#theme-select`，L300-303）之后插入：

```html
        <div class="setting-group">
          <label>外壳跟随</label>
          <!-- ADR 0005 跟随系统：theme=外壳随主题明暗（现状）；system=系统明暗切亮/暗双槽主题 -->
          <select id="shell-mode-select">
            <option value="theme">跟随阅读主题</option>
            <option value="system">跟随系统</option>
          </select>
        </div>
        <div class="setting-group hidden" id="light-theme-group">
          <label>亮色主题</label>
          <select id="light-theme-select"></select>
        </div>
        <div class="setting-group hidden" id="dark-theme-group">
          <label>暗色主题</label>
          <select id="dark-theme-select"></select>
        </div>
```

- [ ] **Step 3: 构建验证**

Run: `npm run build`
Expected: 全绿。

- [ ] **Step 4: 提交**

```bash
git add index.html
git commit -m "跟随系统外观④：预绘脚本按系统明暗现判取分态缓存；外观面板加外壳跟随模式与亮/暗槽下拉

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 外观面板接线（panels.ts）

**Files:**
- Modify: `src/panels.ts`（themes 导入、initThemePanel ~L544、syncThemeControls ~L497）

- [ ] **Step 1: 补导入**

panels.ts 现有 `from "./themes"` 导入行补 `systemDark`（保留既有 `getAllThemeNames`/`findThemeByName`/`FONT_OPTIONS` 等不动）。

- [ ] **Step 2: 槽位下拉重建与同步助手**

`rebuildThemeSelect` 之后加：

```ts
/* ADR 0005 跟随系统：槽位下拉（内置+已保存自定义方案；不含「自定义」临态） */
function rebuildSlotSelect(sel: HTMLSelectElement, value: string): void {
  const s = app.state.store.settings;
  sel.innerHTML = "";
  const names = getAllThemeNames(s.customThemes);
  for (const name of names) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    sel.appendChild(opt);
  }
  sel.value = value;
  if (sel.value !== value && names.length) sel.value = names[0];
}

function syncShellFollowControls(): void {
  const s = app.state.store.settings;
  const isSystem = s.shellMode === "system";
  ($("shell-mode-select") as HTMLSelectElement).value = s.shellMode;
  $("light-theme-group").classList.toggle("hidden", !isSystem);
  $("dark-theme-group").classList.toggle("hidden", !isSystem);
  if (isSystem) {
    rebuildSlotSelect($("light-theme-select") as HTMLSelectElement, s.lightThemeName || s.themeName);
    rebuildSlotSelect($("dark-theme-select") as HTMLSelectElement, s.systemDarkTheme);
  }
}
```

- [ ] **Step 3: initThemePanel 接线**

`$("theme-select")` 的 change 监听之后加：

```ts
  // ADR 0005 跟随系统：模式切换（首切 system 播种亮槽）+ 双槽选择（匹配当前系统态即生效）
  $("shell-mode-select").addEventListener("change", () => {
    const s = app.state.store.settings;
    s.shellMode = ($("shell-mode-select") as HTMLSelectElement).value;
    if (s.shellMode === "system" && !s.lightThemeName) {
      s.lightThemeName = findThemeByName(s.themeName, s.customThemes) ? s.themeName : "白纸";
    }
    app.applyAppearance();
    app.persist();
    syncShellFollowControls();
  });
  const slotHandler = (key: "lightThemeName" | "systemDarkTheme", selId: string) => () => {
    const s = app.state.store.settings;
    s[key] = ($(selId) as HTMLSelectElement).value;
    if ((key === "lightThemeName") !== systemDark()) {
      app.applyAppearance(); // 与当前系统态匹配的槽：立即生效；另一槽只记录待翻转
    }
    app.persist();
  };
  $("light-theme-select").addEventListener("change", slotHandler("lightThemeName", "light-theme-select"));
  $("dark-theme-select").addEventListener("change", slotHandler("systemDarkTheme", "dark-theme-select"));
```

- [ ] **Step 4: syncThemeControls 挂同步**

`syncThemeControls` 末尾（size-preset 循环后）加一行：

```ts
  syncShellFollowControls();
```

- [ ] **Step 5: 构建验证**

Run: `npm run build`
Expected: 全绿。

- [ ] **Step 6: 提交**

```bash
git add src/panels.ts
git commit -m "跟随系统外观⑤：外观面板接线——模式切换播种亮槽、双槽下拉按系统态即效/记录待翻转、面板同步

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: Playwright 回归脚本（红→绿验收回路）

**Files:**
- Create: `scripts/verify/verify_follow_system_theme.py`
- Modify: `scripts/verify/README.md`（表加一行）

**前置：** `npm run dev` 起着（1420）；跑前重启 dev 服务器（AGENTS 既有坑）。
**已知边界：** mock 后端 `save_store` 只存内存，reload 即复位设置——本脚本全部断言在单页会话内完成；「真重启恢复」走 Task 8 人工关卡。浏览器 localStorage 不受 reload 影响，缓存键断言可做。

- [ ] **Step 1: 写脚本**

```python
#!/usr/bin/env python3
"""跟随系统外观回归（ADR 0005 双槽派生）：外壳/主题跟随系统全链路。
覆盖：theme 模式对系统翻转零反应；切 system 播种亮槽+暗槽即效；系统翻转切槽；
手动选主题写当前态槽；双槽直改（匹配态即效/异态记录）；localStorage 分态缓存与模式标记。
mock 后端 save_store 只存内存——重启恢复断言不在本脚本（见 verify README 人工关卡）。
用法：dev 服务器(1420) 运行中，uv run --with playwright python3 -I scripts/verify/verify_follow_system_theme.py
退出码 0 = 全绿。"""
import sys
from playwright.sync_api import sync_playwright

URL = "http://localhost:1420"

# 主题背景色锚点（themes.ts BUILT_IN_THEMES；mock 初始主题=羊皮纸）
BG = {
    "白纸": "rgb(255, 255, 255)",
    "羊皮纸": "rgb(245, 240, 224)",
    "夜间黑": "rgb(26, 26, 26)",
    "深蓝夜读": "rgb(13, 27, 42)",
}

results = []


def check(name, cond, detail=""):
    results.append(bool(cond))
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else f"   -> {detail!r}"))


def probe(page):
    """外壳明暗 + 阅读区背景 + 三个下拉值 + localStorage 键，一次取回"""
    return page.evaluate(
        """() => ({
        shell: document.documentElement.dataset.shell,
        bg: getComputedStyle(document.getElementById('reader-content')).backgroundColor,
        mode: document.getElementById('shell-mode-select').value,
        light: document.getElementById('light-theme-select').value,
        dark: document.getElementById('dark-theme-select').value,
        lightHidden: document.getElementById('light-theme-group').classList.contains('hidden'),
        darkHidden: document.getElementById('dark-theme-group').classList.contains('hidden'),
        follow: localStorage.getItem('rb-shell-follow'),
        cacheLight: localStorage.getItem('rb-shell-mode-light'),
        cacheDark: localStorage.getItem('rb-shell-mode-dark'),
    })"""
    )


def set_select(page, sel, value):
    page.eval_on_selector(
        sel,
        "(el, v) => { el.value = v; el.dispatchEvent(new Event('change', {bubbles: true})); }",
        value,
    )


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page()
    page.emulate_media(color_scheme="light")
    page.goto(URL)
    page.wait_for_timeout(1500)  # boot + settings 异步加载

    st = probe(page)
    check("1 初始 theme 模式：mock 默认羊皮纸亮壳", st["shell"] == "light" and st["bg"] == BG["羊皮纸"], st)
    check("1b 槽组隐藏（theme 模式）", st["lightHidden"] and st["darkHidden"], st)

    page.emulate_media(color_scheme="dark")
    page.wait_for_timeout(300)
    st = probe(page)
    check("2 theme 模式系统翻暗：零反应", st["shell"] == "light" and st["bg"] == BG["羊皮纸"], st)

    set_select(page, "#shell-mode-select", "system")
    page.wait_for_timeout(300)
    st = probe(page)
    check(
        "3 切 system（系统暗）：夜间黑即效+暗壳+亮槽播种羊皮纸",
        st["bg"] == BG["夜间黑"] and st["shell"] == "dark"
        and st["light"] == "羊皮纸" and st["dark"] == "夜间黑"
        and not st["lightHidden"] and not st["darkHidden"],
        st,
    )
    check("3b localStorage：follow=system + 分态缓存", st["follow"] == "system" and st["cacheLight"] == "light" and st["cacheDark"] == "dark", st)

    set_select(page, "#dark-theme-select", "深蓝夜读")
    page.wait_for_timeout(300)
    st = probe(page)
    check("4 暗态改暗槽：选择即生效", st["bg"] == BG["深蓝夜读"] and st["shell"] == "dark", st)

    page.emulate_media(color_scheme="light")
    page.wait_for_timeout(300)
    st = probe(page)
    check("5 系统回亮：亮槽羊皮纸生效+亮壳", st["bg"] == BG["羊皮纸"] and st["shell"] == "light" and st["dark"] == "深蓝夜读", st)

    set_select(page, "#light-theme-select", "白纸")
    page.wait_for_timeout(300)
    st = probe(page)
    check("6 亮态改亮槽：白纸即效", st["bg"] == BG["白纸"] and st["shell"] == "light", st)

    page.emulate_media(color_scheme="dark")
    page.wait_for_timeout(300)
    st = probe(page)
    check("7 再翻暗：暗槽深蓝夜读生效", st["bg"] == BG["深蓝夜读"] and st["shell"] == "dark", st)

    set_select(page, "#shell-mode-select", "theme")
    page.wait_for_timeout(300)
    st = probe(page)
    check("8 退回 theme 模式：槽组隐藏+follow 清空", st["lightHidden"] and st["darkHidden"] and st["follow"] == "", st)

    page.emulate_media(color_scheme="light")
    page.wait_for_timeout(300)
    st = probe(page)
    check("9 theme 模式系统翻亮：零反应（维持当前主题）", st["bg"] == BG["深蓝夜读"], st)

    # 预绘防闪色（间接验证）：reload 后 localStorage 残留 key 仍被预绘读取，
    # mock 设置复位但 follow=空 → 预绘走 rb-shell-mode=dark（深色观感）
    page.reload()
    page.wait_for_timeout(800)
    st = probe(page)
    check("10 reload 预绘兜底：rb-shell-mode 缓存仍生效", st["follow"] is None or st["follow"] == "", st)

    browser.close()

ok = all(results)
print(f"\n{'ALL GREEN' if ok else 'RED'}  {sum(results)}/{len(results)}")
sys.exit(0 if ok else 1)
```

- [ ] **Step 2: 跑脚本**

Run: `uv run --with playwright python3 -I scripts/verify/verify_follow_system_theme.py`
Expected: 若前序任务实现完整则全绿；任一 FAIL 即回到对应 Task 修（不要改断言迁就 bug）。

- [ ] **Step 3: verify README 补行**

`scripts/verify/README.md` 表加一行（样式对齐既有行）：

```markdown
| `verify_follow_system_theme.py` | 跟随系统外观回归（ADR 0005 双槽派生）：theme 模式系统翻转零反应、切 system 播种亮槽+暗槽即效、系统翻转切槽、手动选主题写当前态槽、双槽直改、退回 theme 停用、分态壳色缓存与模式标记。mock 存内存不测重启——真重启恢复走 `npm run tauri dev` 人工关卡（切系统深浅后重启验证主题/壳色恢复） | 同浏览器脚本：`npm run dev` 后 `uv run --with playwright python3 -I scripts/verify/verify_follow_system_theme.py` |
```

- [ ] **Step 4: 提交**

```bash
git add scripts/verify/verify_follow_system_theme.py scripts/verify/README.md
git commit -m "跟随系统外观⑥：Playwright 回归 10 断言（零反应/播种/翻转切槽/即效写入/缓存键）+ verify README 行

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: 文档（ADR 0005 + ADR 0004 标注 + GLOSSARY + README）

**Files:**
- Create: `docs/adr/0005-跟随系统外观双槽派生.md`
- Modify: `docs/adr/0004-外壳明暗联动.md`（头部标注被修订）
- Modify: `GLOSSARY.md`（界面分层节加「跟随系统」词条）
- Modify: `README.md`（功能表）

- [ ] **Step 1: 写 ADR 0005**

```markdown
# 跟随系统外观双槽派生

---
status: accepted（2026-12-01，用户报告 macOS 系统切 Dark 界面不变的诊断会定案）
---

ADR 0004 兑现外壳明暗联动时拒绝了「prefers-color-scheme 跟随系统」。用户实测报告该行为不符预期（系统切 Dark 应用不变），推翻该拒绝项：新增「跟随系统」模式（issue 待建/引用实际票号）。

## 决策

- **两档**：`shellMode` = "theme"（默认，现状零变化：外壳随阅读主题明暗）/ "system"（跟随系统）。
- **正文联动**：system 模式系统明暗翻转时自动切换**阅读主题**（正文与外壳一体翻转），非只翻外壳——只翻外壳会留下暗壳亮正文割裂。
- **双槽派生**：`lightThemeName`（亮槽，首切 system 时播种当前主题）+ `systemDarkTheme`（暗槽，默认「夜间黑」）显式落字段（用户定案：亮态主题也给字段）；生效主题 = system 且系统暗 ？ 暗槽 ：（亮槽 ｜｜ themeName）。**`themeName` 语义不变**——恒镜像当前生效主题，既有读写点零改动。零快照状态，重启按当下系统明暗直接选槽，零恢复歧义。
- **手动选择语义**：手动选主题同时写入当前系统态对应槽（暗态选=暗槽、亮态选=亮槽），选择即生效；面板双槽下拉改「匹配当前系统态」的槽立即生效、另一槽只记录待翻转。
- **「自定义」恒生效**：未保存为方案的临态精确色选择不参与派生（否则暗态拖色会被槽值顶回）；系统翻转不动它，选任意具名主题后恢复槽语义。
- **机制不拆**：外壳 data-shell 判定照旧按生效主题背景亮度（ADR 0004）；预绘增强——`rb-shell-follow` 标记模式，system 下预绘脚本同步 matchMedia 现判系统明暗取分态缓存 `rb-shell-mode-light/dark`（缺失回退 `rb-shell-mode`）。
- **槽名失效**：mergeDefaults 兜底（亮槽清空回退 themeName、暗槽回「夜间黑」）。

拒绝「快照恢复式」（进暗快照/回亮恢复）：状态机多一个快照态，重启要区分存盘时/重启时系统态，边界多一个维度；拒绝恒亮/恒暗外壳独立档：与直接选主题重叠且必割裂。

## Consequences

- 修订 ADR 0004：其「拒绝 prefers-color-scheme 跟随系统」结论解除，其余（亮度判定、令牌翻转、防闪色）继续有效。
- 全平台生效（WKWebView/WebView2/WebKitGTK 均支持 prefers-color-scheme change）。
- 回归守卫 `scripts/verify/verify_follow_system_theme.py`；真重启恢复为 tauri dev 人工关卡。
- 主题切换渐变（issue #26）若做，系统翻转触发的主题切换是其动画对象之一。
```

- [ ] **Step 2: ADR 0004 头部标注**

`0004-外壳明暗联动.md` 的 status 行后加一行：

```markdown
修订：拒绝「prefers-color-scheme 跟随系统」结论被 [ADR 0005](0005-跟随系统外观双槽派生.md) 解除（2026-12-01），其余继续有效。
```

- [ ] **Step 3: GLOSSARY 词条**

「界面分层」节（设计令牌词条之后）加：

```markdown
**跟随系统**:
外壳/阅读主题跟随操作系统明暗（prefers-color-scheme）的模式（ADR 0005）：系统暗取暗色主题槽、亮取亮色主题槽，正文与外壳一体翻转；theme 模式（默认）下系统明暗不影响应用。
_Avoid_: 深色模式（与阅读主题明暗撞义）、暗色主题（是槽位值不是模式）
```

- [ ] **Step 4: README 功能表**

「外壳明暗联动」行（L26）之后加一行：

```markdown
| 跟随系统 | 外壳/主题跟随操作系统明暗（ADR 0005 双槽派生）：系统翻转自动切亮/暗主题（外观面板可指定双槽，默认亮=当前主题、暗=夜间黑），正文与外壳一体切换；默认「跟随阅读主题」模式行为不变 | 外观面板 |
```

- [ ] **Step 5: 提交**

```bash
git add docs/adr/0005-跟随系统外观双槽派生.md docs/adr/0004-外壳明暗联动.md GLOSSARY.md README.md
git commit -m "跟随系统外观⑦：ADR 0005 双槽派生定案（解除 ADR 0004 拒绝项并标注）+ GLOSSARY「跟随系统」词条 + README 功能表

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: 全量回归 + 真二进制人工关卡

- [ ] **Step 1: 重启 dev 服务器后全量浏览器回归**

Run（dev 服务器 1420 重启后）:

```bash
uv run --with playwright python3 -I scripts/verify/verify_follow_system_theme.py
uv run --with playwright python3 -I scripts/verify/verify_mobile_layout.py
uv run --with playwright python3 -I scripts/verify/verify_font_stacks.py
uv run --with playwright python3 -I scripts/verify/verify_tab_menu.py
uv run --with playwright python3 -I scripts/verify/verify_bookmark_feedback.py
uv run --with playwright python3 -I scripts/verify/verify_touch_gestures.py
uv run --with playwright python3 -I scripts/verify/verify_view_open_persist.py
uv run --with playwright python3 -I scripts/verify/verify_inplace.py
uv run --with playwright python3 -I scripts/verify/verify_files_app_export.py
uv run --with playwright python3 -I scripts/verify/verify_drag_sysopen.py
uv run --with playwright python3 -I scripts/verify/verify_plugin_touch_gestures.py
uv run --with playwright python3 -I scripts/verify/verify_ios_touch_fixes.py
uv run --with playwright python3 -I scripts/verify/verify_video_winsize.py
python3 -I scripts/verify/verify_no_hardcoded_colors.py
python3 -I scripts/verify/verify_no_emoji_ui.py
```

Expected: 全部 ALL GREEN（若有静态守卫按其 README 用法跑）。

- [ ] **Step 2: cargo 侧复验**

Run: `cd src-tauri && cargo check && cargo test`
Expected: 无警告错误、测试全过。

- [ ] **Step 3: 真二进制人工关卡（Mac，隔离存档）**

按「桌面存档隔离会话验证法」（HOME 覆盖 + vite 1420 跑真实二进制，不碰真实存档）：

1. 先 `npm run dev`（1420），再 `cargo` 直出/跑 `src-tauri` 二进制（HOME 指向临时目录）
2. 外观面板切「跟随系统」，系统 macOS 外观切深色 → 界面（正文+外壳）自动转暗
3. 切回浅色 → 自动回到亮槽主题
4. 深色状态下退出，系统保持深色重启 → 恢复深色主题与暗壳（无闪错色）
5. 系统切浅色后重启 → 恢复亮槽主题与亮壳
6. 检查临时 HOME 下 `read4ever.json` 含 `"shellMode":"system"` 与双槽字段

- [ ] **Step 4: 收尾提交（若有零星修复）**

```bash
git add <按文件名>
git commit -m "跟随系统外观⑧：全量回归与真二进制关卡收尾

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Self-Review 记录

1. **Spec 覆盖**：三字段存储（Task 1/2）✓ 派生与监听（Task 3）✓ 预绘增强（Task 3 Step 2 + Task 4）✓ 面板 UI（Task 4/5）✓ 槽名失效兜底（Task 2 Step 3）✓ 回归脚本（Task 6）✓ ADR/GLOSSARY/README（Task 7）✓ 真重启人工关卡（Task 8）✓ 移动端=同一面板同一逻辑，无专属改动 ✓ menubar/快捷键无新增入口（spec 非目标）✓
2. **占位符扫描**：无 TBD/TODO；ADR 0005 中「issue 待建/引用实际票号」留给执行时按实际建票号回填（建票动作见下）。
3. **类型一致性**：`systemDark()` themes.ts 导出 = app.ts/panels.ts 导入名一致；`shellMode`/`lightThemeName`/`systemDarkTheme` 前后端 camelCase 一致；`syncShellFollowControls`/`rebuildSlotSelect` 定义与调用一致；`rb-shell-follow`/`rb-shell-mode-light/dark` 键名在 themes.ts（写）与 index.html（读）一致。

**执行前建票**：`gh issue create --title "外壳/主题跟随系统（双槽派生，ADR 0005）" --body "设计稿 docs/superpowers/specs/2026-12-01-follow-system-theme-design.md；实现计划 docs/superpowers/plans/2026-12-01-follow-system-theme.md"`，票号回填 ADR 0005。
