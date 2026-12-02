# 验收脚本

对功能行为的浏览器/端到端验收，供改功能前后手动回归。均为临时断言脚本，不入 CI。

## 脚本

| 脚本 | 验什么 | 怎么跑 |
|---|---|---|
| `verify_drag_sysopen.py` | 拖拽多文件打开（悬停提示/跳过提示/批量规则/上限）与演示模式的系统拖拽模拟 | `npm run dev` 后 `python3 -I scripts/verify/verify_drag_sysopen.py` |
| `verify_tab_menu.py` | 标签右键菜单三项与文件夹栏定位（本地/远程/失败提示） | 同上 |
| `verify_folder_multiroot.py` | 文件夹栏多根（2026-11-30）：逐个添加多根并列（首添加=旧单根行为/新根自动展开旧根保持收起）、多根头部计数与 tooltip、聚合文件列表带根名前缀无裸名、精确去重提示、根行菜单移除（重命名/删除不出根行）、定位不在任何根内自动追加为新根+高亮、folderRoots/lastFolderPath 持久化缝（清空根列表连 lastFolderPath 清零防 mergeDefaults 复活）、清空后可重添。mock 目录选择按 MOCK_DIRS 循环（书库→传统→01组→03组）供累加 | 同上 |
| `e2e_sysopen.sh <二进制>` | 真实二进制的系统打开请求：冷启动参数、第二实例转发、重启先恢复再打开 | `npm run build && cd src-tauri && cargo build && bash scripts/verify/e2e_sysopen.sh "$PWD/target/debug/Read4Ever"` |
| `verify_windowfit.mjs` | 播放窗口缩放引擎（src/windowfit.ts）：档位窗口调用序列、借用还原与视频间交接、手动改窗口的接管判定、进出无边框重算、全屏挂起/续上、最大化恢复、超屏钳制、跨缩放比重算 | `node scripts/verify/verify_windowfit.mjs`（esbuild 打包引擎 + 假窗口假 DOM 在 node 内跑，不起 dev 服务器） |
| `verify_video_winsize.py` | 视频插件「播放窗口缩放」接线：顶栏下拉与插件菜单、元数据未就绪提示、档位随视图保留、重新打开回适应窗口、全屏下禁用、档位下画面随舞台放大 | 同前两个浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_video_winsize.py` |
| `verify_view_open_persist.py` | 视图打开即落账：插件视图（视频）打开后启动恢复存档即时含该 tab 且激活下标指向它；「关闭重开」用存档搬运两段式模拟（会话1 读 load_store，会话2 喂 save_store + 重放 boot 恢复段） | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_view_open_persist.py` |
| `verify_inplace.py` | 原地文件（票 15）：移动端文件夹栏「📍 原地文件」区显隐（桌面隐藏）、拖入注册记录、记录跨刷新仍在（独立 localStorage 键=bookmarks.dat 对应物）、行点击打开、清除记录；UA 判移动端 | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_inplace.py`（本机无 playwright 时 `uv run --with playwright python3 -I …`） |
| `verify_mobile_layout.py` | 移动布局与汉堡抽屉（票 16）：断点=尺寸双条件矩阵（768×600 边界/iPad 横竖屏/亚像素）、移动布局要素（工具栏精简/面板全屏 overlay/输入框≥16px/overscroll/margin 清零）、抽屉交互（开/组切换/执行即收/✕/Esc）、桌面专属项过滤（含 filterDrawerItems 纯函数直测）、欢迎文案按平台、阅读区字体栈无毒令牌（2026-11-29 改口径：原断言「含 -apple-system 兜底」恰是毒令牌，见 verify_font_stacks.py）、桌面回归（菜单栏/面板让位/输入框 13px 不变） | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_mobile_layout.py` |
| `verify_touch_gestures.py` | 触屏阅读手势（票 17，D9）：中央点按开/停滚屏、滑动挂起松手恢复、页模式左/右 1/3 翻页与中 1/3 开关、横滑≈60px 上/下一个文件（mock Inbox 邻接域，码点自然序）、长按≈500ms + 原生 contextmenu 双通道（位移阈值/选区非空/插件视图让路）、点按收菜单、仅触屏挂载（桌面鼠标点按不触发、桌面右键菜单不受影响）；可信注入走 has_touch touchscreen.tap，滑动/长按走合成 TouchEvent。注意：mock 拖入只登记原地记录不建 VFS 节点，邻接测试直接点既有 tab | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_touch_gestures.py`（has_touch 上下文） |
| `verify_plugin_touch_gestures.py` | 插件查看器触屏手势（票 18，D11）：图片双指捏合缩放（倍率随距离比、双指中点焦点）+ 双击切换适应窗口/放大；音频播放列表长按拖动重排（目录队列只读、长按≈500ms 武装、落点指示、越界钳位、快速滑动让路、touchcancel 中止、误触不播放、重排持久化）+ 桌面 HTML5 DnD 回归；面板拖宽 iPad 命中加宽 + touch-action:none + 触屏 pointer 拖宽、手机隐藏保持、桌面 7px 零变化。纯函数核 `src/drag_reorder.ts`（插入位/落点口径）随行为链路覆盖。注意：改码后须重启 dev 服务器（HMR ?t= 会让 evaluate 的 import 拿到分离实例）；音频列表 touchstart 必须派发在行元素上（closest('.av-row') 找行） | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_plugin_touch_gestures.py`（iPad 834×1194 / 桌面 / 手机三上下文） |
| `verify_no_emoji_ui.py` | UI 彩 emoji 禁令守卫（2026-12-01 #24 机器执法）：src/**/*.ts、index.html、styles.css 注释外零彩 emoji/VS16（U+1F000–1FAFF、2600–26FF、2700–27BF、媒体控制 ⏮⏸⏭ 段）——UI 图标一律走 icons.ts + index.html sprite（#24 起数据区收编，emoji 兜底体系整体拆除）；豁免注释与 mock_backend.ts（演示书内容里的 emoji 属阅读内容）。快捷键名 ←→↑↓⇧ 等单色文本符不在禁令内 | `python3 -I scripts/verify/verify_no_emoji_ui.py`（纯静态，无需 dev 服务器） |
| `verify_reading_typography.py` | 阅读排版精修（2026-12-01 票 22；同日修订：行宽上限居中经用户实测否决撤销——居中把滚动条拉离窗口右缘）：页边距 em 化（默认 18px 字号 ≈30/39.6px）、字号 28 缩放（≈46.7/61.6）、阅读区全宽（滚动条贴窗口右缘）、页边距旋钮（readerPadX=5 → 水平 90px var 接线）、页模式翻页页栅步进（视口 − 上下边距，不漏行）、双页列栅步进（视口 − 左右边距 + 列距，不错位）、移动布局 12/18px 收紧 | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_reading_typography.py` |
| `verify_theme_panel.py` | 外观面板（2026-12-01 票 22 修订批）：字号/行距/页边距滑杆拖动管线（reapplyLook 顺序病根回归——旧顺序先应用后落账，rb-theme-changed 内联派发让 syncThemeControls 把滑杆弹回旧值、拖动永不生效）、自定义方案删除全生命周期（保存即选中→删除按钮可见、内置方案隐藏、两段式确认、删除后主题回退白纸+跟随系统亮槽引用清扫） | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_theme_panel.py` |
| `verify_reading_transitions.py` | 阅读区过渡动效（2026-12-01 票 26）：主题切换 280ms 渐变（computed transition 声明 + 中途采样插值 strictly between）、页模式翻页补间（中途采样在起点与终栅之间、终位=页栅步进）、滚屏起步包络（前 100ms 位移 < 稳态同窗）、人手停止滑行（停后位置续走再归停）、程序性停止立即停（两采样相等）、reduced-motion 模拟下翻页/启停全部瞬时 | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_reading_transitions.py`（reduced-motion 断言用独立 context 模拟） |
| `verify_font_stacks.py` | 阅读字体栈毒令牌回归（2026-11-29 诊断）：iOS 26.3.1 模拟器 runtime 下 `-apple-system`/`system-ui` 解析到的系统字体 CJK 回退坏死（与 emoji 路径 bug 同族），栈含之即全豆腐。静态段（themes.ts 五个 FONT_* 栈 + FONT_OPTIONS 全部 value 禁毒令牌）+ 单元段（normalizeFontFamily 对任意存盘毒栈剥毒——票 16 时代落盘的 settings.fontFamily 曾原样含毒，只改常量救不了已存盘配置）+ 接线段（#font-family 逐项选中后 #reader-content computed font-family 无毒令牌）。渲染级仍须模拟器目视 | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_font_stacks.py` |
| `verify_files_app_export.py` | 文件 App 集成与导出（票 19）：移动端另存为走书库 `Exports/` 兜底（S2 兜底转正，不碰 dialog save()）、toast 指引文案、导出落 Exports/ 令牌可解析、内容与阅读区原文一致、重名自动编号、书库树 Exports 可见可达点行打开；桌面另存为 dialog 原路径零变化、不写 Exports。mock 调试缝 `__RB_MOCK_VFS`（只读 VFS）核对落盘内容——openPath 的 demoContent 按名兜底演示书，验不了导出真实内容。注意：树定位器里反斜杠路径在 CSS 引号串要双倍转义；书库根 setRoot 初始即展开（点根行是收起） | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_files_app_export.py`（UA 判移动端 + 桌面双上下文） |
| `verify_bookmark_feedback.py` | 纯视频会话点 🔖 有反馈（2026-11-30 诊断）：iPhone 上下文（UA+触屏+390×844）注入演示 mp4 激活视频插件视图后 touchscreen.tap 点顶条 🔖，断言出现 toast（修复前 `addBookmark` 的 `!state.filePath` 守卫在 `plugins.isActive()` 之前，纯插件会话 filePath 恒空 → 静默返回「点了没反应」）；对照场景先开文本再开视频（filePath 已设 → 走「不支持」toast 分支）。tap 前 elementFromPoint 命中测试排除遮挡回归 | 同浏览器脚本：`npm run dev` 后 `uv run --with playwright python3 -I scripts/verify/verify_bookmark_feedback.py` |
| `verify_icon.py` | 应用图标资产回归（2026-12-01 SVG 重绘）：源头 `icon.svg` 画布为正方形、`tauri.conf.json` 引用的图标文件齐全、iOS appiconset 尺寸/纯黑角/不透明、iPhone 圆角切割区零残留（内容都在安全区内）、桌面图标透明保留、**全量同步**（临时目录用 tauri icon 完整生成一遍，仓库每个产物须与之相同——PNG 比像素、icns 按内部块排序比内容、其余比字节；抓「改了 SVG 没重生成 / 只生成了一部分平台」，改一个颜色不重生成即 FAIL） | `uv run --with pillow -- python3 -I scripts/verify/verify_icon.py`（无需 dev 服务器；需要 node_modules 里的 tauri cli） |
| `verify_no_hardcoded_colors.py` | 外壳硬编码色值禁令守卫（2026-12-01 #25，ADR 0003「新样式不得新增硬编码色值」机器执法）：styles.css 正文（`:root` 令牌定义区外）零硬编码色——豁免仅阅读区专属块（`.find-highlight` 查找高亮 / `.reader-content::-webkit-scrollbar` 阅读区滚动条 / `mark.kw-flash`+`@keyframes kw-flash` 正文闪示，均自带配色不随外壳换肤）；`var()` 带硬编码色回退禁令（一期令牌改名后 `--ui-dim` 僵尸回退静默生效的案中案）；外壳 TS 色值扫描——`themes.ts`/`app.ts`/`mock_backend.ts` 整文件豁免（阅读主题定义/默认值/演示后端），`panels.ts` 的自定义阅读主题取色器默认值 `#ffffff`/`#000000` 字面量豁免，新 TS 文件默认受检 | `python3 -I scripts/verify/verify_no_hardcoded_colors.py`（纯静态，无需 dev 服务器） |
| `verify_toolbar_dom_stability.py` | 工具栏置顶键 DOM 稳定性与轻提示可读性（2026-12-02 诊断）：PDF 滚屏期间插件逐帧 setStatus→updateUI，置顶键子树 childList 零重替换（旧码无条件 innerHTML 重建图标，mousedown 抓住的 use 节点在 mouseup 前被删，WebKitGTK 合成不出 click——播放中置顶键点不动，Chromium 测不出点击本身，故断言「updateUI 幂等」契约层）；滚屏中点击三态循环图标随动、连点回「从不」；亮色壳下 toast 文字/背景对比度 ≥ 3（旧码黑底黑字，--toast-ink 恒浅墨水修复） | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_toolbar_dom_stability.py` |

| `verify_follow_system_theme.py` | 跟随系统外观回归（ADR 0005 双槽派生）：theme 模式系统翻转零反应、切 system 播种亮槽+暗槽即效、系统翻转切槽、手动选主题写当前态槽、双槽直改、退回 theme 停用、分态壳色缓存与模式标记。mock 存内存不测重启——真重启恢复走 `npm run tauri dev` 人工关卡（切系统深浅后重启验证主题/壳色恢复） | 同浏览器脚本：`npm run dev` 后 `uv run --with playwright python3 -I scripts/verify/verify_follow_system_theme.py` |
| `verify_borderless_topbar_reveal.py` | 无边框/沉浸顶栏收回时序（2026-12-01 诊断「收回太快点不中播放按钮」）：碰边呼出/移开收回机制、收回延时实测 ≥750ms（HIDE_DELAY 800，旧 300ms 把瞄准中的栏收走点空 #btn-scroll）、停顿 650ms 过冲修正后仍点中播放按钮、移开必收回不许常驻、下拉悬停静止读菜单栏不收（收回定时器下拉开着自顺延防孤儿菜单）、关菜单后正常收回。注意 M3 后 Space 停播会按设计退出无边框（pauseKeepBorderless 默认 false），脚本已重进 | 同浏览器脚本：`npm run dev` 后 `python3 -I scripts/verify/verify_borderless_topbar_reveal.py` |

## 已知坑（脚本已绕开，改脚本前先读）

- **本机 Chromium 与 WebKitGTK 都没有 H.264 解码器**：mp4 演示内容出不了元数据——正好用作「未就绪」场景；其余场景往 `<video>` 实例注入 `videoWidth/videoHeight`（defineProperty）。真实解码验证用 Xvfb 跑桌面二进制 + ffmpeg 生成样本。
- **真窗口手测（Xvfb + xfwm4）**：xdotool 合成「按下拖边缘」会卡死 xfwm4（WM 持有抓取等真实输入）；改用 `xdotool windowsize` 等从外部改窗口等价验证。`GDK_SCALE=2` 下点击偏移要乘缩放比。WebKitGTK 远程检查器（WEBKIT_INSPECTOR_SERVER）连上即被关、拿不到目标列表，别指望 CDP。

- **先重启 dev 服务器再跑**：vite 服务器经历过文件编辑后，页面里 `import("/src/app.ts")` 会拿到未 boot 的第二实例（`state.store` 为 null）——失效模块带 `?t=` 与裸 URL 分叉，与页面是否新加载无关。重启后裸 import 与 boot 同实例。
- **本 Chromium 合成拖拽缺陷**：`DataTransfer` 连次 `items.add(File)` 会合并成一个逗号拼接名的文件，且 `files` 属性不可用 `defineProperty` 遮蔽。多文件批量用 `DROP_DIRECT` 直调 `app.openExternalPaths`（映射同 mock 适配器），单文件派发真实 DragEvent 锻炼适配器。
- **直调的 promise 别返回给 `page.evaluate`**：zip 选择弹层要等脚本点击，evaluate 等它就死锁。
- **面板行操作按钮 ⋯ 悬停才可见**（`.ft-more` visibility:hidden，触屏走长按 contextmenu）：脚本验菜单直接 DOM `.click()` 触发监听器即可，playwright 普通点击会卡在可见性检查。
- **mock 存档是纯内存**：浏览器刷新后标签/历史不还原（真实后端的跨启动持久由 e2e/模拟器脚本与人工验收承担）；mock 原地记录走独立 localStorage 键，可跨刷新。
- **e2e bash 脚手架**：辅助函数定义在内层 `bash -c` 里（`export -f` 带 here-doc 会被导入损坏；`tabs` 撞系统 `/usr/bin/tabs`）；`bash -c` 的位置参数在函数体内取不到，先进普通变量；存档是缩进 JSON，判定按 JSON 解析不要 grep 紧凑格式；二进制路径写绝对路径（cwd 会漂）。
- **页面加载后 boot 约需 1 秒**才挂好监听。
