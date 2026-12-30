//! Little-endian Float32Array layout shared with sdk/js/game.js. IDs, ticks
//! and enum indices are exact integers at match scale. Each table gets a
//! start/end pair, so an unused army or shell list costs no JS allocations.
use ar_proto::*;

#[derive(Default)]
struct Packet(Vec<u8>);
impl Packet {
    fn push(&mut self, floats: &[f32]) {
        self.0.extend(floats.iter().flat_map(|v| v.to_le_bytes()));
    }
    fn set(&mut self, i: usize, value: f32) {
        self.0[4 * i..4 * i + 4].copy_from_slice(&value.to_le_bytes());
    }
    fn mark(&mut self, i: usize) {
        self.set(i, (self.0.len() / 4) as f32)
    }
}

pub fn encode(view: &View, groups: &[GroupOrder], memo: Option<&str>) -> (Vec<u8>, usize) {
    let mut p = Packet::default();
    p.push(&[
        view.tick as f32,
        view.brass,
        view.aether,
        view.steam_used as f32,
        view.steam_cap as f32,
    ]);
    p.0.resize(32 * 4, 0);
    let mut counts = [0f32; 13];
    p.set(28, groups.len() as f32);
    p.mark(5);
    for v in &view.players {
        p.push(&[v.alive as u8 as f32, v.points as f32, v.base_x, v.base_y]);
    }
    for (i, units) in [&view.units, &view.enemy_units].into_iter().enumerate() {
        p.mark(6 + i);
        for u in units {
            if i == 0 {
                counts[u.kind as usize] += 1.;
            }
            let state = match u.state.as_deref() {
                Some("idle") => 1,
                Some("move") => 2,
                Some("attack") => 3,
                Some("target") => 4,
                Some("hold") => 5,
                Some("mine") => 6,
                Some("build") => 7,
                Some("repair") => 8,
                _ => 0,
            };
            // Before the tinker reaches a site it is not yet a building.
            if i == 0 && state == 7 {
                p.set(27, 1.);
            }
            if i == 0 && state == 1 && u.kind == UnitKind::Tinker {
                p.set(29, 1.);
            }
            p.push(&[
                u.id as f32,
                u.owner as f32,
                u.kind as u8 as f32,
                u.x,
                u.y,
                u.hp,
                u.max_hp,
                state as f32,
                u.cooldown.map_or(-1., |c| c as f32),
            ]);
        }
    }
    for (i, buildings) in [&view.buildings, &view.enemy_buildings]
        .into_iter()
        .enumerate()
    {
        p.mark(8 + i);
        for b in buildings {
            if i == 0 {
                counts[6 + b.kind as usize] += 1.;
                for &k in &b.queue {
                    counts[k as usize] += 1.;
                }
            }
            p.push(&[
                b.id as f32,
                b.owner as f32,
                b.kind as u8 as f32,
                b.x,
                b.y,
                b.hp,
                b.max_hp,
                b.built,
                b.seen_tick as f32,
                b.queue.len() as f32,
            ]);
            for &k in &b.queue {
                p.push(&[k as u8 as f32]);
            }
        }
    }
    p.mark(10);
    for s in &view.shells {
        p.push(&[
            s.owner as f32,
            s.x,
            s.y,
            s.land_tick as f32,
            s.radius,
            s.damage,
        ]);
    }
    p.mark(11);
    for r in &view.relays {
        p.push(&[
            r.id as f32,
            r.x,
            r.y,
            r.owner.map_or(-1., f32::from),
            r.capturing.map_or(-1., f32::from),
            r.progress,
            r.worth as f32,
        ]);
    }
    p.mark(12);
    for o in &view.ores {
        p.push(&[o.id as f32, o.x, o.y, o.amount]);
    }
    p.mark(13);
    for (i, count) in counts.into_iter().enumerate() {
        p.set(14 + i, count);
    }
    let bytes = p.0.len();
    // Only sparse, variable-length metadata is JSON. Keep memo raw so it
    // can be decoded separately and won't be applied as JavaScript source.
    if !view.events.is_empty() || !groups.is_empty() || memo.is_some() {
        serde_json::to_writer(&mut p.0, &(&view.events, groups, memo)).unwrap();
    }
    (p.0, bytes)
}
