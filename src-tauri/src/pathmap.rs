/*! 路径间接层（票 13，spec《iOS移植方案》§3 D1 / §4 Phase 2 前两项）。
 *
 * 前端把路径当不透明令牌；Rust 侧吃/吐路径的命令统一过本层：
 * 入参 `abs_from` 还原、出参 `stored_from` 存储化（`abs_in`/`stored_in`
 * 为带 AppHandle 的一步封装，命令接线用）。
 *
 * 桌面 `mobile_base()` 恒为 None → 两函数均为恒等映射（零迁移零回归，
 * `read4ever.json` 与改造前逐字节同形）；iOS/Android 书库导入文件存
 * 相对 `Documents/Read4Ever/` 的路径（容器路径每次启动变化，相对路径
 * 免疫），原地文件等绝对路径原样存储（跨启动稳定）。
 *
 * zip 复合串「zip路径::条目名」不在本层拆装：前端 invoke 前已按「::」
 * 拆开分别传参，命令内部拼复合串（read_zip_entry 出参）时以存储化后的
 * zip 路径构建，保证历史/书签跨容器路径变化可回放。
 */
use std::path::{Path, PathBuf};

use tauri::AppHandle;
// app.path() 仅 iOS/Android 分支用（桌面 mobile_base 不触 tauri 路径解析）
#[cfg(any(target_os = "ios", target_os = "android"))]
use tauri::Manager;

/// 命令入参还原：存储路径 → 绝对路径（base=None 恒等；远程 scheme 与
/// 绝对路径原样放行）
pub fn abs_from(base: Option<&Path>, stored: &str) -> String {
    let Some(base) = base else {
        return stored.to_string();
    };
    if passthrough(stored) {
        return stored.to_string();
    }
    base.join(stored).to_string_lossy().into_owned()
}

/// 命令出参存储化：绝对路径 → 存储路径（base=None 恒等；书库内剥前缀
/// 为相对路径，书库外原样保留）。先试剥前缀再放行绝对路径：书库文件
/// 的绝对形态就在 base 之下，必须相对化以免疫容器路径变化
pub fn stored_from(base: Option<&Path>, abs: &str) -> String {
    let Some(base) = base else {
        return abs.to_string();
    };
    if is_remote_scheme(abs) {
        return abs.to_string();
    }
    match Path::new(abs).strip_prefix(base) {
        Ok(rel) => rel.to_string_lossy().into_owned(),
        // 不在书库根下（原地文件/已相对化的存储串）：原样保留
        Err(_) => abs.to_string(),
    }
}

/// 命令接线一步版：解析本应用书库基后还原（桌面恒等，零开销分支）
pub fn abs_in<R: tauri::Runtime>(app: &AppHandle<R>, stored: &str) -> String {
    abs_from(mobile_base(app).as_deref(), stored)
}

/// 命令接线一步版：解析本应用书库基后存储化
pub fn stored_in<R: tauri::Runtime>(app: &AppHandle<R>, abs: &str) -> String {
    stored_from(mobile_base(app).as_deref(), abs)
}

/// 移动端 Documents 解析失败的统一报错：导入命令与 stream 协议同因共用
/// （桌面不触发——桌面 base=None 是恒等映射的正常形态）
pub const ERR_LIBRARY_UNAVAILABLE: &str = "书库目录不可用（Documents 解析失败）";

/// smb:// 等远程 scheme 不是文件系统路径，不参与书库映射
fn is_remote_scheme(s: &str) -> bool {
    s.contains("://")
}

/// abs_from 的放行集：远程 scheme 与绝对路径（原地文件）
fn passthrough(s: &str) -> bool {
    is_remote_scheme(s) || Path::new(s).is_absolute()
}

/// `mobile_base` 的纯函数核（抽出来宿主可测）：Documents/ 下书库根
pub fn base_from_documents(documents_dir: Option<&Path>) -> Option<PathBuf> {
    documents_dir.map(|d| d.join("Read4Ever"))
}

/// 书库根：iOS/Android 取 `Documents/Read4Ever`，桌面 None（恒等映射，D1）。
/// Documents 解析失败按 None 兜底（退化恒等，导入管线另行显式报错）。
/// 泛型 Runtime：stream 协议注册处是 AppHandle<R> 非 AppHandle<Wry>
pub fn mobile_base<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        base_from_documents(app.path().document_dir().ok().as_deref())
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let _ = app;
        None
    }
}
