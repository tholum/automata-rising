//! Browser wrapper around `ar-sim`. Usage and array layouts: README.md.
use ar_proto::*;
use ar_sim::Sim;
use js_sys::{Float32Array, Object, Reflect};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct WasmSim(Sim);

fn err(e: impl std::fmt::Display) -> JsError {
    JsError::new(&e.to_string())
}

#[wasm_bindgen]
impl WasmSim {
    /// `{"rules":1,"seed":7,"map":"foundry","players":4}`
    #[wasm_bindgen(constructor)]
    pub fn new(config_json: &str) -> Result<WasmSim, JsError> {
        Ok(WasmSim(Sim::new(
            &serde_json::from_str::<MatchConfig>(config_json).map_err(err)?,
        )))
    }
    #[wasm_bindgen(js_name = fromSnapshot)]
    pub fn from_snapshot(bytes: &[u8]) -> Result<WasmSim, JsError> {
        Ok(WasmSim(postcard::from_bytes(bytes).map_err(err)?))
    }
    pub fn snapshot(&self) -> Result<Vec<u8>, JsError> {
        postcard::to_allocvec(&self.0).map_err(err)
    }
    /// `[{"seat":0,"order":{"do":"move",...}}]`, the `orders` of a `Frame`; "" or "[]" when there are none.
    pub fn step(&mut self, orders_json: &str) -> Result<(), JsError> {
        let o: Vec<SeatOrder> = if orders_json.is_empty() {
            vec![]
        } else {
            serde_json::from_str(orders_json).map_err(err)?
        };
        self.0.step(&o);
        Ok(())
    }
    /// Advances without orders.
    #[wasm_bindgen(js_name = stepMany)]
    pub fn step_many(&mut self, n: u32) {
        for _ in 0..n {
            self.0.step(&[])
        }
    }
    pub fn tick(&self) -> u32 {
        self.0.tick()
    }
    /// 16 hex digits, as in `Frame.hash` and `WorkerOut::End.final_hash`.
    pub fn hash(&self) -> String {
        format!("{:016x}", self.0.hash())
    }
    #[wasm_bindgen(js_name = resultJson)]
    pub fn result_json(&self) -> Option<String> {
        self.0.result().and_then(|r| serde_json::to_string(&r).ok())
    }
    #[wasm_bindgen(js_name = configJson)]
    pub fn config_json(&self) -> String {
        serde_json::to_string(self.0.config()).unwrap_or_default()
    }
    /// `MapInfo` JSON in the world frame that `render` uses, plus `bases`: Citadel position per seat.
    #[wasm_bindgen(js_name = mapInfo)]
    pub fn map_info(&self) -> String {
        let mut v = serde_json::to_value(self.0.world_map()).unwrap_or_default();
        v["bases"] = serde_json::to_value(self.0.bases()).unwrap_or_default();
        v.to_string()
    }
    /// A seat's `MapInfo` / fogged `View` in its own frame, as a script gets them (JSON).
    #[wasm_bindgen(js_name = seatMapInfo)]
    pub fn seat_map_info(&self, seat: u8) -> String {
        serde_json::to_string(&self.0.map_info(seat)).unwrap_or_default()
    }
    #[wasm_bindgen(js_name = viewJson)]
    pub fn view_json(&self, seat: u8) -> String {
        serde_json::to_string(&self.0.view(seat)).unwrap_or_default()
    }
    #[wasm_bindgen(js_name = suggestPlace)]
    pub fn suggest_place(&self, seat: u8, building: &str) -> Option<Vec<f32>> {
        let b: BuildingKind = serde_json::from_value(building.into()).ok()?;
        self.0.suggest_place(seat, b).map(|p| vec![p.0, p.1])
    }
    /// Full `RenderState` as JSON, for debugging. `render` is the cheap one.
    #[wasm_bindgen(js_name = renderJson)]
    pub fn render_json(&self) -> String {
        serde_json::to_string(&self.0.render()).unwrap_or_default()
    }

