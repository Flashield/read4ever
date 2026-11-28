# Read4Ever iOS 版移植方案

> 状态：已定稿，实施中。功能实现现状以 README 与 git 历史为准，本文件只承载设计决策与实施计划。
> 路线：**续用 Tauri 2**（`tauri ios init` 路径）：Rust 核心 100% 复用，前端复用 + 移动端适配，首版目标为 **2026-11-06 复审范围的完整功能对等**——此后桌面新增的多标签页、媒体坞、设置中心等功能随共享前端自然带入并保证可用，其触屏专项适配不在本方案（后续另立方案）。
> 修订：2026-10-26 定稿 → 2026-11-06 复审裁决（文件模型改双通道、新增 D7–D12，均已并入正文）→ 2026-11-26 统一重写（消除两稿叠加的行内注记，以仓库现状仲裁）→ 2026-11-27 模拟器实测修订（票 12：dialog 三管线实测结论与文件入口收敛，见 §2/§6；编译门禁与平台检测票 11 落地）→ **2026-11-27 晚 runtime 定性与升级**（18.0 缺陷根因实证；升级 Xcode 26.3 + iOS 26.3.1 后 picker 全链路解锁，见 §2/§6）。

## 1. 背景与约束

Read4Ever 为 Tauri 2 桌面端中文电子书阅读器（READBOOK.HLP 复刻）。本方案规划 iOS 版的技术路线与实施阶段。已确认约束：

- **有 Mac 可用**（Xcode 编译/签名在 Mac 完成；日常开发在 Linux，仓库经 SyncProjects 同步）
- **分发**：先个人 Apple ID 自签装自己 iPhone（7 天重签可接受），后期考虑 App Store
- **UI**：复用 vanilla TS 前端 + 移动端适配，不重写

选 Tauri 而非 Capacitor / SwiftUI 重写的理由：

- 核心资产全在 Rust（容错 ZIP 读取器 `zipfile.rs`、编码检测链 `encoding.rs`、硬换行重排 `reorder.rs`）——换 Capacitor 需全部重写；SwiftUI 则 UI 层双端永久双维护
- 项目已移动就绪：Tauri 2.12.5、`crate-type` 含 `staticlib/cdylib`、`#[cfg_attr(mobile, tauri::mobile_entry_point)]` 已就位
- 后端通信收敛在 `api.ts`，`mock_backend.ts` 已提供后端抽象，前端无框架包袱

## 2. 平台事实（2026-11-06 实测 + 2026-11-27 模拟器实测修订）

