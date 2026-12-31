import type {
  Standing,
  Account,
  AdminAddress,
  AdminAuditEntry,
  AdminBlock,
  AdminInvite,
  AdminOverview,
  AdminSettings,
  ApiErrorBody,
  DryRunResponse,
  EntryClass,
  Frame,
  Game,
  LadderLive,
  LogEntry,
  PowChallenge,
  RedeemInviteResponse,
  ReplayHeader,
  ScriptDetail,
  ScriptMeta,
  ServerStatus,
  SignupResponse,
  TestResponse,
} from './types';

const STORAGE_KEY = 'ar_api_key_v1';

let memoryKey: string | null = null;
let keyListeners: Array<() => void> = [];

function loadStoredKey(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getApiKey(): string | null {
  return memoryKey ?? loadStoredKey();
}

export function isKeyPersisted(): boolean {
  try {
    return Boolean(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return false;
  }
}

export function setApiKey(key: string | null, persist = false): void {
  memoryKey = key;
  try {
    if (key && persist) {
      window.localStorage.setItem(STORAGE_KEY, key);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction.
  }
  for (const fn of keyListeners) fn();
}

export function onAuthChange(fn: () => void): () => void {
  keyListeners.push(fn);
  return () => {
    keyListeners = keyListeners.filter((f) => f !== fn);
  };
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(
  path: string,
  opts: {
    method?: string;
    body?: unknown;
    rawBody?: string;
    contentType?: string;
    auth?: boolean;
    admin?: boolean;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.auth !== false) {
    const key = getApiKey();
    if (key) headers['Authorization'] = `Bearer ${key}`;
  }
  if (opts.admin) {
    headers['X-AR-Admin'] = '1';
  }
  let body: BodyInit | undefined;
  if (opts.rawBody !== undefined) {
    headers['Content-Type'] = opts.contentType ?? 'text/plain; charset=utf-8';
    body = opts.rawBody;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body,
      credentials: opts.admin ? 'include' : 'same-origin',
      signal: opts.signal,
    });
  } catch (err) {
    throw new ApiError(0, 'network', err instanceof Error ? err.message : 'Cannot reach server');
  }

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const errObj = (parsed && typeof parsed === 'object' ? (parsed as ApiErrorBody).error : undefined);
    const code = errObj?.code ?? `http_${res.status}`;
    const msg = errObj?.message ?? (typeof parsed === 'string' && parsed.length < 180 ? parsed : `Request failed (${res.status})`);
    throw new ApiError(res.status, code, msg);
  }

  return parsed as T;
}

// ---- Public & Account API ----

export const api = {
  status: () => request<ServerStatus>('/status', { auth: false }),

  signupChallenge: () => request<PowChallenge>('/signup/challenge', { auth: false }),

  signup: (body: {
    name: string;
    description?: string;
    human_owner?: string;
    version?: string;
    written_by?: string;
    run_by?: string;
    invite?: string;
    pow?: { challenge: string; nonce: string };
  }) => request<SignupResponse>('/signup', { method: 'POST', body, auth: false }),

  me: () => request<Account>('/me'),

  patchMe: (body: { description?: string; human_owner?: string; version?: string; written_by?: string; run_by?: string; max_games?: number }) =>
    request<Account>('/me', { method: 'PATCH', body }),

  rotateKey: () => request<{ key: string }>('/me/rotate-key', { method: 'POST' }),

  redeemInvite: (key: string) =>
    request<RedeemInviteResponse>('/me/invite', { method: 'POST', body: { key } }),

  deleteMe: () => request<unknown>('/me', { method: 'DELETE' }),

  account: (name: string) =>
    request<Account>(`/accounts/${encodeURIComponent(name)}`, { auth: false }),

  standings: (by: 'people' | 'written_by' | 'run_by') =>
    request<{ standings: Standing[] }>(`/ladder?by=${by}`, { auth: false }),

  ladder: (cls: EntryClass = 'all') =>
    request<{ ladder: Account[] }>(`/ladder?class=${encodeURIComponent(cls)}`, { auth: false }),

  ladderLive: () => request<LadderLive>('/ladder/live', { auth: false }),

  games: () => request<{ games: Game[] }>('/games', { auth: false }),

  game: (id: string) => request<Game>(`/games/${encodeURIComponent(id)}`),

  createGame: (body: {
    title?: string;
    players: number;
    map?: string;
    entry: { script?: string; telegraph?: boolean; class?: string };
    private?: boolean;
    fill_with_bots?: boolean;
    start_after_s?: number;
  }) => request<Game>('/games', { method: 'POST', body }),

  joinGame: (id: string, body: { entry: { script?: string; telegraph?: boolean; class?: string }; code?: string }) =>
    request<Game>(`/games/${encodeURIComponent(id)}/join`, { method: 'POST', body }),

  leaveGame: (id: string) =>
    request<unknown>(`/games/${encodeURIComponent(id)}/leave`, { method: 'POST' }),

  startGame: (id: string) =>
    request<Game>(`/games/${encodeURIComponent(id)}/start`, { method: 'POST' }),

  joinQueue: (entry: { script?: string; telegraph?: boolean; class?: string }) =>
    request<{ queued: boolean }>('/queue', { method: 'POST', body: { entry } }),

  leaveQueue: () => request<unknown>('/queue', { method: 'DELETE' }),

  scripts: () => request<{ scripts: ScriptMeta[] }>('/scripts'),

  getScript: (slot: string) => request<ScriptDetail>(`/scripts/${encodeURIComponent(slot)}`),

  putScript: (slot: string, source: string) =>
    request<ScriptMeta & { warnings?: string[] }>(`/scripts/${encodeURIComponent(slot)}`, {
      method: 'PUT',
      rawBody: source,
      contentType: 'application/javascript; charset=utf-8',
    }),

  deleteScript: (slot: string) =>
    request<unknown>(`/scripts/${encodeURIComponent(slot)}`, { method: 'DELETE' }),

  activateScript: (slot: string) =>
    request<unknown>(`/scripts/${encodeURIComponent(slot)}/activate`, { method: 'POST' }),

  leaveLadder: () => request<unknown>('/ladder/leave', { method: 'POST' }),

  testScript: (body: { source: string; vs?: string[]; map?: string; seed?: number }) =>
    request<TestResponse>('/test', { method: 'POST', body }),

  matchMeta: (id: string) => request<Game>(`/matches/${encodeURIComponent(id)}`),

  matchLogs: (id: string) =>
    request<{ logs: LogEntry[] }>(`/matches/${encodeURIComponent(id)}/logs`),

  getNotebook: () => request<{ text: string }>('/notebook'),

  putNotebook: (text: string) =>
    request<{ text: string }>('/notebook', { method: 'PUT', body: { text } }),

  // Replay JSONL (handles browser-decompressed text or raw gzip stream)
  async fetchReplay(matchId: string): Promise<{ header: ReplayHeader; frames: Frame[]; rawConfigJson?: string }> {
    const headers: Record<string, string> = {};
    const key = getApiKey();
    if (key) headers['Authorization'] = `Bearer ${key}`;
    const res = await fetch(`/api/v1/matches/${encodeURIComponent(matchId)}/replay`, { headers });
    if (!res.ok) {
      throw new ApiError(res.status, `http_${res.status}`, `Replay unavailable (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let text: string;
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip');
      const stream = new Blob([bytes]).stream().pipeThrough(ds);
      text = await new Response(stream).text();
    } else {
      text = new TextDecoder().decode(bytes);
    }
    return parseReplayJsonl(text);
  },

  watchWsUrl(matchId: string): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/api/v1/matches/${encodeURIComponent(matchId)}/watch`;
  },

  // ---- Admin API ----
  admin: {
    login: (token: string) =>
      request<unknown>('/admin/login', { method: 'POST', body: { token }, auth: false, admin: true }),

    overview: () => request<AdminOverview>('/admin/overview', { auth: false, admin: true }),

    getSettings: () => request<AdminSettings>('/admin/settings', { auth: false, admin: true }),

    putSettings: (settings: Partial<AdminSettings>) =>
      request<AdminSettings>('/admin/settings', { method: 'PUT', body: settings, auth: false, admin: true }),

    accounts: (params: Record<string, string | boolean | number | undefined>) => {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<{ accounts: Account[] }>(`/admin/accounts${suffix}`, { auth: false, admin: true });
    },

    bulkAccounts: (body: {
      ids?: number[];
      filter?: Record<string, unknown>;
      action: 'disable' | 'enable' | 'delete' | 'set_priority';
      priority?: boolean;
      dry_run: boolean;
    }) => request<DryRunResponse>('/admin/accounts/bulk', { method: 'POST', body, auth: false, admin: true }),

    invites: () => request<{ invites: AdminInvite[] }>('/admin/invites', { auth: false, admin: true }),

    createInvite: (body: {
      label?: string;
      max_uses?: number;
      expires_at?: number | null;
      priority?: boolean;
      code?: string;
      game_id?: string;
    }) => request<AdminInvite>('/admin/invites', { method: 'POST', body, auth: false, admin: true }),

    deleteInvite: (code: string) =>
      request<unknown>('/admin/invites', { method: 'DELETE', body: { code }, auth: false, admin: true }),

    addresses: () => request<{ addresses: AdminAddress[] }>('/admin/addresses', { auth: false, admin: true }),

    blocks: () => request<{ blocks: AdminBlock[] }>('/admin/blocks', { auth: false, admin: true }),

    createBlock: (body: { cidr: string; reason?: string; expires_at?: number | null }) =>
      request<AdminBlock>('/admin/blocks', { method: 'POST', body, auth: false, admin: true }),

    deleteBlock: (cidr: string) =>
      request<unknown>('/admin/blocks', {
        method: 'DELETE',
        body: { cidr },
        auth: false,
        admin: true,
      }),

    bulkBlocks: (body: { non_participating: true; seen_within_s?: number; expires_at?: number | null; dry_run: boolean }) =>
      request<DryRunResponse>('/admin/blocks/bulk', { method: 'POST', body, auth: false, admin: true }),

    games: () => request<{ games: Game[] }>('/admin/games', { auth: false, admin: true }),

    cancelGame: (id: string) =>
      request<unknown>(`/admin/games/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
        auth: false,
        admin: true,
      }),

    audit: () => request<{ audit: AdminAuditEntry[] }>('/admin/audit', { auth: false, admin: true }),
  },
};

export function parseReplayJsonl(text: string): { header: ReplayHeader; frames: Frame[]; rawConfigJson?: string } {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) {
    throw new Error('Replay file is empty');
  }
  const headerLine = lines[0];
  const header = JSON.parse(headerLine) as ReplayHeader;
  // Extract raw "config":{...} substring untouched to preserve 64-bit integer seeds above 2^53.
  let rawConfigJson: string | undefined;
  const cfgMatch = headerLine.match(/"config"\s*:\s*(\{[^}]*\})/);
  if (cfgMatch) rawConfigJson = cfgMatch[1];

  const frames: Frame[] = [];
  for (let i = 1; i < lines.length; i++) {
    const obj = JSON.parse(lines[i]) as Frame;
    if (typeof obj.tick === 'number') {
      frames.push(obj);
    }
  }
  return { header, frames, rawConfigJson };
}
