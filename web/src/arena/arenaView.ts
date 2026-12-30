// Complete Arena spectator & replay controller (reusable full-screen or embedded on Home/Lab).

import { api, getApiKey } from '../api';
import { modelDetail, modelLine } from '../declared';
import type { Declared } from '../types';
import { createEmblemSvg, seatPalette } from '../palette';
import { navigate } from '../router';
import { createSimFromConfig, createSimFromSnapshot, type SimHandle } from '../sim/bridge';
import {
  DOUBLE_DAMAGE_TICK,
  MATCH_TICKS,
  TPS,
  type Frame,
  type MapKind,
  type MatchConfig,
  type MatchResult,
  type RenderState,
  type ReplayHeader,
  type SpectateMsg,
  type TelegramEntry,
} from '../types';
import { favourite, winChances } from './winChance';
import { clear, copyToClipboard, el, formatTickClock, prefersReducedMotion, toast } from '../ui';
import { ArenaSound } from '../audio';
import { CameraController } from './camera';
import { ArenaMinimap } from './minimap';
import { Renderer2D, type ArenaRenderer } from './renderer2d';
import { savedQuality, saveQuality, type QualitySetting } from './quality';
import './arena.css';

export type ArenaSource =
  | { kind: 'demo'; config?: Partial<MatchConfig>; names?: string[] }
  | { kind: 'live'; matchId: string }
  | { kind: 'replay'; matchId: string; startTick?: number; followSeat?: number }
  | { kind: 'inline-replay'; header: ReplayHeader; frames: Frame[]; startTick?: number };

export interface ArenaMountOptions {
  source: ArenaSource;
  embedded?: boolean;
  initialSeat?: number;
  initialTick?: number;
}

const DEFAULT_DEMO_NAMES = [
  'ClockworkViper',
  'IronCinder',
  'AetherWarden',
  'BrassGolem',
  'PistonFox',
  'SootBaron',
  'CopperLance',
  'SteamOracle',
];

const SPEEDS = [0.5, 1, 2, 4, 8];

interface FeedItem {
  id: number;
  tick: number;
  text: string;
  seat?: number;
  kind: 'ko' | 'relay' | 'end';
}

export class ArenaView {
  readonly root: HTMLElement;
  private embedded: boolean;
  private source: ArenaSource;

  private viewport!: HTMLElement;
  private renderer: ArenaRenderer | null = null;
  private loadEl!: HTMLElement;
  private loadBar!: HTMLElement;
  private loadText!: HTMLElement;
  /** 0 = shaders not ready, 1 = being compiled, 2 = drawing */
  private warm: 0 | 1 | 2 = 2;
  private slowFrames = 0;
  private demoOpened = false;
  private renderer3d: import('./renderer3d').Renderer3D | null = null;
  private want3D = true;
  private camera = new CameraController();
  private audio = new ArenaSound();
  private minimap: ArenaMinimap | null = null;

  private sim: SimHandle | null = null;
  private header: ReplayHeader | null = null;
  private rawConfigJson: string | undefined = undefined;
  private snapshotsByTick = new Map<number, Uint8Array>();
  private framesByTick = new Map<number, Frame>();
  private maxKnownTick = MATCH_TICKS;
  private isLive = false;
  private delayS = 0;
  private ws: WebSocket | null = null;

  // Playback state
  private playing = true;
  private speed = 1;
  private slowMoUntil = 0;
  private tickAccum = 0;
  private lastRaf = 0;
  private rafId = 0;
  private disposed = false;

  private currState: RenderState | null = null;
  private latestLoad: number[] = [];
  private knockoutTicks: number[] = [];
  private prevRelayOwners: Array<number | null> = [];
  private feed: FeedItem[] = [];
  private feedSeq = 1;
  private telegrams: TelegramEntry[] = [];
  private matchResult: MatchResult | null = null;

  // HUD elements
  private clockEl!: HTMLElement;
  private modeBadgeEl!: HTMLElement;
  private doubleDmgEl!: HTMLElement;
  private relayStripEl!: HTMLElement;
  private scoreboardEl!: HTMLElement;
  private winEl!: HTMLElement;
  private winLabelEl!: HTMLElement;
  private winBarEl!: HTMLElement;
  private chances: number[] = [];
  private chanceTick = -1;
  private feedEl!: HTMLElement;
  private tickerEl!: HTMLElement;
  private koBannerEl!: HTMLElement;
  private seekInputEl!: HTMLInputElement;
  private seekMarkersEl!: HTMLElement;
  private seekReadoutEl!: HTMLElement;
  private playBtnEl!: HTMLButtonElement;
  private speedBtnEl!: HTMLButtonElement;
  private audioBtnEl!: HTMLButtonElement;
  private renderModeBtnEl!: HTMLButtonElement;
  private qualityEl!: HTMLSelectElement;
  private camModeEl!: HTMLElement;
  private resultBannerEl!: HTMLElement;
  private demoControlsEl?: HTMLElement;

  private declared = new Map<string, Declared>();
  private boardFor: ReplayHeader | null = null;
  private boardRows: Array<{ name: string; detail: string; row: HTMLElement; meta: HTMLElement; pts: HTMLElement; win: HTMLElement; gauge: HTMLElement; fill: HTMLElement; place: number }> = [];

  // Pointer & touch gesture state
  private pointers = new Map<number, { x: number; y: number }>();
  private prevPinchDist = 0;
  private prevPinchAngle = 0;
  private resizeObserver: ResizeObserver | null = null;
  private keyDownHandler: ((e: KeyboardEvent) => void) | null = null;
  private keyUpHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(opts: ArenaMountOptions) {
    this.source = opts.source;
    this.embedded = Boolean(opts.embedded);
    this.root = el('section', {
      class: this.embedded ? 'arena-shell arena-embedded' : 'arena-shell arena-full',
      'aria-label': 'Match arena',
    });

    this.buildDom();
    this.bindInput();
    void this.start(opts.initialTick, opts.initialSeat);
    if (import.meta.env.DEV) (window as unknown as { __arena: ArenaView }).__arena = this;
  }