- Tauri 2 官方稳定支持 iOS；需 macOS + 完整 Xcode + rustup targets（`aarch64-apple-ios`、`aarch64-apple-ios-sim`）
- **`tauri-plugin-dialog` 在 iOS**：
  - ~~`open()` 目录导航完全失效~~（票 12 在 iOS 18.0 runtime 的实测）→ **2026-11-27 晚根因定性与解锁**：18.0 runtime 的「文件」App 崩溃栈实证 **UIKitCore 加载设备圆角/灵动岛遮罩资源抛异常**（`-[_UIScreenComplexBoundingPathUtilities _loadBitmapForScreen:type:]`，SIGABRT）——文档浏览器 UI 栈（Files App 与 UIDocumentPicker 共用）整体损坏，非 tauri 插件或应用层问题。**升级 Xcode 26.3 + iOS 26.3.1 runtime（23D8133 universal，Intel 兼容）后实测：pick→进文件夹→选文件→导入→打开全链路可用**（票 14 移动端管线在模拟器验收通过，标签名 `(1)` 后缀即导入编号实证）；iOS 18.0 runtime 废弃。**Intel 毛刺备注**：26.3.1 上 Files 转场动画偶发 SIGSEGV（`_UINavigationParallaxTransition` use-after-free）、picker 助手服务（com.apple.DocumentManager.Service）偶崩需重试，功能可达但不够稳；UTType 过滤器已专项回归（2026-11-27 晚：picker 列表按声明类型过滤正常，spike d ✅）。真机 Phase 5 复核仍保留（毛刺是否为 Intel 独有待判）
  - `directory:true` 不再抛 `FolderPickerNotImplemented`，而是给出目录浏览器（原「硬性不支持」表述过时；其导航可用性随上条一并恢复，未专项回归）
  - `save()` 选编码后系统面板不出现（spike c 实测）→ Phase 4 另存为以兜底路线为主：写 `Exports/` + 提示「可在『文件』App 查看」
  - ~~连锁结论：iOS 文件入口收敛为拖入 /「用其他应用打开」→ `RunEvent::Opened` 原地管线~~（该收敛是 18.0 picker 失效期的临时裁决）；picker 恢复后**票 14 的 pick→importToLibrary→openPath 为移动端主路线**（D2 通道一如原设计），拖入/原地管线保留为通道二不变；书库目录经 UIFileSharingEnabled 在「文件」App 可见可管理（Files 在 26.3.1 已正常，管理项未专项回归）
  - 拖入交付物落在 **`Documents/Inbox/`**（系统投递目录，Files App 可见；2026-11-27 晚实证 main.js.txt 投递于此）——注意与票 14 书库导入落点 `Documents/Read4Ever/Inbox/` 是两个目录
  - **拖入窗口投递按 `CFBundleDocumentTypes` 精确类型过滤**（2026-11-27 晚矩阵实测）：`.txt`（精确命中 `public.plain-text`）投递成功并自动打开；`.zip`（精确命中 `public.zip-archive`）投递成功（样例 GB18030 开条目正常）；`.md`（conforms to plain-text 但未精确声明）被拒且弹宿主错误「Simulator device failed to open」；`.rbplugin`（动态 UTI）静默拒收、不进沙盒——**conformance 匹配不可靠，吃新类型必须精确声明**（`.md` 补 `net.daringfireball.markdown`；`.rbplugin` 导出自定义 UTI conforming to `public.zip-archive` 再列入 LSItemContentTypes），归 4b 原地通道一并做
  - 拖入直开**不导入**：投递物在系统 Inbox 原地直接打开，存档（tabs/history）落**绝对容器路径**——真机重装容器 UUID 必变，条目即死（模拟器杀进程重启不受影响）；4b「拖入→导入→开副本」的动机实证（2026-11-27 晚）
- iOS 编译卡点现状：~~`trash` crate 与 `lib.rs` 托盘/菜单未门控~~（票 11 已修：桌面三平台长格式门控表 + iOS 表引 objc2-ui-kit）
- `RunEvent::Opened { urls }` 在 tauri 2.12.5 存在——Files.app「用其他应用打开」的原地 URL 事件通道可用（D2 通道二的依据；拖入模拟器窗口走同一通道）
- 环境现状（2026-11-27 晚更新）：**Xcode 26.3 与 16.0 并存**（xip 手动解压入 `/Applications/Xcode.app`，xcode-select 指向 26.3；Intel + macOS 15.8 可装的最高版，26.4+ 需 Tahoe；旧版待 26.3 下完整构建跑通后再删）；**iOS 26.3.1 runtime 已装**（`xcodebuild -downloadPlatform iOS`，下载走后台会话、中断后重跑同命令即接管续传；换 Xcode 后须 `sudo xcodebuild -license accept` + `sudo xcodebuild -runFirstLaunch` 刷新系统组件）；iOS 18.0 runtime 已废弃待删（`xcrun simctl runtime delete com.apple.CoreSimulator.SimRuntime.iOS-18-0` + `xcrun simctl delete unavailable`）；rust targets `aarch64-apple-ios-sim`（门禁用）/`aarch64-apple-ios`/`x86_64-apple-ios`（tauri init 自动补）；`gen/apple` 已初始化入库（票 12）；Mac 为 Intel——xcodegen 装 release 通用二进制（brew 无 Intel bottle），tauri archive 无签名团队时失败（借其构建产物 + 手动灌 assets 绕行，见 `scripts/wizard/ios-sim-setup.sh`）

## 3. 核心设计决策

