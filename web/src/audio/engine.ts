// The arena's sound: samples from /audio played through WebAudio. Silent until init().

import { TPS, type Fx, type MapKind, type Point, type RenderState } from '../types';
import { AnnouncerQueue, type Call } from './announcer';
import { VoiceLimiter, type SoundRule } from './limiter';
import { AUDIO_VERSION, LOOPS, SOUNDS, type SoundName } from './manifest';
import { place, type Listener, type Placement } from './spatial';
import { MatchWatch, type Cue } from './watch';

export type VolumeGroup = 'master' | 'sfx' | 'music' | 'ambience' | 'voice';
export interface AudioSettings extends Record<VolumeGroup, number> {
  muted: boolean;
}

const STORE_KEY = 'automata-audio';
const DEFAULTS: AudioSettings = { master: 0.8, sfx: 0.8, music: 0.5, ambience: 0.6, voice: 1, muted: false };
/** Effects are muted above this playback speed. */
export const MAX_SFX_SPEED = 2;

const rule = (max: number, gap: number, priority: number): SoundRule => ({ max, gap, priority });

/** Per-sound limits and mix level. */
export const SFX: Partial<Record<SoundName, SoundRule & { level: number }>> = {
  rifle: { ...rule(5, 60, 2), level: 0.4 },
  gatling: { ...rule(4, 110, 2), level: 0.4 },
  cannon: { ...rule(4, 120, 5), level: 0.75 },
  tower: { ...rule(3, 120, 3), level: 0.55 },
  flame: { ...rule(3, 180, 3), level: 0.45 },
  whistle: { ...rule(3, 200, 2), level: 0.3 },
  impact: { ...rule(4, 80, 5), level: 0.65 },
  boom_small: { ...rule(5, 70, 4), level: 0.6 },
  boom_big: { ...rule(3, 200, 6), level: 0.85 },
  collapse: { ...rule(3, 300, 6), level: 0.8 },
  citadel_ko: { ...rule(2, 500, 10), level: 1 },
  relay_cap: { ...rule(2, 600, 7), level: 0.55 },
  relay_lost: { ...rule(2, 600, 7), level: 0.55 },
  ready: { ...rule(1, 900, 1), level: 0.3 },
  hammer: { ...rule(2, 350, 1), level: 0.35 },
  mining: { ...rule(3, 180, 1), level: 0.25 },
  steam: { ...rule(1, 1800, 1), level: 0.25 },
  horn: { ...rule(1, 3000, 9), level: 0.9 },
  bell: { ...rule(1, 2000, 9), level: 0.9 },
  overtime: { ...rule(1, 5000, 9), level: 0.8 },
  click: { ...rule(2, 40, 8), level: 0.5 },
};

/** Fetched on init, before the first match sound (with the map's ambience). The rest load on first use. */
export const PRELOAD: readonly SoundName[] = [
  'click', 'rifle', 'gatling', 'cannon', 'tower', 'flame', 'impact', 'whistle', 'boom_small', 'horn', 'vo_start',
];

const MAX_FETCHES = 6;
const MUSIC = ['music_calm', 'music_battle', 'music_final'] as const;
const MUSIC_LEVEL = 0.55;
const AMBIENCE_LEVEL = 0.6;
const BEDS = { gyro: 0.45, boiler: 0.3 } as const;

interface Playing {
  source: AudioBufferSourceNode;
  gain: GainNode;
  pan?: StereoPannerNode;
}

export const audioUrl = (file: string) => `${import.meta.env.BASE_URL}audio/${file}.mp3?v=${AUDIO_VERSION}`;

export class ArenaSound {
  private ctx: AudioContext | null = null;
  private enabled = false;
  private settings: AudioSettings = loadSettings();
  private out: GainNode | null = null;
  private groups = {} as Record<Exclude<VolumeGroup, 'master'>, GainNode>;
  private ducks = {} as Record<'sfx' | 'music' | 'ambience', GainNode>;

  private buffers = new Map<string, AudioBuffer>();
  private loading = new Map<string, Promise<AudioBuffer | null>>();
  private lastVariant = new Map<SoundName, number>();
  private fetching = 0;
  private waiting: Array<() => void> = [];

  private limiter = new VoiceLimiter(24);
  private voices = new Map<number, Playing>();
  private speech: Playing | null = null;
  private announcer = new AnnouncerQueue((call: Call) => SOUNDS[`vo_${call}`]);
  private watch = new MatchWatch();
  private loops = new Map<string, Playing>();

