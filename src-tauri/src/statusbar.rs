/* 沉浸态隐藏系统状态栏（时间/电池行）：前端 fullscreen.ts 的 emitChanged() 单点挂钩
   invoke 本命令——它是全部进出沉浸路径的唯一收口（手动全屏/无边框、横屏播放自动全屏
   联动、系统侧全屏对账全覆盖）；isImmersive() 即目标态，重复 invoke 幂等无害。
   iOS 分支经 run_on_main_thread + objc2 直调 tao 注册在 TaoUIViewController（app 的
   root VC）上的 prefersStatusBarHidden 属性——tao 的 add_property! setter 自带
   setNeedsStatusBarAppearanceUpdate，显隐动画系统自动处理。纯 Rust（objc2 是 ObjC
   运行时的 Rust 绑定），仓库零 Swift/ObjC 源文件，gen/apple 零改动，免疫 xcodegen
   重生成（同 wake.rs 先例）。桌面/浏览器后端 no-op 自门控。
   属性名依赖 tao 0.37.1（Cargo.lock 锁定；tauri 2.12.5 未透出该能力，官方 issue
   #12182 只落了 viewport-fit 不涉显隐）——升级 tao 时列入回归检查项。 */
#[tauri::command]
pub fn set_status_bar_hidden(hidden: bool, app: tauri::AppHandle) {
    #[cfg(target_os = "ios")]
    {
        if let Err(e) = app.run_on_main_thread(move || {
            let mtm = objc2::MainThreadMarker::new().expect("run_on_main_thread 回调在主线程");
            let ui_app = objc2_ui_kit::UIApplication::sharedApplication(mtm);
            // iOS 13+ 正道：枚举 connectedScenes 找 UIWindowScene 的 keyWindow
            // （UIApplication.keyWindow 类方法已废弃，走它会给零告警门禁添 deprecated）
            let scenes = ui_app.connectedScenes();
            for scene in scenes.iter() {
                let Ok(ws) = scene.downcast::<objc2_ui_kit::UIWindowScene>() else {
                    continue;
                };
                for w in ws.windows().iter() {
                    if !w.isKeyWindow() {
                        continue;
                    }
                    if let Some(vc) = w.rootViewController() {
                        // objc2-ui-kit 未生成 tao 动态注册的属性存取器，走运行时
                        // msg_send 命中 TaoUIViewController 的 setter（动态派发）
                        let _: () =
                            unsafe { objc2::msg_send![&vc, setPrefersStatusBarHidden: hidden] };
                    }
                }
            }
        }) {
            eprintln!("[statusbar] 主线程投递失败（忽略）：{e}");
        }
    }
    #[cfg(not(target_os = "ios"))]
    let _ = (hidden, app);
}
