import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseReplayJsonl } from './api';
import { modelDetail, modelField, modelLine, modelList } from './declared';
import { clock, elapsed, lastResult, nextMatch, speedLabel } from './pages/ladderLive';
import { PLAYER_PALETTE } from './palette';
import { leadingZeroBits, sha256String, solvePowChunk, verifyPow } from './pow';
import { parseRoute } from './router';
import { decodeWasmRender } from './sim/bridge';
import { MockSim } from './sim/mockSim';
import type { MapKind } from './types';

describe('Declared models', () => {
  it('tells undeclared, none and several models apart, and survives a form', () => {
    expect([null, [], ['A 1', 'B 2']].map(modelList)).toEqual(['—', 'None', 'A 1, B 2']);
    expect([null, [], ['A 1', 'B 2']].map(modelField)).toEqual(['', 'none', 'A 1, B 2']);
    expect(modelLine({ written_by: ['A'], run_by: [] })).toBe('Written by A');
    expect(modelLine({ written_by: ['A'], run_by: ['B', 'C'] })).toBe('Run by B, C');
    expect(modelLine({})).toBe('');
    expect(modelDetail({ version: '2', written_by: ['A'], run_by: [] })).toBe('Version 2 · Written by: A · Run by: None');
  });
});

describe('Live ladder', () => {
  it('words results and the next match', () => {
    const last = (place: number, players: number) => lastResult({ match_id: 'm', place, players, ended_at: 0 });
    expect([last(1, 2), last(1, 6), last(2, 2), last(2, 3), last(3, 6), last(8, 8)]).toEqual(['Won', 'Won', 'Lost', '2nd of 3', '3rd of 6', '8th of 8']);
    expect(clock(65.9)).toBe('1:05');
    const next = (at: number, exact: boolean) => nextMatch({ now: 0, results: 0, playing: [], next: { at, exact } }, 100);
    expect(next(172, true)).toBe('Next match in 1:12');
    expect(next(172, false)).toBe('Next match in 1:12 or sooner');
    expect(next(100, false)).toBe('Next match any moment now');
  });
  it('counts match time at the speed of the match', () => {
    const g = { id: 'g', players: 2, map: 'foundry', status: 'running' as const, seats: [], started_at: 90 };
    expect(elapsed(g, 100, 100)).toBe('0:10');
    expect(elapsed({ ...g, tick: 600, speed: 8 }, 102, 100)).toBe('1:16');
    expect(elapsed({ ...g, tick: 5990, speed: 8 }, 102, 100)).toBe('10:00');
    expect([1.96, 7.25, 11.6].map(speedLabel)).toEqual(['2×', '7.3×', '12×']);
  });
});

