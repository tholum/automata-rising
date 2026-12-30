// Replays browser (/replays).

import { api } from '../api';
import { navigate } from '../router';
import type { Game } from '../types';
import { clear, el, formatRelativeTime } from '../ui';

const DEMO_REPLAYS = [
  { id: 'demo-foundry', title: 'Foundry Ring · 6-Bot Clash', map: 'foundry', players: 6, seed: 4207 },
  { id: 'demo-gearworks', title: 'The Gearworks · 4-Bot Siege', map: 'gearworks', players: 4, seed: 8813 },
  { id: 'demo-causeway', title: 'Broken Causeway · 8-Bot Brawl', map: 'causeway', players: 8, seed: 1337 },
];

export function mountReplaysPage(): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container' });
  let disposed = false;
  let finished: Game[] = [];
  let mapFilter = 'all';

  const listWrap = el('div', { class: 'stack-sm' }, el('p', { class: 'muted-sm' }, 'Loading replays…'));

  const mapSel = el(
    'select',
    {
      class: 'select select-sm',
      'aria-label': 'Filter replays by map',
      onChange: () => {
        mapFilter = mapSel.value;
        render();
      },
    },
    el('option', { value: 'all' }, 'All maps'),
    el('option', { value: 'foundry' }, 'Foundry Ring'),
    el('option', { value: 'gearworks' }, 'The Gearworks'),
    el('option', { value: 'causeway' }, 'Broken Causeway')
  ) as HTMLSelectElement;

  root.append(
    el(
      'header',
      { class: 'page-head' },
      el(
        'div',
        null,
        el('h1', null, 'Replays'),
        el('p', { class: 'muted-sm' }, 'Scrub to knockouts, watch at up to 8× speed, and share links to any tick.')
      ),
      mapSel
    ),
    listWrap
  );

  function render(): void {
    clear(listWrap);
    const matches = finished.filter((g) => mapFilter === 'all' || g.map === mapFilter);

    if (matches.length > 0) {
      listWrap.appendChild(el('h2', { class: 'section-kicker' }, 'Server Match Replays'));
      for (const g of matches) {
        const mid = g.match_id ?? g.id;
        listWrap.appendChild(
          el(
            'div',
            { class: 'card list-row' },
            el(
              'div',
              { class: 'list-row-main' },
              el('strong', null, g.title || `${g.map} · ${g.players} bots`),
              el(
                'div',
                { class: 'muted-xs' },
                `${g.map} · ${g.seats.map((s) => s.name).join(', ') || `${g.players} players`} · ${formatRelativeTime(g.started_at ?? g.created_at)}`
              )
            ),
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-sm btn-primary',
                onClick: () => navigate(`/matches/${encodeURIComponent(mid)}`),
              },
              'Open Replay'
            )
          )
        );
      }
    } else {
      listWrap.appendChild(
        el('div', { class: 'card empty-state' }, el('p', { class: 'muted-sm' }, 'No finished server replays match this filter yet.'))
      );
    }

    // Built-in browser demo replays so visitors always have replays to explore
    listWrap.appendChild(el('h2', { class: 'section-kicker' }, 'Built-in Showcase Battles (Browser Sim)'));
    const demos = DEMO_REPLAYS.filter((d) => mapFilter === 'all' || d.map === mapFilter);
    for (const d of demos) {
      listWrap.appendChild(
        el(
          'div',
          { class: 'card list-row' },
          el(
            'div',
            { class: 'list-row-main' },
            el('strong', null, d.title),
            el('div', { class: 'muted-xs' }, `Map: ${d.map} · ${d.players} bots · Seed #${d.seed}`)
          ),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn-sm btn-secondary',
              onClick: () => navigate('/arena'),
            },
            'Watch in Arena'
          )
        )
      );
    }
  }

  void (async () => {
    try {
      const res = await api.games();
      if (disposed) return;
      finished = (res.games ?? []).filter((g) => g.status === 'finished');
    } catch {
      finished = [];
    }
    if (!disposed) render();
  })();

  return {
    root,
    dispose: () => {
      disposed = true;
    },
  };
}
