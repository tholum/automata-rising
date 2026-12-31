//! All the numbers. Times in seconds, distances in tiles. Tune here.
use ar_proto::{BuildingKind as B, UnitKind as U, TPS};

pub struct UnitDef {
    pub hp: f32,
    pub armor: f32,
    /// tiles per second
    pub speed: f32,
    pub r: f32,
    pub air: bool,
    pub sight: f32,
    /// edge to edge
    pub range: f32,
    pub dmg: f32,
    /// ticks between shots
    pub cd: u16,
    pub hits_air: bool,
    /// radius around the point of impact, 0 = single target
    pub splash: f32,
    pub shell: bool,
    /// damage multiplier against buildings
    pub vs_b: f32,
    pub brass: f32,
    pub aether: f32,
    pub steam: u16,
    pub time: f32,
    pub from: B,
}

pub struct BuildingDef {
    pub hp: f32,
    pub armor: f32,
    pub r: f32,
    pub sight: f32,
    pub brass: f32,
    pub aether: f32,
    pub time: f32,
    pub req: Option<B>,
    pub range: f32,
    pub dmg: f32,
    pub cd: u16,
}

const TINKER: UnitDef = UnitDef {
    hp: 45.,
    armor: 0.,
    speed: 3.1,
    r: 0.42,
    air: false,
    sight: 8.,
    range: 0.8,
    dmg: 4.,
    cd: 10,
    hits_air: false,
    splash: 0.,
    shell: false,
    vs_b: 1.,
    brass: 50.,
    aether: 0.,
    steam: 1,
    time: 8.,
    from: B::Citadel,
};
const RIFLEMAN: UnitDef = UnitDef {
    hp: 65.,
    armor: 0.,
    speed: 2.7,
    r: 0.48,
    air: false,
    sight: 9.,
    range: 6.,
    dmg: 9.,
    cd: 8,
    hits_air: true,
    splash: 0.,
    shell: false,
    vs_b: 1.,
    brass: 50.,
    aether: 0.,
    steam: 1,
    time: 9.,
    from: B::Barracks,
};
const FURNACE: UnitDef = UnitDef {
    hp: 150.,
    armor: 1.,
    speed: 2.9,
    r: 0.58,
    air: false,
    sight: 8.,
    range: 2.6,
    dmg: 12.,
    cd: 5,
    hits_air: false,
    splash: 1.3,
    shell: false,
    vs_b: 1.,
    brass: 80.,
    aether: 20.,
    steam: 2,
    time: 13.,
    from: B::Barracks,
};
const TANK: UnitDef = UnitDef {
    hp: 210.,
    armor: 2.,
    speed: 2.2,
    r: 0.95,
    air: false,
    sight: 10.,
    range: 8.,
    dmg: 36.,
    cd: 22,
    hits_air: false,
    splash: 1.5,
    shell: true,
    vs_b: 1.6,
    brass: 155.,
    aether: 70.,
    steam: 3,
    time: 18.,
    from: B::Works,
};
const WALKER: UnitDef = UnitDef {
    hp: 240.,
    armor: 2.,
    speed: 2.7,
    r: 0.85,
    air: false,
    sight: 10.,
    range: 6.,
    dmg: 9.,
    cd: 3,
    hits_air: true,
    splash: 0.,
    shell: false,
    vs_b: 0.8,
    brass: 155.,
    aether: 65.,
    steam: 3,
    time: 18.,
    from: B::Works,
};
const GYRO: UnitDef = UnitDef {
    hp: 115.,
    armor: 0.,
    speed: 5.6,
    r: 0.7,
    air: true,
    sight: 12.,
    range: 5.,
    dmg: 10.,
    cd: 5,
    hits_air: true,
    splash: 0.,
    shell: false,
    vs_b: 0.7,
    brass: 110.,
    aether: 60.,
    steam: 2,
    time: 14.,
    from: B::Skydock,
};

pub const fn unit(k: U) -> &'static UnitDef {
    match k {
        U::Tinker => &TINKER,
        U::Rifleman => &RIFLEMAN,
        U::Furnace => &FURNACE,
        U::Tank => &TANK,
        U::Walker => &WALKER,
        U::Gyro => &GYRO,
    }
}

