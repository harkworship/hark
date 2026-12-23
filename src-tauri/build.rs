fn main() {
    tauri_build::build();
    // `resource.lib` holds the app's Windows manifest. src/lib.rs links it into the tests too.
    if std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|env| env == "msvc") {
        println!("cargo:rustc-link-search=native={}", std::env::var("OUT_DIR").unwrap());
    }
}
