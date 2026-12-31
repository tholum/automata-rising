use super::*;
pub(crate) const START: f64 = 1200.;
/// Elo for 2 to 8 players. Every pair of accounts counts as one duel, decided
/// by who placed higher, and a match moves a rating by at most K in total.
/// House seats (owner 0) are left out: beating them must not earn rating.
/// `placed` lists (rating, K) from first to last place.
fn changes(placed: &[(f64, f64)]) -> Vec<f64> {
    let duels = placed.len().saturating_sub(1).max(1) as f64;
    placed
        .iter()
        .enumerate()
        .map(|(i, &(own, k))| {
            let sum: f64 = placed
                .iter()
                .enumerate()
                .filter(|(j, _)| *j != i)
                .map(|(j, &(other, _))| {
                    let expected = 1. / (1. + 10f64.powf((other - own) / 400.));
                    f64::from(u8::from(i < j)) - expected
                })
                .sum();
            k * sum / duels
        })
        .collect()
}
/// K outside the automatic ladder, where players choose their opponents.
fn hosted(played: i64) -> f64 {
    if played < 30 {
        40.
    } else {
        20.
    }
}
/// K in the automatic ladder: the same for every bot, by how many ladder matches
/// ago it was new. It eases from 80 to 20 over 24 matches.
fn automatic(settled: i64) -> f64 {
    (80. / (1. + settled as f64 / 8.)).max(20.)
}
/// A bot with other code is a new bot to the ladder, but it keeps its Elo. That
/// counts at most once per SETTLE matches, so uploading often gains nothing.
const SETTLE: i64 = 20;
fn settled(before: i64, rated: Option<&str>, source: Option<&str>) -> (i64, bool) {
    match (rated, source) {
        (None, Some(_)) => (before, true),
        (Some(a), Some(b)) if a != b && before >= SETTLE => (0, true),
        _ => (before, false),
    }
}
fn accounts<'a>(seats: &'a [Seat], result: &MatchResult) -> Vec<&'a Seat> {
    result
        .placing
        .iter()
        .filter_map(|&i| seats.get(i as usize))
        .filter(|s| s.owner != 0)
        .collect()
}
pub(super) fn update(db: &Connection, g: &Game, result: &MatchResult) -> Result<()> {
    let won = g.seats.get(result.winner as usize).map(|s| s.owner);
    let seats = accounts(&g.seats, result);
    let mut before = vec![];
    for s in &seats {
        let row: Option<(f64, i64, i64, Option<String>)> = db
            .query_row(
                "select elo,played,settled,rated_source from accounts where id=?",
                [s.owner],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let (elo, played, count, rated) = row.unwrap_or((START, 0, 0, None));
        if !g.automatic {
            before.push((elo, hosted(played)));
            continue;
        }
        let (count, new) = settled(count, rated.as_deref(), s.source.as_deref());
        before.push((elo, automatic(count)));
        db.execute(
            "update accounts set settled=?,rated_source=iif(?,?,rated_source) where id=?",
            params![count + 1, new, s.source, s.owner],
        )?;
    }
    for (s, change) in seats.iter().zip(changes(&before)) {
        db.execute(
            "update accounts set elo=elo+?,wins=wins+?,played=played+1,class=?,last_game=? where id=?",
            params![change, won == Some(s.owner), s.class, now(), s.owner],
        )?;
        db.execute(
            "insert into elo_changes select id,?,? from accounts where id=?",
            params![now(), change, s.owner],
        )?;
    }
    db.execute("delete from elo_changes where at<?", [now() - 86400])?;
    Ok(())
}
/// Databases from before Elo: play the ratings through again from the results.
pub(crate) fn rebuild(db: &Connection) -> anyhow::Result<()> {
    let mut now: HashMap<i64, (f64, i64)> = HashMap::new();
    let mut versions: HashMap<(i64, String), f64> = HashMap::new();
    let mut stmt = db.prepare("select data from games where status='finished' order by rowid")?;
    for data in stmt.query_map([], |r| r.get::<_, String>(0))? {
        let g: Game = serde_json::from_str(&data?)?;
        let Some(result) = &g.result else { continue };
        let seats = accounts(&g.seats, result);
        let before: Vec<_> = seats
            .iter()
            .map(|s| *now.get(&s.owner).unwrap_or(&(START, 0)))
            .collect();
        let rated: Vec<_> = before.iter().map(|&(e, n)| (e, hosted(n))).collect();
        for ((s, change), (elo, played)) in seats.iter().zip(changes(&rated)).zip(&before) {
            now.insert(s.owner, (elo + change, played + 1));
            let version = s.declared.version.clone().unwrap_or_default();
            versions.insert((s.owner, version), elo + change);
        }
    }
    for (id, (elo, _)) in now {
        db.execute("update accounts set elo=? where id=?", params![elo, id])?;
    }
    db.execute("update versions set rating=?", [START])?;
    for ((id, version), elo) in versions {
        db.execute(
            "update versions set rating=? where owner=? and version=?",
            params![elo, id, version],
        )?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn elo() {
        let even = changes(&[(1200., 20.), (1200., 20.)]);
        assert_eq!(even, [10., -10.]);
        // An upset pays more than the expected result, and new bots move faster.
        assert!(changes(&[(1200., 20.), (1600., 20.)])[0] > 18.);
        assert!(changes(&[(1600., 20.), (1200., 20.)])[0] < 2.);
        assert_eq!(changes(&[(1200., 40.), (1200., 20.)]), [20., -10.]);
        // Eight equal players: the top gains K/2, the middle hardly moves.
        let all = changes(&[(1200., 20.); 8]);
        assert!((all[0] - 10.).abs() < 1e-9 && all[3].abs() < 2.);
        assert!(all.iter().sum::<f64>().abs() < 1e-9);
        assert_eq!(changes(&[(1200., 20.)]), [0.]);
    }
    #[test]
    fn new_code_settles_again() {
        assert_eq!([0, 8, 24, 500].map(automatic), [80., 40., 20., 20.]);
        assert_eq!([0, 29, 30].map(hosted), [40., 40., 20.]);
        // The first script seen is only noted. The same one changes nothing.
        assert_eq!(settled(300, None, Some("a")), (300, true));
        assert_eq!(settled(300, Some("a"), Some("a")), (300, false));
        assert_eq!(settled(300, Some("a"), Some("b")), (0, true));
        // While settling, more uploads wait their turn.
        assert_eq!(settled(19, Some("a"), Some("b")), (19, false));
        assert_eq!(settled(20, Some("a"), Some("b")), (0, true));
        assert_eq!(settled(300, Some("a"), None), (300, false));
    }
}