    /// `{tick, units, buildings, shells, relays, ores, players, fx}`: a number and flat Float32Arrays, see README.md.
    pub fn render(&self) -> Object {
        let r = self.0.render();
        let o = Object::new();
        let set = |k: &str, v: JsValue| {
            let _ = Reflect::set(&o, &k.into(), &v);
        };
        let arr = |v: Vec<f32>| -> JsValue { Float32Array::from(&v[..]).into() };
        let who = |v: Option<u8>| v.map_or(-1., |x| x as f32);
        set("tick", r.tick.into());
        set(
            "units",
            arr(r
                .units
                .iter()
                .flat_map(|u| {
                    [
                        u.id as f32,
                        u.owner as f32,
                        u.kind as u8 as f32,
                        u.x,
                        u.y,
                        u.dir,
                        u.hp,
                        u.max_hp,
                        u.carrying as u8 as f32,
                    ]
                })
                .collect()),
        );
        set(
            "buildings",
            arr(r
                .buildings
                .iter()
                .flat_map(|b| {
                    [
                        b.id as f32,
                        b.owner as f32,
                        b.kind as u8 as f32,
                        b.x,
                        b.y,
                        b.hp,
                        b.max_hp,
                        b.built,
                        b.queue.len() as f32,
                        b.queue.first().map_or(-1., |k| *k as u8 as f32),
                    ]
                })
                .collect()),
        );
        set(
            "shells",
            arr(r
                .shells
                .iter()
                .flat_map(|s| {
                    [
                        s.owner as f32,
                        s.from.x,
                        s.from.y,
                        s.to.x,
                        s.to.y,
                        s.start_tick as f32,
                        s.land_tick as f32,
                    ]
                })
                .collect()),
        );
        set(
            "relays",
            arr(r
                .relays
                .iter()
                .flat_map(|k| {
                    [
                        k.id as f32,
                        k.x,
                        k.y,
                        who(k.owner),
                        who(k.capturing),
                        k.progress,
                        k.worth as f32,
                    ]
                })
                .collect()),
        );
        set(
            "ores",
            arr(r
                .ores
                .iter()
                .flat_map(|k| [k.id as f32, k.x, k.y, k.amount])
                .collect()),
        );
        set(
            "players",
            arr(r
                .players
                .iter()
                .flat_map(|p| {
                    [
                        p.alive as u8 as f32,
                        p.points as f32,
                        p.brass,
                        p.aether,
                        p.steam_used as f32,
                        p.steam_cap as f32,
                        p.army_value as f32,
                    ]
                })
                .collect()),
        );
        set(
            "fx",
            arr(r
                .fx
                .iter()
                .flat_map(|f| match f {
                    Fx::Shot {
                        from,
                        to,
                        owner,
                        kind,
                    } => [0., from.x, from.y, to.x, to.y, *owner as f32, code(kind)],
                    Fx::Flame { from, to, owner } => {
                        [1., from.x, from.y, to.x, to.y, *owner as f32, 2.]
                    }
                    Fx::Boom { at, size } => [2., at.x, at.y, at.x, at.y, -1., *size],
                    Fx::Death { at, owner, kind } => {
                        [3., at.x, at.y, at.x, at.y, *owner as f32, code(kind)]
                    }
                    Fx::Knockout { seat, by, at } => {
                        [4., at.x, at.y, at.x, at.y, *seat as f32, who(*by)]
                    }
                })
                .collect()),
        );
        o
    }
}

/// Unit kinds 0..5 as in `UnitKind`, building kinds 10.. as 10 + `BuildingKind`.
fn code(k: &str) -> f32 {
    match k {
        "tinker" => 0.,
        "rifleman" => 1.,
        "furnace" => 2.,
        "tank" => 3.,
        "walker" => 4.,
        "gyro" => 5.,
        "citadel" => 10.,
        "boiler" => 11.,
        "pump" => 12.,
        "barracks" => 13.,
        "works" => 14.,
        "skydock" => 15.,
        "tower" => 16.,
        _ => -1.,
    }
}

/// The rules version this build plays.
#[wasm_bindgen(js_name = rulesVersion)]
pub fn rules_version() -> u32 {
    RULES_VERSION
}
