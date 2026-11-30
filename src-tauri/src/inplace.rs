/*! 原地通道与授权凭据（票 15，spec《iOS移植方案》§3 D2 通道二 / §4 Phase 2 4b / ADR 0002）。
 *
 * Files.app「用 Read4Ever 打开」收原文件 URL（RunEvent::Opened），不拷贝：
 * 落 security-scoped bookmark 到独立凭据文件 bookmarks.dat（read4ever.json
 * 零新增字段），以原路径 openPath；重启后吃路径命令读原地文件前凭凭据
 * start accessing、读毕释放。凭据失效显式报错并提示从历史清除，不静默吞掉。
 *
 * 投递副本（拖入落在 Documents/Inbox 等容器内临时区）不落凭据：导入库
 * 开副本（票 14 路线，容器重装免疫）；书库内文件直通不导入不凭据。
 *
 * 纯函数核宿主可测（先例：commands::import_into_library）；NSURL bookmark
 * 创建/解析与 start/stop accessing 为 iOS 专属，宿主不可测，ios-sim 门禁 +
 * 模拟器验收兜底。桌面 acquire_in 恒空守卫，零成本。
 * 纯核的生产调用方全在 iOS 分支：非 iOS 非 test 构建下逐项 cfg_attr
 * 放行 dead_code（先例：sysopen::paths_from_urls）。
 */

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[cfg(target_os = "ios")]
use base64::engine::general_purpose::STANDARD as BASE64;
#[cfg(target_os = "ios")]
use base64::Engine as _;
#[cfg(target_os = "ios")]
use objc2::rc::Retained;
#[cfg(target_os = "ios")]
use objc2_foundation::{
    NSData, NSURL, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions, NSString,
};
#[cfg(target_os = "ios")]
use tauri::Manager;

/// 凭据文件名（read4ever.json 旁，独立落盘不经 store serde，ADR 0002）
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub const BOOKMARKS_FILE: &str = "bookmarks.dat";

/// 凭据失效的统一报错（open/读字节/find 邻接/stream 协议 404 响应体等
/// 共用）：显式报错不静默（AC），并指引从历史面板清除记录；界面文案
/// 不出现内部术语「授权凭据」（GLOSSARY）
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub const ERR_CREDENTIAL_INVALID: &str =
    "原地文件已无法访问（可能已被移动、删除或系统收回访问权），请从历史面板清除该记录";

/// 凭据表：原地路径 → base64(security-scoped bookmark 数据)。
/// BTreeMap 保证落盘字节稳定（重启往返可 diff）；路径键与历史/存档里的
/// 原地路径完全同形（sysopen 提交的原样绝对路径）
#[derive(Serialize, Deserialize, Default, Clone, PartialEq, Debug)]
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub struct BookmarkTable {
    entries: BTreeMap<String, String>,
}

#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
impl BookmarkTable {
    pub fn get(&self, path: &str) -> Option<&str> {
        self.entries.get(path).map(String::as_str)
    }

    /// 记录/刷新凭据（重复打开同一原地文件覆盖旧值）
    pub fn insert(&mut self, path: &str, bookmark_b64: &str) {
        self.entries.insert(path.to_string(), bookmark_b64.to_string());
    }

    /// 清除凭据记录（原地文件失效后手动清除）。返回是否确有记录
    pub fn forget(&mut self, path: &str) -> bool {
        self.entries.remove(path).is_some()
    }

    /// 全部原地路径（BTreeMap 序，列表展示稳定）
    pub fn paths(&self) -> Vec<String> {
        self.entries.keys().cloned().collect()
    }

    /// 落盘（app_data_dir 下 bookmarks.dat）
    pub fn save(&self, file: &Path) -> std::io::Result<()> {
        let json = serde_json::to_vec(self).map_err(std::io::Error::other)?;
        std::fs::write(file, json)
    }

