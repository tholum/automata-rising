//! A script owns a Wasmtime store and at most one suspended invocation.
//! The match thread polls each future once per tick. There are no executors,
//! clocks, WASI implementations, or other sources of wakeups.
mod packet;
use anyhow::{anyhow, bail, ensure, Result};
use ar_proto::*;
use std::{
    future::Future,
    pin::Pin,
    sync::OnceLock,
    sync::{Arc, Mutex},
    task::{Context, Poll, Waker},
};
use wasmtime::{Caller, Engine, Linker, Memory, Module, Store, TypedFunc};
include!("../config.rs");

const LIMIT: u64 = FUEL_PER_TICK * MAX_SLICES as u64;
const SDK: &str = include_str!("../../../sdk/js/game.js");
const INPUT: usize = 524288;
const ENGINE: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/engine.cwasm"));

fn engine() -> Result<&'static Module> {
    static CACHE: OnceLock<Result<Module, String>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let engine = Engine::new(&runtime_config()).map_err(|e| e.to_string())?;
            // SAFETY: the only artifact is generated from our pinned reactor by
            // build.rs with the same Wasmtime version, embedded in this binary.
            unsafe { Module::deserialize(&engine, ENGINE) }.map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| anyhow!("{e}"))
}

#[derive(Default, Debug)]
pub struct Slice {
    pub orders: Vec<(u32, Order)>,
    pub logs: Vec<String>,
    pub error: Option<String>,
    pub fuel: u64,
    pub complete: bool,
    pub timed_out: bool,
}

#[derive(Default)]
struct Output {
    slice: Slice,
    tick: Option<u32>,
    army: Vec<u32>,
    idle: Vec<u32>,
}
type Shared = Arc<Mutex<Output>>;

fn write(mut caller: Caller<'_, Shared>, channel: i32, ptr: u32, len: u32) {
    let Some(memory) = caller.get_export("memory").and_then(|e| e.into_memory()) else {
        return;
    };
    let mut out = caller.data().lock().unwrap();
    let max = match channel {
        0 if out.slice.logs.len() < 4 => 512,
        1 if out.tick.is_some() && out.slice.orders.len() < MAX_ORDERS_PER_TICK && len <= 2048 => {
            2048
        }
        2 if out.slice.error.as_ref().is_none_or(|s| s.len() < 1024) => 1024,
        _ => return,
    };
    let start = ptr as usize;
    let Some(raw) = memory
        .data(&caller)
        .get(start..start + len.min(max) as usize)
    else {
        return;
    };
    match channel {
        0 => out
            .slice
            .logs
            .push(String::from_utf8_lossy(raw).into_owned()),
        1 => {
            let Ok(mut order) = serde_json::from_slice::<Order>(raw) else {
                return;
            };
            match &mut order {
                // The SDK can select the whole army or idle workers without
                // allocating a JS object per unit. Resolve on the ORIGINAL view.
                Order::Attack { units, .. }
                | Order::Move { units, .. }
                | Order::Hold { units }
                | Order::Target { units, .. }
                    if units.is_empty() =>
                {
                    units.clone_from(&out.army)
                }
                Order::Mine { units, .. } if units.is_empty() => units.clone_from(&out.idle),
                _ => {}
            }
            let spent = LIMIT.saturating_sub(caller.get_fuel().unwrap_or(0));
            let due = out.tick.unwrap() + 1 + (spent / FUEL_PER_TICK) as u32;
            out.slice.orders.push((due, order));
        }
        _ => {
            let s = out.slice.error.get_or_insert_default();
            if !s.is_empty() {
                s.push('\n');
            }
            s.push_str(&String::from_utf8_lossy(raw));
        }
    }
}

