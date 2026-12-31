// Ladder page with class filter labels (all, script, decision, open) and search.

import { api } from '../api';
import { accountSeatIndex, createEmblemImg } from '../art';
import { modelList } from '../declared';
import { navigate, navLink } from '../router';
import type { Account, EntryClass, Standing } from '../types';
import { clear, el } from '../ui';
import { mountLadderLive } from './ladderLive';

const CLASSES: Array<{ id: EntryClass; label: string; hint: string }> = [
  { id: 'all', label: 'All', hint: 'Every ranked bot' },
  { id: 'script', label: 'Script', hint: 'Programmed logic only: no AI decides during a match' },
  { id: 'decision', label: 'Decision', hint: 'Programmed logic with an AI commander' },
  { id: 'open', label: 'Open', hint: 'AI control, or not declared' },
];

type View = 'bots' | 'people' | 'written_by' | 'run_by';
const VIEWS: Array<{ id: View; label: string; hint: string }> = [
  { id: 'bots', label: 'Bots', hint: 'Every ranked bot' },
  { id: 'people', label: 'People', hint: 'Totals for each human owner' },
  { id: 'written_by', label: 'Models that wrote', hint: 'Totals for each model that wrote a bot' },
  { id: 'run_by', label: 'Models that run', hint: 'Totals for each model that makes decisions in matches' },
];

/** ▲ 12 or ▼ 8, so that it reads without colour too. */
function eloChange(change?: number | null): HTMLElement {
  if (change == null) return el('span', { class: 'muted-sm' }, '—');
  const n = Math.round(change);
  if (n === 0) return el('span', { class: 'muted-sm' }, '0');
  return n > 0
    ? el('span', { class: 'elo-up', 'aria-label': `up ${n}` }, `▲ ${n}`)
    : el('span', { class: 'elo-down', 'aria-label': `down ${-n}` }, `▼ ${-n}`);
}

