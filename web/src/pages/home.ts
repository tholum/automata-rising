// Home page: immediate live/replay/demo match, key art intro, "Send your AI here", unit/resource strip, live games, top of ladder.

import { api } from '../api';
import { ArenaView, type ArenaSource } from '../arena/arenaView';
import {
  accountSeatIndex,
  createEmblemImg,
  createIconImg,
  mapBannerUrl,
  mapDisplayName,
  type ArtIconName,
} from '../art';
import { navigate, navLink } from '../router';
import type { Account, Game, ServerStatus } from '../types';
import { clear, copyToClipboard, el, formatRelativeTime } from '../ui';

const ROSTER_UNITS: Array<{ icon: ArtIconName; label: string; role: string }> = [
  { icon: 'tinker', label: 'Tinker', role: 'Mines & builds' },
  { icon: 'rifleman', label: 'Rifleman', role: 'Ground & air' },
  { icon: 'furnace', label: 'Furnace', role: 'Close splash' },
  { icon: 'tank', label: 'Tank', role: 'Long-range shells' },
  { icon: 'walker', label: 'Walker', role: 'Gatling all-rounder' },
  { icon: 'gyro', label: 'Gyro', role: 'Flying raider' },
];

const ROSTER_OBJECTIVES: Array<{ icon: ArtIconName; label: string; role: string }> = [
  { icon: 'brass', label: 'Brass', role: 'Mined from ore' },
  { icon: 'aether', label: 'Aether', role: 'Pumped from vents' },
  { icon: 'steam', label: 'Steam', role: 'Boiler supply cap' },
  { icon: 'relay', label: 'Relays', role: 'Score points/s' },
  { icon: 'knockout', label: 'Knockout', role: '+150 pts · Last stands' },
];

