fn main() {
    println!("cargo:rerun-if-changed=cli/main.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let output = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let result = std::process::Command::new(std::env::var_os("RUSTC").unwrap())
            .args([
                "--edition=2021",
                "--target",
                &std::env::var("TARGET").unwrap(),
            ])
            .args(["-Copt-level=s", "-Cstrip=symbols", "cli/main.rs", "-o"])
            .arg(output.join("desktopgo-cli.exe"))
            .status()
            .expect("Compile desktopgo-cli");
        assert!(result.success(), "desktopgo-cli build failed");
    }
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