| # | 决策 | 要点 |
|---|---|---|
| D1 | 路径间接层放 Rust 不放 TS | 新模块 `src-tauri/src/pathmap.rs`：`to_stored/to_abs`。桌面恒等映射（零迁移零回归）；iOS **书库导入**文件存相对 `Documents/` 的路径（容器路径每次启动变化，相对路径免疫）；**原地文件**路径恒等存储（不在沙盒容器内，跨启动稳定），凭据还原见 D2。前端继续把路径当**不透明令牌**，`types.ts`↔`store.rs` 结构不变 |
| D2 | 文件模型=双通道：书库导入 + 原地授权凭据 | **通道一（导入）**：应用内选择器选文件/选目录=导入管线拷入书库 `<container>/Documents/Read4Ever/`——dialog 的 iOS `open()` 只给 Caches 副本、`directory:true` 硬性不支持，拷贝是唯一可靠路线；多选落 `Inbox/`；`find_next/find_prev` 遍历导入副本父目录，逻辑不变。**通道二（原地）**：Files.app「用 Read4Ever 打开」→ `RunEvent::Opened` 收原文件 URL，不拷贝，落**授权凭据**（security-scoped bookmark）持久化到独立文件 `bookmarks.dat`（read4ever.json 零新增字段）；重启后凭凭据还原访问，历史/书签/恢复上次阅读位置（含续播/续读）对原地文件跨启动成立。细则见 docs/adr/0002 |
| D3 | 布局用 CSS 媒体查询，行为用平台助手 | 布局范式由媒体查询决定——手机布局可在 Linux 浏览器（`npm run dev` + 设备模拟）完整调试；JS 只门控行为。断点具体条件见 D7（尺寸管布局范式、pointer/hover 管触控行为，两层不冲突） |
| D4 | 全屏与沉浸统一走公共模块 | 桌面与触屏统一走 `fullscreen.ts` 公共沉浸模块（`body.fs-immersive`），移动端不另设机制——触屏下 `requestFullscreen` 被拒时公共模块自动降级 CSS 沉浸，行为已内置，iOS 零新增 |
| D5 | 移除死插件 | `tauri-plugin-fs`/`tauri-plugin-opener` JS 侧从未调用，删除以减依赖面与权限面（已完成） |
| D6 | 回收站 | 桌面 `trash::delete`；移动端移入 `<app_data_dir>/Trash/`，Phase 1 直接正式实现（复用 `unique_child` 冲突编号，核心逻辑抽宿主可测纯函数+单测） |
| D7 | 布局断点=尺寸双条件 | 桌面布局条件=宽≥**768**px **且** 高≥600px（iPad 全方向桌面布局；iPhone 全方向移动布局，横屏 ~430px 高由高度条件拦住不误入）；触控微调沿用 `(hover:none) and (pointer:coarse)` 既有媒体块。**2026-11-28 裁决（票 16）**：原 900px 与本行「iPad 全方向桌面」矛盾——iPad Air/mini 10.9/Pro 11 竖屏仅 820/768/834pt 宽，用户确认改 768（各 iPad 型号竖屏宽度最小值）后全 iPad 全方向桌面成立 |
| D8 | iPhone 菜单收纳=紧凑顶条+汉堡全屏抽屉 | 顶部窄条 + 汉堡展开全屏菜单抽屉（复用 MENUS 与 dropdown 渲染）；桌面专属项（隐藏到托盘/退出）在移动菜单隐藏，后端 `hide_to_tray`/`exit_app` 加 iOS no-op 分支（命令注册保持两端一致） |
| D9 | 触屏阅读手势=合并方案 | 中央点按=自动滚屏开/停（ReadBook 灵魂；手指滑动期间自动滚屏挂起、松手恢复）；页模式下左/右 1/3 点按=翻/上翻；横滑≈60px=上/下一个文件；长按≈500ms（位移阈值，空选区）+ 原生 `contextmenu` 双通道=上下文菜单；沉浸模式入口移到工具栏/菜单按钮 |
| D10 | 最低 iOS 16.0 | 部署目标 16.0（project.yml/Podfile/pbxproj 三处一致，改目标须同改三处）；identifier 沿用 `com.zhuangbin.read4ever`；iOS 图标已生成可复用；模拟器为主验证，真机签名入口按个人免费 Apple ID 预留。Info.plist 含 ATS 例外（NSAllowsArbitraryLoads，dev 模式 http 加载所需）——**Phase 6 上架前须回收收紧** |
| D11 | 插件查看器触屏手势补齐 | 图片查看器加双指捏合缩放 + 双击切换适应；音频播放列表改长按 + pointer 拖动重排（HTML5 DnD 在 WKWebView 触屏不可靠）；视频已 playsinline + 触屏 CSS 覆盖，零改动 |
| D12 | 屏幕常亮 iOS 落地 | `wake.rs` 加 iOS 分支：objc2-ui-kit（Cargo 以 `cfg(target_os = "ios")` 门控引入）设 `UIApplication.idleTimerDisabled`，经 `run_on_main_thread`；前端 invoke 契约零改动——后端可加 `AppHandle`/`State` 注入参数（票 11 实测 `#[tauri::command]` 参数不能加 `#[cfg]`：宏展开早于 cfg 求值，按裁剪前参数个数生成包装必炸），真机验证在 Phase 5 |

