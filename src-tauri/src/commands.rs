use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};
// emit 仅托盘隐藏路径使用（桌面门控）
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use tauri::Emitter;

use crate::encoding::encode_text;
use crate::inplace;
use crate::pathmap;
use crate::plugin_pkg;
use crate::reorder::{looks_like_hard_lines, reorder_text};
use crate::seqfile::{find_next_file, find_prev_file};
use crate::smb;
use crate::store::{self, StoreData};
use crate::sysopen;
use crate::zipfile::{is_zip_file, read_text_file, read_zip_entry as read_zip_entry_inner};

/// 读取文件返回的结构
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub content: String,
    pub encoding: String,
    pub file_name: String,
    pub file_path: String,
    pub is_hard_lines: bool,
    /// 附加提示（如 SMB 离线兜底打开时说明内容可能过期）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// 打开文本文件（通过前端 dialog 拿到路径后调用）。
/// encoding 不为 None 时按指定编码解码（手动重新打开场景）。
#[tauri::command]
pub async fn open_text_file(
    app: AppHandle,
    path: String,
    encoding: Option<String>,
) -> Result<FileContent, String> {
    // smb 分发放在 is_zip_file 之前：File::open("smb://…") 的报错有误导性
    if smb::is_smb_path(&path) {
        return smb::open_text(&path, &smb_cache_dir(&app)?, encoding.as_deref()).await;
    }
    // 入参还原/出参存储化（pathmap：桌面恒等映射，路径逐字节不变）
    let path = pathmap::abs_in(&app, &path);
    // 原地文件凭据还原 + 访问守卫（票 15）：非原地路径空守卫零成本
    let _scope = inplace::acquire_in(&app, &path)?;
    if is_zip_file(&path) {
        return Err("这是一个 zip 文件，请使用 open_zip_file".into());
    }
    let (content, enc) = read_text_file(&path, encoding.as_deref())?;
    let file_name = PathBuf::from(&path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    let hard = looks_like_hard_lines(&content);
    Ok(FileContent {
        content,
        encoding: enc.to_string(),
        file_name,
        file_path: pathmap::stored_in(&app, &path),
        is_hard_lines: hard,
        note: None,
    })
}

/// 打开 zip，返回内部全部文件条目（类型过滤由前端按插件能力决定）。
/// natural=true 条目自然排序，false 保持包内原始顺序
#[tauri::command]
pub async fn open_zip_file(app: AppHandle, path: String, natural: bool) -> Result<Vec<String>, String> {
    if smb::is_smb_path(&path) {
        return smb::list_zip(&path, &smb_cache_dir(&app)?, natural).await;
    }
    let path = pathmap::abs_in(&app, &path);
    let _scope = inplace::acquire_in(&app, &path)?;
    crate::zipfile::list_zip_files(&path, natural).await
}

/// 读取磁盘文件原始字节（二进制插件用；前端 invoke 得到 ArrayBuffer）
#[tauri::command]
pub async fn read_file_bytes(app: AppHandle, path: String) -> Result<Response, String> {
    if smb::is_smb_path(&path) {
        let bytes = smb::read_all(&path).await?;
        return Ok(Response::new(bytes));
    }
    let path = pathmap::abs_in(&app, &path);
    let _scope = inplace::acquire_in(&app, &path)?;
    let bytes = fs::read(&path).map_err(|e| format!("读取文件失败: {}", e))?;
    Ok(Response::new(bytes))
}

/// 读取 zip 内条目原始字节（二进制插件用）
#[tauri::command]
pub async fn read_zip_entry_bytes(
    app: AppHandle,
    path: String,
    entry_name: String,
) -> Result<Response, String> {
    if smb::is_smb_path(&path) {
        let bytes = smb::read_zip_entry_raw(&path, &entry_name, &smb_cache_dir(&app)?).await?;
        return Ok(Response::new(bytes));
    }
    let path = pathmap::abs_in(&app, &path);
    let _scope = inplace::acquire_in(&app, &path)?;
    let bytes = crate::zipfile::read_zip_entry_raw(&path, &entry_name).await?;
    Ok(Response::new(bytes))
}

/// 读取 zip 内指定条目。encoding 不为 None 时按指定编码解码。
#[tauri::command]
pub async fn read_zip_entry(
    app: AppHandle,
    path: String,
    entry_name: String,
    encoding: Option<String>,
) -> Result<FileContent, String> {
    // (正文, 编码, 复合出参路径)：smb 原样透传；本地经 pathmap 还原/存储化
    let (content, enc, file_path) = if smb::is_smb_path(&path) {
        let (c, e) = smb::read_zip_entry_text(
            &path,
            &entry_name,
            encoding.as_deref(),
            &smb_cache_dir(&app)?,
        )
        .await?;
        (c, e, format!("{}::{}", path, entry_name))
    } else {
        let path = pathmap::abs_in(&app, &path);
        let _scope = inplace::acquire_in(&app, &path)?;
        let (c, e) = read_zip_entry_inner(&path, &entry_name, encoding.as_deref()).await?;
        // 复合串以存储化 zip 路径构建：历史/书签里的「zip::条目」跨容器路径变化可回放
        let fp = format!("{}::{}", pathmap::stored_in(&app, &path), entry_name);
        (c, e, fp)
    };
    let hard = looks_like_hard_lines(&content);
    Ok(FileContent {
        content,
        encoding: enc,
        file_name: entry_name,
        file_path,
        is_hard_lines: hard,
        note: None,
    })
}

/// 保存文本到文件（另存为）
#[tauri::command]
pub fn save_text_file(app: AppHandle, path: String, content: String, encoding: String) -> Result<(), String> {
    let path = pathmap::abs_in(&app, &path);
    let _scope = inplace::acquire_in(&app, &path)?;
    let bytes = encode_text(&content, &encoding);
    fs::write(&path, &bytes).map_err(|e| format!("保存失败: {}", e))
}

/// 局部编辑保存：将修改后的完整内容写回原文件
#[tauri::command]
pub fn edit_save(app: AppHandle, path: String, content: String, encoding: String) -> Result<(), String> {
    let path = pathmap::abs_in(&app, &path);
    let _scope = inplace::acquire_in(&app, &path)?;
    let bytes = encode_text(&content, &encoding);
    fs::write(&path, &bytes).map_err(|e| format!("编辑保存失败: {}", e))
}

/// 移动端另存为（票 19）：文本导出书库 Exports/（「文件」App 可见），
/// 重名自动编号，返回存储路径令牌（库根相对）。iOS 系统保存面板不出现
/// 且 invoke 永不 resolve（spec S2 实测，dialog save() 会挂死）——移动端
/// 不走 dialog，前端平台分流后只在此到货。桌面无书库概念，显式报错
#[tauri::command]
pub fn export_text_file(app: AppHandle, name: String, content: String, encoding: String) -> Result<String, String> {
    let base = pathmap::mobile_base(&app).ok_or_else(|| "仅移动端支持导出到书库".to_string())?;
    let abs = export_text_to_library(&base, &name, &content, &encoding)?;
    Ok(pathmap::stored_in(&app, &abs.to_string_lossy()))
}

/// 重新排版
#[tauri::command]
pub fn reorder(content: String) -> String {
    reorder_text(&content)
}

/// 按序号找下一个文件（natural=true 自然排序，false 序号逻辑）。
/// iOS 原地文件无目录级授权（ADR 0002）：文件凭据不含父目录列举权，
/// 直接无邻接返回（不报错）
#[tauri::command]
pub async fn find_next(app: AppHandle, path: String, natural: bool) -> Result<Option<String>, String> {
    if smb::is_smb_path(&path) {
        return smb::find_sibling(&path, true, natural, &smb_cache_dir(&app)?).await;
    }
    let path = pathmap::abs_in(&app, &path);
    #[cfg(target_os = "ios")]
    if inplace::is_inplace_for(&app, &path) {
        return Ok(None);
    }
    Ok(find_next_file(&path, natural).map(|p| pathmap::stored_in(&app, &p)))
}

/// 按序号找上一个文件（natural=true 自然排序，false 序号逻辑）。iOS 原地
/// 文件无邻接（同 find_next）
#[tauri::command]
pub async fn find_prev(app: AppHandle, path: String, natural: bool) -> Result<Option<String>, String> {
    if smb::is_smb_path(&path) {
        return smb::find_sibling(&path, false, natural, &smb_cache_dir(&app)?).await;
    }
    let path = pathmap::abs_in(&app, &path);
    #[cfg(target_os = "ios")]
    if inplace::is_inplace_for(&app, &path) {
        return Ok(None);
    }
    Ok(find_prev_file(&path, natural).map(|p| pathmap::stored_in(&app, &p)))
}

/// 加载持久化数据
#[tauri::command]
pub fn load_store(app: AppHandle) -> StoreData {
    store::load_store(&app)
}

/// 保存持久化数据
#[tauri::command]
pub fn save_store(app: AppHandle, data: StoreData) -> Result<(), String> {
    store::save_store(&app, &data)
}

/// 设置窗口标题
#[tauri::command]
pub fn set_window_title(app: AppHandle, title: String) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_title(&title);
    }
}

