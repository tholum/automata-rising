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
/// Ladder matches after which the rating of one version is dependable. Until
/// then the ladder prefers the bot and lets it play more matches at once.
pub const SETTLE: u32 = 100;
/// How far a bot's strength usually is from where its rating starts: from 1200
/// for a new bot, from the old version's Elo for a new version. In Elo.
const SPREAD_NEW: f64 = 150.;
const SPREAD_VERSION: f64 = 80.;
const LOGIT: f64 = std::f64::consts::LN_10 / 400.;

/// One version of a bot. Its strength does not change, so all its matches count
/// the same, however long ago they were.
struct Version {
    base: f64,
    spread: f64,
    elo: f64,
    matches: u32,
}
/// Ladder ratings: the Elo values that explain all results between versions
/// best, instead of a sum of steps that never comes to rest.
#[derive(Default)]
pub struct Fit {
    ids: HashMap<(i64, String), usize>,
    versions: Vec<Version>,
    /// The version each bot started its latest ladder match with, and when.
    current: HashMap<i64, (usize, i64)>,
    /// How often the first placed above the second.
    duels: HashMap<(usize, usize), f64>,
}
impl Fit {
    pub fn matches(&self, owner: i64, source: &str) -> u32 {
        self.ids
            .get(&(owner, source.to_owned()))
            .map_or(0, |&i| self.versions[i].matches)
    }
    fn add(&mut self, owner: i64, source: &str, base: f64, spread: f64) -> usize {
        self.versions.push(Version {
            base,
            spread,
            elo: base,
            matches: 0,
        });
        let i = self.versions.len() - 1;
        self.ids.insert((owner, source.to_owned()), i);
        i
    }
    /// `placed` lists versions from first to last place.
    fn record(&mut self, placed: &[usize]) {
        for (i, &a) in placed.iter().enumerate() {
            self.versions[a].matches += 1;
            for &b in &placed[i + 1..] {
                *self.duels.entry((a, b)).or_default() += 1.;
            }
        }
    }
    fn seen(&mut self, owner: i64, version: usize, started_at: i64) {
        let c = self.current.entry(owner).or_insert((version, started_at));
        // A match of the old version can end after one of the new version.
        if started_at >= c.1 {
            *c = (version, started_at)
        }
    }
    /// Newton steps towards the most likely ratings, from where they are now.
    fn solve(&mut self, rounds: usize) {
        for _ in 0..rounds {
            let mut slope: Vec<_> = self
                .versions
                .iter()
                .map(|v| {
                    let weight = 1. / (v.spread * v.spread);
                    ((v.base - v.elo) * weight, weight)
                })
                .collect();
            for (&(a, b), n) in &self.duels {
                let upset =
                    1. / (1. + ((self.versions[a].elo - self.versions[b].elo) * LOGIT).exp());
                let (push, bend) = (n * upset * LOGIT, n * upset * (1. - upset) * LOGIT * LOGIT);
                slope[a].0 += push;
                slope[b].0 -= push;
                slope[a].1 += bend;
                slope[b].1 += bend;
            }
            let mut largest: f64 = 0.;
            for (v, (push, bend)) in self.versions.iter_mut().zip(slope) {
                // Half steps, or two bots that only met each other overshoot.
                let step = (push / bend / 2.).clamp(-100., 100.);
                v.elo += step;
                largest = largest.max(step.abs());
            }
            // Duels only fix differences. The common level follows from the starts.
            let (off, weight) = self.versions.iter().fold((0., 0.), |(o, w), v| {
                let x = 1. / (v.spread * v.spread);
                (o + (v.base - v.elo) * x, w + x)
            });
            if weight > 0. {
                self.versions.iter_mut().for_each(|v| v.elo += off / weight);
            }
            if largest < 0.01 {
                break;
            }
        }
    }
    /// Ratings from the matches that are still stored. Where each version started
    /// is stored too. A database from before this gets its ratings worked out.
    pub fn load(db: &Connection) -> anyhow::Result<Self> {
        let mut fit = Self::default();
        let known: HashMap<(i64, String), (f64, f64)> = db
            .prepare("select owner,source,base,spread from ratings")?
            .query_map([], |r| Ok(((r.get(0)?, r.get(1)?), (r.get(2)?, r.get(3)?))))?
            .collect::<std::result::Result<_, _>>()?;
        let tx = db.unchecked_transaction()?;
        let mut stmt = db.prepare(
            "select data from games where json_extract(data,'$.automatic')=1 and status='finished' order by rowid",
        )?;
        for data in stmt.query_map([], |r| r.get::<_, String>(0))? {
            let g: Game = serde_json::from_str(&data?)?;
            let Some(result) = &g.result else { continue };
            let mut placed = vec![];
            for s in accounts(&g.seats, result) {
                let Some(source) = &s.source else { continue };
                let key = (s.owner, source.clone());
                let i = match (fit.ids.get(&key), known.get(&key)) {
                    (Some(&i), _) => i,
                    (None, Some(&(base, spread))) => fit.add(s.owner, source, base, spread),
                    (None, None) => {
                        fit.solve(20);
                        let old = fit.current.get(&s.owner).map(|c| fit.versions[c.0].elo);
                        fit.start(db, s.owner, source, old.unwrap_or(START), old.is_none())?
                    }
                };
                fit.seen(s.owner, i, g.started_at.unwrap_or(0));
                placed.push(i);
            }
            fit.record(&placed);
        }
        drop(stmt);
        fit.solve(500);
        if known.is_empty() {
            for (&owner, &(i, _)) in &fit.current {
                let v = &fit.versions[i];
                db.execute(
                    "update accounts set elo=?,settled=? where id=? and active_script is not null",
                    params![v.elo, v.matches, owner],
                )?;
            }
        }
        tx.commit()?;
        Ok(fit)
    }
    fn start(
        &mut self,
        db: &Connection,
        owner: i64,
        source: &str,
        base: f64,
        new_bot: bool,
    ) -> rusqlite::Result<usize> {
        let spread = if new_bot { SPREAD_NEW } else { SPREAD_VERSION };
        db.execute(
            "insert or ignore into ratings select id,?,?,? from accounts where id=?",
            params![source, base, spread, owner],
        )?;
        Ok(self.add(owner, source, base, spread))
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
/// The new Elo of everyone in a match that counts for a rating.
struct Rated {
    owner: i64,
    elo: f64,
    change: f64,
}
/// Ladder matches rate the version of the script that played.
fn ladder(db: &Connection, fit: &mut Fit, g: &Game, seats: &[&Seat]) -> Result<Vec<Rated>> {
    let mut placed = vec![];
    let mut shown = vec![];
    for s in seats {
        let row: Option<(f64, bool)> = db
            .query_row(
                "select elo,rated_source is null from accounts where id=?",
                [s.owner],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (elo, new_bot) = row.unwrap_or((START, true));
        let source = s.source.as_deref().unwrap_or("");
        // New code starts with the Elo of the old. Code that was here before
        // goes back to what it earned.
        let i = match fit.ids.get(&(s.owner, source.to_owned())) {
            Some(&i) => i,
            None => fit.start(db, s.owner, source, elo, new_bot)?,
        };
        fit.seen(s.owner, i, g.started_at.unwrap_or(0));
        placed.push(i);
        shown.push(elo);
    }
    fit.record(&placed);
    fit.solve(30);
    let mut rated = vec![];
    for ((s, i), elo) in seats.iter().zip(placed).zip(shown) {
        let now = &fit.versions[fit.current[&s.owner].0];
        rated.push(Rated {
            owner: s.owner,
            elo: now.elo,
            change: now.elo - elo,
        });
        if fit.current[&s.owner].0 == i {
            db.execute(
                "update accounts set settled=?,rated_source=? where id=?",
                params![now.matches, s.source, s.owner],
            )?;
        }
    }
    Ok(rated)
}
/// In hosted games and the live queue players choose whom they meet and may
/// decide by hand. They move the Elo of accounts outside the automatic ladder.
fn hosted_game(db: &Connection, seats: &[&Seat]) -> Result<Vec<Rated>> {
    let mut before = vec![];
    let mut fixed = vec![];
    for s in seats {
        let row: Option<(f64, i64, bool)> = db
            .query_row(
                "select elo,played,active_script is not null and rated_source is not null from accounts where id=?",
                [s.owner],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (elo, played, in_ladder) = row.unwrap_or((START, 0, false));
        before.push((elo, hosted(played)));
        fixed.push(in_ladder);
    }
    let changes = changes(&before);
    Ok(seats
        .iter()
        .zip(before)
        .zip(changes.into_iter().zip(fixed))
        .filter(|(_, (_, fixed))| !fixed)
        .map(|((s, (elo, _)), (change, _))| Rated {
            owner: s.owner,
            elo: elo + change,
            change,
        })
        .collect())
}
pub(super) fn update(db: &Connection, fit: &mut Fit, g: &Game, result: &MatchResult) -> Result<()> {
    let won = g.seats.get(result.winner as usize).map(|s| s.owner);
    let seats = accounts(&g.seats, result);
    for s in &seats {
        db.execute(
            "update accounts set wins=wins+?,played=played+1,class=?,last_game=? where id=?",
            params![won == Some(s.owner), s.class, now(), s.owner],
        )?;
    }
    let rated = if g.automatic {
        ladder(db, fit, g, &seats)?
    } else {
        hosted_game(db, &seats)?
    };
    for r in rated {
        db.execute(
            "update accounts set elo=? where id=?",
            params![r.elo, r.owner],
        )?;
        db.execute(
            "insert into elo_changes select id,?,? from accounts where id=?",
            params![now(), r.change, r.owner],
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
    use rand::SeedableRng;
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
    fn hosted_steps() {
        assert_eq!([0, 29, 30].map(hosted), [40., 40., 20.]);
    }
    /// Plays `n` matches between random bots of these true strengths.
    fn play(fit: &mut Fit, truth: &[f64], n: usize, rng: &mut impl Rng) {
        for _ in 0..n {
            let mut seats: Vec<usize> = (0..truth.len()).collect();
            seats.shuffle(rng);
            seats.truncate(rng.gen_range(2..=4));
            let mut luck: Vec<_> = seats
                .iter()
                .map(|&i| {
                    let u: f64 = rng.gen_range(1e-9..1.);
                    (truth[i] - (-u.ln()).ln() / LOGIT, i)
                })
                .collect();
            luck.sort_by(|a, b| b.0.total_cmp(&a.0));
            fit.record(&luck.iter().map(|x| x.1).collect::<Vec<_>>());
            fit.solve(30);
        }
    }
    #[test]
    fn ratings_come_to_rest_at_the_true_strength() {
        let mut rng = rand::rngs::StdRng::seed_from_u64(7);
        let truth = [1000., 1100., 1180., 1240., 1300., 1380.];
        let mut fit = Fit::default();
        for i in 0..truth.len() {
            fit.add(i as i64, "a", START, SPREAD_NEW);
        }
        play(&mut fit, &truth, 3000, &mut rng);
        for (v, t) in fit.versions.iter().zip(truth) {
            assert!((v.elo - t).abs() < 25., "{} {t}", v.elo);
        }
        // More of the same hardly moves them. Steps of up to 20 always would.
        let mut most: f64 = 0.;
        let before: Vec<_> = fit.versions.iter().map(|v| v.elo).collect();
        for _ in 0..200 {
            play(&mut fit, &truth, 1, &mut rng);
            for (v, b) in fit.versions.iter().zip(&before) {
                most = most.max((v.elo - b).abs());
            }
        }
        assert!(most < 12., "{most}");
        // A better version starts at the old Elo and takes the lead.
        let old = fit.versions[0].elo;
        let new = fit.add(0, "b", old, SPREAD_VERSION);
        assert_eq!(fit.versions[new].elo, old);
        let mut truth = truth.to_vec();
        truth[0] = -1e6;
        truth.push(1480.);
        play(&mut fit, &truth, 400, &mut rng);
        let best = (1..=new).max_by(|&a, &b| fit.versions[a].elo.total_cmp(&fit.versions[b].elo));
        assert_eq!(best, Some(new));
    }
    #[test]
    fn a_late_result_of_the_old_version_is_not_shown() {
        let mut fit = Fit::default();
        let (a, b) = (
            fit.add(1, "a", START, SPREAD_NEW),
            fit.add(1, "b", START, SPREAD_VERSION),
        );
        fit.seen(1, a, 10);
        fit.seen(1, b, 20);
        fit.seen(1, a, 15);
        assert_eq!(fit.current[&1].0, b);
        // Uploading the old code again brings its rating back.
        fit.seen(1, a, 30);
        assert_eq!(fit.current[&1].0, a);
        assert_eq!((fit.matches(1, "a"), fit.matches(2, "a")), (0, 0));
    }
}