## 4. 实施阶段

### Phase 1 — 窄切片：iOS 编译通过 + 模拟器跑通 + 打开一个文件

**Rust：**

1. `src-tauri/Cargo.toml`：`trash` 移入既有桌面三平台门控表（`cfg(any(linux, macos, windows))` 长格式，与 keepawake/single-instance 同表；wake.rs 约定不用 cfg(desktop)，也不采用官方 `cfg(not(android|ios))` 写法）；新增 iOS 门控表 `cfg(target_os = "ios")` 引 objc2-ui-kit（D12）；`tray-icon` 无需处理（§2 纠错二）；opener/fs 依赖已移除（D5 已完成，跳过）
2. `src-tauri/src/lib.rs`：托盘/菜单 use 与 setup 构建按桌面三平台长格式门控（与 Cargo 门控严格一致）；`on_window_event` 的 CloseRequested→隐藏到托盘同门控
3. `src-tauri/src/commands.rs`：`hide_to_tray`/`exit_app` 体加平台门控（iOS no-op；注册保持无条件，两端命令表一致）；`trash_path` 移动端正式实现（D6）；`uninstall_plugin` 移动端直接 `fs::remove_dir_all`；**新增 `get_platform()` 命令**（platform/desktop/mobile/documentsDir，前端唯一平台事实来源）
4. `src-tauri/capabilities/default.json`：删 `opener:default`、`fs:default`（已完成）

**前端：**

5. 新 `src/platform.ts`（~40 行）：`detectPlatform()`（UA 兜底 + invoke get_platform），设 `body.classList`；含 `stripFileScheme()`（iOS picker 返回 `file://` 前缀）
6. `src/api.ts`：picker 结果过 `stripFileScheme`
7. `src/app.ts`：`boot()` 首行 `await detectPlatform()`；移动端跳过 `initDragDrop()`；`hideToTray`/`exitApp` 桌面门控
8. `src/shortcut.ts`：`T`/Ctrl+Q 桌面门控
9. `index.html` viewport 加 `viewport-fit=cover`；`src/styles.css` 菜单栏/工具栏/状态栏加 `env(safe-area-inset-*)`
10. `package.json` 加 `ios:dev`/`ios:build`/`ios:open` scripts

**Mac 一次性操作**：`rustup target add aarch64-apple-ios-sim`（真机 target Phase 5 再装）→ `npm run tauri ios init` → Info.plist：部署目标 16.0（D10）、`UIFileSharingEnabled=true`、`LSSupportsOpeningDocumentsInPlace=true` + `CFBundleDocumentTypes`（文本/zip/epub——D2 通道二的原地声明提前到本阶段，事件管线在 Phase 2）、显示名 Read4Ever、方向支持 → 安装 iOS 模拟器 runtime（数 GB 下载，执行前单独征询）→ 模拟器 `ios dev`。`.gitignore` 提交 `gen/apple` 但排除 `xcuserdata/`、`*.xcuserstate`、`build/`、`DerivedData/`

**验证**：Linux `cargo check --target aarch64-apple-ios-sim`（无需 Xcode 的最便宜门禁）+ `cargo test` + `npm run build` + 浏览器 mock + 桌面 `tauri dev` 回归；Mac 模拟器拖入样例 zip → 打开 → GB18030 正确解码。

**内嵌 4 个 30 分钟 spike**：(a) iOS `open()` 返回串确切格式；(b) `.rbplugin` 经 Caches 副本能否被 Rust 直读；(c) `save()` 选"我的 iPhone"目标是否可写；(d) 扩展名过滤器在 iOS UTType 下是否生效。

### Phase 2 — 文件模型重构：书库相对路径 + 双通道