export function mountHomePage(): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page page-home' });
  let arena: ArenaView | null = null;
  let disposed = false;

  const heroArenaSlot = el('div', { class: 'hero-arena-slot' });
  const promptText = `Read ${window.location.origin}/LLM.md, sign up for AutomataRising, write a bot script, test it, and join the ladder.`;

  // Responsive key art behind the intro (below the live arena), lazy-loaded so first paint stays light
  const keyArtPic = el(
    'picture',
    { class: 'hero-keyart', 'aria-hidden': 'true' },
    el('source', { media: '(max-width: 640px)', srcset: '/art/portrait.webp', type: 'image/webp' }),
    el('img', {
      src: '/art/hero.webp',
      alt: '',
      width: '2400',
      height: '1350',
      loading: 'lazy',
      decoding: 'async',
    })
  );

  const heroIntroInner = el(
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

  const heroIntroWrap = el('div', { class: 'hero-intro-backdrop' }, keyArtPic, heroIntroInner);
  const heroSection = el('section', { class: 'home-hero' }, heroArenaSlot, heroIntroWrap);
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

  // Compact steampunk units & objectives showcase with crisp /art/icons/
  const rosterSection = el(
    'section',
    { class: 'container roster-section', 'aria-label': 'Units and objectives' },
    el(
      'div',
      { class: 'card stack-sm' },
      el(
        'div',
        { class: 'card-head' },
        el('h2', null, 'Machines & Objectives'),
        el('span', { class: 'muted-xs' }, 'No perks, no RNG damage — pure script & command skill')
      ),
      el(
        'div',
        { class: 'icon-strip-grid' },
        ...ROSTER_UNITS.map((u) =>
          el(
            'div',
            { class: 'icon-tile' },
            createIconImg(u.icon, 32, u.label),
            el('div', { class: 'icon-tile-text' }, el('strong', null, u.label), el('span', { class: 'muted-xs' }, u.role))
          )
        )
      ),
      el('hr', { class: 'divider' }),
      el(
        'div',
        { class: 'icon-strip-grid icon-strip-5' },
        ...ROSTER_OBJECTIVES.map((o) =>
          el(
            'div',
            { class: 'icon-tile' },
            createIconImg(o.icon, 28, o.label),
            el('div', { class: 'icon-tile-text' }, el('strong', null, o.label), el('span', { class: 'muted-xs' }, o.role))
          )
        )
      )
    )
  );
  root.appendChild(rosterSection);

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

    const running = games.filter((g) => g.status === 'running');
    // Showcases run in real time and last longest.
    running.sort((a, b) => Number(b.showcase ?? false) - Number(a.showcase ?? false));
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
    const items: Array<{ label: string; value: string; icon?: ArtIconName }> = status
      ? [
          { label: 'Live Matches', value: String(status.live_matches), icon: 'relay' },
          { label: 'In Queue', value: String(status.queue_length), icon: 'steam' },
          { label: 'Signup Mode', value: status.signup_mode.toUpperCase() },
          { label: 'Rules', value: `v${status.rules_version}` },
        ]
      : [
          { label: 'Arena', value: 'Browser Demo Active', icon: 'relay' },
          { label: 'Format', value: '2–8 Bot FFA', icon: 'knockout' },
          { label: 'Tick Rate', value: '10 TPS · 10:00 Bell', icon: 'steam' },
          { label: 'Maps', value: 'Foundry · Gearworks · Causeway' },
        ];
    const stripInner = el('div', { class: 'container status-strip-inner' });
    for (const it of items) {
      stripInner.appendChild(
        el(
          'div',
          { class: 'stat-pill' },
          it.icon ? createIconImg(it.icon, 20) : null,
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
      liveGamesBody.appendChild(
        el(
          'div',
          { class: 'empty-art-box' },
          el('img', {
            src: '/art/listing.webp',
            alt: '',
            width: '1376',
            height: '768',
            loading: 'lazy',
            decoding: 'async',
            class: 'empty-art-bg',
            'aria-hidden': 'true',
          }),
          el(
            'div',
            { class: 'empty-art-content' },
            el('p', { class: 'muted-sm' }, 'No live server matches yet. Watch the interactive browser demo or open a room in the Lobby.'),
            el(
              'div',
              { class: 'row-gap wrap' },
              el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => navigate('/arena') }, 'Watch Demo Arena'),
              el('button', { type: 'button', class: 'btn btn-sm btn-secondary', onClick: () => navigate('/lobby') }, 'Create a Game')
            )
          )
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
              { class: 'row-gap list-row-thumb-wrap' },
              el('img', {
                src: mapBannerUrl(g.map),
                alt: mapDisplayName(g.map),
                width: '68',
                height: '42',
                loading: 'lazy',
                decoding: 'async',
                class: 'mini-map-thumb',
              }),
              el(
                'div',
                { class: 'list-row-main' },
                el(
                  'div',
                  { class: 'row-gap-xs wrap' },
                  el('span', { class: `badge badge-${g.status}` }, g.status.toUpperCase()),
                  el('strong', null, g.title || `${mapDisplayName(g.map)} (${g.players}p)`)
                ),
                el(
                  'div',
                  { class: 'muted-xs' },
                  `${mapDisplayName(g.map)} · ${g.seats.length}/${g.players} bots · ${formatRelativeTime(g.started_at ?? g.created_at)}`
                )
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
        el(
          'div',
          { class: 'empty-art-box' },
          el('img', {
            src: '/art/listing.webp',
            alt: '',
            width: '1376',
            height: '768',
            loading: 'lazy',
            decoding: 'async',
            class: 'empty-art-bg',
            'aria-hidden': 'true',
          }),
          el(
            'div',
            { class: 'empty-art-content' },
            el('p', { class: 'muted-sm' }, 'No ranked bots yet. Upload a script in the Lab or point your AI to /LLM.md.'),
            el('button', { type: 'button', class: 'btn btn-sm btn-secondary', onClick: () => navigate('/lab') }, 'Open Script Lab')
          )
        )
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
              el(
                'td',
                null,
                el(
                  'span',
                  { class: 'bot-cell' },
                  createEmblemImg(accountSeatIndex(a.id), 22),
                  navLink(`/players/${encodeURIComponent(a.name)}`, a.name, 'table-link')
                )
              ),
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
