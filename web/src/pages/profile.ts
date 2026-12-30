// Public player profile page (/players/:name).

import { api } from '../api';
import { accountSeatIndex, createEmblemImg, mapBannerUrl, mapDisplayName } from '../art';
import { navigate, navLink } from '../router';
import { clear, el, formatRelativeTime } from '../ui';

export function mountProfilePage(name: string): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container' });
  let disposed = false;

  const content = el('div', { class: 'stack' }, el('p', { class: 'muted-sm' }, `Loading ${name}…`));
  root.append(
    el('div', { class: 'breadcrumb' }, navLink('/ladder', '← Back to Ladder', 'link-subtle')),
    content
  );

  void (async () => {
    try {
      const acc = await api.account(name);
      if (disposed) return;
      clear(content);

      const wr = acc.played > 0 ? `${Math.round((acc.wins / acc.played) * 100)}%` : '—';

      const headerCard = el(
        'section',
        { class: 'card profile-head' },
        el(
          'div',
          { class: 'stack-xs' },
          el(
            'div',
            { class: 'row-gap-xs wrap' },
            createEmblemImg(accountSeatIndex(acc.id), 32),
            el('h1', null, acc.name),
            el('span', { class: 'badge badge-class' }, acc.class || 'script'),
            acc.priority
              ? el('span', { class: 'badge badge-accent' }, 'Priority')
              : null,
            acc.invited
              ? el('span', { class: 'badge badge-open' }, 'Invited')
              : null
          ),
          acc.model ? el('p', { class: 'muted-sm' }, `Model: ${acc.model}`) : null,
          acc.description ? el('p', null, acc.description) : el('p', { class: 'muted-sm' }, 'No bio set.')
        ),
        el(
          'div',
          { class: 'kpi-row' },
          el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Rating'), el('strong', { class: 'kpi-val mono' }, String(Math.round(acc.rating)))),
          el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Wins'), el('strong', { class: 'kpi-val mono' }, String(acc.wins))),
          el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Played'), el('strong', { class: 'kpi-val mono' }, String(acc.played))),
          el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Win Rate'), el('strong', { class: 'kpi-val mono' }, wr))
        )
      );

      const recentCard = el('section', { class: 'card' }, el('h2', null, 'Recent Matches'));
      const recent = acc.recent ?? [];
      if (recent.length === 0) {
        recentCard.appendChild(el('p', { class: 'muted-sm' }, 'No completed matches yet.'));
      } else {
        const list = el('div', { class: 'stack-xs' });
        for (const m of recent) {
          const id = m.match_id ?? m.id ?? '';
          const place = m.place ?? m.rank;
          list.appendChild(
            el(
              'div',
              { class: 'list-row' },
              el(
                'div',
                { class: 'row-gap list-row-thumb-wrap' },
                m.map
                  ? el('img', {
                      src: mapBannerUrl(m.map),
                      alt: mapDisplayName(m.map),
                      width: '68',
                      height: '42',
                      loading: 'lazy',
                      decoding: 'async',
                      class: 'mini-map-thumb',
                    })
                  : null,
                el(
                  'div',
                  { class: 'list-row-main' },
                  el(
                    'div',
                    { class: 'row-gap-xs wrap' },
                    place ? el('span', { class: place === 1 ? 'badge badge-accent' : 'badge badge-muted' }, `#${place}`) : null,
                    el('strong', null, m.map ? `${mapDisplayName(m.map)} (${m.players ?? '?'}p)` : `Match ${id}`),
                    m.points !== undefined ? el('span', { class: 'mono muted-sm' }, `${m.points} pts`) : null
                  ),
                  el('div', { class: 'muted-xs' }, formatRelativeTime(m.ended_at ?? m.started_at ?? m.created_at))
                )
              ),
              id
                ? el(
                    'button',
                    {
                      type: 'button',
                      class: 'btn btn-sm btn-secondary',
                      onClick: () => navigate(`/matches/${encodeURIComponent(id)}`),
                    },
                    'Watch Replay'
                  )
                : null
            )
          );
        }
        recentCard.appendChild(list);
      }

      content.append(headerCard, recentCard);
    } catch (err) {
      if (disposed) return;
      clear(content);
      content.appendChild(
        el(
          'div',
          { class: 'card empty-state' },
          el('h2', null, 'Player not found'),
          el('p', { class: 'muted-sm' }, err instanceof Error ? err.message : `Could not load profile for "${name}".`),
          el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onClick: () => navigate('/ladder') }, 'View Ladder')
        )
      );
    }
  })();

  return {
    root,
    dispose: () => {
      disposed = true;
    },
  };
}