1. 新 `src-tauri/src/pathmap.rs`：`stored_from`/`abs_from`（base=None 恒等）+ `mobile_base()`（iOS/Android 取 `Documents/Read4Ever`，桌面 None）+ 单测 `tests/pathmap.rs`
2. `commands.rs` 14 个路径命令机械接线（入参 `to_abs`、出参 `to_stored`）：open/read/save/edit/find/list/trash/move/rename/make_dir；`read_zip_entry` 的 `"zip::entry"` 组合串用存储路径构建 → 历史/书签跨容器路径变化可回放
3. 新增 `import_files(paths, dest) -> Vec<String>`：拷入 `Documents/Read4Ever/<dest|Inbox>/`（沿用现有 `unique_child` 命名）；配套 `get_library_dir()`
4. 前端：移动端"打开文件" = pick → `importFiles` → `openPath`；`src/folder.ts` `pickFolder()` 移动端直接 `setRoot(getLibraryDir())`（侧栏 `list_dir` 全在沙盒内，目录树照常；目录级访问需求由书库目录 + 原地文件列表承担，ADR 0002）；`src/plugins/loader.ts` 按 spike(b) 结果先导入再装；`app.ts` 加 `visibilitychange`→持久化（iOS 不保证 beforeunload）
4b. 原地通道（D2 通道二）：`RunEvent::Opened` 收 URL → `NSURL bookmarkData` 落授权凭据（objc2-foundation，存 `bookmarks.dat`）→ 以原路径 `openPath`；吃路径命令读原地文件前 start accessing、读毕释放；凭据失效（文件被移走/删除）显式报错并提示从历史清除；文件夹栏移动端补「原地文件」列表，与书库目录并列
5. `mock_backend.ts` 增量实现三个新命令；`AGENTS.md` 补"路径是不透明令牌、TS 不得拼路径"规则

**验证**：Linux `cargo test`；桌面会话 diff——`read4ever.json` 中路径与改造前逐字节同形（恒等映射实证）；模拟器导入→杀进程重装→恢复上次阅读位置；"上/下一个文件"遍历导入副本；`.rbplugin` 端到端安装；Files.app「用 Read4Ever 打开」→ 杀进程 → 凭授权凭据恢复。

**验收记录（2026-11-27 晚，iOS 26.3.1 模拟器，全绿项）**：导入→杀进程→重启恢复 ✅——恢复走 tab 存档、**书库相对令牌**、激活下标正确（pathmap 设计实证）；`.rbplugin` 端到端安装 ✅——pick→导入 `Read4Ever/Inbox/`（22225 字节与源包一致）→解包 `plugins/markdown-viewer/`（main.js+manifest.json）→blob 加载→接管 `.md` 打开全通。「Files.app 用 Read4Ever 打开→凭授权凭据恢复」待 4b 建设（本就属 4b）。附带记录（非 blocker）：插件文件不入 `history[]`（upsertHistory 仅文本装载路径，桌面/移动同行为，双轨制=历史面板记文本史、启动恢复走 tab 存档 f8729dc；插件是否入历史待产品裁决）；markdown-viewer 不持久化滚动进度（PDF/EPUB 经 pluginSettings 自存，markdown 未做）；「上/下一个文件」遍历导入副本未专项回归。

**4b 验收记录（2026-11-27 票 15 落地）**：`inplace.rs` 纯函数核 6 单测宿主全绿（原地判定/Opened 三分类/凭据表落盘往返/覆盖与清除/损坏兜底/失效文案锁定「从历史清除」且不出现内部术语）；iOS 门禁 `cargo check --target aarch64-ios-sim` 0 警告 0 错误（objc2-foundation 0.3 同源引入）；浏览器 mock 13 项验收全绿（`scripts/verify/verify_inplace.py`：移动端原地区显隐/拖入注册/记录跨刷新/行点击/清除记录/桌面隐藏）+ 既有回归全绿（tab_menu 15、drag_sysopen 13）；`openExternalPaths` 补面板即时刷新。已落地项：Opened 分流（书库内直通存储化/投递副本导入/沙盒外落凭据 bookmark：WithSecurityScope 创建+解析+start/stop accessing 配对守卫，凭据缺失/解析失效统一显式报错）、7 个吃路径命令 + stream 协议接线守卫（守卫跨 await：NSURL 已标记 Send+Sync）、`list_inplace_files`/`forget_inplace_file` 命令、folder 移动端「📍 原地文件」区、Info.plist UTI 补声明（.md + .rbplugin 自定义 UTI，§2 矩阵遗留归此收口）。待模拟器/真机复核（需人工操作文件 App）：「Files.app 打开→杀进程→凭凭据恢复」端到端、凭据失效路径报错文案实测、.md/.rbplugin 拖入投递矩阵回归、bookmarks.dat 跨启动解析实测。

