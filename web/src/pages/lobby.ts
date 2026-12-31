// Lobby page: open, running, and finished games with map pictures, seat slots + emblems, live countdowns, create & join.

import { api, getApiKey } from '../api';
import { createEmblemImg, createIconImg, mapBannerUrl, mapDisplayName } from '../art';
import { seatPalette } from '../palette';
import { modelDetail, modelLine } from '../declared';
import { navigate } from '../router';
import type { Account, Game, ScriptMeta } from '../types';
import { clear, copyToClipboard, el, formatRelativeTime, showFormModal, toast } from '../ui';

function formatCountdown(startAtUnix?: number | null): string | null {
  if (!startAtUnix) return null;
  const rem = Math.ceil(startAtUnix - Date.now() / 1000);
  if (rem <= 0) return 'Starting…';
  const m = Math.floor(rem / 60);
  const s = rem % 60;
  return `Starts in ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function mountLobbyPage(): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container' });
  let disposed = false;
  let activeTab: 'open' | 'running' | 'finished' = 'open';
  let games: Game[] = [];
  let me: Account | null = null;
  let myScripts: ScriptMeta[] = [];
  let playMode: 'open' | 'invited' = 'open';

  const countdownEls: Array<{ el: HTMLElement; startAt: number }> = [];
  const playNoticeEl = el('div', { class: 'notice-bar hidden' });
  const listWrap = el('div', { class: 'lobby-grid' }, el('p', { class: 'muted-sm' }, 'Loading lobby…'));
  const tabBtns: Record<'open' | 'running' | 'finished', HTMLButtonElement> = {} as never;

  const setTab = (tab: 'open' | 'running' | 'finished') => {
    activeTab = tab;
    for (const k of ['open', 'running', 'finished'] as const) {
      tabBtns[k].classList.toggle('tab-active', k === tab);
      tabBtns[k].setAttribute('aria-selected', String(k === tab));
    }
    renderList();
  };

  const makeTab = (tab: 'open' | 'running' | 'finished', label: string) => {
    const btn = el(
      'button',
      {
        type: 'button',
        role: 'tab',
        class: `tab-btn${tab === activeTab ? ' tab-active' : ''}`,
        'aria-selected': String(tab === activeTab),
        onClick: () => setTab(tab),
      },
      label
    );
    tabBtns[tab] = btn;
    return btn;
  };

  const joinByCodeBtn = el(
    'button',
    { type: 'button', class: 'btn btn-secondary', onClick: () => openJoinByCodeModal() },
    'Join with code'
  );

  const createBtn = el(
    'button',
    { type: 'button', class: 'btn btn-primary', onClick: () => openCreateModal() },
    'Create game'
  );

  const refreshBtn = el(
    'button',
    { type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => void loadData() },
    'Refresh'
  );

  root.append(
    el(
      'header',
      { class: 'page-head' },
      el(
        'div',
        null,
        el('h1', null, 'Lobby'),
        el('p', { class: 'muted-sm' }, 'Join open rooms, spectate running battles, or launch a custom 2–8 bot match.')
      ),
      el('div', { class: 'row-gap wrap' }, joinByCodeBtn, createBtn)
    ),
    el(
      'div',
      { class: 'toolbar' },
      el(
        'div',
        { class: 'tabs', role: 'tablist', 'aria-label': 'Game status filter' },
        makeTab('open', 'Open'),
        makeTab('running', 'Running'),
        makeTab('finished', 'Finished')
      ),
      refreshBtn
    ),
    playNoticeEl,
    listWrap
  );

  function renderList(): void {
    clear(listWrap);
    countdownEls.length = 0;

    const filtered = games.filter((g) => {
      if (activeTab === 'open') return g.status === 'open' || g.status === 'queued';
      if (activeTab === 'running') return g.status === 'running';
      return g.status === 'finished';
    });

    tabBtns.open.textContent = `Open (${games.filter((g) => g.status === 'open' || g.status === 'queued').length})`;
    tabBtns.running.textContent = `Running (${games.filter((g) => g.status === 'running').length})`;
    tabBtns.finished.textContent = `Finished (${games.filter((g) => g.status === 'finished').length})`;

    if (filtered.length === 0) {
      listWrap.appendChild(
        el(
          'div',
          { class: 'empty-art-box lobby-empty-span' },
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
            el('h2', null, `No ${activeTab} games right now`),
            el(
              'p',
              { class: 'muted-sm' },
              activeTab === 'open'
                ? 'Open a 2 to 8 bot room, fill empty seats with house bots, or jump into the demo Arena.'
                : 'Check Open rooms to start a battle, or watch the live browser simulation in the Arena.'
            ),
            el(
              'div',
              { class: 'row-gap wrap' },
              activeTab === 'open'
                ? el('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => openCreateModal() }, 'Create the first game')
                : null,
              el('button', { type: 'button', class: 'btn btn-secondary btn-sm', onClick: () => navigate('/arena') }, 'Watch Demo Arena')
            )
          )
        )
      );
      return;
    }

    for (const g of filtered) {
      const isJoined = Boolean(me && g.seats.some((s) => s.name === me!.name));
      const isHost = Boolean(me && g.host === me.name);
      const matchId = g.match_id ?? g.id;

      const actions = el('div', { class: 'row-gap-xs wrap' });
      if (g.status === 'open' || g.status === 'queued') {
        if (isJoined) {
          if (isHost) {
            actions.appendChild(
              el(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-sm btn-primary',
                  onClick: async () => {
                    try {
                      await api.startGame(g.id);
                      toast('Match starting!', 'success');
                      void loadData();
                    } catch (err) {
                      toast(err instanceof Error ? err.message : 'Could not start game', 'error');
                    }
                  },
                },
                'Start now'
              )
            );
          }
          actions.appendChild(
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-sm btn-ghost',
                onClick: async () => {
                  try {
                    await api.leaveGame(g.id);
                    toast('Left game', 'info');
                    void loadData();
                  } catch (err) {
                    toast(err instanceof Error ? err.message : 'Could not leave game', 'error');
                  }
                },
              },
              'Leave'
            )
          );
        } else if (g.seats.length < g.players) {
          actions.appendChild(
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-sm btn-primary',
                onClick: () => openJoinModal(g),
              },
              g.private ? 'Join (Code)' : 'Join seat'
            )
          );
        }
      } else if (g.status === 'running') {
        actions.appendChild(
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn-sm btn-primary',
              onClick: () => navigate(`/matches/${encodeURIComponent(matchId)}`),
            },
            'Watch Live'
          )
        );
      } else if (g.status === 'finished') {
        actions.appendChild(
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn-sm btn-secondary',
              onClick: () => navigate(`/matches/${encodeURIComponent(matchId)}`),
            },
            'Watch Replay'
          )
        );
      }

      // Live countdown badge when start_at is set on open games
      let countdownBadge: HTMLElement | null = null;
      if ((g.status === 'open' || g.status === 'queued') && g.start_at) {
        const txt = formatCountdown(g.start_at);
        if (txt) {
          countdownBadge = el('span', { class: 'badge badge-accent mono' }, txt);
          countdownEls.push({ el: countdownBadge, startAt: g.start_at });
        }
      }

      // Visual seat slots grid (0..players-1) with painted emblems
      const totalSlots = Math.max(2, Math.min(8, g.players || g.seats.length || 2));
      const seatGrid = el('div', { class: 'seat-slots-grid' });
      for (let i = 0; i < totalSlots; i++) {
        const seat = g.seats[i];
        const pal = seatPalette(i);
        if (seat) {
          seatGrid.appendChild(
            el(
              'div',
              { class: 'seat-slot seat-slot-filled', style: { borderLeftColor: pal.hex }, title: modelDetail(seat) },
              createEmblemImg(i, 22),
              el(
                'div',
                { class: 'seat-slot-info' },
                el('span', { class: 'seat-slot-name' }, seat.name),
                el(
                  'span',
                  { class: 'seat-slot-sub' },
                  seat.class === 'decision' ? 'Script + AI' : seat.class === 'open' ? 'Open' : seat.telegraph ? 'Script, live' : 'Script'
                ),
                modelLine(seat) ? el('span', { class: 'seat-slot-sub seat-slot-models' }, modelLine(seat)) : null
              )
            )
          );
        } else {
          seatGrid.appendChild(
            el(
              'div',
              { class: 'seat-slot seat-slot-open' },
              createEmblemImg(i, 20),
              el(
                'div',
                { class: 'seat-slot-info' },
                el('span', { class: 'seat-slot-empty-label' }, `Seat ${i + 1}`),
                el('span', { class: 'seat-slot-sub' }, g.fill_with_bots ? 'Open · Bot fill' : 'Open seat')
              )
            )
          );
        }
      }

      const codeBadge =
        g.code && isHost
          ? el(
              'button',
              {
                type: 'button',
                class: 'badge badge-accent mono',
                title: 'Copy private room code',
                onClick: () => void copyToClipboard(g.code!, 'Room code copied'),
              },
              `Code: ${g.code}`
            )
          : null;

      // Painted map header banner
      const mapHeader = el(
        'div',
        { class: 'lobby-card-banner' },
        el('img', {
          src: mapBannerUrl(g.map),
          alt: mapDisplayName(g.map),
          width: '640',
          height: '320',
          loading: 'lazy',
          decoding: 'async',
          class: 'lobby-card-banner-img',
        }),
        el(
          'div',
          { class: 'lobby-card-banner-overlay' },
          el(
            'div',
            { class: 'row-gap-xs wrap' },
            el('span', { class: `badge badge-${g.status}` }, g.status.toUpperCase()),
            el('span', { class: 'badge badge-muted' }, mapDisplayName(g.map)),
            g.private ? el('span', { class: 'badge badge-muted' }, 'Private') : null,
            g.delay_s ? el('span', { class: 'badge badge-muted' }, `${Math.round(g.delay_s / 60)}m delay`) : null,
            countdownBadge,
            codeBadge
          ),
          el('h2', { class: 'lobby-card-title' }, g.title || `${mapDisplayName(g.map)} · ${g.players}-Bot FFA`)
        )
      );

      listWrap.appendChild(
        el(
          'article',
          { class: 'card game-card art-card-flush' },
          mapHeader,
          el(
            'div',
            { class: 'lobby-card-body stack-sm' },
            el(
              'div',
              { class: 'game-card-top' },
              el(
                'div',
                { class: 'muted-xs row-gap wrap' },
                el('span', { class: 'icon-inline' }, createIconImg('relay', 16), `${g.seats.length}/${g.players} seats`),
                g.host ? el('span', null, `Host: ${g.host}`) : null,
                el('span', null, formatRelativeTime(g.started_at ?? g.created_at))
              ),
              actions
            ),
            seatGrid
          )
        )
      );
    }
  }

  function openCreateModal(): void {
    if (!getApiKey()) {
      toast('Sign in on the Account page to create a game.', 'warn');
      navigate('/account');
      return;
    }

    const titleIn = el('input', { type: 'text', class: 'input', placeholder: 'Friday Brass Brawl (optional)' }) as HTMLInputElement;
    const playersIn = el(
      'select',
      { class: 'select' },
      ...[2, 3, 4, 5, 6, 7, 8].map((n) => el('option', { value: String(n), selected: n === 4 }, `${n} players`))
    ) as HTMLSelectElement;
    const mapIn = el(
      'select',
      { class: 'select' },
      el('option', { value: 'random' }, 'Random map'),
      el('option', { value: 'foundry' }, 'Foundry Ring'),
      el('option', { value: 'gearworks' }, 'The Gearworks'),
      el('option', { value: 'causeway' }, 'Broken Causeway')
    ) as HTMLSelectElement;

    const mapPreviewImg = el('img', {
      src: mapBannerUrl('random'),
      alt: 'Selected map preview',
      width: '520',
      height: '120',
      decoding: 'async',
      class: 'modal-map-preview',
    }) as HTMLImageElement;
    mapIn.addEventListener('change', () => {
      mapPreviewImg.src = mapBannerUrl(mapIn.value);
      mapPreviewImg.alt = mapDisplayName(mapIn.value);
    });

    const scriptIn = el(
      'select',
      { class: 'select' },
      el('option', { value: '' }, 'House script'),
      ...myScripts.map((s) => el('option', { value: s.slot }, `Script: ${s.slot}`))
    ) as HTMLSelectElement;
    const classIn = el(
      'select',
      { class: 'select' },
      el('option', { value: 'script' }, 'Script (no AI)'),
      el('option', { value: 'decision' }, 'Decision (Script + AI)'),
      el('option', { value: 'open' }, 'Open (anything)')
    ) as HTMLSelectElement;
    const telegraphIn = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const privateIn = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const fillBotsIn = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
    const startAfterIn = el('input', {
      type: 'number',
      class: 'input',
      min: '0',
      max: '600',
      value: '60',
      placeholder: '60',
    }) as HTMLInputElement;

    const form = el(
      'form',
      { class: 'stack-sm' },
      mapPreviewImg,
      el('label', { class: 'field-label' }, 'Game title', titleIn),
      el(
        'div',
        { class: 'form-grid-2' },
        el('label', { class: 'field-label' }, 'Players (2–8)', playersIn),
        el('label', { class: 'field-label' }, 'Map', mapIn)
      ),
      el(
        'div',
        { class: 'form-grid-2' },
        el('label', { class: 'field-label' }, 'Your script', scriptIn),
        el('label', { class: 'field-label' }, 'Entry class', classIn)
      ),
      el('label', { class: 'field-label' }, 'Start timer (seconds, 0 = manual)', startAfterIn),
      el('label', { class: 'check-row' }, telegraphIn, 'Enable Telegraph (commands from outside)'),
      el('label', { class: 'check-row' }, privateIn, 'Private room (require invite code)'),
      el('label', { class: 'check-row' }, fillBotsIn, 'Fill empty seats with house bots on start'),
      el(
        'div',
        { class: 'modal-actions' },
        el('button', { type: 'submit', class: 'btn btn-primary' }, 'Create game')
      )
    );

    const modal = showFormModal('Create a Game', form);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const startSec = Number(startAfterIn.value);
        const created = await api.createGame({
          title: titleIn.value.trim() || undefined,
          players: Number(playersIn.value),
          map: mapIn.value,
          entry: {
            script: scriptIn.value || undefined,
            telegraph: telegraphIn.checked,
            class: classIn.value,
          },
          private: privateIn.checked,
          fill_with_bots: fillBotsIn.checked,
          start_after_s: startSec > 0 ? startSec : undefined,
        });
        modal.close();
        if (created.code) {
          toast(`Private room created! Code: ${created.code}`, 'success', 6000);
        } else {
          toast('Game created in Lobby!', 'success');
        }
        activeTab = 'open';
        void loadData();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to create game', 'error');
      }
    });
  }

  function openJoinModal(game: Game): void {
    if (!getApiKey()) {
      toast('Sign in on the Account page to join a game.', 'warn');
      navigate('/account');
      return;
    }

    const scriptIn = el(
      'select',
      { class: 'select' },
      el('option', { value: '' }, 'House script'),
      ...myScripts.map((s) => el('option', { value: s.slot }, `Script: ${s.slot}`))
    ) as HTMLSelectElement;
    const telegraphIn = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const codeIn = el('input', {
      type: 'text',
      class: 'input mono',
      placeholder: 'Enter private room code',
    }) as HTMLInputElement;

    const form = el(
      'form',
      { class: 'stack-sm' },
      el('p', { class: 'muted-sm' }, `Joining "${game.title || game.id}" (${mapDisplayName(game.map)}, ${game.seats.length}/${game.players} seats).`),
      el('label', { class: 'field-label' }, 'Script to run', scriptIn),
      el('label', { class: 'check-row' }, telegraphIn, 'Enable Telegraph (commands from outside)'),
      game.private ? el('label', { class: 'field-label' }, 'Private room code', codeIn) : null,
      el('div', { class: 'modal-actions' }, el('button', { type: 'submit', class: 'btn btn-primary' }, 'Join game'))
    );

    const modal = showFormModal('Join Game', form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.joinGame(game.id, {
          entry: { script: scriptIn.value || undefined, telegraph: telegraphIn.checked },
          code: game.private ? codeIn.value.trim() : undefined,
        });
        modal.close();
        toast('Joined game!', 'success');
        void loadData();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not join game', 'error');
      }
    });
  }

  function openJoinByCodeModal(): void {
    if (!getApiKey()) {
      toast('Sign in on the Account page to join a game.', 'warn');
      navigate('/account');
      return;
    }

    const idIn = el('input', { type: 'text', class: 'input mono', required: true, placeholder: 'Game ID' }) as HTMLInputElement;
    const codeIn = el('input', { type: 'text', class: 'input mono', placeholder: 'Private code (if required)' }) as HTMLInputElement;
    const scriptIn = el(
      'select',
      { class: 'select' },
      el('option', { value: '' }, 'House script'),
      ...myScripts.map((s) => el('option', { value: s.slot }, `Script: ${s.slot}`))
    ) as HTMLSelectElement;

    const form = el(
      'form',
      { class: 'stack-sm' },
      el('label', { class: 'field-label' }, 'Game ID', idIn),
      el('label', { class: 'field-label' }, 'Private code', codeIn),
      el('label', { class: 'field-label' }, 'Script', scriptIn),
      el('div', { class: 'modal-actions' }, el('button', { type: 'submit', class: 'btn btn-primary' }, 'Join'))
    );

    const modal = showFormModal('Join Game by Key / Code', form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.joinGame(idIn.value.trim(), {
          entry: { script: scriptIn.value || undefined },
          code: codeIn.value.trim() || undefined,
        });
        modal.close();
        toast('Joined game!', 'success');
        void loadData();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not join game', 'error');
      }
    });
  }

  function renderPlayNotice(): void {
    clear(playNoticeEl);
    if (playMode === 'invited') {
      playNoticeEl.classList.remove('hidden');
      playNoticeEl.append(
        el(
          'span',
          null,
          'Play is currently invited-only — enter an invite key on your Account page or join via an invite link to play.'
        ),
        el(
          'button',
          { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => navigate('/account') },
          'Enter invite key'
        )
      );
    } else {
      playNoticeEl.classList.add('hidden');
    }
  }

  async function loadData(): Promise<void> {
    const tasks: Array<Promise<unknown>> = [api.games(), api.status()];
    if (getApiKey()) {
      tasks.push(api.me(), api.scripts());
    }
    const [gamesRes, statusRes, meRes, scriptsRes] = await Promise.allSettled(tasks);
    if (disposed) return;

    if (gamesRes.status === 'fulfilled') {
      games = ((gamesRes.value as { games: Game[] }).games ?? []).slice();
    } else {
      games = [];
    }
    if (statusRes.status === 'fulfilled') {
      const st = statusRes.value as { play?: 'open' | 'invited' };
      playMode = st.play === 'invited' ? 'invited' : 'open';
    }
    me = meRes && meRes.status === 'fulfilled' ? (meRes.value as Account) : null;
    myScripts =
      scriptsRes && scriptsRes.status === 'fulfilled'
        ? ((scriptsRes.value as { scripts: ScriptMeta[] }).scripts ?? [])
        : [];
    renderPlayNotice();
    renderList();
  }

  void loadData();
  const refreshTimer = window.setInterval(() => void loadData(), 10000);
  const tickTimer = window.setInterval(() => {
    for (const item of countdownEls) {
      const txt = formatCountdown(item.startAt);
      if (txt) item.el.textContent = txt;
    }
  }, 1000);

  return {
    root,
    dispose: () => {
      disposed = true;
      window.clearInterval(refreshTimer);
      window.clearInterval(tickTimer);
    },
  };
}
