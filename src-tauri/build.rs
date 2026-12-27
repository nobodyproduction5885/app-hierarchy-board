fn main() {
    // Used to locate the reviewed, host-specific Node binary in development.
    println!("cargo:rustc-env=HB_TARGET={}", std::env::var("TARGET").unwrap());
    // Enroll only the existing owner-window commands in Tauri's generated ACL.
    // No domain/service authorization is moved into this build-time manifest.
    let attributes = tauri_build::Attributes::new()
        .app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "runtime_info",
                "runtime_request",
                "save_document",
            ]),
        );
    tauri_build::try_build(attributes).expect("Tauri command ACL generation failed");
}