  private map: MapKind | null = null;
  private heat = 0;
  private mood = 0;
  private alive = 0;
  private tick = 0;
  private lastUpdate = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  isEnabled(): boolean {
    return this.enabled;
  }

  toggle(): boolean {
    if (this.enabled) this.disable();
    else this.init();
    return this.enabled;
  }

  /** Call from a click: browsers only start audio from one. */
  init(): void {
    if (this.enabled) return;
    try {
      if (!this.ctx) this.build();
      this.enabled = true;
      if (!document.hidden) void this.ctx!.resume();
    } catch (err) {
      console.warn('Audio unavailable:', err);
      this.enabled = false;
      return;
    }
    document.addEventListener('visibilitychange', this.onVisibility);
    document.addEventListener('click', this.onClick, true);
    this.timer = setInterval(() => this.pump(), 150);
    this.lastUpdate = performance.now();
    const first = PRELOAD.flatMap((n) => [...SOUNDS[n]]);
    if (this.map) first.push(`amb_${this.map}`);
    // the music is the biggest download, so it waits for the sounds of the match
    void Promise.all(first.map((f) => this.load(f))).then(() => {
      if (!this.enabled) return;
      this.startBeds();
    });
    this.sfx('click');
  }

  disable(): void {
    if (!this.enabled) return;
    this.enabled = false;
    this.detach();
    this.stopEffects();
    this.hush();
    void this.ctx?.suspend();
  }

  dispose(): void {
    this.enabled = false;
    this.detach();
    this.stopEffects();
    this.hush();
    for (const l of this.loops.values()) l.source.stop();
    this.loops.clear();
    void this.ctx?.close();
    this.ctx = null;
    this.buffers.clear();
    this.loading.clear();
  }

  getSettings(): Readonly<AudioSettings> {
    return this.settings;
  }

  setVolume(group: VolumeGroup, v: number): void {
    this.settings[group] = Math.max(0, Math.min(1, v));
    this.applyVolumes();
    saveSettings(this.settings);
  }

  setMuted(muted: boolean): void {
    this.settings.muted = muted;
    this.applyVolumes();
    saveSettings(this.settings);
  }

  setMap(map: MapKind): void {
    if (map === this.map) return;
    if (this.map) this.stopLoop(`amb_${this.map}`);
    this.map = map;
    if (this.enabled) void this.load(`amb_${map}`).then(() => this.startBeds());
  }

  /** The viewer is jumping along the timeline: stop what is sounding. */
  seek(): void {
    this.watch.reset();
    this.stopEffects();
    this.hush();
    this.heat = 0;
  }

  /** Once per simulated tick. `speed` is the playback multiplier. */
  update(state: RenderState, fx: readonly Fx[], camera: Listener, speed: number): void {
    // watched even while off, so turning sound on mid-match doesn't call stale news
    const cues = this.watch.observe(state);
    this.tick = state.tick;
    this.alive = state.players.filter((p) => p.alive).length;
    if (cues[0]?.type === 'reset') {
      this.announcer.clear();
      this.heat = 0;
    }
    if (!this.enabled || !this.ctx || document.hidden) return;
    const now = performance.now();
    this.lastUpdate = now;

    let action = 0;
    for (const f of fx) action += f.type === 'knockout' ? 40 : f.type === 'death' ? 3 : f.type === 'boom' ? 2 : 1;
    this.heat = this.heat * 0.96 + action * 0.04; // about 2.5 s of memory at 1x
    this.updateMood();

    const effects = speed <= MAX_SFX_SPEED;
    this.ducks.sfx.gain.setTargetAtTime(effects ? (this.speech ? 0.6 : 1) : 0, this.ctx.currentTime, 0.05);
    for (const f of fx) if (f.type === 'knockout') this.announcer.push('ko', now);
    this.announce(cues, now);
    if (!effects) {
      this.fadeLoops(['gyro_1', 'boiler_1']);
      return;
    }
    this.playCues(cues, camera, speed);
    this.playFx(fx, camera, speed);
    this.bed('gyro', this.loudest(state.units.filter((u) => u.kind === 'gyro'), camera));
    this.bed('boiler', this.loudest(state.buildings.filter((b) => b.kind === 'boiler' && b.built >= 1), camera));
    this.pump();
  }

  // ---- match events ----