/// 最小化到托盘（隐藏窗口）。macOS 必须用应用级隐藏（NSApp.hide）：对窗口单独 orderOut 再 show 时
/// WKWebView 可能不重绘而整窗黑屏；应用级 hide/unhide 由 AppKit 负责恢复，无此问题。
/// 仅桌面（iOS 无托盘概念，调用点全部桌面门控）
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub fn hide_main_to_tray(app: &AppHandle) {
    // 进入托盘前通知前端：全部标签页滚屏/播放暂停（设计 docs/spec/托盘暂停与单实例多开方案.md）。
    // 三条进入托盘的路径（关闭按钮/菜单/快捷键）都收敛到本函数，此处是唯一收口。
    let _ = app.emit("rb-tray-hidden", ());
    #[cfg(target_os = "macos")]
    let _ = app.hide();
    #[cfg(not(target_os = "macos"))]
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
}

/// 从托盘恢复显示主窗口（macOS 先应用级 unhide 再聚焦窗口）
pub fn show_main_from_tray(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        // unminimize 桌面专属（移动端 WebviewWindow 无此方法）
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// 最小化到托盘（隐藏窗口）。iOS 无托盘：no-op（命令注册保持两端一致，D8）
#[tauri::command]
pub fn hide_to_tray(app: AppHandle) {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    hide_main_to_tray(&app);
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let _ = app;
}

/// 从托盘恢复
#[tauri::command]
pub fn show_from_tray(app: AppHandle) {
    show_main_from_tray(&app);
}

/// 退出程序。iOS 无「退出应用」概念（用户回主屏即入后台）：no-op（D8）
#[tauri::command]
pub fn exit_app(app: AppHandle) {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    app.exit(0);
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let _ = app;
}

/// 平台信息（get_platform 命令：前端唯一平台事实来源，iOS 移植 Phase 1）
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    /// "desktop" | "mobile"
    pub platform: String,
    pub desktop: bool,
    pub mobile: bool,
    /// 移动端文档目录（iOS 沙盒 Documents/，书库根，Phase 2 导入管线用）；桌面恒为空串
    pub documents_dir: String,
}

