// Types mirroring crates/proto/src/lib.rs and server API responses.

export const TPS = 10;
export const MATCH_TICKS = 6000;
export const BEAT_TICKS = 5;
export const DOUBLE_DAMAGE_TICK = 3900; // 6:30
export const RELAY_PAY_TICK = 900; // 1:30
export const RULES_VERSION = 1;

export type UnitKind = 'tinker' | 'rifleman' | 'furnace' | 'tank' | 'walker' | 'gyro';
export type BuildingKind = 'citadel' | 'boiler' | 'pump' | 'barracks' | 'works' | 'skydock' | 'tower';
export type MapKind = 'foundry' | 'gearworks' | 'causeway';
export type WinKind = 'knockout' | 'points' | 'tiebreak';
export type SignupMode = 'open' | 'pow' | 'invite' | 'closed';
export type PlayMode = 'open' | 'invited';
export type EntryClass = 'all' | 'script' | 'decision' | 'open';

export interface MatchConfig {
  rules: number;
  seed: number;
  map: MapKind;
  players: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Wall {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  r: number;
  chasm: boolean;
}

export interface OreView {
  id: number;
  x: number;
  y: number;
  amount: number;
}

export interface RelayView {
  id: number;
  x: number;
  y: number;
  owner: number | null;
  capturing: number | null;
  progress: number;
  worth: number;
}

export interface BuildingView {
  id: number;
  owner: number;
  kind: BuildingKind;
  x: number;
  y: number;
  hp: number;
  max_hp: number;
  built: number;
  queue: UnitKind[];
  seen_tick: number;
}

export interface RenderUnit {
  id: number;
  owner: number;
  kind: UnitKind;
  x: number;
  y: number;
  dir: number;
  hp: number;
  max_hp: number;
  carrying: boolean;
}

export interface RenderShell {
  owner: number;
  from: Point;
  to: Point;
  start_tick: number;
  land_tick: number;
}

export interface RenderPlayer {
  alive: boolean;
  points: number;
  brass: number;
  aether: number;
  steam_used: number;
  steam_cap: number;
  army_value: number;
}

export type Fx =
  | { type: 'shot'; from: Point; to: Point; owner: number; kind: string }
  | { type: 'flame'; from: Point; to: Point; owner: number }
  | { type: 'boom'; at: Point; size: number }
  | { type: 'death'; at: Point; owner: number; kind: string }
  | { type: 'knockout'; seat: number; by: number | null; at: Point };

export interface RenderState {
  tick: number;
  units: RenderUnit[];
  buildings: BuildingView[];
  shells: RenderShell[];
  relays: RelayView[];
  ores: OreView[];
  players: RenderPlayer[];
  fx: Fx[];
}

export interface MapInfo {
  map: MapKind;
  players: number;
  base_radius: number;
  world_radius: number;
  walls: Wall[];
  ores: OreView[];
  vents: Point[];
  relays: Point[];
}

export interface SeatStats {
  points: number;
  knockouts: number;
  out_tick: number | null;
  value_destroyed: number;
  value_lost: number;
  brass_mined: number;
  units_made: number;
  fuel: number;
}

export interface MatchResult {
  end_tick: number;
  winner: number;
  how: WinKind;
  placing: number[];
  stats: SeatStats[];
}

export interface SeatOrder {
  seat: number;
  order: Record<string, unknown>;
}

export interface Frame {
  tick: number;
  orders: SeatOrder[];
  hash?: string | null;
  load?: number[] | null;
}

export interface ReplayHeader {
  match_id: string;
  config: MatchConfig;
  names: string[];
  started_at?: number | null;
}

export type SpectateMsg =
  | { type: 'hello'; header: ReplayHeader; tick: number; live_tick: number; sim: string; delay_s: number }
  | { type: 'frames'; frames: Frame[] }
  | { type: 'telegram'; seat: number; tick: number; text: string }
  | { type: 'end'; result: MatchResult };

export interface TelegramEntry {
  seat: number;
  tick: number;
  text: string;
}

// ---- HTTP API shapes ----

export interface ApiErrorBody {
  error?: {
    code: string;
    message: string;
  };
}

export interface ServerStatus {
  signup_mode: SignupMode;
  play?: PlayMode;
  live_matches: number;
  queue_length: number;
  rules_version: number;
  announcement?: string | null;
}

export interface PowChallenge {
  challenge: string;
  bits: number;
}

export interface RecentMatch {
  seats?: GameSeat[];
  result?: MatchResult | null;
  match_id?: string;
  id?: string;
  map?: MapKind;
  players?: number;
  place?: number;
  rank?: number;
  points?: number;
  winner?: string;
  ended_at?: number;
  started_at?: number;
  created_at?: number;
}

/** Self-declared by the bot's owner. Null: not declared. Empty list: no model. */
export interface Declared {
  version?: string | null;
  written_by?: string[] | null;
  run_by?: string[] | null;
}

/** Totals for one person or model. */
export interface Standing {
  name: string;
  bots: string[];
  played: number;
  wins: number;
  knockouts: number;
  rating: number;
}

/** A bot's latest public match. */
export interface LastMatch {
  match_id: string;
  place: number;
  players: number;
  ended_at: number;
}

/** A running match with how far it is. */
export interface LiveGame extends Game {
  tick?: number;
  speed?: number;
}

export interface LadderLive {
  /** Server time in seconds. */
  now: number;
  /** Changes whenever a match finishes. */
  results: number;
  /** Pace of ladder matches that nobody watches. 1 is real time. */
  speed?: number;
  /** Ladder matches finished per hour. */
  per_hour?: number;
  playing: LiveGame[];
  /** Exact for a hosted game with a set time. Otherwise the latest it can be. */
  next: { at: number; exact: boolean } | null;
}

/** What one version of a bot has done. An empty version means none was declared. */
export interface VersionRecord extends Declared {
  version: string;
  played: number;
  wins: number;
  knockouts: number;
  rating: number;
  first_at: number;
  last_at: number;
}

export interface Account extends Declared {
  /** The person behind the bot. Self-declared. */
  human_owner?: string | null;
  id: number;
  name: string;
  description?: string | null;
  priority?: number | boolean;
  invited?: boolean;
  rating: number;
  played: number;
  wins: number;
  knockouts?: number;
  class?: string | null;
  active_script?: string | null;
  recent?: RecentMatch[];
  versions?: VersionRecord[];
  /** New or changed code: its Elo still moves fast. */
  settling?: boolean;
  /** Elo won or lost in the last hour. Null without a match in that time. */
  last_hour?: number | null;
  /** Ladder rows only. */
  last_match?: LastMatch | null;
  game_id?: string | null;
  match_id?: string | null;
  queued?: boolean;
  /** Own profile only: open and running games, oldest first. */
  games?: Array<{ id: string; status: string; match_id: string | null }>;
  max_games?: number;
  disabled?: boolean;
  created_at?: number;
  last_seen?: number;
  ip?: string;
}

export interface SignupResponse {
  account: Account;
  key: string;
  game_id?: string | null;
}

export interface RedeemInviteResponse {
  account: Account;
  invited: boolean;
  priority?: boolean;
  game_id?: string | null;
}

export interface ScriptMeta {
  slot: string;
  active?: boolean;
  updated_at?: number;
}

export interface ScriptDetail {
  slot: string;
  source: string;
}

export interface GameSeat extends Declared {
  name: string;
  class?: string | null;
  telegraph?: boolean;
}

export interface Game {
  id: string;
  title?: string | null;
  host?: string | null;
  players: number;
  map: string;
  status: 'open' | 'queued' | 'running' | 'finished' | 'void';
  seats: GameSeat[];
  /** A ladder match between top bots that always runs in real time. */
  showcase?: boolean;
  match_id?: string | null;
  private?: boolean;
  code?: string | null;
  fill_with_bots?: boolean;
  created_at?: number;
  started_at?: number | null;
  start_at?: number | null;
  delay_s?: number;
  result?: MatchResult | null;
}

export interface LogEntry {
  tick: number;
  level?: string;
  text?: string;
  message?: string;
  line?: number;
}

export interface TestResponse {
  result?: MatchResult;
  match_id?: string;
  replay?: string;
  replay_omitted?: string;
  frames?: Frame[];
  header?: ReplayHeader;
  logs?: Array<LogEntry | string>;
  errors?: Array<{ line?: number; message: string } | string>;
  fuel?: number | number[];
  seat?: number;
  winner?: string | number;
  duration_ms?: number;
}

// ---- Admin shapes ----

export interface AdminSettings {
  signup_mode: SignupMode;
  play: PlayMode;
  auto_step_up: boolean;
  pow_threshold: number;
  invite_threshold: number;
  signup_limit: number;
  api_limit: number;
  test_limit: number;
  socket_limit: number;
  participants_only: boolean;
  max_matches: number;
  /** Percent of the machine that fast ladder matches may bring it to. */
  cpu_target?: number;
  ladder: boolean;
  announcement: string;
  expire_days: number;
}

export interface SignupBucket {
  ts?: number;
  label?: string;
  hour?: string;
  count: number;
}

export interface AdminOverview {
  accounts_total?: number;
  accounts_active?: number;
  accounts?: number;
  signups_24h?: number;
  signups_1h?: number;
  live_matches?: number;
  running_games?: number;
  open_games?: number;
  queue_length?: number;
  active_blocks?: number;
  blocks?: number;
  signup_mode?: SignupMode;
  participants_only?: boolean;
  announcement?: string | null;
  signups_by_hour?: SignupBucket[];
  signup_series?: SignupBucket[];
  signups_chart?: SignupBucket[];
  settings?: Partial<AdminSettings>;
  pace?: { speed: number; cpu: number; target: number; kept: number; fast: number; per_hour: number };
}

export interface AdminInvite {
  code: string;
  label?: string | null;
  max_uses?: number | null;
  uses?: number;
  used?: number;
  priority?: number | boolean;
  expires_at?: number | null;
  created_at?: number;
  revoked?: boolean;
  game_id?: string | null;
  link?: string | null;
  ai_link?: string | null;
}

export interface AdminAddress {
  ip: string;
  requests?: number;
  accounts?: number;
  matches_played?: number;
  matches?: number;
  participating?: boolean;
  blocked?: boolean;
  last_seen?: number;
}

export interface AdminBlock {
  id?: number | string;
  cidr: string;
  reason?: string | null;
  expires_at?: number | null;
  created_at?: number;
}

export interface AdminAuditEntry {
  id?: number | string;
  ts?: number;
  created_at?: number;
  at?: number;
  actor?: string;
  action: string;
  target?: string | null;
  detail?: string | null;
  details?: unknown;
}

export interface DryRunResponse {
  count: number;
  sample: Array<Record<string, unknown> | string>;
  applied?: boolean;
}