    /// 读取凭据表：文件缺失或损坏一律空表（凭据可随时经重新打开重建，
    /// 不值得为坏文件阻塞启动）
    pub fn load(file: &Path) -> BookmarkTable {
        std::fs::read(file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }
}

/// 是否原地路径（iOS 用）：绝对路径且不在书库根下。base=None 恒否
/// （桌面无原地概念，守卫零成本；iOS 下 Documents 解析失败时由调用方
/// 按 Some(mobile_base()) 为 None 的退化分支另行处理）
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
fn is_inplace_path(base: Option<&Path>, abs: &str) -> bool {
    let Some(base) = base else { return false };
    let p = Path::new(abs);
    p.is_absolute() && !p.starts_with(base)
}

/// RunEvent::Opened 路径三分类（submit 管线接线用）
#[derive(Debug, PartialEq, Eq)]
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub enum OpenedKind {
    /// 书库内文件（绝对路径或存储令牌）：直通 openPath，不导入不凭据
    Library,
    /// 容器内非书库文件（系统投递 Documents/Inbox、文件 App 放进
    /// Documents 的文件）：导入书库开副本，不凭据（容器内路径不稳）
    Delivered,
    /// 沙盒外原文件：落凭据原地打开
    InPlace,
}

/// 系统打开请求路径分类：书库根内直通；容器内（Documents 下）按投递副本
/// 导入（拖入投递落 Documents/Inbox，票 14「拖入→导入」动机实证——绝对
/// 容器路径跨重装即死）；沙盒外原地凭据。base=None（Documents 解析失败）
/// 按投递处理：导入管线随后给出书库不可用的显式报错
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub fn classify_opened(base: Option<&Path>, path: &str) -> OpenedKind {
    let Some(base) = base else {
        return OpenedKind::Delivered;
    };
    let p = Path::new(path);
    if p.starts_with(base) || !p.is_absolute() {
        return OpenedKind::Library;
    }
    // Documents 目录 = 书库根的父目录（mobile_base 同源推导）：容器内
    // Documents 下的（含系统投递 Inbox、文件 App 放入的文件）按投递副本；
    // Documents 之外（Caches/tmp/Library 等）才是真正的沙盒外原地
    let documents = base.parent();
    match documents {
        Some(d) if p.starts_with(d) => OpenedKind::Delivered,
        _ => OpenedKind::InPlace,
    }
}

/* ========== 访问守卫（全平台编译；iOS 之外恒空守卫零成本） ========== */

/// 原地访问守卫：acquire_in 成功拿到时持有已 start accessing 的 NSURL，
/// drop 时 stop accessing（每次 start 必须配对一次 stop）。非原地路径
/// （书库内/桌面）返回空守卫。NSURL 已被 objc2-foundation 标记
/// Send+Sync，守卫可跨 await 持有（async 命令接线的前提）
pub struct ScopeGuard {
    #[cfg(target_os = "ios")]
    url: Option<Retained<NSURL>>,
    #[cfg(not(target_os = "ios"))]
    _private: (),
}

impl ScopeGuard {
    /// 非原地路径的空守卫（stream 侧无 AppHandle 分支用）
    pub fn none() -> Self {
        Self {
            #[cfg(target_os = "ios")]
            url: None,
            #[cfg(not(target_os = "ios"))]
            _private: (),
        }
    }
}

#[cfg(target_os = "ios")]
impl Drop for ScopeGuard {
    fn drop(&mut self) {
        if let Some(url) = self.url.take() {
            // SAFETY: startAccessing 的配对释放；ObjC 方法文档声明线程安全
            unsafe { url.stopAccessingSecurityScopedResource() };
        }
    }
}

/// 吃路径命令的统一入口：原地路径凭 bookmarks.dat 还原凭据并 start
/// accessing，读毕随守卫 drop 释放。书库内路径/桌面返回空守卫。
/// 凭据缺失或解析失败一律 Err(ERR_CREDENTIAL_INVALID)（显式报错不静默）
pub fn acquire_in<R: tauri::Runtime>(app: &tauri::AppHandle<R>, abs: &str) -> Result<ScopeGuard, String> {
    #[cfg(target_os = "ios")]
    {
        if !is_inplace_for(app, abs) {
            return Ok(ScopeGuard::none());
        }
        let table = BookmarkTable::load(&dat_path(app)?);
        let Some(b64) = table.get(abs) else {
            return Err(ERR_CREDENTIAL_INVALID.into());
        };
        let bytes = BASE64
            .decode(b64)
            .map_err(|_| ERR_CREDENTIAL_INVALID.to_string())?;
        let bm_data = unsafe { NSData::dataWithBytes_length(bytes.as_ptr().cast(), bytes.len()) };
        let url = unsafe { NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
            &bm_data,
            NSURLBookmarkResolutionOptions::WithSecurityScope,
            None,
            std::ptr::null_mut(),
        )}
        .map_err(|_| ERR_CREDENTIAL_INVALID.to_string())?;
        let started = unsafe { url.startAccessingSecurityScopedResource() };
        if !started {
            return Err(ERR_CREDENTIAL_INVALID.into());
        }
        Ok(ScopeGuard { url: Some(url) })
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, abs);
        Ok(ScopeGuard::none())
    }
}

/// 原地判定（acquire/find 邻接共用）：书库基拿得到时按 is_inplace_path；
/// 拿不到（Documents 解析失败的退化态）时绝对路径一律按原地尽力还原
#[cfg(target_os = "ios")]
pub(crate) fn is_inplace_for<R: tauri::Runtime>(app: &tauri::AppHandle<R>, abs: &str) -> bool {
    match crate::pathmap::mobile_base(app) {
        Some(base) => is_inplace_path(Some(&base), abs),
        None => Path::new(abs).is_absolute(),
    }
}

