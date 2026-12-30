import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Fx, RenderState } from '../types';
import { AnnouncerQueue, CALLS, REPEAT_MS, type Call } from './announcer';
import { ArenaSound, PRELOAD, SFX } from './engine';
import { VoiceLimiter } from './limiter';
import { LOOPS, SOUNDS } from './manifest';
import { place } from './spatial';
import { MatchWatch } from './watch';

const file = (name: string) => fileURLToPath(new URL(`../../public/audio/${name}.mp3`, import.meta.url));

function state(tick: number, patch: Partial<RenderState> = {}): RenderState {
  const player = { alive: true, points: 0, brass: 0, aether: 0, steam_used: 0, steam_cap: 10, army_value: 0 };
  return { tick, units: [], buildings: [], shells: [], relays: [], ores: [], players: [player, player, player], fx: [], ...patch };
}

describe('voice limiter', () => {
  const rule = { max: 2, gap: 100, priority: 1 };

  it('enforces the gap and the per-sound limit, and frees finished voices', () => {
    const l = new VoiceLimiter(10);
    expect(l.request('a', rule, 0, 1000)).not.toBeNull();
    expect(l.request('a', rule, 50, 1000)).toBeNull();
    expect(l.request('a', rule, 100, 1000)).not.toBeNull();
    expect(l.request('a', rule, 300, 1000)).toBeNull();
    expect(l.request('a', rule, 1001, 1000)).not.toBeNull();
  });

  it('holds the global limit and lets only a more important sound steal', () => {
    const l = new VoiceLimiter(2);
    const first = l.request('a', rule, 0, 1000)!;
    l.request('b', rule, 0, 2000);
    expect(l.request('c', rule, 0, 1000)).toBeNull();
    expect(l.request('ko', { max: 1, gap: 0, priority: 9 }, 0, 1000)?.evict).toBe(first.id);
    expect(l.active).toBe(2);
  });

  it('lets 480 rifles start only a handful', () => {
    const l = new VoiceLimiter(24);
    let started = 0;
    for (let ms = 0; ms < 1000; ms += 100) {
      for (let i = 0; i < 480; i++) if (l.request('rifle', SFX.rifle!, ms, 500)) started++;
    }
    expect(started).toBeGreaterThan(0);
    expect(started).toBeLessThanOrEqual(12);
  });
});

describe('announcer queue', () => {
  const lines = (c: Call) => (c === 'ko' ? ['ko_a', 'ko_b'] : [`${c}_a`]);
  const queue = () => new AnnouncerQueue(lines, () => 0);

  it('speaks one line at a time, most important first', () => {
    const q = queue();
    q.push('relay', 0);
    q.push('ko', 0);
    expect(q.next(0)).toBe('ko_a');
    expect(q.next(10)).toBeNull();
    q.speaking(10, 1000);
    expect(q.next(500)).toBeNull();
    expect(q.next(1400)).toBe('relay_a');
  });

  it('never repeats a line within 30 s', () => {
    const q = queue();
    const say = (t: number) => {
      q.push('ko', t);
      const line = q.next(t);
      if (line) q.speaking(t, 500);
      return line;
    };
    expect(say(0)).toBe('ko_a');
    expect(say(1000)).toBe('ko_b');
    expect(say(2000)).toBeNull();
    expect(say(REPEAT_MS)).toBe('ko_a');
  });

  it('drops stale calls and doubles', () => {
    const q = queue();
    q.push('relay', 0);
    q.push('relay', 0);
    expect(q.length).toBe(1);
    expect(q.next(CALLS.relay.ttl + 1)).toBeNull();
    expect(q.length).toBe(0);
  });
});

describe('match watch', () => {
  it('sounds the start only at the start, and resets on a jump', () => {
    expect(new MatchWatch().observe(state(1)).map((c) => c.type)).toEqual(['reset', 'match_start']);
    const w = new MatchWatch();
    expect(w.observe(state(900)).map((c) => c.type)).toEqual(['reset']);
    expect(w.observe(state(901))).toEqual([]);
    expect(w.observe(state(100)).map((c) => c.type)).toEqual(['reset']);
  });

  it('calls overtime, relays, the last two and a knockout win', () => {
    const w = new MatchWatch();
    const relay = { id: 0, x: 0, y: 0, owner: null, capturing: null, progress: 0, worth: 2 };
    const out = (n: number) => state(0).players.map((p, i) => ({ ...p, alive: i >= n }));
    w.observe(state(3899, { relays: [relay] }));
    expect(w.observe(state(3900, { relays: [{ ...relay, owner: 1 }], players: out(1) })).map((c) => c.type)).toEqual(['relay', 'overtime', 'last_two']);
    expect(w.observe(state(3901, { relays: [{ ...relay, owner: 2 }], players: out(2) }))).toEqual([
      { type: 'relay', lost: true, at: { x: 0, y: 0 } },
      { type: 'bell' },
      { type: 'winner', how: 'ko' },
    ]);
  });
});

