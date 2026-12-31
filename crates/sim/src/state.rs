//! Everything a snapshot holds.
use ar_proto::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum Job {
    Idle,
    /// goal cell for the path field, then the unit's own spot
    Move {
        x: f32,
        y: f32,
        cell: u16,
    },
    Attack {
        x: f32,
        y: f32,
        cell: u16,
    },
    Target {
        id: u32,
    },
    Hold,
    Mine {
        ore: u16,
    },
    Build {
        kind: BuildingKind,
        x: f32,
        y: f32,
    },
    Repair {
        id: u32,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Unit {
    pub id: u32,
    pub owner: u8,
    pub kind: UnitKind,
    pub x: f32,
    pub y: f32,
    pub dx: f32,
    pub dy: f32,
    pub hp: f32,
    pub cd: u16,
    pub job: Job,
    /// global id of what it is shooting at, 0 = nothing
    pub target: u32,
    pub carry: f32,
    pub dig: f32,
    /// point it is steering to, and the destination that was chosen for
    pub wx: f32,
    pub wy: f32,
    pub gx: f32,
    pub gy: f32,
    pub way: bool,
    pub stuck: u16,
    /// where an idle unit returns to after a fight
    pub ax: f32,
    pub ay: f32,
    pub hit: u32,
    /// private id per seat, 0 = never seen
    pub pid: [u32; 8],
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Building {
    pub id: u32,
    pub owner: u8,
    pub kind: BuildingKind,
    pub x: f32,
    pub y: f32,
    pub hp: f32,
    pub built: f32,
    pub queue: Vec<UnitKind>,
    /// ticks spent on the first in line; 0 = waiting for steam
    pub prog: f32,
    pub cd: u16,
    pub target: u32,
    pub rally: Option<(f32, f32)>,
    pub hit: u32,
    pub pid: [u32; 8],
}

/// What a seat remembers of an enemy building.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Memory {
    pub id: u32,
    pub pid: u32,
    pub owner: u8,
    pub kind: BuildingKind,
    pub x: f32,
    pub y: f32,
    pub hp: f32,
    pub built: f32,
    pub seen: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Shell {
    pub owner: u8,
    pub from: (f32, f32),
    pub to: (f32, f32),
    pub start: u32,
    pub land: u32,
    pub kind: UnitKind,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Relay {
    pub owner: Option<u8>,
    pub taking: Option<u8>,
    pub progress: f32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Player {
    pub alive: bool,
    pub resign: bool,
    pub brass: f32,
    pub aether: f32,
    /// tenths of a point
    pub points10: u32,
    pub steam_used: u16,
    pub steam_cap: u16,
    /// private id - 1 -> global id
    pub ids: Vec<u32>,
    pub memory: Vec<Memory>,
    pub ore_seen: Vec<f32>,
    pub events: Vec<Ev>,
    /// damage to this player's Citadel per second (ring) and seat
    pub citadel_dmg: Vec<[f32; 8]>,
    /// path fields in use: goal cell, last tick used. Contents are derived.
    pub fields: Vec<(u16, u32)>,
    pub field_tick: u32,
    pub value_destroyed: f32,
    pub value_lost: f32,
    pub mined: f32,
    pub units_made: u32,
    pub knockouts: u8,
    pub out_tick: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct State {
    pub cfg: MatchConfig,
    pub tick: u32,
    pub next_id: u32,
    /// sorted by id, as ids only grow
    pub units: Vec<Unit>,
    pub buildings: Vec<Building>,
    pub shells: Vec<Shell>,
    pub ores: Vec<f32>,
    pub relays: Vec<Relay>,
    pub players: Vec<Player>,
}

/// Same as `ar_proto::Event`, whose JSON tagging the snapshot format can't read back.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Ev {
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
impl From<Ev> for Event {
    fn from(e: Ev) -> Event {
        match e {
            Ev::Rejected { order, reason } => Event::Rejected { order, reason },
            Ev::UnitLost { id, kind, x, y } => Event::UnitLost { id, kind, x, y },
            Ev::BuildingLost { id, kind } => Event::BuildingLost { id, kind },
            Ev::UnitReady { id, kind } => Event::UnitReady { id, kind },
            Ev::BuildingReady { id, kind } => Event::BuildingReady { id, kind },
            Ev::UnderAttack { id, x, y } => Event::UnderAttack { id, x, y },
            Ev::RelayTaken { relay, owner } => Event::RelayTaken { relay, owner },
            Ev::KnockedOut { player, by } => Event::KnockedOut { player, by },
        }
    }
}