#[tauri::command]
pub fn get_platform(app: AppHandle) -> PlatformInfo {
    let mobile = cfg!(any(target_os = "ios", target_os = "android"));
    let documents_dir = if mobile {
        app.path()
            .document_dir()
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_default()
    } else {
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        let _ = &app;
        String::new()
    };
    PlatformInfo {
        platform: if mobile { "mobile" } else { "desktop" }.into(),
        desktop: !mobile,
        mobile,
        documents_dir,
    }
}

/// 应用版本号（关于弹窗显示；读 tauri.conf.json 的 version）
#[tauri::command]
pub fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// 导入文件到书库（票 14，D2 通道一）：picker 拿到的 Caches 副本拷入库根下
/// dest 子目录（缺省 Inbox/），返回存储化路径令牌。仅移动端有书库概念
/// （桌面恒等映射无书库，前端 isMobile 门控调用）
#[tauri::command]
pub async fn import_files(
    app: AppHandle,
    paths: Vec<String>,
    dest: Option<String>,
) -> Result<Vec<String>, String> {
    let base = match pathmap::mobile_base(&app) {
        Some(b) => b,
        None => {
            #[cfg(any(target_os = "ios", target_os = "android"))]
            return Err(pathmap::ERR_LIBRARY_UNAVAILABLE.into());
            #[cfg(not(any(target_os = "ios", target_os = "android")))]
            return Err("仅移动端支持导入书库".into());
        }
    };
    let srcs: Vec<PathBuf> = paths
        .iter()
        .map(|p| PathBuf::from(pathmap::abs_in(&app, p)))
        .collect();
    let src_refs: Vec<&Path> = srcs.iter().map(|p| p.as_path()).collect();
    let imported = import_into_library(&base, &src_refs, dest.as_deref())?;
    Ok(imported
        .iter()
        .map(|p| pathmap::stored_in(&app, &p.to_string_lossy()))
        .collect())
}

/// 书库根查询（票 14）：移动端返回书库根存储令牌 "."（abs_in 还原即根目录，
/// pathmap 单测锁定；"." 非空不触发 folder 侧栏「未选择」分支）；桌面无书库
/// 概念返回空串（前端 isMobile 门控调用）
#[tauri::command]
pub fn get_library_dir(app: AppHandle) -> String {
    if pathmap::mobile_base(&app).is_some() {
        ".".into()
    } else {
        String::new()
    }
}

/// 原地文件列表（票 15）：bookmarks.dat 记录逐条还原元数据，移动端文件夹
/// 栏「原地文件」区数据源；桌面恒空表。逐条凭访问权取元数据（凭据失效
/// 置 0，点击打开时显式报错指引从历史清除）
#[tauri::command]
pub fn list_inplace_files(app: AppHandle) -> Vec<FileEntry> {
    inplace::table_paths(&app)
        .into_iter()
        .map(|path| {
            let name = Path::new(&path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            let (size, mtime) = match inplace::acquire_in(&app, &path) {
                Ok(_scope) => match fs::metadata(&path) {
                    Ok(md) => (if md.is_file() { md.len() } else { 0 }, mtime_ms(&md)),
                    Err(_) => (0, 0),
                },
                Err(_) => (0, 0),
            };
            FileEntry { name, path, is_dir: false, size, mtime }
        })
        .collect()
}

/// 清除单条原地记录（文件失效后手动清），返回是否确有记录
#[tauri::command]
pub fn forget_inplace_file(app: AppHandle, path: String) -> bool {
    inplace::forget(&app, &path)
}

/// 前端启动恢复完成后取走排队中的系统打开请求（之后到达的直接经 rb-open-paths 事件推送）
#[tauri::command]
pub fn take_pending_opens(app: AppHandle) -> Vec<String> {
    app.try_state::<sysopen::SysOpen>()
        .map(|s| s.take())
        .unwrap_or_default()
}

/* ========== 文件夹浏览与文件操作 ========== */

/// 目录条目（文件夹侧栏用）
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: u64, // 毫秒时间戳
}