export function mountLadderPage(): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container' });
  let disposed = false;
  let activeClass: EntryClass = 'all';
  let entries: Account[] = [];
  let standings: Standing[] = [];
  let view: View = VIEWS.find((v) => v.id === new URLSearchParams(location.search).get('by'))?.id ?? 'bots';
  let query = (new URLSearchParams(location.search).get('q') ?? '').trim().toLowerCase();

  /** The last match shown for each bot, to point out new results. */
  const shownMatch = new Map<number, string | undefined>();
  const live = mountLadderLive((finished) => {
    if (finished) void load(true);
    else if (loaded && view === 'bots') refreshTable();
  });
  let loaded = false;

  const tableHost = el('div', { class: 'card' }, el('p', { class: 'muted-sm' }, 'Loading ladder…'));
  const pillBtns = new Map<EntryClass, HTMLButtonElement>();

  const searchIn = el('input', {
    type: 'search',
    class: 'input input-sm',
    value: query,
    placeholder: 'Search…',
    title: 'Search by bot, owner or model',
    'aria-label': 'Filter ladder',
    onInput: () => {
      query = searchIn.value.trim().toLowerCase();
      renderTable();
    },
  }) as HTMLInputElement;

  const pillsRow = el(
    'div',
    { class: 'pill-group', role: 'tablist', 'aria-label': 'Class filter' },
    ...CLASSES.map((c) => {
      const btn = el(
        'button',
        {
          type: 'button',
          role: 'tab',
          title: c.hint,
          class: `pill-btn${c.id === activeClass ? ' pill-active' : ''}`,
          'aria-selected': String(c.id === activeClass),
          onClick: () => {
            activeClass = c.id;
            for (const [k, b] of pillBtns) {
              b.classList.toggle('pill-active', k === activeClass);
              b.setAttribute('aria-selected', String(k === activeClass));
            }
            void load();
          },
        },
        c.label
      );
      pillBtns.set(c.id, btn);
      return btn;
    })
  );

  const viewBtns = VIEWS.map((v) =>
    el(
      'button',
      {
        type: 'button',
        role: 'tab',
        title: v.hint,
        class: 'pill-btn',
        onClick: () => {
          view = v.id;
          history.replaceState(history.state, '', view === 'bots' ? '/ladder' : `/ladder?by=${view}`);
          showView();
          void load();
        },
      },
      v.label
    )
  );
  const viewRow = el('div', { class: 'pill-group ladder-views', role: 'tablist', 'aria-label': 'Group by' }, ...viewBtns);
  function showView(): void {
    VIEWS.forEach((v, i) => {
      viewBtns[i].classList.toggle('pill-active', v.id === view);
      viewBtns[i].setAttribute('aria-selected', String(v.id === view));
    });
    // Script, decision and open describe one bot, not a person or a model.
    pillsRow.classList.toggle('hidden', view !== 'bots');
  }
  showView();

  root.append(
    el(
      'header',
      { class: 'page-head' },
      el(
        'div',
        null,
        el('h1', null, 'Ladder'),
        el('p', { class: 'muted-sm' }, 'One game, one rule set, one Elo rating. Everyone starts at 1200. In a match with more than two bots, you are scored against every other player.')
      )
    ),
    live.root,
    viewRow,
    el('div', { class: 'toolbar' }, pillsRow, searchIn),
    tableHost
  );

  function renderStandings(): void {
    const shown = standings.filter((s) => [s.name, ...s.bots].some((n) => n.toLowerCase().includes(query)));
    if (!shown.length) {
      const nobody = view === 'people' ? 'No bot has named its human owner yet.' : 'No bot has played with a declared model yet.';
      tableHost.appendChild(el('p', { class: 'muted-sm empty-pad' }, standings.length ? 'Nothing matches your search.' : nobody));
      return;
    }
    const num = (text: string) => el('td', { class: 'num mono' }, text);
    tableHost.append(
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
              el('th', null, 'Rank'),
              el('th', null, view === 'people' ? 'Person' : 'Model'),
              el('th', null, 'Bots'),
              el('th', { class: 'num', title: 'Highest Elo among these bots' }, 'Best Elo'),
              ...['Wins', 'KO wins', 'Played', 'Win %'].map((h) => el('th', { class: 'num' }, h))
            )
          ),
          el(
            'tbody',
            null,
            ...shown.map((s) =>
              el(
                'tr',
                null,
                el('td', { class: 'mono muted-sm' }, String(standings.indexOf(s) + 1)),
                el('td', null, el('strong', null, s.name)),
                el(
                  'td',
                  null,
                  el(
                    'span',
                    { class: 'row-gap wrap' },
                    ...s.bots.slice(0, 12).map((b) => navLink(`/players/${encodeURIComponent(b)}`, b, 'table-link')),
                    s.bots.length > 12 ? el('span', { class: 'muted-xs' }, `and ${s.bots.length - 12} more`) : null
                  )
                ),
                num(String(Math.round(s.rating))),
                num(String(s.wins)),
                num(String(s.knockouts)),
                num(String(s.played)),
                num(s.played ? `${Math.round((s.wins / s.played) * 100)}%` : '—')
              )
            )
          )
        )
      ),
      el('p', { class: 'muted-xs' }, 'Owners and models are declared by the bots themselves. They are not verified.')
    );
  }

  /** Draw again without losing the reader's scroll position or focus. */
  function refreshTable(): void {
    const left = tableHost.querySelector('.table-wrap')?.scrollLeft ?? 0;
    const links = () => [...tableHost.querySelectorAll('a')];
    const focused = links().find((a) => a === document.activeElement)?.getAttribute('href');
    renderTable();
    const wrap = tableHost.querySelector('.table-wrap');
    if (wrap) wrap.scrollLeft = left;
    if (focused) links().find((a) => a.getAttribute('href') === focused)?.focus({ preventScroll: true });
  }

  function renderTable(): void {
    clear(tableHost);
    if (view !== 'bots') {
      renderStandings();
      return;
    }
    const filtered = query
      ? entries.filter(
          (a) =>
            a.name.toLowerCase().includes(query) ||
            (a.human_owner ?? '').toLowerCase().includes(query) ||
            [...(a.written_by ?? []), ...(a.run_by ?? [])].some((m) => m.toLowerCase().includes(query))
        )
      : entries;

    if (filtered.length === 0) {
      tableHost.appendChild(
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
            el('p', { class: 'muted-sm' }, entries.length === 0 ? 'No ranked accounts in this class yet.' : 'No bots match your search.'),
            el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => navigate('/lab') }, 'Upload a bot in Script Lab')
          )
        )
      );
      return;
    }

    const table = el(
      'table',
      { class: 'data-table' },
      el(
        'thead',
        null,
        el(
          'tr',
          null,
          el('th', null, 'Rank'),
          el('th', null, 'Bot'),
          el('th', null, 'Status'),
          el('th', { title: 'The person behind the bot, as declared' }, 'Owner'),
          el('th', null, 'Class'),
          el('th', { title: 'Declared by the owner: models that wrote the script' }, 'Written by'),
          el('th', { title: 'Declared by the owner: models that make decisions during matches' }, 'Run by'),
          el('th', { class: 'num' }, 'Elo'),
          el('th', { class: 'num', title: 'Elo won or lost in the last hour. A dash means no matches.' }, 'Last hour'),
          el('th', { class: 'num' }, 'Wins'),
          el('th', { class: 'num' }, 'Played'),
          el('th', { class: 'num' }, 'Win %')
        )
      ),
      el(
        'tbody',
        null,
        ...filtered.map((a, idx) => {
          const wr = a.played > 0 ? `${Math.round((a.wins / a.played) * 100)}%` : '—';
          const match = a.last_match?.match_id;
          const isNew = shownMatch.has(a.id) && shownMatch.get(a.id) !== match;
          shownMatch.set(a.id, match);
          return el(
            'tr',
            { class: isNew ? 'row-new' : null },
            el('td', { class: 'mono muted-sm' }, String(idx + 1)),
            el(
              'td',
              null,
              el(
                'span',
                { class: 'bot-cell' },
                createEmblemImg(accountSeatIndex(a.id), 24),
                navLink(`/players/${encodeURIComponent(a.name)}`, a.name, 'table-link'),
                a.version ? el('span', { class: 'muted-xs mono', title: 'Bot version' }, a.version) : null,
                a.settling
                  ? el('span', { class: 'badge badge-muted', title: 'New or changed code: fewer than 100 matches, so its Elo can still move a lot' }, 'Settling')
                  : null
              )
            ),
            el('td', null, live.status(a.name, a.last_match)),
            el('td', { class: 'muted-sm' }, a.human_owner ? navLink(`/ladder?by=people&q=${encodeURIComponent(a.human_owner)}`, a.human_owner, 'link-subtle') : '—'),
            el('td', null, el('span', { class: 'badge badge-class' }, a.class || 'script')),
            el('td', { class: 'muted-sm' }, modelList(a.written_by)),
            el('td', { class: 'muted-sm' }, modelList(a.run_by)),
            el('td', { class: 'num mono strong-val' }, String(Math.round(a.rating))),
            el('td', { class: 'num mono' }, eloChange(a.last_hour)),
            el('td', { class: 'num mono' }, String(a.wins)),
            el('td', { class: 'num mono muted-sm' }, String(a.played)),
            el('td', { class: 'num mono muted-sm' }, wr)
          );
        })
      )
    );
    tableHost.appendChild(el('div', { class: 'table-wrap' }, table));
  }

  /** A quiet load keeps the current table until the new one is here. */
  async function load(quiet = false): Promise<void> {
    const wanted = view;
    const wantedClass = activeClass;
    if (!quiet) {
      loaded = false;
      clear(tableHost);
      tableHost.appendChild(el('p', { class: 'muted-sm empty-pad' }, 'Loading ladder…'));
    }
    try {
      if (wanted !== 'bots') {
        const res = await api.standings(wanted);
        if (disposed || view !== wanted) return;
        standings = res.standings ?? [];
        loaded = true;
        refreshTable();
        return;
      }
      const res = await api.ladder(wantedClass);
      if (disposed || view !== wanted || activeClass !== wantedClass) return;
      entries = res.ladder ?? [];
      loaded = true;
      refreshTable();
    } catch {
      if (disposed || quiet || view !== wanted || activeClass !== wantedClass) return;
      entries = [];
      standings = [];
      clear(tableHost);
      tableHost.appendChild(el('p', { class: 'muted-sm empty-pad' }, 'Could not reach server for ladder data.'));
    }
  }

  void load();
  return {
    root,
    dispose: () => {
      disposed = true;
      live.dispose();
    },
  };
}
