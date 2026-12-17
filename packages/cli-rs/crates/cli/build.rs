fn main() {
    println!("cargo::rustc-check-cfg=cfg(script)");
    println!("cargo::rerun-if-changed=build.rs");
    if std::env::var_os("CARGO_FEATURE_SCRIPT").is_some() {
        println!("cargo::rustc-cfg=script");
    }
    // OpenTUI's local Host hardwires its stdout drain. Interpose only that C ABI call in our
    // Linux binary, not write(2), the remote host, or the prebuilt OpenTUI archive.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rustc-link-arg-bin=opencode-native=-Wl,--wrap=ot_session_drain_stdout");
    }
    // A deeply nested plugin tree can exceed the Windows main thread's default 1 MiB stack in a debug build.
    let stack = 8 << 20;
    match std::env::var("CARGO_CFG_TARGET_ENV").as_deref() {
        Ok("msvc") => println!("cargo:rustc-link-arg-bin=opencode-native=/STACK:{stack}"),
        Ok("gnu") if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") => {
            println!("cargo:rustc-link-arg-bin=opencode-native=-Wl,--stack,{stack}");
        }
        _ => {}
    }
}
