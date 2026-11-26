# iOS 文件访问模型：双通道——书库导入拷贝 + Files.app 原地授权凭据

---
status: accepted（2026-11-06 修订，取代同日早先的「open-in-place + 授权凭据」单通道版本）
---

修订背景：tauri-plugin-dialog 在 iOS 的 `open()` 只把所选文件拷到 Caches（可被系统清除），拿不到原文件 URL，目录选择硬性不支持——纯 open-in-place 单通道不可行。定为双通道：日常「打开文件/选目录」走**导入管线**拷入沙盒书库（Documents/Read4Ever，pathmap 相对路径存储）；Files.app「用 Read4Ever 打开」走**原地**：tauri 2.12.5 的 `RunEvent::Opened` 收原文件 URL，不拷贝，授权凭据（security-scoped bookmark）持久化到独立文件 `bookmarks.dat`，重启后凭凭据还原访问权——原地大媒体不双份存储，且历史/书签/恢复上次阅读位置对原地文件跨启动成立。拒绝纯导入：原地大文件双份存储、修改不回写；拒绝纯 open-in-place：dialog 插件拿不到原 URL，需自写原生选择器，风险与工作量最大。

## Consequences

- `openPath` 路径族在 iOS 有两类成员：书库相对路径（pathmap 还原）与原地绝对路径（读前查 `bookmarks.dat` 还原凭据、start accessing，读毕释放）。
- read4ever.json schema 零新增字段；凭据持久化独立文件，不经 store serde。
- 凭据失效（原文件被移动/删除/系统回收授权）显式报错并提示从历史清除，不静默吞掉。
- iOS 无目录级授权（dialog `directory:true` 硬性不支持）：目录访问需求由「书库目录 + 原地文件列表」承担（见 GLOSSARY「书库」「原地文件」）。
- 桌面三平台恒等映射完全不变；iOS 门禁 `cargo check --target aarch64-apple-ios-sim` 继续有效。
