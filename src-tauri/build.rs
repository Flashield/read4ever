fn main() {
    // 预置插件包变更需重编主程序（内嵌 include_bytes；显式声明与图标陷阱同理，ADR 0006）
    for p in [
        "../plugins-dev/epub-viewer/dist/epub-viewer.rbplugin",
        "../plugins-dev/markdown-viewer/dist/markdown-viewer.rbplugin",
        "../plugins-dev/pdf-viewer/dist/pdf-viewer.rbplugin",
    ] {
        println!("cargo:rerun-if-changed={}", p);
    }
    tauri_build::build()
}