/// 元数据 → 毫秒时间戳（list_dir 与 list_inplace_files 共用）
fn mtime_ms(md: &fs::Metadata) -> u64 {
    md.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 列出单层目录：目录优先，跳过隐藏文件。natural=true 名称自然排序，
/// false 名称不区分大小写典序排序。
/// smb:// 路径分发到远程实现（插件 listContainer 由此免改获得 SMB 能力），
/// 远程条目的 cached 标记在此丢弃——带标记的列表走 smb_list_dir。
#[tauri::command]
pub async fn list_dir(app: AppHandle, path: String, natural: bool) -> Result<Vec<FileEntry>, String> {
    if smb::is_smb_path(&path) {
        let entries = smb::list_dir(&path, &smb_cache_dir(&app)?, natural).await?;
        return Ok(entries.into_iter().map(|e| e.entry).collect());
    }
    let path = pathmap::abs_in(&app, &path);
    let rd = fs::read_dir(&path).map_err(|e| format!("无法读取目录 {}: {}", path, e))?;
    let mut entries: Vec<FileEntry> = Vec::new();
    for item in rd.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(ft) = item.file_type() else { continue };
        let Ok(md) = item.metadata() else { continue };
        let mtime = mtime_ms(&md);
        entries.push(FileEntry {
            name,
            path: pathmap::stored_in(&app, item.path().to_string_lossy().as_ref()),
            is_dir: ft.is_dir(),
            size: if ft.is_dir() { 0 } else { md.len() },
            mtime,
        });
    }
    entries.sort_by(|a, b| match (b.is_dir, a.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => {
            if natural {
                crate::natural::natural_cmp(&a.name, &b.name)
            } else {
                a.name.to_lowercase().cmp(&b.name.to_lowercase())
            }
        }
    });
    Ok(entries)
}

/// 删除：桌面进系统回收站（可恢复）；移动端无系统回收站，移入应用数据目录
/// Trash/（D6，重名自动编号）。前端契约两端一致（只传 path）
#[tauri::command]
pub fn trash_path(app: AppHandle, path: String) -> Result<(), String> {
    let path = pathmap::abs_in(&app, &path);
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        trash::delete(&path).map_err(|e| format!("删除失败: {}", e))
    }
    #[cfg(target_os = "ios")]
    {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法定位应用数据目录: {}", e))?
            .join("Trash");
        move_into_trash(Path::new(&path), &dir).map(|_| ())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows", target_os = "ios")))]
    {
        Err("此平台不支持删除".into())
    }
}

/// 移动端回收站（iOS 无系统回收站，移入应用数据目录 Trash/，D6）：
/// 目录不存在则创建，重名沿用 unique_child 冲突编号，返回落点。
/// 纯函数（不碰 tauri），宿主可测；test 参与编译使单测可在任意宿主跑。
#[cfg(any(target_os = "ios", test))]
fn move_into_trash(src: &Path, trash_dir: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(trash_dir).map_err(|e| format!("创建回收站目录失败: {}", e))?;
    let name = src
        .file_name()
        .ok_or("路径缺少文件名")?
        .to_string_lossy()
        .to_string();
    let dest = unique_child(trash_dir, &name);
    move_rename_or_copy(src, &dest).map_err(|e| format!("移入回收站失败: {}", e))?;
    Ok(dest)
}

/// 目标目录内生成不重名的路径：name.txt → name(1).txt → name(2).txt …
fn unique_child(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(name)
        .to_string();
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{}", s))
        .unwrap_or_default();
    for i in 1..1000u32 {
        let cand = dir.join(format!("{}({}){}", stem, i, ext));
        if !cand.exists() {
            return cand;
        }
    }
    candidate
}

fn has_invalid_name_char(name: &str) -> bool {
    name.is_empty() || name.contains('/') || name.contains('\\') || name.contains(':')
}

