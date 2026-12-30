// Replays browser (/replays) with painted map thumbnails and key art empty state.

import { api } from '../api';
import { mapBannerUrl, mapDisplayName } from '../art';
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
              { class: 'row-gap list-row-thumb-wrap' },
              el('img', {
                src: mapBannerUrl(g.map),
                alt: mapDisplayName(g.map),
                width: '96',
                height: '56',
                loading: 'lazy',
                decoding: 'async',
                class: 'replay-map-thumb',
              }),
              el(
                'div',
                { class: 'list-row-main' },
                el('strong', null, g.title || `${mapDisplayName(g.map)} · ${g.players} bots`),
                el(
                  'div',
                  { class: 'muted-xs' },
                  `${mapDisplayName(g.map)} · ${g.seats.map((s) => s.name).join(', ') || `${g.players} players`} · ${formatRelativeTime(g.started_at ?? g.created_at)}`
                )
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
            el('p', { class: 'muted-sm' }, 'No finished server replays match this filter yet.')
          )
        )
      );
    }

    listWrap.appendChild(el('h2', { class: 'section-kicker' }, 'Built-in Showcase Battles (Browser Sim)'));
    const demos = DEMO_REPLAYS.filter((d) => mapFilter === 'all' || d.map === mapFilter);
    const demoGrid = el('div', { class: 'replay-demo-grid' });
    for (const d of demos) {
      demoGrid.appendChild(
        el(
          'article',
          { class: 'card art-card-flush replay-demo-card' },
          el('img', {
            src: mapBannerUrl(d.map),
            alt: mapDisplayName(d.map),
            width: '640',
            height: '320',
            loading: 'lazy',
            decoding: 'async',
            class: 'replay-demo-img',
          }),
          el(
            'div',
            { class: 'replay-demo-body' },
            el('strong', null, d.title),
            el('div', { class: 'muted-xs' }, `${mapDisplayName(d.map)} · ${d.players} bots · Seed #${d.seed}`),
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
        )
      );
    }
    listWrap.appendChild(demoGrid);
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
