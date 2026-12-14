fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "begin",
            "report_selftest",
            "start_demo",
            "set_compact",
        ]),
    ))
    .expect("failed to run tauri-build");
}
