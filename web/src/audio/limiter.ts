// Voice limits and rate limits. Pure logic: the caller supplies the clock (ms).

export interface SoundRule {
  /** Most copies of this sound at once. */
  max: number;
  /** Least time between two starts, ms. */
  gap: number;
  /** When the global limit is hit, a higher number steals a voice from a lower one. */
  priority: number;
}

interface Voice {
  id: number;
  name: string;
  priority: number;
  end: number;
}

export interface Grant {
  id: number;
  /** Voice the caller must stop to make room. */
  evict?: number;
}

export class VoiceLimiter {
  private voices: Voice[] = [];
  private last = new Map<string, number>();
  private nextId = 1;

  constructor(private readonly maxVoices = 24) {}

  get active(): number {
    return this.voices.length;
  }

  request(name: string, rule: SoundRule, now: number, durationMs: number): Grant | null {
    this.voices = this.voices.filter((v) => v.end > now);
    if (now - (this.last.get(name) ?? -Infinity) < rule.gap) return null;
    if (this.voices.filter((v) => v.name === name).length >= rule.max) return null;

    let evict: number | undefined;
    if (this.voices.length >= this.maxVoices) {
      const weakest = this.voices.reduce((a, b) => (b.priority < a.priority || (b.priority === a.priority && b.end < a.end) ? b : a));
      if (weakest.priority >= rule.priority) return null;
      evict = weakest.id;
      this.voices = this.voices.filter((v) => v !== weakest);
    }

    const id = this.nextId++;
    this.voices.push({ id, name, priority: rule.priority, end: now + durationMs });
    this.last.set(name, now);
    return { id, evict };
  }

  clear(): void {
    this.voices = [];
    this.last.clear();
  }
}