### Phase 3 — 移动阅读 UX 适配（大头在 CSS）

1. `src/styles.css` 移动媒体查询块：隐藏 `#menu-bar`；工具栏精简；右面板/文件夹侧栏改全屏 overlay；输入框 ≥16px（防 iOS 聚焦缩放）；`overscroll-behavior: contain`
2. 新 `src/touch.ts`（按 D9 实现手势全集）：中央点按=自动滚屏开/停（滑动期间挂起、`touchend` 恢复）；页模式下左/右 1/3 点按翻页（`reader.pageUp/pageDown`）；横滑 ~60px 上/下一个文件；长按 ≈500ms（位移阈值）+ 原生 `contextmenu` 双通道弹现有上下文菜单；选区非空或目标在面板内时忽略；仅 `platform.isTouch` 挂载
3. 沉浸/全屏零新增——统一走 `fullscreen.ts` 公共模块（D4，触屏 CSS 沉浸降级已内置）
4. `menubar.ts`（D8）：紧凑顶条 + 汉堡按钮 → 全屏菜单抽屉（复用现有 MENUS 与 dropdown 渲染，抽屉为全屏 overlay）；桌面专属项按平台隐藏
5. `panels.ts`/`folder.ts`：触屏跳过面板拖拽缩放、面板外点击关闭；`reader.ts` 欢迎文案按平台；`themes.ts` 字体栈追加 `-apple-system` 兜底（SimSun→Songti SC 已覆盖 iOS；仿宋/黑体 iOS 无对应字体，回落 serif/sans-serif 属已知取舍）
6. 插件查看器手势（D11）：图片查看器双指捏合缩放 + 双击切换适应；音频播放列表长按 + pointer 拖动重排；`initPanelResize` 触屏命中区加宽 + `touch-action:none`（iPad 保留拖宽）

**落地记录（2026-11-28 票 18）**：图片查看器触屏手势挂 stage（仅 `platform.isTouch`）：双指捏合以双指中点为焦点走 `zoomAt`（从适应窗口进入时以当前显示倍率为种子，不跳原始大小；自动滚屏挂起与滚轮缩放同语义）；双击在「适应窗口 ↔ 当前倍率 ×2（焦点=点按处）」间切换；CSS `body.platform-touch .imgv-stage { touch-action: pan-x pan-y }`——单指原生滚屏、双指/双击归手势。音频播放列表长按 ≈500ms（位移阈值 10px 让路原生滚动）+ 拖动重排（纯函数核 `src/drag_reorder.ts`：行中点插入位 + dropTo 最终下标口径对齐桌面 HTML5 DnD；落点指示线、列表边缘自动滚动、越界钳位；touchcancel/第二指/控件按住不武装；提交吃合成 click 防误播）；目录队列只读不变。面板拖宽 `body.platform-touch` 下手柄 7px→22px + `touch-action:none`（手机移动块 display:none 票 16 口径保持）；`initPanelResize` 的 `setPointerCapture` 加失效防御（触屏有隐式捕获，鼠标路径不变）。验证：新增 `scripts/verify/verify_plugin_touch_gestures.py` 27 项全绿（iPad 834×1194 桌面布局 + 桌面 + 手机三上下文）、既有 8 验收脚本回归全绿、`npm run build` 绿；模拟器/真机原生手感（捏合插值、长按系统标注抑制实测）待人工复核。

**范围冻结**：多标签页、媒体坞、设置中心等 2026-11-06 复审后桌面新增功能随共享前端带入、保证可用，本阶段不做其触屏专项适配（后续另立方案）。

**验证**：Linux 浏览器设备模拟为主调试场；桌面 `tauri dev` 默认尺寸像素级不变；模拟器（iPhone 15 Pro 刘凹屏）单手操作全链路 + 安全区正确。

