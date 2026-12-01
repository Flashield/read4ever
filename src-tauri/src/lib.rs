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
// iOS 主窗口 frame 矫正需要 get_webview_window（fix_ios_window_frame）
#[cfg(target_os = "ios")]
use tauri::Manager;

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
            // iOS 无托盘，setup 空过（主窗口 frame 矫正在 run 事件 Ready 里做，见 fix_ios_window_frame）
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
        .run(|app, event| {
            // iOS 主窗口 frame 矫正只在 Ready 做一次（窗口已入 scene 且成为 key）
            #[cfg(target_os = "ios")]
            if let tauri::RunEvent::Ready = event {
                fix_ios_window_frame(app);
            }
            #[cfg(not(target_os = "ios"))]
            let _ = app;
            sysopen::on_run_event(app, event);
        });
}

/// iOS：主窗口 frame 矫正。tao 的 iOS `Window::new` 只要 conf 给了 inner_size 就拿它当
/// UIWindow frame（initWithFrame），tauri.conf 的桌面语义尺寸 1000×720 可能顶爆手机屏
/// （393×852pt）——视口 `width=device-width` 变成 1000pt，CSS 布局成桌面版式、屏幕只
/// 显示左上角，底部还剩 132pt 露出窗口外空底（issue #27「白条」真身；文件夹栏
/// 本地/远程标签被顶开同根因）。实测 scene 接管时机有竞态：多数启动 UIKit 会把窗口
/// 归一到屏幕，偶尔 1000×720 会留下来，故不能只信创建期。tao iOS 的 `set_inner_size`
/// 是 no-op、tauri 的高层窗口 API 全部 `#[cfg(desktop)]`，唯一口子是 objc2 经
/// with_webview 拿 WKWebView 反查 UIWindow 直改 frame。改完视口=屏宽：iPhone 进移动
/// 版式、iPad 保桌面版式（2026-11-28 裁决 iPad 全方向桌面），与浏览器视口仿真验收
/// 口径一致；tao 的 fullscreen() 按 frame 对比屏幕返回真，前端 isFullscreen() 恒真
/// （全屏阅读/窗口借用挂起分支在移动端不可达或无副作用）。旋转/前后台由全屏窗口的
/// scene 布局自己跟随屏幕。
#[cfg(target_os = "ios")]
fn fix_ios_window_frame(app: &tauri::AppHandle) {
    use objc2::rc::Retained;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    // Ready 时刻 scene/布局可能尚未落定，首试 + 短延迟重试若干次，
    // 直到 window/webview frame 贴住屏幕 bounds 为止
    let handle = app.clone();
    std::thread::spawn(move || {
        for _attempt in 0..12u32 {
            std::thread::sleep(std::time::Duration::from_millis(400));
            let app = handle.clone();
            let done = Arc::new(AtomicBool::new(false));
            let flag = done.clone();
            let app_for_cb = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(win) = app_for_cb.get_webview_window("main") {
                    // with_webview 的闭包由 wry 派发到主线程执行
                    let _ = win.with_webview(move |pw| {
                        // wry 持有 WKWebView 且活到回调结束，retain 只是对齐所有权；
                        // 按 UIView 用（frame/window 是基类能力，不需要 WKWebView 具体类型）
                        let Some(webview) =
                            (unsafe { Retained::retain(pw.inner() as *mut objc2_ui_kit::UIView) })
                        else {
                            return;
                        };
                        let Some(window) = webview.window() else {
                            return;
                        };
                        let bounds = window
                            .windowScene()
                            .map(|scene| scene.screen().bounds())
                            .unwrap_or_else(|| window.bounds());
                        let wf = window.frame();
                        let vf = webview.frame();
                        let near = |a: f64, b: f64| (a - b).abs() < 1.0;
                        let ok = near(wf.size.width, bounds.size.width)
                            && near(wf.size.height, bounds.size.height)
                            && near(vf.size.width, bounds.size.width)
                            && near(vf.size.height, bounds.size.height);
                        // wry iOS 分支 addSubview 不设 autoresizingMask（macOS 分支才设）：
                        // WKWebView 不跟随窗口缩放，两块都要手动铺满屏幕 bounds
                        if !ok {
                            window.setFrame(bounds);
                            webview.setFrame(bounds);
                        }
                        flag.store(ok, Ordering::Relaxed);
                    });
                }
            });
            // run_on_main_thread 是异步投递，等一拍让闭包跑完再判定
            std::thread::sleep(std::time::Duration::from_millis(250));
            if done.load(Ordering::Relaxed) {
                break;
            }
        }
    });
}
