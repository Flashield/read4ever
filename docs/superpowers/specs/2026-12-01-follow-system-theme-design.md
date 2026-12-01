# 外壳/主题跟随系统（双槽派生）设计

日期：2026-12-01
状态：已经用户逐项确认（brainstorming 定案）

## 背景与问题

用户在 macOS 把系统外观从 Light 切到 Dark，Read4Ever 界面维持亮色不变。诊断结论：这不是缺陷，而是 ADR 0004（issue #23，2026-12-01 定案）的既定行为——外壳跟随阅读主题背景亮度判定，且 ADR 0004 明确拒绝了「prefers-color-scheme 跟随系统」；代码中零处监听系统外观（grep 证实 matchMedia 仅用于 hover/orientation/pointer 探测）。

用户期望应用响应系统明暗，决定解除该拒绝项，新增「跟随系统」能力（本设计）。ADR 0004 的外壳机制（亮度判定、`data-shell` 令牌翻转、预绘防闪色）继续有效、一字不拆。

## 决策（逐项拷问记录）

1. **正文联动**：跟随系统 = 亮/暗两套阅读主题自动切换（正文与外壳一体翻转），非只翻外壳（只翻外壳会留下暗壳亮正文的割裂观感）。
2. **档位**：两档——「跟随阅读主题」（默认，现状零变化）/「跟随系统」。不设恒亮/恒暗外壳档（与直接选主题重叠，且恒壳配反明暗主题必割裂）。
3. **槽位指定**：显式下拉（外观面板内），暗槽默认「夜间黑」；亮槽同样显式落字段保存（用户定案：亮态主题也给字段）。
4. **状态机**：双槽派生（方案 A），零快照状态，重启按当下系统明暗直接选槽、零恢复歧义。

## 字段与存储（store.rs + types.ts 同步，全部 `#[serde(default)]`）

| 字段 | 默认 | 语义 |
|---|---|---|
| `shellMode` | `"theme"` | `"theme"`=跟随阅读主题（现状）；`"system"`=跟随系统 |
| `lightThemeName` | `""` | 亮槽（system 模式专用；首次切入时播种为当前主题） |
| `systemDarkTheme` | `"夜间黑"` | 暗槽 |

- 旧配置无新字段 → serde default 兜底 → 行为零变化；前端 `mergeDefaults` 同步补默认值。
- **`themeName` 语义不变**：恒为「当前实际生效主题」的镜像，既有全部读写点（boot 恢复、外观面板、菜单、快捷键）零改动。

## 状态机

- `systemDark()` = `matchMedia("(prefers-color-scheme: dark)").matches`（同步可用，预绘/boot/监听三处共用判定）。
- **生效主题** = `shellMode==="system" && systemDark() ? systemDarkTheme : (lightThemeName || themeName)`；`lightThemeName` 为空（未播种）回退 `themeName`。
- **系统明暗翻转**（matchMedia change 监听）：仅 `shellMode==="system"` 时 applyThemeByName 对应槽；`"theme"` 模式不监听不动作（现状）。
- **手动选主题**（面板/菜单/快捷键共用的 applyThemeByName）：写 `themeName` 不变；`system` 模式下同时写入当前系统态对应槽（暗态选=改暗槽、亮态选=改亮槽）——选择即生效，无「选了没反应」。
- 外壳 `data-shell` 判定照旧在 `applyTheme()` 内按生效主题亮度（ADR 0004 机制不拆）。
- **槽名失效**（自定义主题被删等）：沿用现状 boot 兜底（白纸），并把该槽重置为默认值（亮槽重播种当前主题、暗槽重置「夜间黑」）。
- 槽位下拉复用 `getAllThemeNames`（内置 + 已保存自定义方案；不含未保存的「自定义」临态）。

## 启动与防闪色

- boot：settings 加载后按派生取生效主题（现状路径，仅取值多派生一步）。
- 预绘脚本增强：`index.html` 内联脚本目前只读 `rb-shell-mode` 缓存；新增 localStorage 键 `rb-shell-follow`（值为 `"system"` 或空），预绘脚本见 `"system"` 即以同步 `matchMedia` 现判系统明暗、按明暗选用缓存的亮/暗壳色（新增缓存键 `rb-shell-mode-light`/`rb-shell-mode-dark` 分存两态壳色；对应态缓存缺失时回退既有 `rb-shell-mode`）——应用退出期间系统明暗变了也不闪错壳色。applyTheme 写缓存处同步维护。

## UI（外观面板「跟随系统」区块）

- 模式下拉：跟随阅读主题 / 跟随系统。
- `system` 模式下追加两行下拉：**亮色主题**、**暗色主题**（同款主题下拉）。
- 改「匹配当前系统态」的槽立即生效；改另一槽只记录待翻转。
- 切到 `system` 的瞬间：播种 `lightThemeName = 当前主题`，按当前系统态立即应用对应槽。
- 移动端同一面板同一逻辑，全平台一致生效。

## 平台与验证

- 全平台一致（macOS WKWebView / Windows WebView2 / Linux WebKitGTK / iOS WKWebView 均支持 `prefers-color-scheme`）。
- 回归：Playwright `emulateMedia({colorScheme})` 模拟系统翻转，断言生效主题与 `data-shell` 联动 + boot 恢复正确 + 槽位播种/失效重置；现有浏览器回归全绿基线不回退。
- **新 ADR 0005**：解除 ADR 0004 对「跟随系统」的拒绝项，记录双槽决议；0004 机制部分继续有效（0004 标注被 0005 修订）。
- README 功能表同步；无需新增 menubar/快捷键入口（外观面板内即可达）。

## 非目标

- 不做主题切换渐变动画（issue #26 范围）。
- 不做恒亮/恒暗外壳独立档。
- 不做按时间自动切换（如日落后）。