### Phase 4 — 文件 App 集成、导出

1. Info.plist 补 `ITSAppUsesNonExemptEncryption=false`，并按 spike 实测微调文档类型（主体已在 Phase 1）
2. 移动端"另存为"按 spike(c)：优先 dialog `save()`，兜底写 `Exports/` + "可在『文件』App 查看"提示
3. README/AGENTS.md 补移动文件模型与 Mac 工作流（图标已随 init 从 `icons/ios/` 生成，如需更换走 `npm run tauri icon`）

**验证**：模拟器"文件"App 可见书库；AirDrop 投 txt 可见；另存为产物可达；SMB NAS 播放/seek（S6）；桌面 `tauri build` 产物不变。

**落地记录（2026-11-29 票 19）**：Info.plist 补 `ITSAppUsesNonExemptEncryption=false`（plist lint 过）；文档类型不再动——票 15 已按拖入矩阵精确声明（txt/zip/epub/md/rbplugin），spike d UTType 过滤回归已过。移动端另存为按 S2 **兜底转正**落地：不调 dialog `save()`（插件源码核实 iOS 侧 `saveFileDialog` 起 `UIDocumentPickerViewController(.exportToService)`，面板不出现则 invoke 永不 resolve——「优先 save()」在实测平台上等价于挂死）；新命令 `export_text_file` 走纯函数核 `export_text_to_library`（与 `import_into_library` 并肩：`Exports/` 自动建目录、unique_child 重名编号、文件名拒绝空/分隔符/穿越、编码经 encode_text 落盘），返回库根相对存储令牌，桌面无书库显式报错；前端 `pickSaveAs` 按 `isMobile()` 分流，toast 文案「已导出到书库 Exports/，可在「文件」App 查看」。README 功能表补「移动端文件 App 集成与导出」行 + Mac 工作流段；验证：导出核 4 单测（落位/编号/非法名/GB18030 字节按 iconv 字面量）宿主全绿、cargo test 61 全绿、iOS 门禁 0 警告 0 错误、npm run build 绿、新增 `scripts/verify/verify_files_app_export.py` 13 项全绿（移动端：导出落 Exports/令牌可解析/内容与阅读区原文一致/重名编号/书库树 Exports 可见可达/点行打开；桌面：dialog 原路径 toast 不变/不写 Exports）+ 既有 9 验收脚本回归全绿。待模拟器人工复核：文件 App 可见书库、AirDrop 投 txt 可见、Exports 产物在文件 App 可达。

### Phase 5 — 真机、签名、生命周期硬化

1. Xcode（`ios dev --open`）签名 Team = 个人 Apple ID（bundle id 不变；7 天过期/3 app 上限/无 iCloud）
2. 真机 dev：`npm run tauri ios dev --host --force-ip-prompt`（vite 已接 `TAURI_DEV_HOST`），同意本地网络权限并重启一次
3. 生命周期：后台/杀进程/锁屏各 10 轮，滚动位置与阅读秒数存活
4. 常亮真机验证（D12）：自动滚屏与音视频播放期间不自动锁屏
5. 性能 sanity：最大样例章节在 WKWebView 滚动流畅；若卡顿则记录为后续分块渲染任务

### Phase 6（可选，后期）— App Store 准备

付费开发者账号 → App Store Connect → `tauri ios build` IPA → Transporter/TestFlight；`csp` 保持 `null`（若收紧必须放行 wry 自定义协议 + `script-src 'self' blob:`——插件加载器 blob ESM）；截图与隐私清单（无追踪，不需要）。

## 5. Mac ↔ Linux 协作

| Linux（开发） | Mac（构建） |
|---|---|
| 全部代码编辑、`cargo check [--target aarch64-apple-ios-sim]`、`cargo test`、`npm run build`、浏览器 mock/移动布局调试 | `npm install`、rustup targets、一次性 `tauri ios init`、`ios dev`/`--open`、签名、`tauri icon`、`ios build` |

**同步工具必须排除**：`src-tauri/target/`、`node_modules/`、`gen/apple/**/xcuserdata/`、`*.xcuserstate`、`gen/apple/{build,DerivedData}/`（跨机同步平台二进制会互相污染）；`Cargo.lock`/`package-lock.json` 正常提交。

