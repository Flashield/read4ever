/* 屏幕常亮：前端按来源聚合成单一开关（docs/spec/屏幕常亮方案.md）。
   桌面三平台用 keepawake crate（Linux: org.freedesktop.ScreenSaver + logind Inhibit(fd 锁)；
   macOS: IOPMAssertionCreateWithName；Windows: SetThreadExecutionState），RAII guard 持有，
   Drop 即释放，进程退出/崩溃也随 fd 丢弃自动解除，无需清理代码。
   iOS 用 objc2-ui-kit 设 UIApplication.idleTimerDisabled（D12）：纯属性赋值，幂等无资源，
   经 run_on_main_thread 保证主线程执行；真机验证在 Phase 5。
   其余目标暂为 no-op。 */
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use std::sync::Mutex;

/// cfg 必须与 Cargo.toml 的依赖门控严格一致（不用 cfg(desktop)，防其他桌面目标误入）
#[derive(Default)]
pub struct WakeState {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    guard: Mutex<Option<keepawake::KeepAwake>>,
}

/// 屏幕常亮总开关（幂等）。抑制失败（如无 D-Bus 的环境）只打日志不报错——
/// 屏保抑制是尽力而为的体验增强，不能阻断阅读。
/// 桌面命令保持同步（主线程执行）：Windows 的 SetThreadExecutionState 建立与释放
/// 必须同线程，改成 async 会在 Windows 上泄漏显示抑制。
/// state/app 均为注入参数（前端只传 on，契约零变化）；按平台各用其一。
/// 注意：参数不能加 #[cfg]——#[tauri::command] 宏展开早于 cfg 求值，会按裁剪前的
/// 参数个数生成包装导致编译失败（实测）。
#[tauri::command]
pub fn set_keep_awake(on: bool, state: tauri::State<WakeState>, app: tauri::AppHandle) {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    {
        let _ = &app; // 仅 iOS 分支使用（桌面无注入需求）
        let mut g = state.guard.lock().unwrap();
        if on {
            if g.is_none() {
                match keepawake::Builder::default()
                    .display(true) // 阻止屏保/显示休眠
                    .idle(true) // 阻止空闲待机（需求含「待机」；不拦用户主动睡眠），并使 Linux 建立 logind fd 锁
                    .app_name("Read4Ever") // logind 抑制项的应用名（systemd-inhibit --list 可见）
                    .app_reverse_domain("io.github.read4ever") // org.freedesktop.ScreenSaver 抑制在 DE 界面显示的应用名
                    .reason("滚屏/播放中")
                    .create()
                {
                    Ok(k) => *g = Some(k),
                    Err(e) => eprintln!("[wake] 保持常亮失败（忽略）：{e}"),
                }
            }
        } else {
            *g = None; // Drop 释放
        }
    }
    #[cfg(target_os = "ios")]
    {
        // idleTimerDisabled 是纯属性赋值，幂等无资源，直接设即可（无需 RAII guard）。
        // 闭包在主线程执行（run_on_main_thread 保证），MainThreadMarker 必然可取
        let _ = &state;
        if let Err(e) = app.run_on_main_thread(move || {
            let mtm = objc2::MainThreadMarker::new().expect("run_on_main_thread 回调在主线程");
            let ui_app = objc2_ui_kit::UIApplication::sharedApplication(mtm);
            ui_app.setIdleTimerDisabled(on);
        }) {
            eprintln!("[wake] 主线程投递失败（忽略）：{e}");
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows", target_os = "ios")))]
    let _ = (on, state, app);
}
