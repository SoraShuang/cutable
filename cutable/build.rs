fn main() {
    let out = std::env::var("OUT_DIR").unwrap();
    for (tool, args) in [
        (
            "clang",
            vec!["-fobjc-arc", "-c", "native.m", "-o", "native.o"],
        ),
        (
            "clang",
            vec!["-fobjc-arc", "-c", "download.m", "-o", "download.o"],
        ),
        (
            "ar",
            vec!["rcs", "libcutable_native.a", "native.o", "download.o"],
        ),
    ] {
        let mut args: Vec<_> = args
            .iter()
            .map(|&a| {
                if a.ends_with(".o") || a.ends_with(".a") {
                    format!("{out}/{a}")
                } else {
                    a.to_string()
                }
            })
            .collect();
        if tool == "clang" && std::env::var_os("CARGO_FEATURE_SETUP_TEST").is_some() {
            args.push("-DCUTABLE_SETUP_TEST=1".into());
        }
        assert!(std::process::Command::new(tool)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    println!("cargo:rerun-if-changed=native.m");
    println!("cargo:rerun-if-changed=download.m");
    println!("cargo:rustc-link-search=native={out}");
    println!("cargo:rustc-link-lib=static=cutable_native");
    for f in ["WebKit", "JavaScriptCore", "Cocoa", "CoreGraphics"] {
        println!("cargo:rustc-link-lib=framework={f}")
    }
    tauri_build::build()
}