  private announce(cues: Cue[], now: number): void {
    for (const c of cues) {
      switch (c.type) {
        case 'match_start': this.announcer.push('start', now); break;
        case 'first_blood': this.announcer.push('first_blood', now); break;
        case 'relay': this.announcer.push('relay', now); break;
        case 'last_two': this.announcer.push('last_two', now); break;
        case 'overtime': this.announcer.push('overtime', now); break;
        case 'final_minute': this.announcer.push('final', now); break;
        case 'bell': this.announcer.push('bell', now); break;
        case 'winner': this.announcer.push(c.how === 'ko' ? 'win_ko' : 'win_points', now); break;
        case 'comeback': this.announcer.push('comeback', now); break;
      }
    }
  }

  private playCues(cues: Cue[], cam: Listener, speed: number): void {
    for (const c of cues) {
      switch (c.type) {
        case 'match_start': this.sfx('horn'); break;
        case 'bell': this.sfx('bell'); break;
        case 'overtime': this.sfx('overtime'); break;
        case 'relay': this.sfx(c.lost ? 'relay_lost' : 'relay_cap', { pan: place(c.at, cam).pan, gain: 1 }); break;
        case 'ready': this.sfx('ready', place(c.at, cam)); break;
        case 'mining': this.sfx('mining', place(c.at, cam)); break;
        case 'hammer': this.sfx('hammer', place(c.at, cam)); break;
        case 'steam': this.sfx('steam', place(c.at, cam)); break;
        case 'shell': {
          // the whistle ends as the shell lands
          const flight = c.flightTicks / TPS / speed;
          const length = this.buffers.get(SOUNDS.whistle[0])?.duration ?? 1.5;
          this.sfx('whistle', place(c.to, cam), { delay: Math.max(0, flight - length), offset: Math.max(0, length - flight) });
          break;
        }
      }
    }
  }

  private playFx(fx: readonly Fx[], cam: Listener, speed: number): void {
    const wanted: Array<{ name: SoundName; at: Placement; rate: number }> = [];
    const add = (name: SoundName, at: Point, scale = 1, rate = 1) => {
      const p = place(at, cam);
      wanted.push({ name, at: { pan: p.pan, gain: p.gain * scale }, rate });
    };
    for (const f of fx) {
      if (f.type === 'flame') add('flame', f.from);
      else if (f.type === 'boom') add('impact', f.at, 1, f.size > 1.5 ? 0.85 : 1);
      else if (f.type === 'knockout') {
        const pan = place(f.at, cam).pan;
        this.sfx('citadel_ko', { pan, gain: 1 });
        this.sfx('boom_big', { pan, gain: 0.8 });
      } else if (f.type === 'shot') {
        if (f.kind === 'rifleman') add('rifle', f.from);
        else if (f.kind === 'walker') add('gatling', f.from);
        else if (f.kind === 'gyro') add('gatling', f.from, 0.6, 1.35);
        else if (f.kind === 'tank') add('cannon', f.from);
        else if (f.kind === 'tower' || f.kind === 'citadel') add('tower', f.from);
        else add('mining', f.from, 0.8, 0.8); // a tinker swinging back
      } else if (f.type === 'death') {
        if (f.kind === 'citadel') continue; // the knockout covers it
        if (f.kind === 'rifleman' || f.kind === 'tinker') add('boom_small', f.at, 0.35, 1.4);
        else if (f.kind === 'tank') add('boom_big', f.at, 0.6, 1.2);
        else if (f.kind === 'walker' || f.kind === 'gyro' || f.kind === 'furnace') add('boom_small', f.at);
        else add('collapse', f.at);
      }
    }
    // hundreds of units can fire in a tick: offer the closest first, the limiter takes a few
    wanted.sort((a, b) => b.at.gain - a.at.gain);
    const tried = new Map<SoundName, number>();
    for (const w of wanted) {
      const n = tried.get(w.name) ?? 0;
      if (n >= 3) continue;
      tried.set(w.name, n + 1);
      this.sfx(w.name, w.at, { delay: (n * 0.035 + Math.random() * 0.03) / speed, rate: w.rate });
    }
  }

  // ---- playback ----

