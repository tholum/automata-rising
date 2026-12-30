fn runtime_config() -> wasmtime::Config {
    let mut config = wasmtime::Config::new();
    config
        .consume_fuel(true)
        .wasm_relaxed_simd(false)
        .memory_reservation(8 << 20)
        .memory_guard_size(65536)
        .memory_reservation_for_growth(0);
    config
}
