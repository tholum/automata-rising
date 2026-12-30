use super::*;
// Weng-Lin Plackett-Luce update, one single-player team per seat,
// strict placings. Use the pre-match posterior for every calculation.
pub(super) fn update(db: &Connection, seats: &[Seat], result: &MatchResult) -> Result<()> {
    let mut teams = Vec::new();
    for &idx in &result.placing {
        let s = &seats[idx as usize];
        let (mu, sigma): (f64, f64) = db
            .query_row("select mu,sigma from accounts where id=?", [s.owner], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?
            .unwrap_or((25., 25. / 3.));
        let var = sigma * sigma + (25f64 / 300.).powi(2);
        teams.push((s, mu, var));
    }
    let c = teams
        .iter()
        .map(|t| t.2 + (25f64 / 6.).powi(2))
        .sum::<f64>()
        .sqrt();
    for (i, &(seat, mu, var)) in teams.iter().enumerate() {
        if seat.owner == 0 {
            continue;
        }
        let mut omega = 0.;
        let mut delta = 0.;
        for q in 0..=i {
            let p = 1.
                / teams[q..]
                    .iter()
                    .map(|t| ((t.1 - mu) / c).exp())
                    .sum::<f64>();
            omega += if i == q { 1. - p } else { -p };
            delta += p * (1. - p);
        }
        let mean = mu + var / c * omega;
        let sigma = (var * (1. - var.sqrt() / c * var / (c * c) * delta).max(1e-4)).sqrt();
        db.execute("update accounts set mu=?,sigma=?,wins=wins+?,played=played+1,class=?,last_game=? where id=?",params![mean,sigma,i==0,seat.class,now(),seat.owner])?;
    }
    Ok(())
}