/// bookmarks.dat 落点（app_data_dir 旁，read4ever.json 零新增字段）
#[cfg(target_os = "ios")]
fn dat_path<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<std::path::PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join(BOOKMARKS_FILE))
        .map_err(|e| format!("无法定位数据目录: {}", e))
}

/* ========== 系统打开事件分流（iOS；sysopen::on_run_event 调用） ========== */

/// bookmark 创建失败（卷不支持等）时的会话兜底：持有事件交付 URL 的
/// 访问权至进程结束，本次会话仍可读；跨启动恢复不可用属可接受的降级
#[cfg(target_os = "ios")]
static SESSION_GUARDS: std::sync::Mutex<Vec<ScopeGuard>> = std::sync::Mutex::new(Vec::new());

/// RunEvent::Opened 原地管线：分类 → 书库内直通（存储化）/ 投递副本导入
/// 库 / 沙盒外落凭据，随后按既有系统打开请求接缝提交给前端。创建凭据
/// 失败仍提交原路径（会话兜底让本次可读，跨启动恢复自然显式报错）
#[cfg(target_os = "ios")]
pub fn handle_opened(app: &tauri::AppHandle, urls: &[tauri::Url]) {
    let base = crate::pathmap::mobile_base(app);
    let mut out: Vec<String> = Vec::new();
    for path in crate::sysopen::paths_from_urls(urls) {
        match classify_opened(base.as_deref(), &path) {
            OpenedKind::Library => out.push(crate::pathmap::stored_in(app, &path)),
            OpenedKind::Delivered => out.push(import_delivered(app, base.as_deref(), &path)),
            OpenedKind::InPlace => out.push(remember_inplace(app, &path)),
        }
    }
    crate::sysopen::submit(app, out);
}

/// 投递副本导入书库（缺省 Inbox/），返回导入落点的存储令牌；导入失败
/// （书库不可用等）提交原路径降级——容器内路径本就本会话可读
#[cfg(target_os = "ios")]
fn import_delivered(app: &tauri::AppHandle, base: Option<&Path>, path: &str) -> String {
    let Some(base) = base else {
        return path.to_string();
    };
    match crate::commands::import_into_library(base, &[Path::new(path)], None) {
        Ok(imported) => imported
            .first()
            .map(|p| crate::pathmap::stored_in(app, &p.to_string_lossy()))
            .unwrap_or_else(|| path.to_string()),
        Err(_) => path.to_string(),
    }
}

/// 原地文件落 security-scoped bookmark 并入表（重复打开覆盖刷新），
/// 返回提交给前端的原路径。创建/落盘任一失败显式 start 后持会话兜底
/// （start/stop 必须配对：入池的守卫都已启动；本次可读，跨启动恢复自然
/// 显式报错）
#[cfg(target_os = "ios")]
fn remember_inplace(app: &tauri::AppHandle, path: &str) -> String {
    let ns_path = NSString::from_str(path);
    let url = NSURL::fileURLWithPath(&ns_path);
    let stored = (|| -> Result<(), String> {
        let dat = dat_path(app)?;
        let data = url.bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
            NSURLBookmarkCreationOptions::WithSecurityScope,
            None,
            None,
        )
        .map_err(|e| format!("无法建立原地访问授权: {}", e.localizedDescription()))?;
        let bytes = data.to_vec();
        let mut table = BookmarkTable::load(&dat);
        table.insert(path, &BASE64.encode(bytes));
        // Err 不上界面（会话兜底后正常提交），文案保持中性并避开内部术语
        table.save(&dat).map_err(|e| format!("原地访问记录写入失败: {}", e))?;
        Ok(())
    })();
    if stored.is_err() {
        let started = unsafe { url.startAccessingSecurityScopedResource() };
        if started {
            SESSION_GUARDS
                .lock()
                .unwrap()
                .push(ScopeGuard { url: Some(url) });
        }
    }
    path.to_string()
}

/// 原地路径全表（list_inplace_files 数据源）；非 iOS 恒空
pub fn table_paths<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Vec<String> {
    #[cfg(target_os = "ios")]
    {
        dat_path(app)
            .map(|p| BookmarkTable::load(&p).paths())
            .unwrap_or_default()
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = app;
        Vec::new()
    }
}