describe('Proof of Work (SHA-256 + decimal nonce)', () => {
  it('computes standard SHA-256 vector for empty string and "abc"', () => {
    const hex = (bytes: Uint8Array) =>
      Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    expect(hex(sha256String(''))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(hex(sha256String('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('solves PoW with decimal-only nonce matching server requirement', () => {
    const challenge = 'test_challenge_123';
    const nonce = solvePowChunk(challenge, 8, 0, 50000);
    expect(nonce).not.toBeNull();
    expect(nonce!).toMatch(/^\d+$/);
    expect(verifyPow(challenge, nonce!, 8)).toBe(true);
    expect(leadingZeroBits(sha256String(challenge + nonce!))).toBeGreaterThanOrEqual(8);
  });
});

describe('Client Router', () => {
  it('parses all application routes accurately', () => {
    expect(parseRoute('/', '')).toEqual({ page: 'home' });
    expect(parseRoute('/arena', '?t=420&seat=3')).toEqual({
      page: 'arena',
      matchId: undefined,
      tick: 420,
      seat: 3,
    });
    expect(parseRoute('/matches/m_99', '?t=150')).toEqual({
      page: 'arena',
      matchId: 'm_99',
      tick: 150,
      seat: undefined,
    });
    expect(parseRoute('/lobby', '')).toEqual({ page: 'lobby' });
    expect(parseRoute('/ladder', '')).toEqual({ page: 'ladder' });
    expect(parseRoute('/players/Iron_Bot', '')).toEqual({ page: 'profile', name: 'Iron_Bot' });
    expect(parseRoute('/replays', '')).toEqual({ page: 'replays' });
    expect(parseRoute('/lab', '')).toEqual({ page: 'lab' });
    expect(parseRoute('/account', '?invite=EARLY1')).toEqual({ page: 'account', invite: 'EARLY1' });
    expect(parseRoute('/admin', '')).toEqual({ page: 'admin' });
    expect(parseRoute('/i/LAUNCH42', '')).toEqual({ page: 'invite', code: 'LAUNCH42' });
  });
});

describe('Replay JSONL Parser', () => {
  it('parses ReplayHeader and frames', () => {
    const text = [
      JSON.stringify({
        match_id: 'm1',
        config: { rules: 1, seed: 7, map: 'foundry', players: 2 },
        names: ['Alpha', 'Beta'],
      }),
      JSON.stringify({ tick: 0, orders: [], hash: 'abc123' }),
      JSON.stringify({ tick: 10, orders: [], load: [0.2, 0.4] }),
    ].join('\n');
    const parsed = parseReplayJsonl(text);
    expect(parsed.header.match_id).toBe('m1');
    expect(parsed.frames).toHaveLength(2);
    expect(parsed.frames[1].load).toEqual([0.2, 0.4]);
  });
});

describe('MockSim & Player Palette', () => {
  it('has 8 unique colours and emblems', () => {
    expect(PLAYER_PALETTE).toHaveLength(8);
    expect(new Set(PLAYER_PALETTE.map((p) => p.hex)).size).toBe(8);
    expect(new Set(PLAYER_PALETTE.map((p) => p.emblem)).size).toBe(8);
  });

  it('runs deterministically across maps and player counts', () => {
    for (const map of ['foundry', 'gearworks', 'causeway'] as MapKind[]) {
      const a = new MockSim({ rules: 1, seed: 101, map, players: 4 }, true);
      const b = new MockSim({ rules: 1, seed: 101, map, players: 4 }, true);
      for (let i = 0; i < 60; i++) {
        a.step();
        b.step();
      }
      const ra = a.render();
      const rb = b.render();
      expect(ra.tick).toBe(60);
      expect(ra.units.length).toBe(rb.units.length);
      expect(ra.players).toEqual(rb.players);
      expect(ra.relays.length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('WasmSim flat Float32Array decoder', () => {
  it('decodes units, buildings, shells, relays, ores, players, and fx accurately', () => {
    const state = decodeWasmRender({
      tick: 42,
      units: new Float32Array([7, 1, 3, 12.5, -4.0, 1.2, 180, 220, 0]),
      buildings: new Float32Array([99, 0, 0, 0, -30, 1200, 1200, 1, 1, 1]),
      shells: new Float32Array([1, 10, 0, 2, -5, 40, 52]),
      relays: new Float32Array([0, 0, 0, -1, 1, 0.5, 2]),
      ores: new Float32Array([3, 8, -28, 1500]),
      players: new Float32Array([1, 150, 240, 45, 12, 18, 650]),
      fx: new Float32Array([
        0, 1, 2, 3, 4, 1, 3,
        4, 0, -30, 0, 0, 2, 1,
      ]),
    });

    expect(state.tick).toBe(42);
    expect(state.units[0]).toMatchObject({ id: 7, owner: 1, kind: 'tank', carrying: false });
    expect(state.buildings[0]).toMatchObject({ id: 99, owner: 0, kind: 'citadel', queue: ['rifleman'] });
    expect(state.relays[0]).toMatchObject({ owner: null, capturing: 1, worth: 2 });
    expect(state.players[0]).toMatchObject({ alive: true, points: 150, army_value: 650 });
    expect(state.fx[0]).toEqual({
      type: 'shot',
      from: { x: 1, y: 2 },
      to: { x: 3, y: 4 },
      owner: 1,
      kind: 'tank',
    });
    expect(state.fx[1]).toEqual({
      type: 'knockout',
      seat: 2,
      by: 1,
      at: { x: 0, y: -30 },
    });
  });
});

describe('Security & UX invariants', () => {
  it('never uses window.alert, window.prompt, window.confirm, or innerHTML', () => {
    const srcRoot = fileURLToPath(new URL('.', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (entry === 'wasm' || entry.endsWith('.test.ts')) continue;
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (entry.endsWith('.ts')) files.push(full);
      }
    };
    walk(srcRoot);
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      const code = readFileSync(f, 'utf8');
      expect(code, f).not.toMatch(/\b(?:window\.)?(?:alert|prompt|confirm)\s*\(/);
      expect(code, f).not.toMatch(/\.innerHTML\s*=/);
    }
  });
});


describe('win chance', () => {
  it('sums to 1, favours the stronger side and gives nothing to the knocked out', async () => {
    const { winChances, favourite } = await import('./arena/winChance');
    const player = (alive: boolean) => ({ alive, points: 0, brass: 0, aether: 0, steam_used: 0, steam_cap: 10, army_value: 0 });
    const unit = (owner: number, i: number) => ({ id: i, owner, kind: 'rifleman' as const, x: 0, y: 0, dir: 0, hp: 65, max_hp: 65, carrying: false });
    const st = { tick: 2000, players: [player(true), player(true), player(false)], units: Array.from({ length: 12 }, (_, i) => unit(i < 9 ? 1 : 0, i)), buildings: [], shells: [], relays: [], ores: [], fx: [] };
    const c = winChances(st);
    expect(c.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(c[1]).toBeGreaterThan(c[0]);
    expect(c[2]).toBe(0);
    expect(favourite(c)).toBe(1);
    expect(favourite([0.5, 0.5])).toBeNull();
  });
});