describe('positioning', () => {
  it('pans by camera yaw and fades with distance', () => {
    const cam = { x: 0, y: 0, zoom: 45, yaw: 0 };
    expect(place({ x: 10, y: 0 }, cam).pan).toBeGreaterThan(0);
    expect(place({ x: 10, y: 0 }, { ...cam, yaw: Math.PI }).pan).toBeLessThan(0);
    expect(place({ x: 80, y: 0 }, cam).gain).toBeLessThan(0.1);
    expect(place({ x: 0, y: 0 }, cam).gain).toBe(1);
  });
});

describe('audio files', () => {
  const files = Object.values(SOUNDS).flat();

  it('are all there, under 6 MB, with loop points', () => {
    for (const f of files) expect(existsSync(file(f)), f).toBe(true);
    expect(files.reduce((sum, f) => sum + statSync(file(f)).size, 0)).toBeLessThan(6 * 1024 * 1024);
    for (const f of files.filter((f) => /^(music|amb|gyro|boiler)/.test(f))) expect(LOOPS[f], f).toBeDefined();
  });

  it('need under 700 KB before the first match sound', () => {
    const first = [...PRELOAD.flatMap((n) => [...SOUNDS[n]]), 'amb_foundry'];
    expect(first.reduce((sum, f) => sum + statSync(file(f)).size, 0)).toBeLessThan(700 * 1024);
  });
});

// A stand-in for WebAudio that records what was started, to drive the engine end to end.
function fakeBrowser() {
  const started: string[] = [];
  const fetched: string[] = [];
  const param = () => ({ value: 1, setTargetAtTime() {} });
  const node = (extra: object = {}) => ({ connect: (n: unknown) => n, disconnect() {}, ...extra });
  class Ctx {
    currentTime = 0;
    destination = node();
    createGain = () => node({ gain: param() });
    createStereoPanner = () => node({ pan: param() });
    createDynamicsCompressor = () => node({ threshold: param(), ratio: param(), attack: param(), release: param() });
    createBufferSource = () => {
      const src = { buffer: null as null | { file: string; duration: number }, playbackRate: param(), stop() {}, start: (): number => started.push(src.buffer!.file) };
      return Object.assign(src, node());
    };
    decodeAudioData = async (raw: { file: string }) => ({ file: raw.file, duration: 1 });
    resume = async () => {};
    suspend = async () => {};
    close = async () => {};
  }
  const store = new Map<string, string>();
  vi.stubGlobal('AudioContext', Ctx);
  vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  vi.stubGlobal('fetch', async (url: string) => {
    const name = url.replace(/^.*audio\//, '').replace(/\.mp3.*$/, '');
    fetched.push(name);
    return { ok: true, arrayBuffer: async () => ({ file: name }) };
  });
  return { started, fetched };
}

describe('engine', () => {
  afterEach(() => vi.unstubAllGlobals());
  const cam = { x: 0, y: 0, zoom: 45, yaw: 0 };
  const volley: Fx[] = Array.from({ length: 480 }, () => ({ type: 'shot', from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, owner: 0, kind: 'rifleman' }));
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it('is silent and fetches nothing until turned on', async () => {
    const b = fakeBrowser();
    const sound = new ArenaSound();
    sound.setMap('foundry');
    sound.update(state(1, { fx: volley }), volley, cam, 1);
    await settle();
    expect(b.fetched).toEqual([]);
    expect(b.started).toEqual([]);
  });

  it('plays the start, limits a volley, and mutes effects above 2x', async () => {
    const b = fakeBrowser();
    const sound = new ArenaSound();
    sound.setMap('foundry');
    sound.init();
    await settle();
    sound.update(state(1), [], cam, 1);
    await settle();
    expect(b.started.some((f) => f.startsWith('horn'))).toBe(true);
    expect(b.started.some((f) => f.startsWith('vo_start'))).toBe(true);
    expect(b.started).toContain('amb_foundry');
    expect(b.started).toContain('music_calm');

    b.started.length = 0;
    sound.update(state(2), volley, cam, 1);
    expect(b.started.filter((f) => f.startsWith('rifle')).length).toBeGreaterThan(0);
    expect(b.started.filter((f) => f.startsWith('rifle')).length).toBeLessThanOrEqual(3);

    b.started.length = 0;
    await new Promise((r) => setTimeout(r, 80));
    sound.update(state(3), volley, cam, 4);
    expect(b.started.filter((f) => f.startsWith('rifle'))).toEqual([]);
    sound.dispose();
  });

  it('shouts KNOCKOUT ahead of the verdict', async () => {
    const b = fakeBrowser();
    const sound = new ArenaSound();
    sound.init();
    await settle();
    const two = state(100).players.map((p, i) => ({ ...p, alive: i < 2 }));
    const one = two.map((p, i) => ({ ...p, alive: i < 1 }));
    sound.update(state(100, { players: two }), [], cam, 1);
    const ko: Fx = { type: 'knockout', seat: 1, by: 0, at: { x: 0, y: 0 } };
    sound.update(state(101, { players: one, fx: [ko] }), [ko], cam, 1);
    await settle();
    expect(b.started.find((f) => f.startsWith('vo_'))).toMatch(/^vo_ko_/);
    sound.dispose();
  });

  it('remembers volumes', () => {
    fakeBrowser();
    new ArenaSound().setVolume('music', 0.2);
    expect(new ArenaSound().getSettings().music).toBe(0.2);
  });
});
