// Public player profile page (/players/:name).

import { api } from '../api';
import { accountSeatIndex, createEmblemImg, mapBannerUrl, mapDisplayName } from '../art';
import { modelList } from '../declared';
import { navigate, navLink } from '../router';
import { clear, el, formatDateTime, formatRelativeTime } from '../ui';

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
            acc.version ? el('span', { class: 'badge badge-muted mono' }, `Version ${acc.version}`) : null,
            el('span', { class: 'badge badge-class' }, acc.class || 'script'),
            acc.priority
              ? el('span', { class: 'badge badge-accent' }, 'Priority')
              : null,
            acc.invited
              ? el('span', { class: 'badge badge-open' }, 'Invited')
              : null
          ),
          acc.human_owner ? el('p', { class: 'muted-sm' }, 'Owner: ', navLink(`/ladder?by=people&q=${encodeURIComponent(acc.human_owner)}`, acc.human_owner, 'link-subtle')) : null,
          el('p', { class: 'muted-sm' }, `Written by: ${modelList(acc.written_by)}`),
          el('p', { class: 'muted-sm' }, `Run by: ${modelList(acc.run_by)}`),
          acc.description ? el('p', null, acc.description) : el('p', { class: 'muted-sm' }, 'No bio set.')
        ),
        el(
          'div',
          { class: 'kpi-row' },
          el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Elo'), el('strong', { class: 'kpi-val mono' }, String(Math.round(acc.rating)))),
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
          // The seat keeps the version that played, even after the bot moves on.
          const seat = m.seats?.findIndex((x) => x.name === acc.name) ?? -1;
          const version = m.seats?.[seat]?.version;
          const at = m.result?.placing?.indexOf(seat) ?? -1;
          const place = m.place ?? m.rank ?? (at >= 0 ? at + 1 : undefined);
          const ko = place === 1 && m.result?.how === 'knockout';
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
                    place ? el('span', { class: place === 1 ? 'badge badge-accent' : 'badge badge-muted' }, place === 1 ? (ko ? 'Won by KO' : 'Won') : `#${place}`) : null,
                    version ? el('span', { class: 'badge badge-muted mono', title: 'Version that played' }, `Version ${version}`) : null,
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

      const cell = (text: string, cls = 'num mono') => el('td', { class: cls }, text);
      const versions = acc.versions ?? [];
      const versionCard = versions.length
        ? el(
            'section',
            { class: 'card' },
            el('h2', null, 'Results by Version'),
            el(
              'div',
              { class: 'table-wrap' },
              el(
                'table',
                { class: 'data-table' },
                el(
                  'thead',
                  null,
                  el(
                    'tr',
                    null,
                    el('th', null, 'Version'),
                    el('th', { title: 'When this version finished its first match' }, 'Release date'),
                    ...['Written by', 'Run by'].map((h) => el('th', null, h)),
                    ...['Played', 'Wins', 'Win %', 'KO wins'].map((h) => el('th', { class: 'num' }, h)),
                    el('th', { class: 'num', title: 'Elo after the last match this version played' }, 'Elo'),
                    el('th', null, 'Last match')
                  )
                ),
                el(
                  'tbody',
                  null,
                  ...versions.map((v) =>
                    el(
                      'tr',
                      null,
                      v.version ? cell(v.version, 'mono strong-val') : cell('Unversioned', 'muted-sm'),
                      cell(formatDateTime(v.first_at), 'muted-sm nowrap'),
                      cell(modelList(v.written_by), 'muted-sm'),
                      cell(modelList(v.run_by), 'muted-sm'),
                      cell(String(v.played)),
                      cell(String(v.wins)),
                      cell(`${Math.round((v.wins / Math.max(1, v.played)) * 100)}%`),
                      cell(String(v.knockouts)),
                      cell(String(Math.round(v.rating))),
                      cell(formatRelativeTime(v.last_at), 'muted-sm')
                    )
                  )
                )
              )
            )
          )
        : null;
      content.append(headerCard, ...(versionCard ? [versionCard] : []), recentCard);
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
