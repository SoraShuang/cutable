fn main() {
    let out = std::env::var("OUT_DIR").unwrap();
    for (tool, args) in [
        (
            "clang",
            vec!["-fobjc-arc", "-c", "native.m", "-o", "native.o"],
        ),
        ("ar", vec!["rcs", "libcutable_native.a", "native.o"]),
    ] {
        let args: Vec<_> = args
            .iter()
            .map(|&a| {
                if a.ends_with(".o") || a.ends_with(".a") {
                    format!("{out}/{a}")
                } else {
                    a.to_string()
                }
            })
            .collect();
        assert!(std::process::Command::new(tool)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    println!("cargo:rerun-if-changed=native.m");
    println!("cargo:rustc-link-search=native={out}");
    println!("cargo:rustc-link-lib=static=cutable_native");
    for f in ["WebKit", "JavaScriptCore", "Cocoa", "CoreGraphics"] {
        println!("cargo:rustc-link-lib=framework={f}")
    }
    tauri_build::build()
}
