//! How fast unwatched ladder matches run. The server looks for the speed that
//! keeps the whole machine close to a CPU target, so it needs no tuning when the
//! bots get heavier or the machine changes.
use std::collections::VecDeque;

pub const MAX: f32 = 20.;
/// Half of this is the first speed on a new installation.
pub const FIRST: f32 = 10.;
/// No change while the CPU is this close to the target.
const BAND: f32 = 0.05;
const PANIC: f32 = 0.9;

struct Sample {
    at: f64,
    busy: u64,
    total: u64,
}
pub struct Pace {
    pub speed: f32,
    /// The last speed that held up. Recovery is quick up to half of it.
    pub good: f32,
    /// Share of the whole machine in use, 0 to 1.
    pub cpu: f32,
    /// Simulated ticks against what the speed asks for, since the last change.
    done: f32,
    asked: f32,
    samples: VecDeque<Sample>,
    changed: f64,
}
impl Pace {
    pub fn new(good: f32) -> Self {
        let good = good.clamp(1., MAX);
        Self {
            speed: (good / 2.).max(1.),
            good,
            cpu: 0.,
            done: 0.,
            asked: 0.,
            samples: VecDeque::new(),
            changed: f64::MIN,
        }
    }
    fn usage(&self, since: f64) -> Option<(f32, f64)> {
        let last = self.samples.back()?;
        let first = self.samples.iter().find(|s| s.at >= since)?;
        let total = last.total.saturating_sub(first.total);
        (total > 0).then(|| {
            let busy = last.busy.saturating_sub(first.busy);
            (busy as f32 / total as f32, last.at - first.at)
        })
    }
    /// How much of the wanted speed the matches reach. 1 is all of it.
    pub fn kept(&self) -> f32 {
        if self.asked < 100. {
            1.
        } else {
            (self.done / self.asked).min(1.)
        }
    }
    fn set(&mut self, at: f64, speed: f32) {
        self.speed = speed.clamp(1., MAX);
        self.changed = at;
        self.done = 0.;
        self.asked = 0.;
    }
    /// Call about once a second. `cpu` counts busy and total time since boot,
    /// `fast` is how many matches run at this speed, and `ticks` is what those
    /// simulated against what they were asked to since the last call.
    pub fn tick(&mut self, at: f64, cpu: (u64, u64), target: f32, fast: usize, ticks: (f32, f32)) {
        if self.changed == f64::MIN {
            self.changed = at;
        }
        self.samples.push_back(Sample {
            at,
            busy: cpu.0,
            total: cpu.1,
        });
        while self.samples.front().is_some_and(|s| s.at < at - 31.) {
            self.samples.pop_front();
        }
        self.cpu = self.usage(at - 30.).map_or(0., |u| u.0);
        if fast == 0 {
            // Without fast matches the load says nothing about their speed.
            self.set(at, self.speed);
            return;
        }
        self.done += ticks.0;
        self.asked += ticks.1;
        if let Some((now, span)) = self.usage((at - 20.).max(self.changed)) {
            // A test match or an upload fills the machine for some seconds, at the
            // lowest priority. Only a load that outlasts a normal cut is trouble.
            if span >= 18. && now > PANIC && self.speed > 1. {
                self.set(at, 1.);
                return;
            }
        }
        // Skip the moment right after a change, then wait for a fair average.
        let Some((cpu, span)) = self.usage((at - 30.).max(self.changed + 2.)) else {
            return;
        };
        let kept = self.kept();
        if span >= 10. && (cpu > target + BAND || kept < 0.8) {
            let cut = (target / cpu)
                .min(1.)
                .min(if kept < 0.8 { kept } else { 1. });
            self.set(at, self.speed * cut.max(0.5));
            // Forget slowly: the load may pass.
            self.good = (self.good * 0.9).max(self.speed);
        } else if span >= 10. && cpu < target - BAND && self.speed < self.good / 2. {
            self.set(at, self.good / 2.);
        } else if span >= 25. {
            if cpu < target - BAND {
                // Half of the way there, so that it doesn't overshoot.
                let room = (target / cpu.max(0.01) - 1.) / 2.;
                self.set(at, self.speed * (1. + room.min(0.3)));
                self.good = self.good.max(self.speed);
            } else {
                self.good = self.speed;
            }
        }
    }
}
/// Busy and total CPU time of the machine since boot. Time that the host of a
/// virtual machine gave to others counts as busy: it can't be used either.
pub fn cpu() -> Option<(u64, u64)> {
    parse(&std::fs::read_to_string("/proc/stat").ok()?)
}
fn parse(stat: &str) -> Option<(u64, u64)> {
    let line = stat.lines().next()?.strip_prefix("cpu ")?;
    // user nice system idle iowait irq softirq steal. Guest time is in user.
    let v: Vec<u64> = line
        .split_whitespace()
        .take(8)
        .map_while(|x| x.parse().ok())
        .collect();
    let total = v.iter().sum();
    (v.len() == 8).then(|| (total - v[3] - v[4], total))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// A machine where each step of speed costs `cost`, on top of `base`.
    struct Machine {
        pace: Pace,
        at: f64,
        busy: f64,
        base: f32,
        cost: f32,
        fast: usize,
    }
    impl Machine {
        fn new(cost: f32) -> Self {
            let pace = Pace::new(FIRST);
            Self {
                pace,
                at: 0.,
                busy: 0.,
                base: 0.05,
                cost,
                fast: 6,
            }
        }
        fn run(&mut self, seconds: usize) -> Vec<f32> {
            (0..seconds)
                .map(|_| {
                    let want =
                        self.base + self.cost * self.pace.speed * (self.fast > 0) as u8 as f32;
                    let room = ((1. - self.base) / (want - self.base).max(1e-6)).min(1.);
                    self.at += 1.;
                    self.busy += want.min(1.) as f64 * 1000.;
                    let asked = self.pace.speed * 10. * self.fast as f32;
                    let cpu = (self.busy as u64, (self.at * 1000.) as u64);
                    self.pace
                        .tick(self.at, cpu, 0.65, self.fast, (asked * room, asked));
                    self.pace.speed
                })
                .collect()
        }
    }
    #[test]
    fn finds_the_speed_and_stays() {
        for cost in [0.03, 0.06, 0.1, 0.2] {
            let mut m = Machine::new(cost);
            m.run(1200);
            let load = m.base + cost * m.pace.speed;
            assert!(
                (0.59..0.71).contains(&load) || m.pace.speed == MAX,
                "{cost} {load}"
            );
            let steady = m.run(600);
            assert!(steady.iter().all(|s| *s == steady[0]), "{cost} {steady:?}");
        }
    }
    #[test]
    fn overload_drops_to_real_time_and_recovers() {
        let mut m = Machine::new(0.06);
        m.run(900);
        let before = m.pace.speed;
        m.base = 0.6;
        m.cost = 0.4;
        let hit = m.run(60);
        assert!(hit.contains(&1.));
        m.base = 0.05;
        m.cost = 0.06;
        m.run(60);
        assert!(m.pace.speed >= before / 3., "{}", m.pace.speed);
        m.run(600);
        assert!((m.pace.speed / before - 1.).abs() < 0.2);
    }
    #[test]
    fn a_short_spike_costs_little() {
        let mut m = Machine::new(0.06);
        m.run(900);
        let before = m.pace.speed;
        m.base = 0.65;
        let dip = m.run(12);
        m.base = 0.05;
        assert!(dip.iter().chain(&m.run(20)).all(|s| *s >= before * 0.45));
        m.run(150);
        assert!(m.pace.speed > before * 0.85, "{} {before}", m.pace.speed);
    }
    #[test]
    fn heavier_bots_slow_it_down() {
        let mut m = Machine::new(0.05);
        m.run(900);
        m.cost = 0.07;
        m.run(40);
        assert!(m.base + m.cost * m.pace.speed < 0.71);
    }
    #[test]
    fn never_climbs_unused_or_behind() {
        let mut m = Machine::new(0.03);
        m.fast = 0;
        m.run(600);
        assert_eq!(m.pace.speed, FIRST / 2.);
        // One heavy match can lag on a machine with idle cores.
        let mut p = Pace::new(FIRST);
        for i in 0..100u64 {
            p.tick(i as f64, (i * 100, i * 1000), 0.65, 1, (25., 50.));
        }
        assert!(p.speed < 3., "{}", p.speed);
    }
    #[test]
    fn reads_proc_stat() {
        let stat = "cpu  440714 324340 56483 7675959 2811 0 3880 102257 0 0\ncpu0 1 2 3\n";
        let busy = 440714 + 324340 + 56483 + 3880 + 102257;
        assert_eq!(parse(stat), Some((busy, busy + 7675959 + 2811)));
        assert_eq!(parse("cpu 1 2"), None);
        assert!(cpu().is_some());
    }
}