/// 清除单条原地记录（文件失效后手动清），返回是否确有记录；非 iOS 恒否
pub fn forget<R: tauri::Runtime>(app: &tauri::AppHandle<R>, path: &str) -> bool {
    #[cfg(target_os = "ios")]
    {
        match dat_path(app) {
            Ok(p) => {
                let mut table = BookmarkTable::load(&p);
                let removed = table.forget(path);
                if removed {
                    let _ = table.save(&p);
                }
                removed
            }
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, path);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    /// Windows 的 is_absolute 要求盘符（POSIX 风格 /x 只算 rooted），POSIX
    /// 风格用例串在 Windows 下统一补 C: 成等价绝对路径（Windows 两种分隔
    /// 符都收）；其余平台原样
    fn abs(p: &str) -> String {
        if cfg!(windows) {
            format!("C:{}", p)
        } else {
            p.to_string()
        }
    }

    #[test]
    fn absolute_outside_library_is_inplace_but_library_and_desktop_are_not() {
        let base_str = abs("/container/Documents/Read4Ever");
        let base = std::path::Path::new(&base_str);
        assert!(is_inplace_path(Some(base), &abs("/private/var/mobile/Media/书.txt")));
        assert!(!is_inplace_path(Some(base), &abs("/container/Documents/Read4Ever/Inbox/书.txt")));
        assert!(!is_inplace_path(None, &abs("/anywhere/书.txt")), "桌面无原地概念，判定恒否");
    }

    #[test]
    fn opened_paths_classify_into_library_delivered_and_inplace() {
        let docs_str = abs("/container/Documents");
        let docs = std::path::Path::new(&docs_str);
        let base = docs.join("Read4Ever");
        // 书库内（含存储令牌形态的相对路径）：直通
        assert_eq!(classify_opened(Some(&base), &abs("/container/Documents/Read4Ever/网文/书.txt")), OpenedKind::Library);
        assert_eq!(classify_opened(Some(&base), "Inbox/书.txt"), OpenedKind::Library);
        // 容器内投递副本：系统投递目录 Documents/Inbox 与用户经文件 App 放进
        // Documents 的文件（UIFileSharing 可见）都导入库开副本
        assert_eq!(classify_opened(Some(&base), &abs("/container/Documents/Inbox/main.js.txt")), OpenedKind::Delivered);
        assert_eq!(classify_opened(Some(&base), &abs("/container/Documents/随手记.txt")), OpenedKind::Delivered);
        // 沙盒外：原地原文件
        assert_eq!(classify_opened(Some(&base), &abs("/private/var/mobile/Media/书.txt")), OpenedKind::InPlace);
        // Documents 解析失败：按投递处理，让导入管线给出书库不可用的显式报错
        assert_eq!(classify_opened(None, &abs("/private/var/mobile/Media/书.txt")), OpenedKind::Delivered);
    }

    #[test]
    fn bookmark_table_roundtrips_through_disk() {
        let dir = std::env::temp_dir().join(format!(
            "read4ever_inplace_test_{}",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let dat = dir.join(BOOKMARKS_FILE);
        // 缺失文件 → 空表（不 panic）
        assert!(BookmarkTable::load(&dat).paths().is_empty());

        let mut t = BookmarkTable::default();
        t.insert("/a/甲.txt", "QUJD");
        t.insert("/b/乙.txt", "REVG");
        t.save(&dat).unwrap();

        let reloaded = BookmarkTable::load(&dat);
        assert_eq!(reloaded, t);
        assert_eq!(reloaded.get("/a/甲.txt"), Some("QUJD"));
        assert_eq!(reloaded.paths(), vec!["/a/甲.txt".to_string(), "/b/乙.txt".to_string()]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reinsert_overwrites_and_forget_removes_only_target() {
        let mut t = BookmarkTable::default();
        t.insert("/a/甲.txt", "QUJD");
        t.insert("/b/乙.txt", "REVG");
        // 重复打开刷新凭据：同路径覆盖，另一条不动
        t.insert("/a/甲.txt", "WFla");
        assert_eq!(t.get("/a/甲.txt"), Some("WFla"));
        assert_eq!(t.get("/b/乙.txt"), Some("REVG"));
        // 清除只动目标；目标不存在时报告 false
        assert!(t.forget("/a/甲.txt"));
        assert!(!t.forget("/a/甲.txt"), "重复清除应报告无记录");
        assert!(t.get("/a/甲.txt").is_none());
        assert_eq!(t.get("/b/乙.txt"), Some("REVG"));
    }

    #[test]
    fn corrupt_bookmarks_file_loads_as_empty_table() {
        let dir = std::env::temp_dir().join(format!(
            "read4ever_inplace_corrupt_{}",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let dat = dir.join(BOOKMARKS_FILE);
        std::fs::write(&dat, b"\xff\xfe not json").unwrap();
        assert!(BookmarkTable::load(&dat).paths().is_empty(), "损坏凭据文件按空表兜底");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn credential_invalid_error_names_history_clearance() {
        // AC：凭据失效显式报错并提示从历史清除，不静默吞掉；
        // 界面文案不出现内部术语「授权凭据」（GLOSSARY）
        assert!(ERR_CREDENTIAL_INVALID.contains("从历史"));
        assert!(ERR_CREDENTIAL_INVALID.contains("无法访问"));
        assert!(!ERR_CREDENTIAL_INVALID.contains("凭据"));
    }
}