## 6. 验证与风险（spike）

- **S1** picker 返回的 Caches 副本 Rust 可读性 → ~~2026-11-27 结论：不可验证（picker 目录导航失效）~~ → runtime 升级后 picker 已可用（见 §2），但票 14 已按**导入路线**落地，本 spike 原问题不再需要验证；`fileAccessMode` 一说作废维持
- **S2** `save()` iOS 写回语义 → **2026-11-27 结论：系统面板不出现**，Phase 4 兜底转正（写 `Exports/` + 提示「文件 App 可见」）→ **2026-11-29 票 19 落地**（插件源码核实：面板不出现时 iOS 侧 invoke 永不 resolve，`save()` 优先会挂死，故移动端不碰 save() 直接导出，桌面不变）
- **S3** WKWebView 内 blob-URL 动态 `import()`（`.rbplugin` 加载器）→ **2026-11-27 晚模拟器实测通过**：markdown-viewer 经 picker 安装后 blob 加载成功、接管 `.md` 打开正常（改动收敛在 `src/plugins/loader.ts` 的预案不需要）；拖入 `.rbplugin` 安装另受 UTType 未声明所阻（见 §2 矩阵），归 4b 精确声明后接通
- **S6 SMB 视频流式**：模拟器连真实 NAS 播放/seek，验证 WKWebView 媒体元素经 WKURLSchemeHandler 发起的 Range 请求得到 206/Content-Range 正确响应（注意 AVPlayer 的探测区间与 seek 任务取消语义）；降级预案：异常平台 `streamUrlFor` 返回 null 回退整读（受 1 GB 上限），大文件引导「缓存到本地」。桌面已实现零新增依赖。**2026-11-29 票 19 盘点**：协议语义已有单测矩阵（206/封顶/中段/后缀/416/404/zip 存储-压缩/SMB 分支）；serve_smb 每笔请求打 `[stream]` 观测日志（range/状态/用时，dev 终端可见）供 NAS 实测判读；降级链前端齐备（`streamFailed` 会话内回退整读 → 远程 >1GB 显式报错引导「缓存到本地」）——**代码侧无欠账，NAS 实测待模拟器人工复核**（步骤：SMB 面板连 NAS → 开大视频 → 终端看 `[stream]` 日志 206 与 Range 区间、拖进度条看 seek 区间命中）
- 软风险：小屏键盘遮挡查找栏（visualViewport 兜底）、~~UTType 过滤器可能不生效（S1 连累无从验证）~~（2026-11-27 晚已回归：picker 过滤正常，spike d ✅；拖入侧按精确类型过滤见 §2 矩阵）、老设备大文本渲染、7 天重签节奏、**Intel 模拟器 26.3.1 偶发转场崩溃**（见 §2 毛刺备注，影响的是系统 App/picker 助手，暂未波及本应用）

## 7. 不改动清单（桌面回归保护）

- `zipfile.rs` 容错读取器及其"禁 by_index/整读"规则；zip crate 保持 dev-only
- `store.rs` serde 形状/camelCase/`#[serde(default)]` 规则与 `types.ts` 镜像；本方案 **read4ever.json 零新增字段**（授权凭据持久化用独立文件 `bookmarks.dat`，不经 store serde）
- `openPath`/`"zip::entry"` 组合路径契约；`reader.ts` 引擎语义只加外部触摸触发
- 桌面对话框语义与拖拽导入；面板 margin CSS 变量机制与无过渡规则；`mock_backend.ts` 契约只增量扩展
- 每阶段收尾必查：桌面 `tauri dev` 默认尺寸视觉与行为不变

## 8. 端到端验证清单（最终）

1. Linux：`cargo check`/`cargo check --target aarch64-apple-ios-sim`/`cargo test`/`npm run build` 全绿；浏览器 mock 正常
2. 桌面回归：打开/书签/历史/托盘/快捷键/面板缩放与改造前一致
3. 模拟器（runtime 先行安装）：导入→阅读→恢复→插件安装→另存为→删除全链路；Files.app 原地打开→杀进程→凭授权凭据恢复；SMB NAS 播放/seek（S6）
4. 真机：完整读一章 GB18030 zip，后台返回位置保持，飞行模式可用，自动滚屏/播放期间不自动锁屏（D12）
