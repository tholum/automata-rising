// The ringside announcer's queue: one line at a time, no line twice within 30 s,
// stale calls dropped. Pure logic: the caller supplies the clock (ms).

export const REPEAT_MS = 30_000;
const GAP_MS = 250;

export type Call =
  | 'start'
  | 'first_blood'
  | 'relay'
  | 'ko'
  | 'last_two'
  | 'overtime'
  | 'final'
  | 'bell'
  | 'win_ko'
  | 'win_points'
  | 'comeback';

/** priority: higher speaks first. ttl: how long the call is still worth making, ms. */
export const CALLS: Record<Call, { priority: number; ttl: number }> = {
  win_ko: { priority: 10, ttl: 30_000 },
  win_points: { priority: 10, ttl: 30_000 },
  bell: { priority: 11, ttl: 8_000 },
  // the shout comes before the bell and the verdict it leads to
  ko: { priority: 12, ttl: 9_000 },
  last_two: { priority: 7, ttl: 10_000 },
  overtime: { priority: 7, ttl: 10_000 },
  start: { priority: 6, ttl: 5_000 },
  final: { priority: 6, ttl: 8_000 },
  comeback: { priority: 5, ttl: 8_000 },
  first_blood: { priority: 4, ttl: 6_000 },
  relay: { priority: 1, ttl: 2_500 },
};

interface Pending {
  call: Call;
  expires: number;
  order: number;
}

export class AnnouncerQueue {
  private pending: Pending[] = [];
  private played = new Map<string, number>();
  private busyUntil = 0;
  private order = 0;

  constructor(
    private readonly lines: (call: Call) => readonly string[],
    private readonly random: () => number = Math.random
  ) {}

  get length(): number {
    return this.pending.length;
  }

  push(call: Call, now: number): void {
    // two knockouts may both be called; anything else once
    const limit = call === 'ko' ? 2 : 1;
    if (this.pending.filter((p) => p.call === call).length >= limit) return;
    this.pending.push({ call, expires: now + CALLS[call].ttl, order: this.order++ });
    this.pending.sort((a, b) => CALLS[b.call].priority - CALLS[a.call].priority || a.order - b.order);
    this.pending.length = Math.min(this.pending.length, 5);
  }

  /** The next line to say, or null. Follow a line with speaking() or the queue stays held. */
  next(now: number): string | null {
    if (now < this.busyUntil) return null;
    this.pending = this.pending.filter((p) => p.expires > now);
    while (this.pending.length) {
      const { call } = this.pending.shift()!;
      const fresh = this.lines(call).filter((l) => now - (this.played.get(l) ?? -Infinity) >= REPEAT_MS);
      if (!fresh.length) continue;
      const line = fresh[Math.floor(this.random() * fresh.length)];
      this.played.set(line, now);
      this.busyUntil = Infinity;
      return line;
    }
    return null;
  }

  speaking(now: number, durationMs: number): void {
    this.busyUntil = now + durationMs + GAP_MS;
  }

  /** Drop what is waiting (seek, new match). The line being spoken finishes. */
  clear(): void {
    this.pending = [];
  }

  /** The line was cut off. */
  silence(): void {
    this.pending = [];
    this.busyUntil = 0;
  }
}
