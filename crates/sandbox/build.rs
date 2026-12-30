use std::{env, fs, path::PathBuf};
use wasmtime::Engine;
include!("config.rs");
fn main() {
    println!("cargo:rerun-if-changed=engine/quickjs.wasm");
    println!("cargo:rerun-if-changed=config.rs");
    let mut config = runtime_config();
    // Compile for the baseline target, not the build machine's CPU.
    config
        .target(&env::var("TARGET").unwrap())
        .unwrap()
        .cranelift_nan_canonicalization(true);
    let engine = Engine::new(&config).unwrap();
    let bytes = fs::read("engine/quickjs.wasm").unwrap();
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(
        out.join("engine.cwasm"),
        engine.precompile_module(&bytes).unwrap(),
    )
    .unwrap();
}
