fn main() {
    // 用项目自己的清单替换 Tauri 默认清单：内容更全（Common-Controls v6 + DPI +
    // longPathAware + asInvoker），细节与原因见 src-tauri/windows/app.manifest 顶部注释。
    //
    // 为什么不干脆不嵌清单：WebView2 / tao 依赖 comctl32 v6 的 TaskDialogIndirect，
    // 去掉清单后进程一启动就报「无法定位程序输入点」，窗口出不来。
    let windows = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("windows/app.manifest"));
    let attributes = tauri_build::Attributes::new().windows_attributes(windows);
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}