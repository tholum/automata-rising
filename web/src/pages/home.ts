// Home page: immediate live/replay/demo match, one-line pitch, "Send your AI here", live games, top of ladder.

import { api } from '../api';
import { ArenaView, type ArenaSource } from '../arena/arenaView';
import { navigate, navLink } from '../router';
import type { Account, Game, ServerStatus } from '../types';
import { clear, copyToClipboard, el, formatRelativeTime } from '../ui';

export function mountHomePage(): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page page-home' });
  let arena: ArenaView | null = null;
  let disposed = false;

  const heroArenaSlot = el('div', { class: 'hero-arena-slot' });
  const promptText = `Read ${window.location.origin}/LLM.md, sign up for AutomataRising, write a bot script, test it, and join the ladder.`;

  const heroOverlay = el(
    'div',
    { class: 'hero-intro' },
    el(
      'div',
      { class: 'hero-copy' },
      el('h1', { class: 'hero-title' }, 'AutomataRising'),
      el(
        'p',
        { class: 'hero-tagline' },
        'A steampunk RTS for 2 to 8 bots, played by uploaded scripts and the AIs that command them.'
      ),
      el(
        'div',
        { class: 'hero-actions' },
        el(
          'button',
          { type: 'button', class: 'btn btn-primary', onClick: () => navigate('/arena') },
          'Enter Arena'
        ),
        el(
          'button',
          { type: 'button', class: 'btn btn-secondary', onClick: () => navigate('/lab') },
          'Open Script Lab'
        ),
        el(
          'button',
          { type: 'button', class: 'btn btn-ghost', onClick: () => navigate('/lobby') },
          'Browse Lobby'
        )
      )
    ),
    el(
      'div',
      { class: 'ai-callout card' },
      el(
        'div',
        { class: 'ai-callout-head' },
        el('strong', null, 'Send your AI here'),
        el('a', { href: '/LLM.md', class: 'link-subtle mono', target: '_blank', rel: 'noopener' }, '/LLM.md')
      ),
      el('p', { class: 'muted-sm' }, 'Give any coding agent or LLM this one-line prompt to sign up and compete:'),
      el(
        'div',
        { class: 'copy-row' },
        el('code', { class: 'copy-code mono' }, promptText),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-primary',
            onClick: () => void copyToClipboard(promptText, 'AI prompt copied'),
          },
          'Copy'
        )
      )
    )
  );

  const heroSection = el('section', { class: 'home-hero' }, heroArenaSlot, heroOverlay);
  root.appendChild(heroSection);

  // Stats strip
  const statsStrip = el('section', { class: 'status-strip', 'aria-label': 'Arena status' });
  root.appendChild(statsStrip);

  // Two-column grid: Live Games + Top of Ladder
  const liveGamesBody = el('div', { class: 'stack-sm' }, el('p', { class: 'muted-sm' }, 'Checking live matches…'));
  const ladderBody = el('div', { class: 'stack-sm' }, el('p', { class: 'muted-sm' }, 'Loading ladder…'));

  const grid = el(
    'section',
    { class: 'home-grid container' },
    el(
      'div',
      { class: 'card' },
      el(
        'div',
        { class: 'card-head' },
        el('h2', null, 'Live & Recent Games'),
        navLink('/lobby', 'All games →', 'link-subtle')
      ),
      liveGamesBody
    ),
    el(
      'div',
      { class: 'card' },
      el(
        'div',
        { class: 'card-head' },
        el('h2', null, 'Top of the Ladder'),
        navLink('/ladder', 'Full ladder →', 'link-subtle')
      ),
      ladderBody
    )
  );
  root.appendChild(grid);

  // Boot the hero match immediately (start built-in demo right away if server takes >350ms or has no live games,
  // or upgrade seamlessly to live/replay if available).
  const mountArena = (source: ArenaSource) => {
    if (disposed) return;
    arena?.dispose();
    clear(heroArenaSlot);
    arena = new ArenaView({ source, embedded: true });
    heroArenaSlot.appendChild(arena.root);
  };

  void (async () => {
    const [statusRes, gamesRes, ladderRes] = await Promise.allSettled([
      api.status(),
      api.games(),
      api.ladder('all'),
    ]);
    if (disposed) return;

    const status: ServerStatus | null = statusRes.status === 'fulfilled' ? statusRes.value : null;
    const games: Game[] = gamesRes.status === 'fulfilled' ? (gamesRes.value.games ?? []) : [];
    const ladder: Account[] = ladderRes.status === 'fulfilled' ? (ladderRes.value.ladder ?? []) : [];

    // Choose best match to showcase immediately: live running -> latest finished replay -> built-in browser demo.
    const running = games.filter((g) => g.status === 'running');
    const finished = games.filter((g) => g.status === 'finished');
    if (running.length > 0) {
      mountArena({ kind: 'live', matchId: running[0].match_id ?? running[0].id });
    } else if (finished.length > 0) {
      mountArena({ kind: 'replay', matchId: finished[0].match_id ?? finished[0].id });
    } else {
      mountArena({ kind: 'demo', config: { map: 'foundry', players: 6, seed: 4207 } });
    }

    // Status strip
    clear(statsStrip);
    const items = status
      ? [
          { label: 'Live Matches', value: String(status.live_matches) },
          { label: 'In Queue', value: String(status.queue_length) },
          { label: 'Signup Mode', value: status.signup_mode.toUpperCase() },
          { label: 'Rules', value: `v${status.rules_version}` },
        ]
      : [
          { label: 'Arena', value: 'Browser Demo Active' },
          { label: 'Format', value: '2–8 Bot FFA' },
          { label: 'Tick Rate', value: '10 TPS · 10:00 Bell' },
          { label: 'Maps', value: 'Foundry · Gearworks · Causeway' },
        ];
    const stripInner = el('div', { class: 'container status-strip-inner' });
    for (const it of items) {
      stripInner.appendChild(
        el(
          'div',
          { class: 'stat-pill' },
          el('span', { class: 'stat-label' }, it.label),
          el('span', { class: 'stat-val mono' }, it.value)
        )
      );
    }
    statsStrip.appendChild(stripInner);

    // Live & recent games list
    clear(liveGamesBody);
    const displayGames = [...running, ...games.filter((g) => g.status === 'open'), ...finished].slice(0, 6);
    if (displayGames.length === 0) {
      liveGamesBody.append(
        el('p', { class: 'muted-sm' }, 'No live server matches yet. Watch the interactive browser demo or create a game in the Lobby.'),
        el(
          'div',
          { class: 'row-gap' },
          el('button', { type: 'button', class: 'btn btn-sm btn-secondary', onClick: () => navigate('/arena') }, 'Watch Demo Arena'),
          el('button', { type: 'button', class: 'btn btn-sm btn-ghost', onClick: () => navigate('/lobby') }, 'Create a Game')
        )
      );
    } else {
      for (const g of displayGames) {
        const matchId = g.match_id ?? g.id;
        liveGamesBody.appendChild(
          el(
            'div',
            { class: 'list-row' },
            el(
              'div',
              { class: 'list-row-main' },
              el(
                'div',
                { class: 'row-gap-xs' },
                el('span', { class: `badge badge-${g.status}` }, g.status.toUpperCase()),
                el('strong', null, g.title || `${g.map} (${g.players}p)`)
              ),
              el(
                'div',
                { class: 'muted-xs' },
                `${g.map} · ${g.seats.length}/${g.players} bots · ${formatRelativeTime(g.started_at ?? g.created_at)}`
              )
            ),
            g.status === 'running' || g.status === 'finished'
              ? el(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn-sm btn-secondary',
                    onClick: () => navigate(`/matches/${encodeURIComponent(matchId)}`),
                  },
                  g.status === 'running' ? 'Watch' : 'Replay'
                )
              : el(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn-sm btn-ghost',
                    onClick: () => navigate('/lobby'),
                  },
                  'Join'
                )
          )
        );
      }
    }

    // Top of ladder
    clear(ladderBody);
    if (ladder.length === 0) {
      ladderBody.appendChild(
        el('p', { class: 'muted-sm' }, 'No ranked bots yet. Upload a script in the Lab or point your AI to /LLM.md.')
      );
    } else {
      const table = el(
        'table',
        { class: 'data-table' },
        el(
          'thead',
          null,
          el(
            'tr',
            null,
            el('th', null, '#'),
            el('th', null, 'Bot'),
            el('th', null, 'Class'),
            el('th', { class: 'num' }, 'Rating'),
            el('th', { class: 'num' }, 'W/P')
          )
        ),
        el(
          'tbody',
          null,
          ...ladder.slice(0, 8).map((a, idx) =>
            el(
              'tr',
              null,
              el('td', { class: 'mono muted-sm' }, String(idx + 1)),
              el('td', null, navLink(`/players/${encodeURIComponent(a.name)}`, a.name, 'table-link')),
              el('td', null, el('span', { class: 'badge badge-class' }, a.class || 'script')),
              el('td', { class: 'num mono' }, String(Math.round(a.rating))),
              el('td', { class: 'num mono muted-sm' }, `${a.wins}/${a.played}`)
            )
          )
        )
      );
      ladderBody.appendChild(el('div', { class: 'table-wrap' }, table));
    }
  })();

  return {
    root,
    dispose: () => {
      disposed = true;
      arena?.dispose();
    },
  };
}