fn copy_dir_all(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for item in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let t = item.file_type().map_err(|e| e.to_string())?;
        let target = dst.join(item.file_name());
        if t.is_dir() {
            copy_dir_all(&item.path(), &target)?;
        } else {
            fs::copy(item.path(), target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// rename 移动到 dest（同卷 O(1)）；跨卷失败回退复制+删除。
/// 错误不含业务前缀，由调用方包装（移动/移入回收站语境不同）
fn move_rename_or_copy(src: &Path, dest: &Path) -> Result<(), String> {
    if fs::rename(src, dest).is_ok() {
        return Ok(());
    }
    if src.is_dir() {
        copy_dir_all(src, dest)?;
        fs::remove_dir_all(src).map_err(|e| format!("删除源目录失败: {}", e))
    } else {
        fs::copy(src, dest).map_err(|e| format!("复制失败: {}", e))?;
        fs::remove_file(src).map_err(|e| format!("删除源文件失败: {}", e))
    }
}

/// 移动文件/目录到目标目录（归档），返回新路径
#[tauri::command]
pub fn move_path(app: AppHandle, from: String, to_dir: String) -> Result<String, String> {
    let from = pathmap::abs_in(&app, &from);
    let to_dir = pathmap::abs_in(&app, &to_dir);
    let src = PathBuf::from(&from);
    let name = src
        .file_name()
        .ok_or("路径缺少文件名")?
        .to_string_lossy()
        .to_string();
    let dest = unique_child(Path::new(&to_dir), &name);
    if dest.exists() {
        return Err("目标目录已存在同名文件".into());
    }
    move_rename_or_copy(&src, &dest).map_err(|e| format!("移动失败: {}", e))?;
    Ok(pathmap::stored_in(&app, &dest.to_string_lossy()))
}

/// 同目录重命名，返回新路径
#[tauri::command]
pub fn rename_path(app: AppHandle, from: String, new_name: String) -> Result<String, String> {
    let new_name = new_name.trim();
    if has_invalid_name_char(new_name) {
        return Err("名称不能为空，且不能包含 / \\ : 字符".into());
    }
    let from = pathmap::abs_in(&app, &from);
    let src = PathBuf::from(&from);
    let parent = src.parent().ok_or("路径缺少父目录")?;
    let dest = unique_child(parent, new_name);
    fs::rename(&src, &dest).map_err(|e| format!("重命名失败: {}", e))?;
    Ok(pathmap::stored_in(&app, &dest.to_string_lossy()))
}

/// 在目录下新建文件夹，返回新路径
#[tauri::command]
pub fn make_dir(app: AppHandle, parent: String, name: String) -> Result<String, String> {
    let name = name.trim();
    if has_invalid_name_char(name) {
        return Err("名称不能为空，且不能包含 / \\ : 字符".into());
    }
    let parent = pathmap::abs_in(&app, &parent);
    let dest = unique_child(Path::new(&parent), name);
    fs::create_dir_all(&dest).map_err(|e| format!("创建失败: {}", e))?;
    Ok(pathmap::stored_in(&app, &dest.to_string_lossy()))
}

/* ========== 外部插件包（.rbplugin）基础能力 ========== */

/// 列出已安装的外部插件（应用数据目录 plugins/ 下各包的 manifest）
#[tauri::command]
pub fn list_plugins(app: AppHandle) -> Result<Vec<plugin_pkg::PluginPkgInfo>, String> {
    plugin_pkg::list_plugins(&app)
}

/// 从 .rbplugin（zip）安装插件（覆盖旧版），返回包信息。
/// zip 路径过 pathmap 还原（票 13 遗留归票 14：移动端先导入书库再装，
/// 传进来的是书库存储令牌）
#[tauri::command]
pub async fn install_plugin(
    app: AppHandle,
    zip_path: String,
) -> Result<plugin_pkg::PluginPkgInfo, String> {
    let zip_path = pathmap::abs_in(&app, &zip_path);
    plugin_pkg::install_plugin(&app, &zip_path).await
}

/// 卸载插件（目录移入回收站）
#[tauri::command]
pub fn uninstall_plugin(app: AppHandle, id: String) -> Result<(), String> {
    plugin_pkg::uninstall_plugin(&app, &id)
}

/// 读取插件包内文件字节（入口 main.js 与 assets 资源；禁止走出插件目录）
#[tauri::command]
pub fn read_plugin_file(app: AppHandle, id: String, name: String) -> Result<Response, String> {
    let bytes = plugin_pkg::read_plugin_file(&app, &id, &name)?;
    Ok(Response::new(bytes))
}

/* ========== SMB 远程浏览 ========== */

/// 前端启动/增删服务器后推入凭证表（后端会话失效判断的依据）
#[tauri::command]
pub async fn smb_put_servers(servers: Vec<store::SmbServer>) -> Result<(), String> {
    smb::put_servers(servers);
    Ok(())
}

/// 测试连接：连服务器 + 连共享 + 列共享根，成功返回摘要串
#[tauri::command]
pub async fn smb_test_connection(server: store::SmbServer) -> Result<String, String> {
    smb::test_connection(&server).await
}

/// SMB 本地缓存目录：app_cache_dir()/smb/
fn smb_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|d| d.join("smb"))
        .map_err(|e| format!("无法定位缓存目录: {}", e))
}

/// 远程目录列表（FileEntry + cached 标记，远程面板用）。
/// natural=true 名称自然排序，false 名称不区分大小写典序排序
#[tauri::command]
pub async fn smb_list_dir(app: AppHandle, path: String, natural: bool) -> Result<Vec<smb::SmbFileEntry>, String> {
    smb::list_dir(&path, &smb_cache_dir(&app)?, natural).await
}

/// 删除远程文件/目录（递归）。SMB 无回收站，前端已做两段式确认
#[tauri::command]
pub async fn smb_delete(path: String) -> Result<(), String> {
    smb::delete_path(&path).await
}

/// 远程同目录重命名
#[tauri::command]
pub async fn smb_rename(path: String, new_name: String) -> Result<(), String> {
    smb::rename_path(&path, &new_name).await
}

/// 远程同共享内移动（重命名到另一目录）
#[tauri::command]
pub async fn smb_move(path: String, to_dir: String) -> Result<(), String> {
    smb::move_path(&path, &to_dir).await
}

/// 远程新建文件夹
#[tauri::command]
pub async fn smb_mkdir(parent: String, name: String) -> Result<(), String> {
    smb::make_dir(&parent, &name).await
}

/// 「缓存到本地」：返回本地缓存文件路径
#[tauri::command]
pub async fn smb_cache_file(app: AppHandle, path: String) -> Result<String, String> {
    smb::cache_file(&path, &smb_cache_dir(&app)?)
        .await
        .map(|p| p.to_string_lossy().to_string())
}

/// 查询单个文件的缓存状态
#[tauri::command]
pub async fn smb_cached_status(
    app: AppHandle,
    path: String,
) -> Result<smb::SmbCacheStatus, String> {
    smb::cached_status(&path, &smb_cache_dir(&app)?).await
}

/// 清空全部 SMB 本地缓存，返回释放字节数
#[tauri::command]
pub async fn smb_clear_cache(app: AppHandle) -> Result<u64, String> {
    smb::clear_cache(&smb_cache_dir(&app)?)
}

/// 导入核心（票 14，D2 通道一）：把源文件/目录拷入库根下 dest 子目录
/// （缺省 Inbox/），重名沿用 unique_child 冲突编号，返回落点列表。
/// 纯文件系统操作（不触 tauri），宿主可测；调用方 import_files 命令负责
/// 书库基解析（mobile_base）与出参存储化。pub(crate)：系统打开事件投递
/// 副本的导入复用（inplace::import_delivered，票 15）
pub(crate) fn import_into_library(
    lib_root: &Path,
    srcs: &[&Path],
    dest: Option<&str>,
) -> Result<Vec<PathBuf>, String> {
    let dest = dest.unwrap_or("Inbox");
    // dest 是库根下的相对子目录：拒绝空段/穿越段/绝对路径，防写出书库外
    let rel = Path::new(dest);
    if dest.is_empty() || rel.is_absolute() {
        return Err(format!("导入目标子目录不合法: {}", dest));
    }
    for comp in rel.components() {
        match comp {
            std::path::Component::Normal(seg) => {
                let seg = seg.to_string_lossy();
                if has_invalid_name_char(&seg) {
                    return Err(format!("导入目标子目录名不合法: {}", seg));
                }
            }
            _ => return Err(format!("导入目标子目录不合法（仅允许普通目录名）: {}", dest)),
        }
    }
    let dest_dir = lib_root.join(rel);
    fs::create_dir_all(&dest_dir).map_err(|e| format!("创建导入目录失败: {}", e))?;
    let mut out = Vec::with_capacity(srcs.len());
    for src in srcs {
        let name = src
            .file_name()
            .ok_or_else(|| format!("源路径缺少文件名: {}", src.display()))?
            .to_string_lossy()
            .to_string();
        let target = unique_child(&dest_dir, &name);
        if src.is_dir() {
            copy_dir_all(src, &target).map_err(|e| format!("导入目录失败: {}", e))?;
        } else {
            fs::copy(src, &target).map_err(|e| format!("导入失败: {}", e))?;
        }
        out.push(target);
    }
    Ok(out)
}

/// 移动端另存为导出核（票 19，S2 兜底转正）：文本按编码写入库根 Exports/
/// （「文件」App 经 UIFileSharingEnabled 可见），重名沿用 unique_child 编号，
/// 返回落点。纯文件系统操作（不触 tauri），宿主可测；调用方 export_text_file
/// 命令负责书库基解析与出参存储化。name 是单个文件名（非子目录路径）
pub(crate) fn export_text_to_library(
    lib_root: &Path,
    name: &str,
    content: &str,
    encoding: &str,
) -> Result<PathBuf, String> {
    if has_invalid_name_char(name) || name == "." || name == ".." {
        return Err(format!("导出文件名不合法: {}", name));
    }
    let exports = lib_root.join("Exports");
    fs::create_dir_all(&exports).map_err(|e| format!("创建导出目录失败: {}", e))?;
    let target = unique_child(&exports, name);
    let bytes = crate::encoding::encode_text(content, encoding);
    fs::write(&target, &bytes).map_err(|e| format!("导出失败: {}", e))?;
    Ok(target)
}

#[cfg(test)]
mod import_tests {
    use super::*;

    /// 每个用例独立的临时目录，收尾整体删除
    fn temp_case_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "read4ever_import_test_{}_{}",
            tag,
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// 基本导入：dest 缺省落 Inbox/，文件名保留，内容一致
    #[test]
    fn import_file_lands_in_inbox_with_content() {
        let case = temp_case_dir("basic");
        let lib = case.join("Read4Ever");
        let src = case.join("西游记.txt");
        fs::write(&src, "第一回").unwrap();

        let imported = import_into_library(&lib, &[src.as_path()], None).unwrap();

        assert_eq!(imported, vec![lib.join("Inbox").join("西游记.txt")]);
        assert_eq!(fs::read_to_string(&imported[0]).unwrap(), "第一回");
        fs::remove_dir_all(&case).unwrap();
    }

    /// 重名沿用 unique_child 冲突编号：已有同名时落 name(1).ext，原文件不动
    #[test]
    fn import_conflict_gets_numbered_name() {
        let case = temp_case_dir("conflict");
        let lib = case.join("Read4Ever");
        fs::create_dir_all(lib.join("Inbox")).unwrap();
        fs::write(lib.join("Inbox").join("书.txt"), "旧").unwrap();
        let src = case.join("书.txt");
        fs::write(&src, "新").unwrap();

        let imported = import_into_library(&lib, &[src.as_path()], None).unwrap();

        assert_eq!(imported, vec![lib.join("Inbox").join("书(1).txt")]);
        assert_eq!(fs::read_to_string(lib.join("Inbox").join("书.txt")).unwrap(), "旧");
        assert_eq!(fs::read_to_string(&imported[0]).unwrap(), "新");
        fs::remove_dir_all(&case).unwrap();
    }

    /// 显式 dest 子目录（不存在则创建）；多选一次导入各自落位
    #[test]
    fn import_multi_into_explicit_dest_subdir() {
        let case = temp_case_dir("dest");
        let lib = case.join("Read4Ever");
        let a = case.join("a.txt");
        let b = case.join("b.epub");
        fs::write(&a, "A").unwrap();
        fs::write(&b, "B").unwrap();

        let imported = import_into_library(&lib, &[a.as_path(), b.as_path()], Some("网文/修仙")).unwrap();

        assert_eq!(imported, vec![
            lib.join("网文").join("修仙").join("a.txt"),
            lib.join("网文").join("修仙").join("b.epub"),
        ]);
        assert_eq!(fs::read_to_string(&imported[1]).unwrap(), "B");
        fs::remove_dir_all(&case).unwrap();
    }

    /// 目录源整体随迁（子树递归拷贝，源不动）
    #[test]
    fn import_directory_copies_subtree() {
        let case = temp_case_dir("dir");
        let lib = case.join("Read4Ever");
        let src = case.join("相册");
        fs::create_dir_all(src.join("子")).unwrap();
        fs::write(src.join("子").join("图.png"), "图").unwrap();

        let imported = import_into_library(&lib, &[src.as_path()], None).unwrap();

        let dest = lib.join("Inbox").join("相册");
        assert_eq!(imported, vec![dest.clone()]);
        assert!(src.is_dir(), "源目录导入是拷贝不移动");
        assert_eq!(fs::read_to_string(dest.join("子").join("图.png")).unwrap(), "图");
        fs::remove_dir_all(&case).unwrap();
    }

    /// dest 穿越与非法名拒绝：不写出书库外，不部分导入
    #[test]
    fn import_rejects_traversal_and_invalid_dest() {
        let case = temp_case_dir("reject");
        let lib = case.join("Read4Ever");
        let src = case.join("书.txt");
        fs::write(&src, "内容").unwrap();

        for bad in ["..", "../外面", "a/../b", "", "/abs", "带:冒号"] {
            let err = import_into_library(&lib, &[src.as_path()], Some(bad))
                .expect_err(&format!("dest {:?} 应被拒绝", bad));
            assert!(err.contains("不合法"), "dest {:?} 报错应说清原因: {}", bad, err);
        }
        assert!(!case.join("外面").exists(), "穿越目标不得落盘");
        assert!(!lib.join("Inbox").exists(), "被拒绝的导入不得创建目录");
        fs::remove_dir_all(&case).unwrap();
    }
}

#[cfg(test)]
mod export_tests {
    use super::*;

    fn temp_case_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "read4ever_export_test_{}_{}",
            tag,
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// 导出落书库 Exports/：目录自动创建，UTF-8 内容一致
    #[test]
    fn export_lands_in_exports_with_content() {
        let case = temp_case_dir("basic");
        let lib = case.join("Read4Ever");

        let out = export_text_to_library(&lib, "西游记-整理版.txt", "第一回", "UTF-8").unwrap();

        assert_eq!(out, lib.join("Exports").join("西游记-整理版.txt"));
        assert_eq!(fs::read_to_string(&out).unwrap(), "第一回");
        fs::remove_dir_all(&case).unwrap();
    }

    /// 重名沿用 unique_child 编号：已有同名导出落 name(1).ext，原导出不动
    #[test]
    fn export_conflict_gets_numbered_name() {
        let case = temp_case_dir("conflict");
        let lib = case.join("Read4Ever");

        let first = export_text_to_library(&lib, "书.txt", "第一版", "UTF-8").unwrap();
        let second = export_text_to_library(&lib, "书.txt", "第二版", "UTF-8").unwrap();

        assert_eq!(first, lib.join("Exports").join("书.txt"));
        assert_eq!(second, lib.join("Exports").join("书(1).txt"));
        assert_eq!(fs::read_to_string(&first).unwrap(), "第一版");
        assert_eq!(fs::read_to_string(&second).unwrap(), "第二版");
        fs::remove_dir_all(&case).unwrap();
    }

    /// 文件名非法（空/分隔符/穿越/控制字符语义的冒号）拒绝且不落任何目录
    #[test]
    fn export_rejects_invalid_names() {
        let case = temp_case_dir("reject");
        let lib = case.join("Read4Ever");

        for bad in ["", "a/b.txt", "a\\b.txt", "带:冒号.txt", "..", "."] {
            let err = export_text_to_library(&lib, bad, "内容", "UTF-8")
                .expect_err(&format!("文件名 {:?} 应被拒绝", bad));
            assert!(err.contains("不合法"), "文件名 {:?} 报错应说清原因: {}", bad, err);
        }
        assert!(!lib.join("Exports").exists(), "被拒绝的导出不得创建目录");
        fs::remove_dir_all(&case).unwrap();
    }

    /// 编码参数真实生效：GB18030 落盘为 GB 字节（期望字面量由 iconv 独立生成）
    #[test]
    fn export_encodes_by_requested_encoding() {
        let case = temp_case_dir("gb");
        let lib = case.join("Read4Ever");

        let out = export_text_to_library(&lib, "古文.txt", "第一回", "GB18030").unwrap();

        assert_eq!(fs::read(&out).unwrap(), [0xB5, 0xDA, 0xD2, 0xBB, 0xBB, 0xD8]);
        fs::remove_dir_all(&case).unwrap();
    }
}

#[cfg(test)]
mod trash_move_tests {
    use super::*;

    /// 每个用例独立的临时目录，收尾整体删除
    fn temp_case_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "read4ever_trash_test_{}_{}",
            tag,
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn move_file_into_trash_creates_dir_and_moves() {
        let case = temp_case_dir("file");
        let src = case.join("书.txt");
        fs::write(&src, "内容").unwrap();
        let trash = case.join("Trash"); // 尚不存在

        let dest = move_into_trash(&src, &trash).unwrap();

        assert!(trash.is_dir(), "回收站目录应被创建");
        assert!(!src.exists(), "源文件应消失");
        assert_eq!(dest, trash.join("书.txt"));
        assert_eq!(fs::read_to_string(dest).unwrap(), "内容");
        fs::remove_dir_all(&case).unwrap();
    }

    #[test]
    fn move_conflict_gets_numbered_name() {
        let case = temp_case_dir("conflict");
        let trash = case.join("Trash");
        fs::create_dir_all(&trash).unwrap();
        fs::write(trash.join("书.txt"), "旧").unwrap();
        let src = case.join("书.txt");
        fs::write(&src, "新").unwrap();

        let dest = move_into_trash(&src, &trash).unwrap();

        assert_eq!(dest, trash.join("书(1).txt"), "重名应编号让位");
        assert_eq!(fs::read_to_string(trash.join("书.txt")).unwrap(), "旧", "原有文件不动");
        assert_eq!(fs::read_to_string(&dest).unwrap(), "新");
        fs::remove_dir_all(&case).unwrap();
    }

    #[test]
    fn move_directory_into_trash_wholesale() {
        let case = temp_case_dir("dir");
        let src = case.join("插件包");
        fs::create_dir_all(src.join("assets")).unwrap();
        fs::write(src.join("main.js"), "export default {}").unwrap();
        fs::write(src.join("assets").join("a.png"), "图").unwrap();
        let trash = case.join("Trash");

        let dest = move_into_trash(&src, &trash).unwrap();

        assert!(!src.exists(), "源目录应消失");
        assert_eq!(dest, trash.join("插件包"));
        assert!(dest.join("assets").join("a.png").is_file(), "子树应整体随迁");
        fs::remove_dir_all(&case).unwrap();
    }
}
