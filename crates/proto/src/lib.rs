//! Shared shapes. Serde only, no logic. Keep changes additive.
use serde::{Deserialize, Serialize};

pub const TPS: u32 = 10;
pub const MATCH_TICKS: u32 = 6000;
pub const BEAT_TICKS: u32 = 5;
pub const FUEL_PER_TICK: u64 = 500_000;
pub const MAX_SLICES: u32 = 50;
pub const MAX_ORDERS_PER_TICK: usize = 32;
pub const MAX_SCRIPT_BYTES: usize = 256 * 1024;
pub const MAX_PLAYERS: u8 = 8;
/// Bump whenever the same orders could give a different match.
pub const RULES_VERSION: u32 = 1;

macro_rules! kinds {
    ($name:ident { $($v:ident),* $(,)? }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
        #[serde(rename_all = "snake_case")]
        pub enum $name { $($v),* }
        impl $name { pub const ALL: &'static [$name] = &[$($name::$v),*]; }
    };
}
kinds!(UnitKind {
    Tinker,
    Rifleman,
    Furnace,
    Tank,
    Walker,
    Gyro
});
kinds!(BuildingKind {
    Citadel,
    Boiler,
    Pump,
    Barracks,
    Works,
    Skydock,
    Tower
});
kinds!(MapKind {
    Foundry,
    Gearworks,
    Causeway
});

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MatchConfig {
    pub rules: u32,
    pub seed: u64,
    pub map: MapKind,
    /// 2..=8
    pub players: u8,
}

/// One order from a bot, in the bot's own frame, using its private ids.
/// JSON: {"do":"move","units":[3,4],"x":1.0,"y":2.0}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum Order {
    /// Go there, don't stop to fight.
    Move {
        units: Vec<u32>,
        x: f32,
        y: f32,
    },
    /// Go there, fight whatever is met.
    Attack {
        units: Vec<u32>,
        x: f32,
        y: f32,
    },
    /// Attack this enemy unit or building.
    Target {
        units: Vec<u32>,
        target: u32,
    },
    /// Stop and hold position (still shoots).
    Hold {
        units: Vec<u32>,
    },
    /// Mine; without `ore`, the nearest pile with room.
    Mine {
        units: Vec<u32>,
        ore: Option<u32>,
    },
    /// Tinkers repair a damaged building of yours.
    Repair {
        units: Vec<u32>,
        target: u32,
    },
    /// Without x/y the sim picks a good spot; without `unit` it picks a tinker.
    Build {
        kind: BuildingKind,
        x: Option<f32>,
        y: Option<f32>,
        unit: Option<u32>,
    },
    /// Without `building`, the producer with the shortest line.
    Train {
        kind: UnitKind,
        count: u8,
        building: Option<u32>,
    },
    Cancel {
        building: u32,
    },
    /// Where new units go.
    Rally {
        building: Option<u32>,
        x: f32,
        y: f32,
    },
    Resign,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SeatOrder {
    pub seat: u8,
    pub order: Order,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct View {
    pub tick: u32,
    /// index 0 is you, 1.. are opponents, clockwise
    pub players: Vec<PlayerView>,
    pub brass: f32,
    pub aether: f32,
    pub steam_used: u16,
    pub steam_cap: u16,
    pub units: Vec<UnitView>,
    pub buildings: Vec<BuildingView>,
    /// visible now
    pub enemy_units: Vec<UnitView>,
    /// visible now or remembered (see `seen_tick`)
    pub enemy_buildings: Vec<BuildingView>,
    /// shells in flight that you can see: where and when they land
    pub shells: Vec<ShellView>,
    pub relays: Vec<RelayView>,
    /// amount as last seen
    pub ores: Vec<OreView>,
    pub events: Vec<Event>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PlayerView {
    pub alive: bool,
    pub points: u32,
    pub base_x: f32,
    pub base_y: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UnitView {
    pub id: u32,
    /// 0 = you
    pub owner: u8,
    pub kind: UnitKind,
    pub x: f32,
    pub y: f32,
    pub hp: f32,
    pub max_hp: f32,
    /// idle, move, attack, target, hold, mine, build, repair (own units only)
    pub state: Option<String>,
    /// ticks until it can shoot again (own units only)
    pub cooldown: Option<u16>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BuildingView {
    pub id: u32,
    pub owner: u8,
    pub kind: BuildingKind,
    pub x: f32,
    pub y: f32,
    pub hp: f32,
    pub max_hp: f32,
    /// 0..1, 1 = finished
    pub built: f32,
    /// own only
    pub queue: Vec<UnitKind>,
    /// tick this was last actually seen
    pub seen_tick: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ShellView {
    pub owner: u8,
    pub x: f32,
    pub y: f32,
    pub land_tick: u32,
    pub radius: f32,
    pub damage: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RelayView {
    pub id: u8,
    pub x: f32,
    pub y: f32,
    /// None = neutral. Always known to everybody.
    pub owner: Option<u8>,
    pub capturing: Option<u8>,
    pub progress: f32,
    /// points per second
    pub worth: u8,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OreView {
    pub id: u32,
    pub x: f32,
    pub y: f32,
    pub amount: f32,
}

/// Things that happened since the last tick, for you.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    Rejected {
        order: String,
        reason: String,
    },
    UnitLost {
        id: u32,
        kind: UnitKind,
        x: f32,
        y: f32,
    },
    BuildingLost {
        id: u32,
        kind: BuildingKind,
    },
    UnitReady {
        id: u32,
        kind: UnitKind,
    },
    BuildingReady {
        id: u32,
        kind: BuildingKind,
    },
    UnderAttack {
        id: u32,
        x: f32,
        y: f32,
    },
    RelayTaken {
        relay: u8,
        owner: u8,
    },
    KnockedOut {
        player: u8,
        by: Option<u8>,
    },
}

/// Static map facts in the seat's frame.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MapInfo {
    pub map: MapKind,
    pub players: u8,
    /// distance of every Citadel from the centre
    pub base_radius: f32,
    /// playable world is a disc of this radius
    pub world_radius: f32,
    pub walls: Vec<Wall>,
    pub ores: Vec<OreView>,
    pub vents: Vec<Point>,
    pub relays: Vec<Point>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

/// A capsule: a thick line. Blocks ground units; `chasm` doesn't block sight.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Wall {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub r: f32,
    pub chasm: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MatchResult {
    pub end_tick: u32,
    pub winner: u8,
    pub how: WinKind,
    /// seats, best first
    pub placing: Vec<u8>,
    pub stats: Vec<SeatStats>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WinKind {
    Knockout,
    Points,
    Tiebreak,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SeatStats {
    pub points: u32,
    pub knockouts: u8,
    pub out_tick: Option<u32>,
    pub value_destroyed: u32,
    pub value_lost: u32,
    pub brass_mined: u32,
    pub units_made: u32,
    pub fuel: u64,
}

/// Unfogged world-frame picture for viewers. Owner = seat.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RenderState {
    pub tick: u32,
    pub units: Vec<RenderUnit>,
    pub buildings: Vec<BuildingView>,
    pub shells: Vec<RenderShell>,
    pub relays: Vec<RelayView>,
    pub ores: Vec<OreView>,
    pub players: Vec<RenderPlayer>,
    pub fx: Vec<Fx>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RenderUnit {
    pub id: u32,
    pub owner: u8,
    pub kind: UnitKind,
    pub x: f32,
    pub y: f32,
    pub dir: f32,
    pub hp: f32,
    pub max_hp: f32,
    pub carrying: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RenderShell {
    pub owner: u8,
    pub from: Point,
    pub to: Point,
    pub start_tick: u32,
    pub land_tick: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RenderPlayer {
    pub alive: bool,
    pub points: u32,
    pub brass: f32,
    pub aether: f32,
    pub steam_used: u16,
    pub steam_cap: u16,
    pub army_value: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Fx {
    Shot {
        from: Point,
        to: Point,
        owner: u8,
        kind: String,
    },
    Flame {
        from: Point,
        to: Point,
        owner: u8,
    },
    Boom {
        at: Point,
        size: f32,
    },
    Death {
        at: Point,
        owner: u8,
        kind: String,
    },
    Knockout {
        seat: u8,
        by: Option<u8>,
        at: Point,
    },
}

// ---- worker process ----

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WorkerStart {
    pub match_id: String,
    pub config: MatchConfig,
    /// one per seat
    pub seats: Vec<SeatSetup>,
    pub realtime: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SeatSetup {
    pub name: String,
    /// JS source; None = house script
    pub script: Option<String>,
    pub telegraph: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ViewLevel {
    Brief,
    Board,
    Field,
}

/// Telegraph order: either a plain order, or one for a named group/role that your script (or the house script) carries out.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TeleOrder {
    Direct(Order),
    /// {"group":"army","do":"attack","at":"centre"}; `at` is a place name or [x,y]
    Group(GroupOrder),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GroupOrder {
    pub group: String,
    #[serde(rename = "do")]
    pub action: String,
    #[serde(default)]
    pub at: Option<At>,
    #[serde(default)]
    pub count: Option<u16>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum At {
    Place(String),
    Xy([f32; 2]),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WorkerIn {
    /// memo is raw JSON text
    Telegram {
        seat: u8,
        orders: Vec<TeleOrder>,
        memo: Option<String>,
        say: Option<String>,
    },
    WantViews {
        seat: u8,
        level: ViewLevel,
    },
    Snapshot,
    Stop,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WorkerOut {
    Ready,
    /// every tick that had orders, and at least every 10th tick
    Frame(Frame),
    /// each beat for seats with a telegraph. body: text for brief, JSON text for board/field
    View {
        seat: u8,
        beat: u32,
        tick: u32,
        level: ViewLevel,
        body: String,
    },
    Log {
        seat: u8,
        tick: u32,
        level: String,
        text: String,
    },
    /// for spectators' ticker
    Telegram {
        seat: u8,
        tick: u32,
        text: String,
    },
    /// base64 postcard of Sim, every 300 ticks and on request
    Snapshot {
        tick: u32,
        sim: String,
    },
    End {
        result: MatchResult,
        final_hash: String,
    },
    Failed {
        reason: String,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Frame {
    /// the orders applied in the step from `tick` to `tick + 1`
    pub tick: u32,
    pub orders: Vec<SeatOrder>,
    /// hash after the step, on every 50th tick (hex)
    pub hash: Option<String>,
    /// share of the tick's fuel each seat used, 0..1 and above if still thinking; every 10th tick
    pub load: Option<Vec<f32>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReplayHeader {
    pub match_id: String,
    pub config: MatchConfig,
    pub names: Vec<String>,
    pub started_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SpectateMsg {
    /// `tick` is the snapshot's tick; `live_tick` where the broadcast is now
    Hello {
        header: ReplayHeader,
        tick: u32,
        live_tick: u32,
        sim: String,
        delay_s: u32,
    },
    Frames {
        frames: Vec<Frame>,
    },
    Telegram {
        seat: u8,
        tick: u32,
        text: String,
    },
    End {
        result: MatchResult,
    },
}
