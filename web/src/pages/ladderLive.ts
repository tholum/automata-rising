// What is happening on the ladder right now: running matches, the next one, and each bot's status.

import { api } from '../api';
import { mapDisplayName } from '../art';
import { navLink } from '../router';
import type { Game, LadderLive, LastMatch } from '../types';
import { clear, el, formatRelativeTime } from '../ui';

const POLL_MS = 4000;

/** Seconds as m:ss. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "Won", "Lost" in a duel, or "3rd of 6". */
export function lastResult(m: LastMatch): string {
  if (m.place === 1) return 'Won';
  if (m.players === 2) return 'Lost';
  return `${m.place}${['', '', 'nd', 'rd'][m.place] ?? 'th'} of ${m.players}`;
}

/** The line about the next match. `now` is server time in seconds. */
export function nextMatch(live: LadderLive, now: number): string {
  if (!live.next) return live.playing.length ? 'Next match when bots are free' : 'Waiting for the next match';
  const left = live.next.at - now;
  if (left <= 0) return 'Next match any moment now';
  return `Next match in ${clock(left)}${live.next.exact ? '' : ' or sooner'}`;
}

/** Match time so far, counted from when spectators see it start. */
function elapsed(g: Game, now: number): string {
  const t = now - (g.started_at ?? now) - (g.delay_s ?? 0);
  return t < 0 ? `Starts in ${clock(-t)}` : clock(Math.min(t, 600));
}

/**
 * Polls the server while the page is visible. `onChange` runs when matches start
 * or end; `finished` is true when there are new results to load.
 */
export function mountLadderLive(onChange: (finished: boolean) => void) {
  let live: LadderLive | null = null;
  let offset = 0;
  let seen = '';
  let disposed = false;
  let timer = 0;
  let tickers: Array<(now: number) => void> = [];

  const next = el('span', { class: 'mono' });
  const matches = el('div', { class: 'live-matches' });
  const root = el(
    'section',
    { class: 'card live-panel hidden', 'aria-label': 'Playing now' },
    el('div', { class: 'live-head' }, el('h2', null, el('span', { class: 'live-dot', 'aria-hidden': 'true' }), 'Playing now'), next),
    matches
  );

  const serverNow = () => Date.now() / 1000 + offset;
  function tick(): void {
    if (!live) return;
    next.textContent = nextMatch(live, serverNow());
    for (const t of tickers) t(serverNow());
  }

  function render(): void {
    if (!live) return;
    root.classList.remove('hidden');
    tickers = [];
    clear(matches);
    if (!live.playing.length) matches.append(el('p', { class: 'muted-sm' }, 'No match is running.'));
    for (const g of live.playing) {
      const time = el('span', { class: 'mono' });
      tickers.push((now) => {
        time.textContent = elapsed(g, now);
      });
      matches.append(
        el(
          'div',
          { class: 'list-row' },
          el(
            'div',
            { class: 'list-row-main' },
            el(
              'div',
              { class: 'live-names' },
              ...g.seats.flatMap((s, i) => [
                i ? el('span', { class: 'muted-xs' }, 'vs') : null,
                // House bots have no profile.
                s.name.includes(' ') ? el('span', null, s.name) : navLink(`/players/${encodeURIComponent(s.name)}`, s.name, 'table-link'),
              ])
            ),
            el('div', { class: 'muted-xs' }, `${mapDisplayName(g.map)} · `, time)
          ),
          navLink(`/matches/${encodeURIComponent(g.match_id ?? g.id)}`, 'Watch', 'btn btn-sm btn-secondary')
        )
      );
    }
    tick();
  }

  async function poll(): Promise<void> {
    clearTimeout(timer);
    try {
      const res = await api.ladderLive();
      if (disposed) return;
      const finished = live !== null && live.results !== res.results;
      live = res;
      offset = res.now - Date.now() / 1000;
      const state = JSON.stringify(res.playing);
      if (state !== seen) render();
      if (state !== seen || finished) onChange(finished);
      seen = state;
      tick();
    } catch {
      // Keep what is shown. The next poll tries again.
    }
    if (!disposed) {
      clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => void poll(), POLL_MS);
    }
  }
  const onVisible = () => {
    if (!document.hidden) void poll();
  };
  document.addEventListener('visibilitychange', onVisible);
  const second = window.setInterval(tick, 1000);
  void poll();

  /** Table cell for one bot: a link to its running match, then its last result. */
  function status(name: string, last?: LastMatch | null): HTMLElement {
    const games = live?.playing.filter((g) => g.seats.some((s) => s.name === name)) ?? [];
    const cell = el('span', { class: 'bot-status' });
    if (games.length) {
      const label = games.length > 1 ? `Playing ${games.length}` : 'Playing';
      const link = navLink(`/matches/${encodeURIComponent(games[0].match_id ?? games[0].id)}`, label, 'badge badge-live');
      link.title = games.length > 1 ? `In ${games.length} matches. Watch the oldest.` : 'Watch this match';
      cell.append(link);
    }
    if (last) {
      const link = navLink(`/matches/${encodeURIComponent(last.match_id)}`, `${lastResult(last)} last match`, last.place === 1 ? 'elo-up' : 'link-subtle');
      link.title = `Ended ${formatRelativeTime(last.ended_at)}. Watch the replay.`;
      cell.append(link);
    }
    if (!games.length && !last) cell.append(el('span', { class: 'muted-sm' }, '—'));
    return cell;
  }

  return {
    root,
    status,
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
      clearInterval(second);
      document.removeEventListener('visibilitychange', onVisible);
    },
  };
}