  private sfx(
    name: SoundName,
    at: Placement = { pan: 0, gain: 1 },
    opts: { delay?: number; offset?: number; rate?: number } = {}
  ): void {
    const conf = SFX[name];
    if (!this.enabled || !this.ctx || !conf || at.gain < 0.04) return;
    const files = SOUNDS[name];
    let i = Math.floor(Math.random() * files.length);
    if (i === this.lastVariant.get(name)) i = (i + 1) % files.length;
    const buffer = this.buffers.get(files[i]);
    if (!buffer) {
      // too late by the time it arrives: have them all for next time
      for (const f of files) void this.load(f);
      return;
    }
    const rate = (opts.rate ?? 1) * (0.95 + Math.random() * 0.1);
    const delay = opts.delay ?? 0;
    const offset = Math.min(opts.offset ?? 0, buffer.duration * 0.9);
    const now = performance.now();
    const grant = this.limiter.request(name, conf, now, ((buffer.duration - offset) / rate + delay) * 1000);
    if (!grant) return;
    if (grant.evict !== undefined) this.stopVoice(grant.evict);
    this.lastVariant.set(name, i);

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = this.ctx.createGain();
    gain.gain.value = conf.level * at.gain;
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = at.pan;
    source.connect(gain).connect(pan).connect(this.ducks.sfx);
    this.voices.set(grant.id, { source, gain });
    source.onended = () => {
      this.voices.delete(grant.id);
      pan.disconnect();
    };
    source.start(this.ctx.currentTime + delay, offset);
  }

