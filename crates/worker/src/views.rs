//! All three levels come exclusively from a seat's fogged local view.
use ar_proto::*;
use serde_json::json;
use std::fmt::Write;

fn name<T: serde::Serialize>(k: T) -> String {
    serde_json::to_value(k)
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

fn brief(v: &View) -> String {
    let mut s = format!(
        "{}s  brass {:.0}  aether {:.0}  steam {}/{}  Citadel {:.0} HP\n",
        v.tick / TPS,
        v.brass,
        v.aether,
        v.steam_used,
        v.steam_cap,
        v.buildings
            .iter()
            .find(|b| b.kind == BuildingKind::Citadel)
            .map_or(0., |b| b.hp)
    );
    for k in UnitKind::ALL {
        let n = v.units.iter().filter(|u| u.kind == *k).count();
        if n != 0 {
            let _ = write!(s, "{n} {} ", name(k));
        }
    }
    let _ = write!(s, "| {} enemies visible\nPoints", v.enemy_units.len());
    for (i, p) in v.players.iter().enumerate() {
        let _ = write!(
            s,
            " {i}={}",
            if p.alive {
                p.points.to_string()
            } else {
                "out".into()
            }
        );
    }
    s.push_str("\nRelays");
    for r in &v.relays {
        let _ = write!(
            s,
            " {}={}",
            r.id,
            r.owner.map_or("-".to_string(), |i| i.to_string())
        );
    }
    s
}

fn board(v: &View, r: f32) -> String {
    // Row zero is north. An enemy digit always takes precedence over terrain.
    const N: usize = 15;
    let mut grid = [[b'.'; N]; N];
    let mut mark = |x: f32, y: f32, c: u8| {
        let index = |n: f32| (((n / r + 1.) * (N as f32 / 2.)) as usize).min(N - 1);
        grid[index(-y)][index(x)] = c;
    };
    for relay in &v.relays {
        mark(relay.x, relay.y, b'+');
    }
    for b in v.buildings.iter().chain(&v.enemy_buildings) {
        mark(b.x, b.y, b'A' + b.owner);
    }
    for u in v.units.iter().chain(&v.enemy_units) {
        mark(u.x, u.y, b'0' + u.owner);
    }
    let groups: Vec<_> = UnitKind::ALL
        .iter()
        .filter_map(|k| {
            let (mut n, mut x, mut y) = (0, 0., 0.);
            for u in v.units.iter().filter(|u| u.kind == *k) {
                n += 1;
                x += u.x;
                y += u.y;
            }
            (n > 0).then(|| json!([k, n, (x / n as f32).round(), (y / n as f32).round()]))
        })
        .collect();
    json!({
        "brief":brief(v),"groups_kind_count_x_y":groups,"radius":r,
        "north_up":"0-7 units, A-H buildings (last seen), + relay",
        "grid":grid.iter().map(|row|std::str::from_utf8(row).unwrap()).collect::<Vec<_>>(),
        "bases_xy":v.players.iter().map(|p|[p.base_x.round(),p.base_y.round()]).collect::<Vec<_>>(),
        "relay_id_x_y_owner":v.relays.iter().map(|p|json!([p.id,p.x.round(),p.y.round(),p.owner])).collect::<Vec<_>>()
    }).to_string()
}

pub fn render(level: ViewLevel, v: &View, radius: f32) -> String {
    match level {
        ViewLevel::Brief => brief(v),
        ViewLevel::Board => board(v, radius),
        ViewLevel::Field => serde_json::to_string(v).unwrap(),
    }
}