struct Vm {
    store: Store<Shared>,
    step: TypedFunc<(i32, i32), i32>,
    memory: Memory,
    ptr: usize,
}
impl Vm {
    fn new(source: &str, sdk: &str, seed: u64, shared: Shared) -> Result<Self> {
        let module = engine()?;
        let mut linker = Linker::new(module.engine());
        linker.func_wrap("ar", "write", write)?;
        linker.define_unknown_imports_as_traps(module)?;
        let mut store = Store::new(module.engine(), shared);
        store.set_fuel(100_000_000)?;
        let instance = linker.instantiate(&mut store, module)?;
        let memory = instance.get_memory(&mut store, "memory").unwrap();
        let ptr = instance
            .get_typed_func::<(), i32>(&mut store, "buffer")?
            .call(&mut store, ())? as usize;
        memory.write(&mut store, ptr, sdk.as_bytes())?;
        let init = instance.get_typed_func::<(i64, i32), i32>(&mut store, "init")?;
        let load = instance.get_typed_func::<i32, i32>(&mut store, "load")?;
        let step = instance.get_typed_func::<(i32, i32), i32>(&mut store, "step")?;
        if init.call(&mut store, (seed as i64, sdk.len() as i32))? != 0 {
            bail!(
                "SDK initialization: {:?}",
                store.data().lock().unwrap().slice.error
            );
        }
        store.set_fuel(100_000_000)?;
        memory.write(&mut store, ptr, source.as_bytes())?;
        if load.call(&mut store, source.len() as i32)? != 0 {
            bail!(
                "{}",
                store
                    .data()
                    .lock()
                    .unwrap()
                    .slice
                    .error
                    .take()
                    .unwrap_or_else(|| "failed to load script".into())
            );
        }
        store.fuel_async_yield_interval(Some(FUEL_PER_TICK))?;
        Ok(Self {
            store,
            step,
            memory,
            ptr,
        })
    }
    async fn call(mut self, packet: Vec<u8>, bytes: usize) -> (Self, Result<()>) {
        let status = async {
            self.store.set_fuel(LIMIT)?;
            ensure!(packet.len() <= INPUT, "view too large");
            self.memory.write(&mut self.store, self.ptr, &packet)?;
            let ret = self
                .step
                .call_async(
                    &mut self.store,
                    (bytes as i32, (packet.len() - bytes) as i32),
                )
                .await?;
            ensure!(ret == 0, "script exception");
            Ok(())
        }
        .await;
        (self, status)
    }
}
type Invocation = Pin<Box<dyn Future<Output = (Vm, Result<()>)>>>;
pub struct Bot {
    source: String,
    sdk: String,
    seed: u64,
    shared: Shared,
    vm: Option<Vm>,
    running: Option<Invocation>,
    slices: u32,
}
impl Bot {
    pub fn new(source: &str, seed: u64, map: &MapInfo) -> Result<Self> {
        ensure!(source.len() <= MAX_SCRIPT_BYTES, "script exceeds 256 KiB");
        let shared = Shared::default();
        let sdk = format!("globalThis.__map={};\n{}", serde_json::to_string(map)?, SDK);
        ensure!(sdk.len() <= INPUT, "map and source too large");
        let vm = Vm::new(source, &sdk, seed, shared.clone())?;
        Ok(Self {
            source: source.into(),
            sdk,
            seed,
            shared,
            vm: Some(vm),
            running: None,
            slices: 0,
        })
    }
    pub fn ready(&self) -> bool {
        self.running.is_none()
    }

    /// Supply a view only when ready. A slow script keeps its previous view.
    pub fn advance(
        &mut self,
        view: Option<&View>,
        groups: &[GroupOrder],
        memo: Option<&str>,
    ) -> Slice {
        if self.ready() {
            let view = view.expect("ready script requires a view");
            self.slices = 0;
            let vm = match self.vm.take() {
                Some(vm) => vm,
                None => {
                    self.shared.lock().unwrap().tick = None;
                    match Vm::new(&self.source, &self.sdk, self.seed, self.shared.clone()) {
                        Ok(vm) => vm,
                        Err(e) => {
                            return Slice {
                                error: Some(e.to_string()),
                                complete: true,
                                ..Default::default()
                            }
                        }
                    }
                }
            };
            let mut out = self.shared.lock().unwrap();
            out.tick = Some(view.tick);
            out.army.clear();
            out.idle.clear();
            for u in &view.units {
                if u.kind != UnitKind::Tinker {
                    out.army.push(u.id);
                } else if u.state.as_deref() == Some("idle") {
                    out.idle.push(u.id);
                }
            }
            let (packet, bytes) = packet::encode(view, groups, memo);
            self.running = Some(Box::pin(vm.call(packet, bytes)));
        }
        let poll = self
            .running
            .as_mut()
            .unwrap()
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()));
        let mut result = std::mem::take(&mut self.shared.lock().unwrap().slice);
        result.fuel = FUEL_PER_TICK;
        self.slices += 1;
        match poll {
            Poll::Pending if self.slices < MAX_SLICES => return result,
            Poll::Pending => {
                result.timed_out = true;
                result.error = Some("exceeded 50 fuel slices; restarting".into());
            }
            Poll::Ready((vm, status)) => {
                let left = vm.store.get_fuel().unwrap_or_default();
                result.fuel =
                    (LIMIT - left).saturating_sub((self.slices - 1) as u64 * FUEL_PER_TICK);
                if let Err(e) = status {
                    result.timed_out = left == 0;
                    result.error.get_or_insert_with(|| {
                        if left == 0 {
                            "exceeded 50 fuel slices; restarting".into()
                        } else {
                            format!("{e:#}")
                        }
                    });
                } else {
                    self.vm = Some(vm);
                }
            }
        }
        self.running = None;
        result.complete = true;
        result
    }
}