  private stopVoice(id: number): void {
    const v = this.voices.get(id);
    if (!v || !this.ctx) return;
    this.voices.delete(id);
    v.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.02);
    v.source.stop(this.ctx.currentTime + 0.1);
  }

  private stopEffects(): void {
    for (const id of [...this.voices.keys()]) this.stopVoice(id);
    this.limiter.clear();
  }

  private hush(): void {
    this.announcer.silence();
    this.speech?.source.stop();
    this.speech = null;
    this.duck(false);
  }

  /** Runs on a timer too, so lines still play after the match stops ticking. */
  private pump(): void {
    if (!this.enabled || !this.ctx || document.hidden) return;
    const now = performance.now();
    if (now - this.lastUpdate > 500) this.fadeLoops(['gyro_1', 'boiler_1']); // paused
    const line = this.announcer.next(now);
    if (!line) return;
    this.announcer.speaking(now, 4000); // while it loads
    void this.load(line).then((buffer) => {
      const late = performance.now() - now;
      if (!buffer || !this.enabled || !this.ctx || late > 2500) {
        this.announcer.speaking(performance.now(), 0);
        return;
      }
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      const gain = this.ctx.createGain();
      source.connect(gain).connect(this.groups.voice);
      const speech = { source, gain };
      this.speech = speech;
      this.duck(true);
      source.onended = () => {
        if (this.speech !== speech) return;
        this.speech = null;
        this.duck(false);
      };
      this.announcer.speaking(performance.now(), buffer.duration * 1000);
      source.start();
    });
  }

  private duck(on: boolean): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const tc = on ? 0.06 : 0.35;
    this.ducks.music.gain.setTargetAtTime(on ? 0.3 : 1, t, tc);
    this.ducks.ambience.gain.setTargetAtTime(on ? 0.45 : 1, t, tc);
    this.ducks.sfx.gain.setTargetAtTime(on ? 0.6 : 1, t, tc);
  }

  // ---- music, ambience and beds ----

  /** 0 calm, 1 battle, 2 final. Different thresholds up and down so it doesn't flap. */
  private updateMood(): void {
    const final = this.tick >= 5400 || this.alive === 2 || (this.tick >= 3900 && this.heat > 8);
    const mood = final ? 2 : this.heat > (this.mood ? 2 : 5) ? 1 : 0;
    if (mood === this.mood) return;
    this.mood = mood;
    this.startBeds();
  }

  private startBeds(): void {
    if (!this.enabled || !this.ctx) return;
    if (this.map) this.loop(`amb_${this.map}`, this.ducks.ambience, AMBIENCE_LEVEL, 1);
    const want = MUSIC[this.mood];
    void this.load(want).then(() => {
      if (!this.enabled || MUSIC[this.mood] !== want) return;
      this.loop(want, this.ducks.music, MUSIC_LEVEL, 1.2);
      this.fadeLoops(MUSIC.filter((m) => m !== want), 1.2);
    });
  }

  /** The rotor or boiler nearest the ear, as one looping voice. */
  private bed(kind: keyof typeof BEDS, at: Placement): void {
    const name = `${kind}_1`;
    if (at.gain <= 0.04) return this.fadeLoops([name]);
    if (!this.buffers.has(name)) void this.load(name);
    this.loop(name, this.ducks.sfx, BEDS[kind] * at.gain, 0.3, at.pan);
  }

  private loudest(points: readonly Point[], cam: Listener): Placement {
    let best: Placement = { pan: 0, gain: 0 };
    for (const p of points) {
      const at = place(p, cam);
      if (at.gain > best.gain) best = at;
    }
    return best;
  }

  /** Start the loop if it isn't running, and ease it to `level`. */
  private loop(name: string, dest: AudioNode, level: number, seconds: number, pan = 0): void {
    const buffer = this.buffers.get(name);
    if (!buffer || !this.ctx) return;
    let playing = this.loops.get(name);
    if (!playing) {
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      [source.loopStart, source.loopEnd] = LOOPS[name];
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      source.connect(gain).connect(panner).connect(dest);
      source.start(0, LOOPS[name][0]);
      playing = { source, gain, pan: panner };
      this.loops.set(name, playing);
    }
    playing.pan?.pan.setTargetAtTime(pan, this.ctx.currentTime, 0.1);
    playing.gain.gain.setTargetAtTime(level, this.ctx.currentTime, seconds / 2);
  }

  private fadeLoops(names: readonly string[], seconds = 0.3): void {
    for (const name of names) {
      const l = this.loops.get(name);
      if (l && this.ctx) l.gain.gain.setTargetAtTime(0, this.ctx.currentTime, seconds / 2);
    }
  }

  private stopLoop(name: string): void {
    this.loops.get(name)?.source.stop();
    this.loops.delete(name);
  }

  // ---- setup ----

  private build(): void {
    const ctx = new AudioContext();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    comp.connect(ctx.destination);
    this.out = ctx.createGain();
    this.out.connect(comp);
    for (const g of ['sfx', 'music', 'ambience', 'voice'] as const) {
      this.groups[g] = ctx.createGain();
      this.groups[g].connect(this.out);
    }
    for (const g of ['sfx', 'music', 'ambience'] as const) {
      this.ducks[g] = ctx.createGain();
      this.ducks[g].connect(this.groups[g]);
    }
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.out) return;
    const s = this.settings;
    this.out.gain.value = s.muted ? 0 : s.master;
    for (const g of ['sfx', 'music', 'ambience', 'voice'] as const) this.groups[g].gain.value = s[g];
  }

  private load(file: string): Promise<AudioBuffer | null> {
    let p = this.loading.get(file);
    if (p) return p;
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve(null);
    p = this.download(audioUrl(file))
      .then(async (bytes) => {
        const buffer = await ctx.decodeAudioData(bytes);
        if (this.ctx === ctx) this.buffers.set(file, buffer);
        return buffer;
      })
      .catch((err) => {
        console.warn(`Sound ${file} failed to load:`, err);
        this.loading.delete(file);
        return null;
      });
    this.loading.set(file, p);
    return p;
  }

  /** A few at a time: the server caps how many requests one address may have open. */
  private async download(url: string): Promise<ArrayBuffer> {
    while (this.fetching >= MAX_FETCHES) await new Promise<void>((done) => this.waiting.push(done));
    this.fetching++;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.arrayBuffer();
    } finally {
      this.fetching--;
      this.waiting.shift()?.();
    }
  }

  private detach(): void {
    document.removeEventListener('visibilitychange', this.onVisibility);
    document.removeEventListener('click', this.onClick, true);
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private onVisibility = (): void => {
    if (!this.ctx) return;
    if (document.hidden) {
      this.stopEffects();
      this.hush();
      void this.ctx.suspend();
    } else if (this.enabled) void this.ctx.resume();
  };

  private onClick = (e: Event): void => {
    if ((e.target as Element | null)?.closest?.('button')) this.sfx('click');
  };
}

function loadSettings(): AudioSettings {
  const out = { ...DEFAULTS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Partial<AudioSettings>;
    for (const g of ['master', 'sfx', 'music', 'ambience', 'voice'] as const) {
      const v = saved[g];
      if (typeof v === 'number' && v >= 0 && v <= 1) out[g] = v;
    }
    out.muted = saved.muted === true;
  } catch {
    // no storage, or someone else's data: defaults
  }
  return out;
}

function saveSettings(s: AudioSettings): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    // private browsing
  }
}