const CITADEL: BuildingDef = BuildingDef {
    hp: 1600.,
    armor: 2.,
    r: 2.5,
    sight: 12.,
    brass: 400.,
    aether: 0.,
    time: 60.,
    req: None,
    range: 6.5,
    dmg: 8.,
    cd: 6,
};
const BOILER: BuildingDef = BuildingDef {
    hp: 420.,
    armor: 1.,
    r: 1.4,
    sight: 7.,
    brass: 90.,
    aether: 0.,
    time: 12.,
    req: None,
    range: 0.,
    dmg: 0.,
    cd: 0,
};
const PUMP: BuildingDef = BuildingDef {
    hp: 420.,
    armor: 1.,
    r: 1.4,
    sight: 7.,
    brass: 75.,
    aether: 0.,
    time: 12.,
    req: None,
    range: 0.,
    dmg: 0.,
    cd: 0,
};
const BARRACKS: BuildingDef = BuildingDef {
    hp: 800.,
    armor: 1.,
    r: 2.0,
    sight: 8.,
    brass: 150.,
    aether: 0.,
    time: 18.,
    req: None,
    range: 0.,
    dmg: 0.,
    cd: 0,
};
const WORKS: BuildingDef = BuildingDef {
    hp: 950.,
    armor: 1.,
    r: 2.1,
    sight: 8.,
    brass: 180.,
    aether: 70.,
    time: 24.,
    req: Some(B::Barracks),
    range: 0.,
    dmg: 0.,
    cd: 0,
};
const SKYDOCK: BuildingDef = BuildingDef {
    hp: 850.,
    armor: 1.,
    r: 2.0,
    sight: 10.,
    brass: 160.,
    aether: 80.,
    time: 22.,
    req: Some(B::Barracks),
    range: 0.,
    dmg: 0.,
    cd: 0,
};
const TOWER: BuildingDef = BuildingDef {
    hp: 420.,
    armor: 1.,
    r: 1.0,
    sight: 10.,
    brass: 120.,
    aether: 0.,
    time: 12.,
    req: Some(B::Barracks),
    range: 7.,
    dmg: 11.,
    cd: 6,
};

pub const fn building(k: B) -> &'static BuildingDef {
    match k {
        B::Citadel => &CITADEL,
        B::Boiler => &BOILER,
        B::Pump => &PUMP,
        B::Barracks => &BARRACKS,
        B::Works => &WORKS,
        B::Skydock => &SKYDOCK,
        B::Tower => &TOWER,
    }
}

pub const START_BRASS: f32 = 250.;
pub const START_TINKERS: usize = 5;
pub const STEAM_BASE: u16 = 10;
pub const STEAM_BOILER: u16 = 8;
pub const STEAM_MAX: u16 = 60;
pub const QUEUE_MAX: usize = 5;

/// A tinker carries this much per trip and digs this many ticks for it.
pub const CARRY: f32 = 6.;
pub const DIG_TICKS: f32 = 20.;
/// More than this many tinkers at one pile slow each other down.
pub const ORE_ROOM: usize = 2;
pub const PUMP_RATE: f32 = 2.0;

/// Free space every building must leave around itself: wide enough for a tank, so nothing can be walled off.
pub const GAP: f32 = 2.2;
pub const VENT_SNAP: f32 = 2.;
pub const ORE_R: f32 = 0.7;

pub const POINTS_FROM: u32 = 90 * TPS;
pub const DOUBLE_FROM: u32 = 390 * TPS;
pub const KNOCKOUT_POINTS: u32 = 150;
pub const CREDIT_SECS: usize = 30;
pub const RELAY_R: f32 = 5.;
pub const CAPTURE_TICKS: f32 = 50.;

/// Shell flight in ticks for a distance in tiles: 0.6 s + 0.05 s per tile.
pub fn flight(d: f32) -> u32 {
    (6.5 + 0.5 * d) as u32
}

/// Armour takes off a fixed amount per hit, at most 80 %.
pub fn after_armor(raw: f32, armor: f32) -> f32 {
    let a = raw - armor;
    if a > raw * 0.2 {
        a
    } else {
        raw * 0.2
    }
}
