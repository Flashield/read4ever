mod commands;
pub mod encoding; // pub：src-tauri/tests 集成测试访问
mod inplace;
mod natural;
pub mod pathmap; // pub：src-tauri/tests 集成测试访问
mod plugin_pkg;
mod reorder;
mod seqfile;
mod smb;
mod stream;
mod store;
mod sysopen;
mod statusbar;
mod wake;
pub mod zipfile; // pub：src-tauri/tests 集成测试访问

// 托盘/菜单仅桌面三平台（门控与 Cargo.toml 的 keepawake/trash 同表，严格一致）
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let ctx = tauri::generate_context!();
    // 默认单实例：store 设置允许多开时不注册插件（变更重启后生效；缺失/损坏一律单实例兜底）
    let allow_multiple = store::read_allow_multiple(&ctx.config().identifier);
    // builder 是否需要 mut：single-instance 插件注册（仅桌面）会重绑定
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    let mut builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let builder = tauri::Builder::default();
    // single-instance 插件要求最先注册（互斥资源在 init 时建立）；
    // 门控先例同 keepawake/trash：插件无 iOS 后端，仅桌面三平台引入。
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        if !allow_multiple {
            builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
                // 重复启动 → 唤起并聚焦已有窗口（含托盘隐藏态）
                commands::show_main_from_tray(app);
                // 第二实例带来的文件（「打开方式」/拖到应用图标）按系统打开请求处理
                sysopen::submit_args(app, &argv);
            }));
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    let _ = allow_multiple;
    let builder = builder.plugin(tauri_plugin_dialog::init());
    // 系统打开请求：启动参数里已有的路径先入队，前端启动恢复完成后取走
    let startup = sysopen::paths_from_args(std::env::args_os().skip(1));
    let builder = stream::register(builder)
        .manage(wake::WakeState::default())
        .manage(sysopen::SysOpen::with_pending(startup));
    builder
        .setup(|app| {
            // iOS 无托盘，setup 空过
            #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
            let _ = app;
            // 系统托盘（桌面三平台专属）
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
            {
                let show = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show, &quit])?;

                let _tray = TrayIconBuilder::with_id("main-tray")
                    .tooltip("Read4Ever - 文本阅读器")
                    // 托盘专用模板图（黑色+alpha，源 icons/tray-icon.svg，渲染命令见文件头注释）：
                    // macOS 菜单栏按 18pt 显示并按深浅自动渲染白/黑，比彩色 App 图标缩印清晰；
                    // Windows/Linux 原样显示黑色线稿（模板标记仅 macOS 生效）
                    .icon(
                        tauri::image::Image::from_bytes(include_bytes!("../icons/tray-icon.png"))
                            .expect("内置托盘图标 tray-icon.png 解码失败"),
                    )
                    .icon_as_template(true)
                    .menu(&menu)
                    .show_menu_on_left_click(true)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "show" => commands::show_main_from_tray(app),
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    })
                    .build(app)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::open_text_file,
            commands::open_zip_file,
            commands::read_zip_entry,
            commands::save_text_file,
            commands::edit_save,
            commands::export_text_file,
            commands::reorder,
            commands::find_next,
            commands::find_prev,
            commands::load_store,
            commands::save_store,
            commands::set_window_title,
            commands::hide_to_tray,
            commands::show_from_tray,
            commands::exit_app,
            commands::list_dir,
            commands::trash_path,
            commands::move_path,
            commands::rename_path,
            commands::make_dir,
            commands::read_file_bytes,
            commands::read_zip_entry_bytes,
            commands::list_plugins,
            commands::install_plugin,
            commands::uninstall_plugin,
            commands::read_plugin_file,
            commands::smb_put_servers,
            commands::smb_test_connection,
            commands::smb_list_dir,
            commands::smb_cache_file,
            commands::smb_cached_status,
            commands::smb_clear_cache,
            commands::smb_delete,
            commands::smb_rename,
            commands::smb_move,
            commands::smb_mkdir,
            statusbar::set_status_bar_hidden,
            wake::set_keep_awake,
            commands::take_pending_opens,
            commands::get_platform,
            commands::get_app_version,
            commands::import_files,
            commands::get_library_dir,
            commands::list_inplace_files,
            commands::forget_inplace_file,
        ])
        .on_window_event(|window, event| {
            // 关闭窗口时隐藏到托盘而非退出（桌面三平台；iOS 无托盘概念，允许直接关）
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                commands::hide_main_to_tray(window.app_handle());
                api.prevent_close();
            }
            #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
            let _ = (window, event);
        })
        .build(ctx)
        .expect("error while building tauri application")
        .run(sysopen::on_run_event);
}