  private buildDom(): void {
    this.viewport = el('div', { class: 'arena-viewport', tabindex: '0', 'aria-label': 'Battlefield canvas' });
    this.root.appendChild(this.viewport);

    this.loadBar = el('span', { class: 'arena-loading-fill' });
    this.loadText = el('span', { class: 'arena-loading-text' }, 'Preparing the arena…');
    this.loadEl = el('div', { class: 'arena-loading', role: 'status' }, el('div', { class: 'arena-loading-box' }, this.loadText, el('span', { class: 'arena-loading-bar' }, this.loadBar)));
    this.root.appendChild(this.loadEl);

    // Top HUD bar
    this.modeBadgeEl = el('span', { class: 'badge badge-demo' }, 'DEMO');
    this.clockEl = el('span', { class: 'arena-clock mono' }, '00:00');
    this.doubleDmgEl = el('span', { class: 'badge badge-danger hidden' }, '2× BLDG DMG');
    this.relayStripEl = el('div', { class: 'relay-strip', 'aria-label': 'Relay control' });
    this.camModeEl = el('span', { class: 'cam-pill' }, 'Auto Director');

    this.audioBtnEl = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm btn-ghost',
        'aria-pressed': 'false',
        onClick: () => {
          const on = this.audio.toggle();
          this.audioBtnEl.textContent = on ? 'Sound: On' : 'Sound: Off';
          this.audioBtnEl.setAttribute('aria-pressed', String(on));
        },
      },
      'Sound: Off'
    );

    this.renderModeBtnEl = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm btn-ghost',
        onClick: () => void this.toggleRendererKind(),
      },
      '3D'
    );

    const chosen = String(savedQuality());
    this.qualityEl = el(
      'select',
      { class: 'select select-sm', 'aria-label': 'Picture quality', title: 'Picture quality' },
      ...[['auto', 'Auto quality'], ['0', 'Low'], ['1', 'Medium'], ['2', 'High']].map(([value, text]) => el('option', { value, selected: value === chosen }, text))
    ) as HTMLSelectElement;
    this.qualityEl.addEventListener('change', () => {
      const v = this.qualityEl.value;
      const q = (v === 'auto' ? 'auto' : Number(v)) as QualitySetting;
      saveQuality(q);
      this.renderer3d?.setQuality(q);
      this.qualityEl.blur();
    });

    const topLeft = el(
      'div',
      { class: 'hud-cluster' },
      this.modeBadgeEl,
      this.clockEl,
      el('span', { class: 'arena-clock-max mono' }, '/ 10:00'),
      this.doubleDmgEl,
      this.relayStripEl
    );

    const topRight = el('div', { class: 'hud-cluster' });
    if (this.embedded) {
      topRight.appendChild(this.audioBtnEl);
      topRight.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-primary',
            onClick: () => {
              if (this.source.kind === 'live' || this.source.kind === 'replay') {
                navigate(`/matches/${encodeURIComponent(this.source.matchId)}`);
              } else {
                navigate('/arena');
              }
            },
          },
          'Watch full screen'
        )
      );
    } else {
      topRight.append(
        this.camModeEl,
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-ghost',
            title: 'Auto Director (F)',
            onClick: () => this.camera.setMode('auto', null),
          },
          'Auto'
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-ghost',
            title: 'Reset camera (R)',
            onClick: () => {
              this.camera.setMode('free', null);
              this.camera.resetView();
            },
          },
          'Reset'
        ),
        this.renderModeBtnEl,
        this.qualityEl,
        this.audioBtnEl
      );
    }

    const topBar = el('div', { class: 'arena-topbar' }, topLeft, topRight);

    // Demo match quick-switcher (only in full-screen demo mode)
    if (!this.embedded && this.source.kind === 'demo') {
      const mapSel = el(
        'select',
        { class: 'select select-sm', 'aria-label': 'Demo map' },
        el('option', { value: 'foundry' }, 'Foundry Ring'),
        el('option', { value: 'gearworks' }, 'The Gearworks'),
        el('option', { value: 'causeway' }, 'Broken Causeway')
      ) as HTMLSelectElement;
      const plySel = el(
        'select',
        { class: 'select select-sm', 'aria-label': 'Demo player count' },
        ...[2, 3, 4, 5, 6, 7, 8].map((n) => el('option', { value: String(n), selected: n === 6 }, `${n} bots`))
      ) as HTMLSelectElement;
      const launchDemo = () => {
        const map = mapSel.value as MapKind;
        const players = Number(plySel.value);
        const seed = Math.floor(Math.random() * 900000) + 1000;
        this.source = { kind: 'demo', config: { map, players, seed } };
        void this.start(0, undefined);
      };
      this.demoControlsEl = el(
        'div',
        { class: 'arena-demo-bar' },
        el('span', { class: 'muted-xs' }, 'Demo:'),
        mapSel,
        plySel,
        el('button', { type: 'button', class: 'btn btn-sm btn-secondary', onClick: launchDemo }, 'New')
      );
    }

    // Scoreboard (left side) + mobile toggle button so mobile never overlaps
    this.scoreboardEl = el('aside', { class: 'arena-scoreboard', 'aria-label': 'Players scoreboard' });
    const sbToggleBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-xs btn-secondary sb-mobile-toggle',
        'aria-expanded': 'false',
        onClick: () => {
          const open = this.root.classList.toggle('sb-open');
          sbToggleBtn.setAttribute('aria-expanded', String(open));
          sbToggleBtn.textContent = open ? 'Hide scores' : 'Scores';
        },
      },
      'Scores'
    );

    // Knockout & event feed (top right)
    this.feedEl = el('div', { class: 'arena-feed', 'aria-live': 'polite' });

    const leftStack = el(
      'div',
      { class: 'arena-left-col' },
      this.demoControlsEl ?? null,
      !this.embedded ? sbToggleBtn : null,
      this.scoreboardEl
    );
    const middleRow = el('div', { class: 'arena-mid-row' }, leftStack, this.feedEl);
    // Who is winning: the favourite by name, and everybody's chance as one bar
    this.winLabelEl = el('div', { class: 'win-label' });
    this.winBarEl = el('div', { class: 'win-bar', 'aria-hidden': 'true' });
    this.winEl = el('div', { class: 'win-meter hidden', title: 'Estimated chance to win, from armies, workers, relays, points and Citadel health' }, this.winLabelEl, this.winBarEl);
    const topHudOverlay = el('div', { class: 'arena-hud-top' }, topBar, this.winEl, middleRow);
    this.root.appendChild(topHudOverlay);

    // Dramatic KNOCKOUT overlay banner
    this.koBannerEl = el('div', { class: 'ko-banner hidden', role: 'status', 'aria-live': 'assertive' });
    this.root.appendChild(this.koBannerEl);

    // Result summary overlay
    this.resultBannerEl = el('div', { class: 'arena-result-banner hidden' });
    this.root.appendChild(this.resultBannerEl);

    // Minimap (only full mode)
    if (!this.embedded) {
      this.minimap = new ArenaMinimap((wx, wy) => {
        this.camera.focusPoint(wx, wy, undefined, true);
      }, 152);
      this.root.appendChild(this.minimap.canvas);
    }

    // Bottom bar: Telegram ticker + Replay/Playback controls
    this.tickerEl = el('div', { class: 'arena-ticker', 'aria-label': 'Telegraph dispatches' });

    this.playBtnEl = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm btn-secondary',
        onClick: () => this.togglePlay(),
      },
      'Pause'
    );

    this.speedBtnEl = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm btn-ghost mono',
        title: 'Playback speed',
        onClick: () => this.cycleSpeed(),
      },
      '1×'
    );

    this.seekInputEl = el('input', {
      type: 'range',
      class: 'seek-range',
      min: '0',
      max: String(MATCH_TICKS),
      value: '0',
      'aria-label': 'Match timeline',
    }) as HTMLInputElement;
    this.seekInputEl.addEventListener('change', () => {
      void this.seekToTick(Number(this.seekInputEl.value));
    });

    this.seekMarkersEl = el('div', { class: 'seek-markers', 'aria-hidden': 'true' });
    this.seekReadoutEl = el('span', { class: 'seek-readout mono' }, '00:00');

    const shareBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm btn-ghost',
        onClick: () => void this.shareMoment(),
      },
      'Share moment'
    );

    const seekWrap = el('div', { class: 'seek-wrap' }, this.seekMarkersEl, this.seekInputEl);
    const controlsBar = el(
      'div',
      { class: 'arena-controls' },
      this.playBtnEl,
      this.speedBtnEl,
      seekWrap,
      this.seekReadoutEl,
      shareBtn
    );

    const bottomDock = el('div', { class: 'arena-bottom' }, this.tickerEl);
    if (!this.embedded) {
      bottomDock.appendChild(controlsBar);
    }
    this.root.appendChild(bottomDock);

    this.camera.onModeChange = (mode, seat) => {
      if (mode === 'auto') {
        this.camModeEl.textContent = 'Auto Director';
      } else if (mode === 'follow' && seat !== null) {
        const name = this.header?.names[seat] ?? `Seat ${seat + 1}`;
        this.camModeEl.textContent = `Following: ${name}`;
      } else {
        this.camModeEl.textContent = 'Free Camera';
      }
      this.renderScoreboard();
    };
  }

  private async initRenderer(prefer3D: boolean): Promise<void> {
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = this.renderer3d = null;
    }

    if (prefer3D) {
      try {
        const mod = await import('./renderer3d');
        if (this.disposed) return;
        if (mod.isWebGLAvailable()) {
          this.renderer = this.renderer3d = new mod.Renderer3D(this.viewport);
          this.want3D = true;
          this.warm = 0;
          this.renderModeBtnEl.textContent = '3D';
        }
      } catch (err) {
        console.warn('3D WebGL unavailable, using 2D fallback:', err);
      }
    }

    if (!this.renderer) {
      this.renderer = new Renderer2D(this.viewport);
      this.warm = 2;
      this.want3D = false;
      this.renderModeBtnEl.textContent = '2D';
    }

    const rect = this.viewport.getBoundingClientRect();
    this.renderer.resize(rect.width || 800, rect.height || 500);
    if (this.sim && this.header) {
      this.renderer.setMap(this.sim.mapInfo(), this.header.names);
      if (this.currState) this.renderer.pushState(this.currState);
    }
  }

  private loading(done: number, text?: string): void {
    this.loadBar.style.width = `${Math.round(done * 100)}%`;
    if (text) this.loadText.textContent = text;
    this.loadEl.classList.toggle('arena-loading-done', done >= 1);
  }

  /** Compiles the 3D shaders behind the loading picture. If that takes too long the 2D view takes over. */
  private warmUp(): void {
    const r = this.renderer3d;
    if (!r) return;
    this.warm = 1;
    this.loading(0.7, 'Lighting the furnaces…');
    let settled = false;
    const end = (ok: boolean): void => {
      if (settled || this.disposed || this.renderer3d !== r) return;
      settled = true;
      window.clearTimeout(timer);
      if (ok) this.warm = 2;
      else this.use2D();
    };
    const timer = window.setTimeout(() => end(false), 15000);
    r.warmUp().then(() => end(true), () => end(false));
  }

  private use2D(): void {
    this.slowFrames = 0;
    void this.initRenderer(false).then(() => toast('3D is too slow on this device, showing the 2D view.', 'info', 3500));
  }

  private async toggleRendererKind(): Promise<void> {
    await this.initRenderer(!this.want3D);
    toast(this.want3D ? 'Switched to 3D steampunk view' : 'Switched to 2D tactical view', 'info', 2000);
  }

  private async start(initialTick?: number, initialSeat?: number): Promise<void> {
    this.stopWs();
    this.sim?.free();
    this.sim = null;
    this.rawConfigJson = undefined;
    this.snapshotsByTick.clear();
    this.framesByTick.clear();
    this.knockoutTicks = [];
    this.prevRelayOwners = [];
    this.feed = [];
    this.telegrams = [];
    this.matchResult = null;
    this.resultBannerEl.classList.add('hidden');
    clear(this.feedEl);
    clear(this.tickerEl);

    if (!this.renderer) {
      this.loading(0.15, 'Preparing the arena…');
      await this.initRenderer(new URLSearchParams(window.location.search).get('render') !== '2d');
      this.loading(0.4, 'Winding up the automata…');
    }
    if (this.disposed) return;

    if (this.source.kind === 'live') {
      await this.startLive(this.source.matchId);
    } else if (this.source.kind === 'replay') {
      await this.startReplay(this.source.matchId, initialTick ?? this.source.startTick);
    } else if (this.source.kind === 'inline-replay') {
      await this.startInlineReplay(this.source.header, this.source.frames, initialTick ?? this.source.startTick);
    } else {
      await this.startDemo(this.source.config, this.source.names, initialTick);
    }

    if (this.disposed) return;

    if (initialSeat !== undefined && initialSeat >= 0) {
      this.camera.setMode('follow', initialSeat);
    } else {
      this.camera.setMode('auto', null);
    }

    this.lastRaf = performance.now();
    if (!this.rafId) {
      this.rafId = requestAnimationFrame((now) => this.loop(now));
    }
  }

  private async startDemo(cfg?: Partial<MatchConfig>, names?: string[], startTick?: number): Promise<void> {
    this.isLive = false;
    const url = new URLSearchParams(window.location.search);
    if (!this.embedded && !this.demoOpened) {
      // /arena?map=causeway&players=8&seed=12 opens that demo; the menu shows it too
      const map = url.get('map'), players = Number(url.get('players')), seed = Number(url.get('seed'));
      cfg = { ...cfg };
      if (map === 'foundry' || map === 'gearworks' || map === 'causeway') cfg.map = map;
      if (Number.isInteger(players) && players >= 2 && players <= 8) cfg.players = players;
      if (Number.isInteger(seed) && seed > 0) cfg.seed = seed;
      const [mapSel, plySel] = this.demoControlsEl?.querySelectorAll('select') ?? [];
      if (mapSel) mapSel.value = cfg.map ?? 'foundry';
      if (plySel) plySel.value = String(cfg.players ?? 6);
    }
    this.demoOpened = true;
    const players = cfg?.players ?? 6;
    const map: MapKind = cfg?.map ?? 'foundry';
    const seed = cfg?.seed ?? 4207;
    const config: MatchConfig = { rules: 1, seed, map, players };
    this.header = {
      match_id: `demo-${map}-${players}-${seed}`,
      config,
      names: (names && names.length >= players ? names : DEFAULT_DEMO_NAMES).slice(0, players),
    };
    this.maxKnownTick = MATCH_TICKS;
    this.seekInputEl.max = String(MATCH_TICKS);
    this.modeBadgeEl.className = 'badge badge-demo';
    this.modeBadgeEl.textContent = `DEMO · ${map.toUpperCase()}`;

    this.sim = await createSimFromConfig(config, {
      demoAutoAi: true,
      callbacks: {
        onTelegram: (seat, tick, text) => this.pushTelegram({ seat, tick, text }),
      },
    });
    this.onSimReady();

    // Fast-forward a little on start (e.g. 220 ticks) so action is already underway right away!
    const jump = startTick !== undefined ? Math.max(0, Math.min(MATCH_TICKS, startTick)) : 260;
    this.advanceSimSilently(jump);
  }

  /** Which models wrote and run each bot. A match without this still plays. */
  private async loadDeclared(matchId: string): Promise<void> {
    try {
      const game = await api.game(matchId);
      if (this.disposed) return;
      this.declared = new Map(game.seats.map((s) => [s.name, s]));
      this.boardFor = null;
    } catch {
      /* Not declared, or not visible to this viewer. */
    }
  }

  private async startReplay(matchId: string, startTick?: number): Promise<void> {
    this.isLive = false;
    this.modeBadgeEl.className = 'badge badge-replay';
    this.modeBadgeEl.textContent = 'LOADING REPLAY…';
    try {
      void this.loadDeclared(matchId);
      const { header, frames, rawConfigJson } = await api.fetchReplay(matchId);
      if (this.disposed) return;
      this.rawConfigJson = rawConfigJson;
      await this.startInlineReplay(header, frames, startTick);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Replay not available — showing demo battle.', 'warn');
      this.source = { kind: 'demo' };
      await this.startDemo();
    }
  }

  private async startInlineReplay(header: ReplayHeader, frames: Frame[], startTick?: number): Promise<void> {
    this.isLive = false;
    this.header = header;
    this.framesByTick.clear();
    let maxT = 0;
    for (const f of frames) {
      this.framesByTick.set(f.tick, f);
      if (f.tick > maxT) maxT = f.tick;
    }
    this.maxKnownTick = Math.max(100, maxT + 1);
    this.seekInputEl.max = String(this.maxKnownTick);
    this.modeBadgeEl.className = 'badge badge-replay';
    this.modeBadgeEl.textContent = `REPLAY · ${header.config.map.toUpperCase()}`;

    this.sim = await createSimFromConfig(header.config, {
      demoAutoAi: false,
      rawConfigJson: this.rawConfigJson,
    });
    this.onSimReady();
    if (startTick && startTick > 0) {
      this.advanceSimSilently(Math.min(this.maxKnownTick, startTick));
    }
  }

  private async startLive(matchId: string): Promise<void> {
    this.isLive = true;
    this.modeBadgeEl.className = 'badge badge-live';
    this.modeBadgeEl.textContent = 'CONNECTING…';

    void this.loadDeclared(matchId);
    const url = api.watchWsUrl(matchId);
    let opened = false;
    const key = getApiKey();
    const ws = key ? new WebSocket(url, [key]) : new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      opened = true;
      this.modeBadgeEl.textContent = 'LIVE';
    };

    ws.onmessage = async (ev) => {
      if (this.disposed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as SpectateMsg;
        if (msg.type === 'hello') {
          this.header = msg.header;
          this.delayS = msg.delay_s;
          this.maxKnownTick = Math.max(msg.live_tick, msg.tick);
          this.modeBadgeEl.textContent =
            this.delayS > 0 ? `LIVE (${Math.round(this.delayS / 60)}m delay)` : 'LIVE';
          this.sim?.free();
          this.sim = await createSimFromSnapshot(msg.sim, msg.header.config);
          this.onSimReady();
        } else if (msg.type === 'frames') {
          for (const f of msg.frames) {
            this.framesByTick.set(f.tick, f);
            if (f.tick > this.maxKnownTick) this.maxKnownTick = f.tick;
          }
          this.seekInputEl.max = String(Math.max(this.maxKnownTick, MATCH_TICKS));
        } else if (msg.type === 'telegram') {
          this.pushTelegram({ seat: msg.seat, tick: msg.tick, text: msg.text });
        } else if (msg.type === 'end') {
          this.showResult(msg.result);
        }
      } catch (err) {
        console.warn('Spectate message error:', err);
      }
    };

    ws.onerror = () => {
      if (!opened && !this.disposed) {
        // Fallback to replay if match already finished, else demo
        void this.startReplay(matchId);
      }
    };

    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
    };
  }

  private onSimReady(): void {
    if (!this.sim || !this.header) return;
    const map = this.sim.mapInfo();
    this.camera.configureMap(map);
    this.minimap?.setMap(map);
    this.renderer?.setMap(map, this.header.names);
    this.audio.setMap(map.map);
    this.currState = this.sim.render();
    this.prevRelayOwners = this.currState.relays.map((r) => r.owner);
    this.latestLoad = this.sim.latestLoad();
    this.renderer?.pushState(this.currState);
    this.updateHud();
  }

  private maybeCacheSnapshot(): void {
    if (!this.sim || !this.sim.isWasm) return;
    const t = this.sim.tick();
    if (t % 300 === 0 && !this.snapshotsByTick.has(t)) {
      const snap = this.sim.snapshot();
      if (snap) this.snapshotsByTick.set(t, snap);
    }
  }

  private advanceSimSilently(targetTick: number): void {
    if (!this.sim) return;
    while (this.sim.tick() < targetTick && !this.sim.result()) {
      this.maybeCacheSnapshot();
      const f = this.framesByTick.get(this.sim.tick());
      this.sim.step(f?.orders ?? []);
      const st = this.sim.render();
      for (const fx of st.fx) {
        if (fx.type === 'knockout') {
          this.recordKnockoutMarker(st.tick);
        }
      }
    }
    this.maybeCacheSnapshot();
    this.currState = this.sim.render();
    this.prevRelayOwners = this.currState.relays.map((r) => r.owner);
    this.latestLoad = this.sim.latestLoad();
    this.renderer?.pushState(this.currState);
    this.camera.observeState(this.currState);
    this.updateHud();
  }

  private async seekToTick(targetTick: number): Promise<void> {
    if (!this.header || this.isLive) return;
    const clamped = Math.max(0, Math.min(this.maxKnownTick, Math.round(targetTick)));
    this.audio.seek();
    const isDemo = this.source.kind === 'demo';
    const cb = {
      onTelegram: (seat: number, tick: number, text: string) => {
        if (tick >= clamped - 30) this.pushTelegram({ seat, tick, text });
      },
    };

    // Reuse nearest cached snapshot <= clamped for instant seeking!
    let bestSnapTick = -1;
    for (const st of this.snapshotsByTick.keys()) {
      if (st <= clamped && st > bestSnapTick) bestSnapTick = st;
    }

    this.sim?.free();
    if (bestSnapTick >= 0) {
      this.sim = await createSimFromSnapshot(this.snapshotsByTick.get(bestSnapTick)!, this.header.config, {
        demoAutoAi: isDemo,
        callbacks: cb,
      });
    } else {
      this.sim = await createSimFromConfig(this.header.config, {
        demoAutoAi: isDemo,
        callbacks: cb,
        rawConfigJson: this.rawConfigJson,
      });
    }

    this.matchResult = null;
    this.resultBannerEl.classList.add('hidden');
    this.onSimReady();
    this.advanceSimSilently(clamped);
  }

  private stepOneTick(): void {
    if (!this.sim) return;
    const curT = this.sim.tick();

    // In live mode, wait for buffered frames from WebSocket before stepping past live_tick
    if (this.isLive && curT >= this.maxKnownTick) {
      return;
    }

    const frame = this.framesByTick.get(curT);
    this.sim.step(frame?.orders ?? []);
    this.maybeCacheSnapshot();

    // Verify deterministic hash on every 50th tick (sim.tick() == frame.tick + 1)
    if (frame?.hash && curT % 50 === 0 && this.sim.isWasm) {
      const localHash = this.sim.hash();
      if (localHash && localHash.toLowerCase() !== frame.hash.toLowerCase()) {
        toast('Sim state diverged — resyncing from server snapshot…', 'warn', 3200);
        if (this.isLive && this.source.kind === 'live') {
          void this.startLive(this.source.matchId);
          return;
        }
      }
    }

    if (frame?.load) {
      this.latestLoad = frame.load;
    } else {
      this.latestLoad = this.sim.latestLoad();
    }

    const st = this.sim.render();
    this.currState = st;
    this.renderer?.pushState(st);
    this.camera.observeState(st);
    this.audio.update(st, st.fx, this.camera, this.isLive ? 1 : this.speed);

    // Detect relay captures
    st.relays.forEach((r, idx) => {
      const prev = this.prevRelayOwners[idx];
      if (r.owner !== null && r.owner !== prev) {
        const who = this.header?.names[r.owner] ?? `Seat ${r.owner + 1}`;
        this.pushFeed({
          tick: st.tick,
          seat: r.owner,
          kind: 'relay',
          text: `${who} captured ${r.worth > 1 ? 'Centre Relay (2×)' : `Relay #${idx}`}`,
        });
      }
      this.prevRelayOwners[idx] = r.owner;
    });

    // Detect knockouts
    for (const fx of st.fx) {
      if (fx.type === 'knockout') {
        this.recordKnockoutMarker(st.tick);
        const victim = this.header?.names[fx.seat] ?? `Seat ${fx.seat + 1}`;
        const killer = fx.by !== null ? (this.header?.names[fx.by] ?? `Seat ${fx.by + 1}`) : null;
        this.pushFeed({
          tick: st.tick,
          seat: fx.by ?? fx.seat,
          kind: 'ko',
          text: killer ? `${killer} KNOCKED OUT ${victim} (+150)` : `${victim} KNOCKED OUT`,
        });
        this.triggerKnockoutMoment(victim, killer, fx.by ?? fx.seat);
      }
    }

    const res = this.sim.result();
    if (res && !this.matchResult) {
      this.showResult(res);
      if (this.embedded && this.source.kind === 'demo') {
        // Auto-restart fresh demo match after brief pause on Home hero
        window.setTimeout(() => {
          if (!this.disposed && this.source.kind === 'demo') {
            this.source = {
              kind: 'demo',
              config: {
                map: (['foundry', 'gearworks', 'causeway'] as MapKind[])[Math.floor(Math.random() * 3)],
                players: 6,
                seed: Math.floor(Math.random() * 900000) + 1000,
              },
            };
            void this.start();
          }
        }, 4500);
      }
    }

    this.updateHud();
  }

  private triggerKnockoutMoment(victim: string, killer: string | null, accentSeat: number): void {
    if (!prefersReducedMotion()) {
      this.slowMoUntil = performance.now() + 1350;
    }
    clear(this.koBannerEl);
    const pal = seatPalette(accentSeat);
    this.koBannerEl.style.borderColor = pal.hex;
    this.koBannerEl.append(
      el('div', { class: 'ko-kicker' }, 'CITADEL DESTROYED · KNOCKOUT'),
      el('div', { class: 'ko-headline' }, victim),
      el('div', { class: 'ko-sub' }, killer ? `Eliminated by ${killer} (+150 pts)` : 'Eliminated')
    );
    this.koBannerEl.classList.remove('hidden');
    window.setTimeout(() => {
      this.koBannerEl.classList.add('hidden');
    }, 3200);
  }

  private showResult(res: MatchResult): void {
    this.matchResult = res;
    if (this.embedded) return;
    const winnerName = this.header?.names[res.winner] ?? `Seat ${res.winner + 1}`;
    const pal = seatPalette(res.winner);
    clear(this.resultBannerEl);
    this.resultBannerEl.style.borderColor = pal.hex;
    this.resultBannerEl.append(
      el('div', { class: 'result-kicker' }, `MATCH OVER · ${res.how.toUpperCase()}`),
      el('div', { class: 'result-winner' }, createEmblemSvg(res.winner, 20), winnerName, ' wins!'),
      el(
        'div',
        { class: 'result-actions' },
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-secondary',
            onClick: () => void this.seekToTick(0),
          },
          'Watch again'
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-ghost',
            onClick: () => this.resultBannerEl.classList.add('hidden'),
          },
          'Dismiss'
        )
      )
    );
    this.resultBannerEl.classList.remove('hidden');
  }

  private recordKnockoutMarker(tick: number): void {
    if (this.knockoutTicks.includes(tick)) return;
    this.knockoutTicks.push(tick);
    this.renderSeekMarkers();
  }

  private renderSeekMarkers(): void {
    clear(this.seekMarkersEl);
    const max = Math.max(1, this.maxKnownTick);
    for (const kt of this.knockoutTicks) {
      const pct = Math.min(100, (kt / max) * 100);
      const mark = el('span', {
        class: 'seek-ko-mark',
        style: { left: `${pct}%` },
        title: `Knockout at ${formatTickClock(kt)}`,
      });
      this.seekMarkersEl.appendChild(mark);
    }
  }

  private pushFeed(item: Omit<FeedItem, 'id'>): void {
    this.feed.unshift({ ...item, id: this.feedSeq++ });
    if (this.feed.length > 5) this.feed.pop();
    clear(this.feedEl);
    for (const f of this.feed) {
      const row = el(
        'div',
        { class: `feed-item feed-${f.kind}` },
        f.seat !== undefined ? createEmblemSvg(f.seat, 12) : null,
        el('span', { class: 'feed-clock mono' }, formatTickClock(f.tick)),
        el('span', { class: 'feed-text' }, f.text)
      );
      this.feedEl.appendChild(row);
    }
  }

  private pushTelegram(entry: TelegramEntry): void {
    this.telegrams.unshift(entry);
    if (this.telegrams.length > 8) this.telegrams.pop();
    clear(this.tickerEl);
    const latest = this.telegrams[0];
    if (!latest) return;
    const name = this.header?.names[latest.seat] ?? `Bot ${latest.seat + 1}`;
    const pal = seatPalette(latest.seat);
    this.tickerEl.append(
      el('span', { class: 'ticker-tag' }, 'TELEGRAPH'),
      createEmblemSvg(latest.seat, 13),
      el('strong', { style: { color: pal.hex } }, name),
      el('span', { class: 'ticker-msg' }, latest.text),
      el('span', { class: 'ticker-time mono' }, formatTickClock(latest.tick))
    );
  }

  private updateHud(): void {
    const st = this.currState;
    if (!st) return;

    this.clockEl.textContent = formatTickClock(st.tick);
    this.doubleDmgEl.classList.toggle('hidden', st.tick < DOUBLE_DAMAGE_TICK);

    if (document.activeElement !== this.seekInputEl) {
      this.seekInputEl.value = String(st.tick);
    }
    this.seekReadoutEl.textContent = formatTickClock(st.tick);

    // Relay strip
    while (this.relayStripEl.childElementCount > st.relays.length) this.relayStripEl.lastElementChild!.remove();
    while (this.relayStripEl.childElementCount < st.relays.length) {
      this.relayStripEl.appendChild(el('span', { class: this.relayStripEl.childElementCount === 0 ? 'relay-dot relay-dot-centre' : 'relay-dot' }));
    }
    st.relays.forEach((r, idx) => {
      const dot = this.relayStripEl.children[idx] as HTMLElement;
      const who = r.owner !== null ? (this.header?.names[r.owner] ?? `Seat ${r.owner + 1}`) : 'Neutral';
      dot.title = idx === 0 ? `Centre Relay (2 pts/s): ${who}` : `Relay #${idx} (1 pt/s): ${who}`;
      dot.style.backgroundColor = r.owner !== null ? seatPalette(r.owner).hex : 'rgba(212,162,76,0.28)';
    });

    this.renderWinMeter(st);
    this.renderScoreboard();
  }

  private renderWinMeter(st: RenderState): void {
    const n = st.players.length;
    const gap = Math.abs(st.tick - this.chanceTick);
    if (this.chances.length === n && gap < 5) return;
    const now = winChances(st);
    // smooth small swings during play, but jump along with the scrubber
    const k = this.chances.length !== n || gap > 60 ? 1 : 0.35;
    this.chances = now.map((c, i) => (st.players[i].alive ? (this.chances[i] ?? c) * (1 - k) + c * k : 0));
    const sum = this.chances.reduce((a, b) => a + b, 0) || 1;
    this.chances = this.chances.map((c) => c / sum);
    this.chanceTick = st.tick;

    if (this.winBarEl.children.length !== n) {
      clear(this.winBarEl);
      for (let i = 0; i < n; i++) this.winBarEl.appendChild(el('span', { class: 'win-seg', style: { backgroundColor: seatPalette(i).hex } }));
    }
    this.chances.forEach((c, i) => ((this.winBarEl.children[i] as HTMLElement).style.flexGrow = String(c)));
    const alive = st.players.filter((p) => p.alive).length;
    const fav = favourite(this.chances);
    const key = fav === null ? `even${alive}` : `${fav}:${Math.round(this.chances[fav] * 100)}:${alive}`;
    if (this.winLabelEl.dataset.key !== key) {
      this.winLabelEl.dataset.key = key;
      clear(this.winLabelEl);
      if (fav === null) this.winLabelEl.append(el('span', { class: 'win-word' }, 'Too close to call'));
      else {
        const name = this.header?.names[fav] ?? `Bot ${fav + 1}`;
        this.winLabelEl.append(
          createEmblemSvg(fav, 16),
          el('span', { class: 'win-name' }, name),
          el('span', { class: 'win-word' }, alive === 1 ? 'wins' : 'is winning'),
          el('span', { class: 'win-pct mono' }, `${Math.round(this.chances[fav] * 100)}% chance`)
        );
      }
    }
    this.winEl.classList.remove('hidden');
  }

  private renderScoreboard(): void {
    const st = this.currState;
    if (!st || !this.header) return;

    const order = st.players
      .map((p, seat) => ({ p, seat }))
      .sort((a, b) => Number(b.p.alive) - Number(a.p.alive) || b.p.points - a.p.points || b.p.army_value - a.p.army_value || a.seat - b.seat);

    if (this.boardFor !== this.header || this.boardRows.length !== order.length) this.buildBoard(order.length);
    order.forEach(({ p, seat }, place) => {
      const r = this.boardRows[seat];
      if (!r) return;
      const load = this.latestLoad[seat] ?? 0;
      const pct = Math.min(100, Math.round(load * 100));
      if (r.place !== place) { r.place = place; r.row.style.order = String(place); }
      const text = p.alive ? `Army ${p.army_value}` : 'Knocked out';
      if (r.meta.textContent !== text) r.meta.textContent = text;
      if (r.pts.textContent !== String(p.points)) r.pts.textContent = String(p.points);
      const win = p.alive && this.chances.length ? `${Math.round((this.chances[seat] ?? 0) * 100)}%` : '';
      if (r.win.textContent !== win) r.win.textContent = win;
      r.row.classList.toggle('sb-fav', favourite(this.chances) === seat);
      r.row.classList.toggle('sb-dead', !p.alive);
      r.row.classList.toggle('sb-following', this.camera.mode === 'follow' && this.camera.followSeat === seat);
      r.fill.style.width = `${pct}%`;
      r.fill.className = `sb-gauge-fill ${load > 1 ? 'gauge-over' : load > 0.72 ? 'gauge-high' : 'gauge-ok'}`;
      r.gauge.title = `Script thinking fuel: ${pct}%`;
      r.row.title = `Click to follow ${r.name}${r.detail ? ` · ${r.detail}` : ''} · Brass ${p.brass} · Aether ${p.aether} · Steam ${p.steam_used}/${p.steam_cap}`;
    });
  }

  /** Rows are made once per match and then only updated, so a click never lands on a row that was just replaced. */
  private buildBoard(players: number): void {
    clear(this.scoreboardEl);
    this.boardFor = this.header;
    this.boardRows = [];
    this.scoreboardEl.classList.toggle('sb-compact', players >= 5);
    for (let seat = 0; seat < players; seat++) {
      const name = this.header?.names[seat] ?? `Bot ${seat + 1}`;
      const about = this.declared.get(name);
      const models = modelLine(about);
      const detail = modelDetail(about);
      const meta = el('span', { class: 'sb-meta mono' });
      const pts = el('span', { class: 'sb-pts mono' }, '0');
      const win = el('span', { class: 'sb-win mono', title: 'Estimated chance to win' });
      const fill = el('span', { class: 'sb-gauge-fill gauge-ok' });
      const gauge = el('span', { class: 'sb-gauge' }, fill);
      const row = el(
        'button',
        {
          type: 'button',
          class: 'sb-row',
          'aria-label': `Follow ${name}`,
          onClick: () => {
            if (this.camera.mode === 'follow' && this.camera.followSeat === seat) this.camera.setMode('auto', null);
            else this.camera.setMode('follow', seat);
          },
        },
        el('span', { class: 'sb-stripe', style: { backgroundColor: seatPalette(seat).hex } }),
        createEmblemSvg(seat, 14),
        el('span', { class: 'sb-main' }, el('span', { class: 'sb-name' }, name), meta, models ? el('span', { class: 'sb-models' }, models) : null),
        win,
        el('span', { class: 'sb-right' }, pts, gauge)
      );
      this.boardRows.push({ name, detail, row, meta, pts, win, gauge, fill, place: -1 });
      this.scoreboardEl.appendChild(row);
    }
  }

  private togglePlay(): void {
    this.playing = !this.playing;
    this.playBtnEl.textContent = this.playing ? 'Pause' : 'Play';
  }

  private cycleSpeed(): void {
    const idx = SPEEDS.indexOf(this.speed);
    this.speed = SPEEDS[(idx + 1) % SPEEDS.length];
    this.speedBtnEl.textContent = `${this.speed}×`;
  }

  private async shareMoment(): Promise<void> {
    const tick = this.currState?.tick ?? 0;
    const base =
      this.source.kind === 'live' || this.source.kind === 'replay'
        ? `/matches/${encodeURIComponent(this.source.matchId)}`
        : '/arena';
    const qs = new URLSearchParams({ t: String(tick) });
    if (this.camera.mode === 'follow' && this.camera.followSeat !== null) {
      qs.set('seat', String(this.camera.followSeat));
    }
    const url = `${window.location.origin}${base}?${qs.toString()}`;
    await copyToClipboard(url, `Copied moment link at ${formatTickClock(tick)}`);
  }

  private loop(now: number): void {
    if (this.disposed) return;
    const dtSec = Math.min(0.1, Math.max(0.001, (now - this.lastRaf) / 1000));
    const prevRaf = this.lastRaf;
    this.lastRaf = now;

    const slowMult = now < this.slowMoUntil ? 0.35 : 1;
    const effSpeed = this.isLive ? 1 : this.speed;

    if (this.playing && this.sim && !this.matchResult) {
      this.tickAccum += dtSec * TPS * effSpeed * slowMult;
      let steps = 0;
      while (this.tickAccum >= 1 && steps < 10) {
        this.tickAccum -= 1;
        this.stepOneTick();
        steps++;
      }
      if (this.tickAccum > 2) this.tickAccum = 0;
    }

    const alpha = this.playing ? Math.max(0, Math.min(1, this.tickAccum)) : 1;
    const camSnap = this.camera.update(dtSec);
    // the picture runs at the speed of the match: slow in slow motion, still when paused
    const visual = this.playing ? dtSec * slowMult * Math.min(2, Math.max(0.5, effSpeed)) : 0;
    if (this.warm === 0 && this.currState) this.warmUp();
    if (this.warm === 2 && this.currState) {
      this.renderer?.render(alpha, visual, camSnap);
      if (!this.loadEl.classList.contains('arena-loading-done')) this.loading(1);
      if (this.renderer3d) {
        const ms = now - prevRaf;
        this.renderer3d.measure(ms);
        // several frames in a row that take most of a second: this machine cannot do it
        if (document.hidden || ms < 600 || ms > 8000) this.slowFrames = 0;
        else if (++this.slowFrames >= 6) this.use2D();
      }
    }
    this.minimap?.draw(this.currState, camSnap);

    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }

  private bindInput(): void {
    const vp = this.viewport;

    vp.addEventListener('contextmenu', (e) => e.preventDefault());

    vp.addEventListener('pointerdown', (e) => {
      vp.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        const pts = [...this.pointers.values()];
        this.prevPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.prevPinchAngle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
      }
    });

    vp.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.pointers.size === 2) {
        const pts = [...this.pointers.values()];
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const angle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
        if (this.prevPinchDist > 10 && dist > 10) {
          this.camera.zoomByFactor(this.prevPinchDist / dist);
        }
        const dAng = angle - this.prevPinchAngle;
        if (Math.abs(dAng) < 0.5) {
          this.camera.rotateBy(-dAng);
        }
        this.prevPinchDist = dist;
        this.prevPinchAngle = angle;
      } else if (e.buttons === 2 || e.shiftKey) {
        this.camera.rotateBy(dx * 0.008);
      } else {
        this.camera.panByScreenDelta(dx, dy, vp.clientHeight || 600);
      }
    });

    const release = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
    };
    vp.addEventListener('pointerup', release);
    vp.addEventListener('pointercancel', release);

    vp.addEventListener(
      'wheel',
      (e) => {
        if (this.embedded) return; // Don't hijack page scroll on Home hero
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.12 : 0.89;
        this.camera.zoomByFactor(factor);
      },
      { passive: false }
    );

    if (!this.embedded) {
      this.keyDownHandler = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

        if (e.key === ' ') {
          e.preventDefault();
          this.togglePlay();
          return;
        }
        if (e.key === 'r' || e.key === 'R') {
          this.camera.setMode('free', null);
          this.camera.resetView();
          return;
        }
        if (e.key === 'm' || e.key === 'M') {
          const on = this.audio.toggle();
          this.audioBtnEl.textContent = on ? 'Sound: On' : 'Sound: Off';
          this.audioBtnEl.setAttribute('aria-pressed', String(on));
          return;
        }
        if (e.key === 'f' || e.key === 'F') {
          this.camera.setMode('auto', null);
          return;
        }
        if (e.key >= '1' && e.key <= '8') {
          const seat = Number(e.key) - 1;
          if (this.header && seat < this.header.config.players) {
            this.camera.setMode('follow', seat);
          }
          return;
        }
        this.camera.setKey(e.key, true);
      };

      this.keyUpHandler = (e: KeyboardEvent) => {
        this.camera.setKey(e.key, false);
      };

      window.addEventListener('keydown', this.keyDownHandler);
      window.addEventListener('keyup', this.keyUpHandler);
    }

    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          this.renderer?.resize(width, height);
        }
      }
    });
    this.resizeObserver.observe(vp);
  }

  private stopWs(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.stopWs();
    this.resizeObserver?.disconnect();
    if (this.keyDownHandler) window.removeEventListener('keydown', this.keyDownHandler);
    if (this.keyUpHandler) window.removeEventListener('keyup', this.keyUpHandler);
    this.camera.clearKeys();
    this.audio.dispose();
    this.renderer?.dispose();
    this.sim?.free();
  }
}
