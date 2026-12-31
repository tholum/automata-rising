// Comprehensive Admin Panel (/admin):
// Overview + live signup chart, one-click signup mode, step-up settings, announcement,
// participants-only switch, invites, filterable accounts with dry-run preview bulk actions,
// addresses & CIDR blocks with "block all non-participating" dry-run preview, games cancel, audit log.

import { speedLabel } from './ladderLive';
import { ApiError, api } from '../api';
import { navigate } from '../router';
import type {
  Account,
  AdminAddress,
  AdminAuditEntry,
  AdminBlock,
  AdminInvite,
  AdminOverview,
  AdminSettings,
  DryRunResponse,
  Game,
  PlayMode,
  SignupMode,
} from '../types';
import {
  clear,
  copyToClipboard,
  el,
  formatRelativeTime,
  formatTimestamp,
  showDialog,
  toast,
} from '../ui';

type AdminTab = 'overview' | 'invites' | 'accounts' | 'addresses' | 'games' | 'audit' | 'settings';

const SIGNUP_MODES: Array<{ mode: SignupMode; label: string; desc: string }> = [
  { mode: 'open', label: 'Open', desc: 'Anyone can register a new account' },
  { mode: 'pow', label: 'PoW', desc: 'New signups must solve SHA-256 PoW' },
  { mode: 'invite', label: 'Invite Only', desc: 'New signups require a valid invite key' },
  { mode: 'closed', label: 'Closed', desc: 'No new signups accepted at all' },
];

const PLAY_MODES: Array<{ mode: PlayMode; label: string; desc: string }> = [
  { mode: 'open', label: 'Everyone', desc: 'Any account can join lobbies, queue, and play matches' },
  { mode: 'invited', label: 'Invited only', desc: 'Only accounts with an invite key can play matches' },
];

export function mountAdminPage(): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container' });
  let disposed = false;
  let authed = false;
  let activeTab: AdminTab = 'overview';

  let overview: AdminOverview = {};
  let settings: AdminSettings = {
    signup_mode: 'open',
    play: 'open',
    auto_step_up: true,
    pow_threshold: 20,
    invite_threshold: 60,
    signup_limit: 5,
    api_limit: 120,
    test_limit: 10,
    socket_limit: 8,
    participants_only: false,
    max_matches: 8,
    cpu_target: 65,
    ladder: true,
    announcement: '',
    expire_days: 30,
  };
  let accounts: Account[] = [];
  let invites: AdminInvite[] = [];
  let addresses: AdminAddress[] = [];
  let blocks: AdminBlock[] = [];
  let games: Game[] = [];
  let audit: AdminAuditEntry[] = [];

  const selectedAccountIds = new Set<number>();
  const accountFilters = {
    q: '',
    ip: '',
    never_played: false,
    disabled: '' as '' | 'true' | 'false',
    priority: '' as '' | 'true' | 'false',
    beforeHours: '',
  };

  const mainSlot = el('div', { class: 'stack' });
  root.appendChild(mainSlot);

  function renderLogin(): void {
    clear(mainSlot);
    const tokenIn = el('input', {
      type: 'password',
      class: 'input mono',
      required: true,
      autocomplete: 'current-password',
      placeholder: 'Enter admin token',
    }) as HTMLInputElement;
    const submitBtn = el('button', { type: 'submit', class: 'btn btn-primary' }, 'Sign in to Admin');

    const form = el(
      'form',
      { class: 'card narrow stack-sm admin-login-card' },
      el('span', { class: 'badge badge-accent' }, 'OPERATOR ACCESS'),
      el('h1', null, 'Admin Console'),
      el('p', { class: 'muted-sm' }, 'Authenticate with the server admin token to manage signups, invites, accounts, blocks, and live matches.'),
      el('label', { class: 'field-label' }, 'Admin token', tokenIn),
      el('div', { class: 'row-gap' }, submitBtn)
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      submitBtn.disabled = true;
      try {
        await api.admin.login(tokenIn.value);
        authed = true;
        toast('Admin session established', 'success');
        await loadAll();
        renderShell();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Login failed', 'error');
      } finally {
        submitBtn.disabled = false;
      }
    });

    mainSlot.appendChild(form);
  }

  async function loadAll(): Promise<void> {
    const [ov, st, acc, inv, addr, blk, gms, aud] = await Promise.allSettled([
      api.admin.overview(),
      api.admin.getSettings(),
      api.admin.accounts({}),
      api.admin.invites(),
      api.admin.addresses(),
      api.admin.blocks(),
      api.admin.games(),
      api.admin.audit(),
    ]);
    if (disposed) return;

    if (ov.status === 'rejected' && ov.reason instanceof ApiError && ov.reason.status === 401) {
      authed = false;
      renderLogin();
      return;
    }

    authed = true;
    if (ov.status === 'fulfilled') overview = ov.value;
    if (st.status === 'fulfilled') settings = { ...settings, ...st.value };
    if (acc.status === 'fulfilled') accounts = acc.value.accounts ?? [];
    if (inv.status === 'fulfilled') invites = inv.value.invites ?? [];
    if (addr.status === 'fulfilled') addresses = addr.value.addresses ?? [];
    if (blk.status === 'fulfilled') blocks = blk.value.blocks ?? [];
    if (gms.status === 'fulfilled') games = gms.value.games ?? [];
    if (aud.status === 'fulfilled') audit = aud.value.audit ?? [];
  }

  function renderShell(): void {
    if (!authed) {
      renderLogin();
      return;
    }
    clear(mainSlot);

    const tabs: Array<{ id: AdminTab; label: string }> = [
      { id: 'overview', label: 'Overview' },
      { id: 'invites', label: `Invites (${invites.length})` },
      { id: 'accounts', label: `Accounts (${accounts.length})` },
      { id: 'addresses', label: `Addresses & Blocks (${blocks.length})` },
      { id: 'games', label: `Games (${games.filter((g) => g.status === 'running' || g.status === 'open').length})` },
      { id: 'settings', label: 'Step-Up & Limits' },
      { id: 'audit', label: 'Audit Log' },
    ];

    const nav = el(
      'div',
      { class: 'tabs wrap', role: 'tablist', 'aria-label': 'Admin sections' },
      ...tabs.map((t) =>
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `tab-btn${t.id === activeTab ? ' tab-active' : ''}`,
            'aria-selected': String(t.id === activeTab),
            onClick: () => {
              activeTab = t.id;
              renderShell();
            },
          },
          t.label
        )
      )
    );

    const header = el(
      'header',
      { class: 'page-head' },
      el(
        'div',
        null,
        el('h1', null, 'Admin Console'),
        el(
          'p',
          { class: 'muted-sm' },
          `Signup: ${settings.signup_mode.toUpperCase()} · Play: ${settings.play === 'invited' ? 'INVITED ONLY' : 'EVERYONE'} · ${settings.participants_only ? 'Participants Only ON' : 'Public Access'} · Live matches: ${overview.live_matches ?? 0}`
        )
      ),
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          onClick: async () => {
            await loadAll();
            renderShell();
            toast('Admin data refreshed', 'info', 1600);
          },
        },
        'Refresh'
      )
    );

    const panel = el('div', { class: 'stack' });
    switch (activeTab) {
      case 'overview':
        renderOverview(panel);
        break;
      case 'invites':
        renderInvites(panel);
        break;
      case 'accounts':
        renderAccounts(panel);
        break;
      case 'addresses':
        renderAddressesAndBlocks(panel);
        break;
      case 'games':
        renderGames(panel);
        break;
      case 'settings':
        renderSettings(panel);
        break;
      case 'audit':
        renderAudit(panel);
        break;
    }

    mainSlot.append(header, nav, panel);
  }

  // ---- 1. Overview + Live Signup Chart + One-Click Controls ----

  function buildSignupChartSvg(): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const nowSec = Math.floor(Date.now() / 1000);
    const hours = 24;
    const buckets = new Array<number>(hours).fill(0);

    // Populate from overview series if server returns it, otherwise bucket accounts.created_at!
    const series = overview.signups_by_hour ?? overview.signup_series ?? overview.signups_chart;
    if (series && series.length > 0) {
      const slice = series.slice(-hours);
      slice.forEach((b, i) => {
        buckets[hours - slice.length + i] = b.count;
      });
    } else {
      for (const a of accounts) {
        if (!a.created_at) continue;
        const ageH = Math.floor((nowSec - a.created_at) / 3600);
        if (ageH >= 0 && ageH < hours) {
          buckets[hours - 1 - ageH]++;
        }
      }
    }

    const maxVal = Math.max(4, ...buckets);
    const W = 680;
    const H = 165;
    const padL = 34;
    const padB = 26;
    const padT = 14;
    const padR = 12;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('class', 'admin-chart');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Hourly signups over the last 24 hours');

    // Horizontal grid lines
    for (let g = 0; g <= 4; g++) {
      const y = padT + (plotH * g) / 4;
      const val = Math.round(maxVal * (1 - g / 4));
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', String(padL));
      line.setAttribute('x2', String(W - padR));
      line.setAttribute('y1', String(y));
      line.setAttribute('y2', String(y));
      line.setAttribute('stroke', 'rgba(212,162,76,0.16)');
      svg.appendChild(line);

      const lbl = document.createElementNS(ns, 'text');
      lbl.setAttribute('x', String(padL - 6));
      lbl.setAttribute('y', String(y + 4));
      lbl.setAttribute('text-anchor', 'end');
      lbl.setAttribute('fill', '#a99a84');
      lbl.setAttribute('font-size', '10');
      lbl.textContent = String(val);
      svg.appendChild(lbl);
    }

    const barW = plotW / hours;
    buckets.forEach((count, i) => {
      const bh = (count / maxVal) * plotH;
      const x = padL + i * barW + 3;
      const y = padT + plotH - bh;
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', String(x));
      rect.setAttribute('y', String(y));
      rect.setAttribute('width', String(Math.max(4, barW - 6)));
      rect.setAttribute('height', String(Math.max(1.5, bh)));
      rect.setAttribute('rx', '2');
      rect.setAttribute('fill', count >= settings.pow_threshold ? '#e6553b' : '#d4a24c');
      const title = document.createElementNS(ns, 'title');
      title.textContent = `${hours - 1 - i}h ago: ${count} signups`;
      rect.appendChild(title);
      svg.appendChild(rect);

      if (i % 4 === 0 || i === hours - 1) {
        const tl = document.createElementNS(ns, 'text');
        tl.setAttribute('x', String(x + (barW - 6) / 2));
        tl.setAttribute('y', String(H - 8));
        tl.setAttribute('text-anchor', 'middle');
        tl.setAttribute('fill', '#a99a84');
        tl.setAttribute('font-size', '10');
        tl.textContent = i === hours - 1 ? 'now' : `-${hours - 1 - i}h`;
        svg.appendChild(tl);
      }
    });

    return svg;
  }

  function renderOverview(panel: HTMLElement): void {
    const nowSec = Math.floor(Date.now() / 1000);
    const signups24h =
      overview.signups_24h ?? accounts.filter((a) => (a.created_at ?? 0) >= nowSec - 86400).length;
    const totalAccounts = overview.accounts ?? overview.accounts_total ?? accounts.length;
    const totalBlocks = overview.blocks ?? overview.active_blocks ?? blocks.length;
    const invitedCount = accounts.filter((a) => Boolean(a.invited) || Boolean(a.priority)).length;
    const activeGamesCount = games.filter((g) => g.status === 'open' || g.status === 'queued' || g.status === 'running').length;
    const inviteOnlyOn = settings.signup_mode === 'invite' && settings.play === 'invited';

    const notifySiteStatus = () => {
      window.dispatchEvent(
        new CustomEvent('ar:site-status', {
          detail: { signup_mode: settings.signup_mode, play: settings.play },
        })
      );
    };

    // Master "Invite only" switch card at top of Overview
    const inviteSwitchBtn = el(
      'button',
      {
        type: 'button',
        role: 'switch',
        'aria-checked': String(inviteOnlyOn),
        class: `switch-pill${inviteOnlyOn ? ' switch-pill-on' : ''}`,
        onClick: async () => {
          const next = !inviteOnlyOn;
          try {
            const updated = await api.admin.putSettings({
              signup_mode: next ? 'invite' : 'open',
              play: next ? 'invited' : 'open',
            });
            settings = { ...settings, ...updated };
            notifySiteStatus();
            toast(
              next ? 'Invite-only mode enabled (signup: invite, play: invited)' : 'Public open mode restored (signup: open, play: open)',
              'success'
            );
            renderShell();
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not toggle invite-only mode', 'error');
          }
        },
      },
      el('span', { class: 'switch-knob' }),
      el('span', { class: 'switch-label' }, inviteOnlyOn ? 'Invite only: ON' : 'Invite only: OFF')
    );

    const inviteMasterCard = el(
      'section',
      { class: `card invite-master-card${inviteOnlyOn ? ' invite-master-on' : ''}` },
      el(
        'div',
        { class: 'invite-master-row' },
        el(
          'div',
          { class: 'stack-xs' },
          el('h2', null, 'Invite-Only Mode'),
          el(
            'p',
            { class: 'muted-sm' },
            inviteOnlyOn
              ? 'On: new signups require an invite key and only invited accounts can play.'
              : 'Off: open registration and anyone can play. Flip on to lock the arena to invited bots in one click.'
          ),
          el(
            'div',
            { class: 'row-gap wrap muted-xs' },
            el('span', null, el('strong', { class: 'mono' }, String(invitedCount)), ' invited account(s)'),
            el('span', null, '·'),
            el('span', null, el('strong', { class: 'mono' }, String(activeGamesCount)), ' open/running game(s) affected')
          )
        ),
        el(
          'div',
          { class: 'row-gap wrap' },
          inviteSwitchBtn,
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              onClick: () => {
                activeTab = 'invites';
                renderShell();
              },
            },
            'Create invite'
          )
        )
      )
    );

    const kpis = el(
      'div',
      { class: 'kpi-grid' },
      el('div', { class: 'card kpi-box' }, el('span', { class: 'kpi-label' }, 'Total Accounts'), el('strong', { class: 'kpi-val mono' }, String(totalAccounts))),
      el('div', { class: 'card kpi-box' }, el('span', { class: 'kpi-label' }, 'Invited Accounts'), el('strong', { class: 'kpi-val mono' }, String(invitedCount))),
      el('div', { class: 'card kpi-box' }, el('span', { class: 'kpi-label' }, 'Signups (24h)'), el('strong', { class: 'kpi-val mono' }, String(signups24h))),
      el('div', { class: 'card kpi-box' }, el('span', { class: 'kpi-label' }, 'Live Matches'), el('strong', { class: 'kpi-val mono' }, String(overview.live_matches ?? 0))),
      el('div', { class: 'card kpi-box' }, el('span', { class: 'kpi-label' }, 'Active Blocks'), el('strong', { class: 'kpi-val mono' }, String(totalBlocks))),
      el('div', { class: 'card kpi-box' }, el('span', { class: 'kpi-label' }, 'Addresses Seen'), el('strong', { class: 'kpi-val mono' }, String(addresses.length)))
    );

    // Advanced: separate Signup Mode and Who Can Play switches
    const modeRow = el(
      'div',
      { class: 'mode-grid' },
      ...SIGNUP_MODES.map((m) =>
        el(
          'button',
          {
            type: 'button',
            class: `mode-card${settings.signup_mode === m.mode ? ' mode-card-active' : ''}`,
            onClick: async () => {
              try {
                const updated = await api.admin.putSettings({ signup_mode: m.mode });
                settings = { ...settings, ...updated };
                notifySiteStatus();
                toast(`Signup mode set to ${m.label}`, 'success');
                renderShell();
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Failed to change mode', 'error');
              }
            },
          },
          el('strong', null, m.label),
          el('span', { class: 'muted-xs' }, m.desc)
        )
      )
    );

    const playRow = el(
      'div',
      { class: 'mode-grid-2' },
      ...PLAY_MODES.map((pm) =>
        el(
          'button',
          {
            type: 'button',
            class: `mode-card${settings.play === pm.mode ? ' mode-card-active' : ''}`,
            onClick: async () => {
              try {
                const updated = await api.admin.putSettings({ play: pm.mode });
                settings = { ...settings, ...updated };
                notifySiteStatus();
                toast(`Who can play set to ${pm.label}`, 'success');
                renderShell();
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Failed to update play setting', 'error');
              }
            },
          },
          el('strong', null, pm.label),
          el('span', { class: 'muted-xs' }, pm.desc)
        )
      )
    );

    const advancedDetails = el(
      'details',
      { class: 'card advanced-details', open: true },
      el('summary', { class: 'advanced-summary' }, 'Advanced: separate signup mode & who can play'),
      el(
        'div',
        { class: 'advanced-grid' },
        el(
          'div',
          { class: 'stack-xs' },
          el('strong', null, 'Signup Mode'),
          el('p', { class: 'muted-xs' }, 'Controls who can create new accounts.'),
          modeRow
        ),
        el(
          'div',
          { class: 'stack-xs' },
          el('strong', null, 'Who Can Play'),
          el('p', { class: 'muted-xs' }, 'Controls who can join lobbies, queue, or enter matches.'),
          playRow
        )
      )
    );

    // Participants-only quick switch + Announcement editor
    const partSwitch = el(
      'button',
      {
        type: 'button',
        class: `btn btn-sm ${settings.participants_only ? 'btn-danger' : 'btn-secondary'}`,
        onClick: async () => {
          const next = !settings.participants_only;
          const ok = await showDialog({
            title: next ? 'Enable Participants-Only Lockdown?' : 'Disable Participants-Only Mode?',
            body: next
              ? 'Addresses without a played account or valid invite will receive 403 until turned off.'
              : 'Public visitors and new signups will be allowed again.',
            confirmLabel: next ? 'Enable Lockdown' : 'Restore Public Access',
            danger: next,
          });
          if (!ok) return;
          try {
            const updated = await api.admin.putSettings({ participants_only: next });
            settings = { ...settings, ...updated };
            toast(next ? 'Participants-only lockdown enabled' : 'Participants-only disabled', 'success');
            renderShell();
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Update failed', 'error');
          }
        },
      },
      settings.participants_only ? 'Participants-Only: ON (Turn Off)' : 'Participants-Only: OFF (Turn On)'
    );

    const annIn = el('input', {
      type: 'text',
      class: 'input',
      value: settings.announcement ?? '',
      placeholder: 'Global site banner announcement (leave blank to clear)',
    }) as HTMLInputElement;

    const annCard = el(
      'div',
      { class: 'card stack-sm' },
      el('div', { class: 'card-head' }, el('h2', null, 'Global Announcement'), partSwitch),
      el(
        'div',
        { class: 'row-gap' },
        annIn,
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-primary btn-sm',
            onClick: async () => {
              try {
                const updated = await api.admin.putSettings({ announcement: annIn.value.trim() });
                settings = { ...settings, ...updated };
                toast(annIn.value.trim() ? 'Announcement published' : 'Announcement cleared', 'success');
                window.dispatchEvent(new CustomEvent('ar:announcement', { detail: settings.announcement }));
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Could not update announcement', 'error');
              }
            },
          },
          'Save banner'
        )
      )
    );

    const chartCard = el(
      'div',
      { class: 'card stack-sm' },
      el(
        'div',
        { class: 'card-head' },
        el('h2', null, 'Signups (Last 24 Hours)'),
        el('span', { class: 'muted-xs' }, `Auto step-up: ${settings.auto_step_up ? `ON (PoW ≥${settings.pow_threshold}/m, Invite ≥${settings.invite_threshold}/m)` : 'OFF'}`)
      ),
      buildSignupChartSvg()
    );

    const p = overview.pace;
    const paceCard = el(
      'div',
      { class: 'card stack-sm' },
      el('div', { class: 'card-head' }, el('h2', null, 'Ladder Speed'), el('span', { class: 'mono' }, p ? speedLabel(p.speed) : '—')),
      el(
        'p',
        { class: 'muted-sm' },
        p
          ? `CPU ${p.cpu}% (target ${p.target}%) · ${p.fast} fast matches · ${p.per_hour} ladder matches an hour · matches reach ${p.kept}% of the speed`
          : 'No data yet.'
      )
    );
    panel.append(inviteMasterCard, kpis, paceCard, advancedDetails, chartCard, annCard);
  }

  // ---- 2. Invites ----

  function fullUrl(pathOrUrl: string): string {
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    return `${window.location.origin}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
  }

  function renderInvites(panel: HTMLElement): void {
    const labelIn = el('input', { type: 'text', class: 'input input-sm', placeholder: 'Label (e.g. Friday tournament)' }) as HTMLInputElement;
    const codeIn = el('input', { type: 'text', class: 'input input-sm mono', placeholder: 'Custom code (blank = auto)' }) as HTMLInputElement;
    const usesIn = el('input', { type: 'number', class: 'input input-sm mono', value: '10', min: '1', style: { width: '88px' } }) as HTMLInputElement;
    const expHoursIn = el('input', { type: 'number', class: 'input input-sm mono', placeholder: 'Expiry (hrs)', min: '1', style: { width: '112px' } }) as HTMLInputElement;
    const openGames = games.filter((g) => g.status === 'open' || g.status === 'queued');
    const gameSel = el(
      'select',
      { class: 'select select-sm', 'aria-label': 'Tie invite to lobby game' },
      el('option', { value: '' }, 'Any game (optional)'),
      ...openGames.map((g) => el('option', { value: g.id }, `Game: ${g.title || g.id} (${g.map})`))
    ) as HTMLSelectElement;
    const prioIn = el('input', { type: 'checkbox', checked: true }) as HTMLInputElement;

    const createForm = el(
      'form',
      { class: 'card stack-sm' },
      el('h2', null, 'Create Invite Link'),
      el('p', { class: 'muted-xs' }, 'One AI link (/LLM.md#key=...) lets any bot sign up and enter play even in invite-only mode.'),
      el(
        'div',
        { class: 'row-gap wrap' },
        labelIn,
        codeIn,
        gameSel,
        el('label', { class: 'inline-field' }, 'Max uses', usesIn),
        el('label', { class: 'inline-field' }, 'Expires (hrs)', expHoursIn),
        el('label', { class: 'check-row' }, prioIn, 'Priority'),
        el('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, 'Create invite')
      )
    );

    createForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const hrs = Number(expHoursIn.value);
        const expires_at = hrs > 0 ? Math.floor(Date.now() / 1000) + hrs * 3600 : null;
        const inv = await api.admin.createInvite({
          label: labelIn.value.trim() || undefined,
          code: codeIn.value.trim() || undefined,
          max_uses: Number(usesIn.value) || 1,
          expires_at,
          priority: prioIn.checked,
          game_id: gameSel.value || undefined,
        });
        toast(`Invite created: ${inv.code}`, 'success');
        await loadAll();
        renderShell();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Failed to create invite', 'error');
      }
    });

    const table = el(
      'table',
      { class: 'data-table' },
      el(
        'thead',
        null,
        el(
          'tr',
          null,
          el('th', null, 'Code'),
          el('th', null, 'Label'),
          el('th', null, 'Game'),
          el('th', null, 'Uses'),
          el('th', null, 'Priority'),
          el('th', null, 'Expires'),
          el('th', { class: 'num' }, 'Actions')
        )
      ),
      el(
        'tbody',
        null,
        ...invites.map((inv) => {
          const used = inv.uses ?? inv.used ?? 0;
          const aiLink = fullUrl(inv.ai_link || `/LLM.md#key=${encodeURIComponent(inv.code)}`);
          const pageLink = fullUrl(inv.link || `/i/${encodeURIComponent(inv.code)}`);
          return el(
            'tr',
            null,
            el('td', { class: 'mono' }, inv.code),
            el('td', null, inv.label || '—'),
            el('td', { class: 'mono muted-xs' }, inv.game_id || '—'),
            el('td', { class: 'mono' }, `${used} / ${inv.max_uses ?? '∞'}`),
            el('td', null, inv.priority ? el('span', { class: 'badge badge-accent' }, 'Priority') : el('span', { class: 'muted-xs' }, 'Standard')),
            el('td', { class: 'muted-xs' }, inv.expires_at ? formatTimestamp(inv.expires_at) : 'Never'),
            el(
              'td',
              { class: 'num' },
              el(
                'div',
                { class: 'row-gap-xs justify-end wrap' },
                el(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn-xs btn-primary',
                    title: aiLink,
                    onClick: () => void copyToClipboard(aiLink, 'AI link copied (/LLM.md#key=...)'),
                  },
                  'Copy AI link'
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn-xs btn-secondary',
                    title: pageLink,
                    onClick: () => void copyToClipboard(pageLink, 'Invite page link copied'),
                  },
                  'Copy page link'
                ),
                el(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn-xs btn-danger',
                    onClick: async () => {
                      const ok = await showDialog({
                        title: `Revoke invite "${inv.code}"?`,
                        body: 'Existing accounts are unaffected, but nobody else will be able to use this link.',
                        confirmLabel: 'Revoke',
                        danger: true,
                      });
                      if (!ok) return;
                      try {
                        await api.admin.deleteInvite(inv.code);
                        toast('Invite revoked', 'info');
                        await loadAll();
                        renderShell();
                      } catch (err) {
                        toast(err instanceof Error ? err.message : 'Revoke failed', 'error');
                      }
                    },
                  },
                  'Revoke'
                )
              )
            )
          );
        })
      )
    );

    panel.append(
      createForm,
      el('div', { class: 'card' }, invites.length ? el('div', { class: 'table-wrap' }, table) : el('p', { class: 'muted-sm' }, 'No invites yet.'))
    );
  }

  // ---- 3. Accounts + Filter + Bulk Actions with Dry-Run Preview ----

  function currentAccountFilterObj(): Record<string, unknown> {
    const f: Record<string, unknown> = {};
    if (accountFilters.q.trim()) f.q = accountFilters.q.trim();
    if (accountFilters.ip.trim()) f.ip = accountFilters.ip.trim();
    if (accountFilters.never_played) f.never_played = true;
    if (accountFilters.disabled === 'true') f.disabled = true;
    if (accountFilters.disabled === 'false') f.disabled = false;
    if (accountFilters.priority === 'true') f.priority = true;
    if (accountFilters.priority === 'false') f.priority = false;
    const hrs = Number(accountFilters.beforeHours);
    if (hrs > 0) f.before = Math.floor(Date.now() / 1000) - hrs * 3600;
    return f;
  }

  async function runBulkAccountAction(
    action: 'disable' | 'enable' | 'delete' | 'set_priority',
    priorityVal?: boolean
  ): Promise<void> {
    const ids = [...selectedAccountIds];
    const filter = currentAccountFilterObj();
    const payloadBase =
      ids.length > 0
        ? { ids, action, priority: priorityVal }
        : { filter, action, priority: priorityVal };

    if (ids.length === 0 && Object.keys(filter).length === 0) {
      toast('Select accounts or set a filter before running a bulk action.', 'warn');
      return;
    }

    let preview: DryRunResponse;
    try {
      preview = await api.admin.bulkAccounts({ ...payloadBase, dry_run: true });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Dry-run preview failed', 'error');
      return;
    }

    if (preview.count === 0) {
      toast('Dry run matched 0 accounts — nothing to change.', 'info');
      return;
    }

    const sampleList = el(
      'ul',
      { class: 'preview-list mono' },
      ...preview.sample.map((item) => {
        const text =
          typeof item === 'string'
            ? item
            : `#${item.id ?? '?'} ${item.name ?? ''} (${item.ip ?? 'no ip'}, played=${item.played ?? 0})`;
        return el('li', null, text);
      })
    );

    const bodyNode = el(
      'div',
      { class: 'stack-sm' },
      el(
        'p',
        null,
        `Dry run matched `,
        el('strong', { class: 'mono' }, String(preview.count)),
        ` account(s) for action `,
        el('strong', { class: 'mono' }, action === 'set_priority' ? `set_priority(${priorityVal})` : action),
        `.`
      ),
      el('p', { class: 'muted-xs' }, `Sample (showing up to ${preview.sample.length}):`),
      sampleList
    );

    const confirmed = await showDialog({
      title: `Confirm bulk "${action}" (${preview.count} accounts)`,
      body: bodyNode,
      confirmLabel: `Apply to ${preview.count} account(s)`,
      danger: action === 'delete' || action === 'disable',
    });

    if (!confirmed) return;

    try {
      const done = await api.admin.bulkAccounts({ ...payloadBase, dry_run: false });
      selectedAccountIds.clear();
      toast(`Applied "${action}" to ${done.count} account(s)`, 'success');
      await refreshFilteredAccounts();
      renderShell();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Bulk action failed', 'error');
    }
  }

  async function refreshFilteredAccounts(): Promise<void> {
    const f = currentAccountFilterObj();
    const res = await api.admin.accounts(f as Record<string, string | boolean | number | undefined>);
    accounts = res.accounts ?? [];
  }

  function renderAccounts(panel: HTMLElement): void {
    const qIn = el('input', {
      type: 'search',
      class: 'input input-sm',
      placeholder: 'Name search…',
      value: accountFilters.q,
    }) as HTMLInputElement;
    const ipIn = el('input', {
      type: 'text',
      class: 'input input-sm mono',
      placeholder: 'Exact IP…',
      value: accountFilters.ip,
    }) as HTMLInputElement;
    const disSel = el(
      'select',
      { class: 'select select-sm' },
      el('option', { value: '', selected: accountFilters.disabled === '' }, 'Any status'),
      el('option', { value: 'false', selected: accountFilters.disabled === 'false' }, 'Active only'),
      el('option', { value: 'true', selected: accountFilters.disabled === 'true' }, 'Disabled only')
    ) as HTMLSelectElement;
    const prioSel = el(
      'select',
      { class: 'select select-sm' },
      el('option', { value: '', selected: accountFilters.priority === '' }, 'Any priority'),
      el('option', { value: 'true', selected: accountFilters.priority === 'true' }, 'Priority only'),
      el('option', { value: 'false', selected: accountFilters.priority === 'false' }, 'Standard only')
    ) as HTMLSelectElement;
    const neverBox = el('input', { type: 'checkbox', checked: accountFilters.never_played }) as HTMLInputElement;

    const filterForm = el(
      'form',
      { class: 'card row-gap wrap' },
      qIn,
      ipIn,
      disSel,
      prioSel,
      el('label', { class: 'check-row' }, neverBox, 'Never played'),
      el('button', { type: 'submit', class: 'btn btn-secondary btn-sm' }, 'Filter'),
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          onClick: async () => {
            accountFilters.q = '';
            accountFilters.ip = '';
            accountFilters.never_played = false;
            accountFilters.disabled = '';
            accountFilters.priority = '';
            accountFilters.beforeHours = '';
            selectedAccountIds.clear();
            await refreshFilteredAccounts();
            renderShell();
          },
        },
        'Clear'
      )
    );

    filterForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      accountFilters.q = qIn.value;
      accountFilters.ip = ipIn.value;
      accountFilters.disabled = disSel.value as '' | 'true' | 'false';
      accountFilters.priority = prioSel.value as '' | 'true' | 'false';
      accountFilters.never_played = neverBox.checked;
      try {
        await refreshFilteredAccounts();
        renderShell();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Filter failed', 'error');
      }
    });

    const scopeText =
      selectedAccountIds.size > 0
        ? `Bulk action on ${selectedAccountIds.size} selected:`
        : 'Bulk action on current filter (previewed first):';

    const bulkBar = el(
      'div',
      { class: 'card row-gap wrap' },
      el('span', { class: 'muted-sm' }, scopeText),
      el('button', { type: 'button', class: 'btn btn-xs btn-secondary', onClick: () => void runBulkAccountAction('enable') }, 'Preview Enable'),
      el('button', { type: 'button', class: 'btn btn-xs btn-secondary', onClick: () => void runBulkAccountAction('disable') }, 'Preview Disable'),
      el('button', { type: 'button', class: 'btn btn-xs btn-secondary', onClick: () => void runBulkAccountAction('set_priority', true) }, 'Preview +Priority'),
      el('button', { type: 'button', class: 'btn btn-xs btn-danger', onClick: () => void runBulkAccountAction('delete') }, 'Preview Delete')
    );

    const allChecked = accounts.length > 0 && accounts.every((a) => selectedAccountIds.has(a.id));
    const selectAllCb = el('input', {
      type: 'checkbox',
      checked: allChecked,
      'aria-label': 'Select all visible accounts',
      onChange: () => {
        if (selectAllCb.checked) {
          for (const a of accounts) selectedAccountIds.add(a.id);
        } else {
          selectedAccountIds.clear();
        }
        renderShell();
      },
    }) as HTMLInputElement;

    const table = el(
      'table',
      { class: 'data-table' },
      el(
        'thead',
        null,
        el(
          'tr',
          null,
          el('th', null, selectAllCb),
          el('th', null, 'ID'),
          el('th', null, 'Name'),
          el('th', null, 'IP'),
          el('th', { class: 'num' }, 'Played'),
          el('th', { class: 'num' }, 'Rating'),
          el('th', null, 'Flags'),
          el('th', null, 'Created')
        )
      ),
      el(
        'tbody',
        null,
        ...accounts.map((a) => {
          const cb = el('input', {
            type: 'checkbox',
            checked: selectedAccountIds.has(a.id),
            'aria-label': `Select ${a.name}`,
            onChange: () => {
              if (cb.checked) selectedAccountIds.add(a.id);
              else selectedAccountIds.delete(a.id);
              renderShell();
            },
          }) as HTMLInputElement;

          return el(
            'tr',
            null,
            el('td', null, cb),
            el('td', { class: 'mono muted-xs' }, String(a.id)),
            el('td', null, el('strong', null, a.name)),
            el('td', { class: 'mono muted-xs' }, a.ip || '—'),
            el('td', { class: 'num mono' }, String(a.played)),
            el('td', { class: 'num mono' }, String(Math.round(a.rating))),
            el(
              'td',
              null,
              el(
                'div',
                { class: 'row-gap-xs' },
                a.disabled ? el('span', { class: 'badge badge-danger' }, 'Disabled') : el('span', { class: 'badge badge-open' }, 'Active'),
                a.priority ? el('span', { class: 'badge badge-accent' }, 'Priority') : null
              )
            ),
            el('td', { class: 'muted-xs' }, formatRelativeTime(a.created_at))
          );
        })
      )
    );

    panel.append(
      filterForm,
      bulkBar,
      el('div', { class: 'card' }, accounts.length ? el('div', { class: 'table-wrap' }, table) : el('p', { class: 'muted-sm' }, 'No matching accounts.'))
    );
  }

  // ---- 4. Addresses & Blocks ----

  function renderAddressesAndBlocks(panel: HTMLElement): void {
    const cidrIn = el('input', { type: 'text', class: 'input input-sm mono', required: true, placeholder: 'IP or CIDR (e.g. 203.0.113.0/24)' }) as HTMLInputElement;
    const reasonIn = el('input', { type: 'text', class: 'input input-sm', placeholder: 'Reason (optional)' }) as HTMLInputElement;
    const expHrsIn = el('input', { type: 'number', class: 'input input-sm mono', placeholder: 'Expiry hrs', min: '1', style: { width: '105px' } }) as HTMLInputElement;

    const addBlockForm = el(
      'form',
      { class: 'card stack-sm' },
      el('h2', null, 'Block IP / CIDR'),
      el(
        'div',
        { class: 'row-gap wrap' },
        cidrIn,
        reasonIn,
        expHrsIn,
        el('button', { type: 'submit', class: 'btn btn-danger btn-sm' }, 'Add block')
      )
    );

    addBlockForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const hrs = Number(expHrsIn.value);
        const expires_at = hrs > 0 ? Math.floor(Date.now() / 1000) + hrs * 3600 : null;
        await api.admin.createBlock({
          cidr: cidrIn.value.trim(),
          reason: reasonIn.value.trim() || undefined,
          expires_at,
        });
        toast(`Blocked ${cidrIn.value.trim()}`, 'success');
        await loadAll();
        renderShell();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Block failed', 'error');
      }
    });

    // Block all non-participating with dry-run preview
    const windowSel = el(
      'select',
      { class: 'select select-sm' },
      el('option', { value: '3600' }, 'Seen in last 1 hour'),
      el('option', { value: '21600' }, 'Seen in last 6 hours'),
      el('option', { value: '86400' }, 'Seen in last 24 hours'),
      el('option', { value: '604800' }, 'Seen in last 7 days')
    ) as HTMLSelectElement;

    const blockNonPartBtn = el(
      'button',
      {
        type: 'button',
        class: 'btn btn-danger btn-sm',
        onClick: async () => {
          const seen_within_s = Number(windowSel.value);
          let preview: DryRunResponse;
          try {
            preview = await api.admin.bulkBlocks({ non_participating: true, seen_within_s, dry_run: true });
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Preview failed', 'error');
            return;
          }
          if (preview.count === 0) {
            toast('No non-participating blockable addresses in that window.', 'info');
            return;
          }
          const ok = await showDialog({
            title: `Block ${preview.count} non-participating address(es)?`,
            body: el(
              'div',
              { class: 'stack-sm' },
              el('p', null, `Dry run matched ${preview.count} non-participating address(es) (your own admin IP and allowlisted ranges are protected).`),
              el(
                'ul',
                { class: 'preview-list mono' },
                ...preview.sample.map((s) => el('li', null, String(s)))
              )
            ),
            confirmLabel: `Block ${preview.count} address(es) for 24h`,
            danger: true,
          });
          if (!ok) return;
          try {
            const applied = await api.admin.bulkBlocks({ non_participating: true, seen_within_s, dry_run: false });
            toast(`Blocked ${applied.count} non-participating address(es)`, 'success');
            await loadAll();
            renderShell();
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Bulk block failed', 'error');
          }
        },
      },
      'Block all non-participating (Preview)'
    );

    const bulkBlockCard = el(
      'div',
      { class: 'card row-gap wrap' },
      el('strong', null, 'Abuse Mitigation:'),
      windowSel,
      blockNonPartBtn
    );

    // Active blocks table
    const blocksTable = el(
      'table',
      { class: 'data-table' },
      el(
        'thead',
        null,
        el('tr', null, el('th', null, 'CIDR'), el('th', null, 'Reason'), el('th', null, 'Expires'), el('th', { class: 'num' }, 'Action'))
      ),
      el(
        'tbody',
        null,
        ...blocks.map((b) =>
          el(
            'tr',
            null,
            el('td', { class: 'mono' }, b.cidr),
            el('td', null, b.reason || '—'),
            el('td', { class: 'muted-xs' }, b.expires_at ? formatTimestamp(b.expires_at) : 'Permanent'),
            el(
              'td',
              { class: 'num' },
              el(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-xs btn-ghost',
                  onClick: async () => {
                    try {
                      await api.admin.deleteBlock(b.cidr);
                      toast(`Unblocked ${b.cidr}`, 'info');
                      await loadAll();
                      renderShell();
                    } catch (err) {
                      toast(err instanceof Error ? err.message : 'Unblock failed', 'error');
                    }
                  },
                },
                'Unblock'
              )
            )
          )
        )
      )
    );

    // Addresses table with Participating flag
    const addrTable = el(
      'table',
      { class: 'data-table' },
      el(
        'thead',
        null,
        el(
          'tr',
          null,
          el('th', null, 'IP Address'),
          el('th', { class: 'num' }, 'Requests'),
          el('th', { class: 'num' }, 'Accounts'),
          el('th', { class: 'num' }, 'Matches'),
          el('th', null, 'Participating'),
          el('th', null, 'Last Seen'),
          el('th', { class: 'num' }, 'Action')
        )
      ),
      el(
        'tbody',
        null,
        ...addresses.map((a) => {
          const part = Boolean(a.participating);
          const played = (a as unknown as { played?: number }).played ?? a.matches_played ?? a.matches ?? 0;
          return el(
            'tr',
            null,
            el('td', { class: 'mono' }, a.ip),
            el('td', { class: 'num mono' }, String(a.requests ?? 0)),
            el('td', { class: 'num mono' }, String(a.accounts ?? 0)),
            el('td', { class: 'num mono' }, String(played)),
            el('td', null, part ? el('span', { class: 'badge badge-open' }, 'Yes') : el('span', { class: 'badge badge-muted' }, 'No')),
            el('td', { class: 'muted-xs' }, formatRelativeTime(a.last_seen)),
            el(
              'td',
              { class: 'num' },
              el(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-xs btn-danger',
                  onClick: async () => {
                    const ok = await showDialog({
                      title: `Block ${a.ip}?`,
                      body: 'Requests from this address will be rejected with 403.',
                      confirmLabel: 'Block IP',
                      danger: true,
                    });
                    if (!ok) return;
                    try {
                      await api.admin.createBlock({ cidr: a.ip, reason: 'Blocked from Addresses table' });
                      toast(`Blocked ${a.ip}`, 'success');
                      await loadAll();
                      renderShell();
                    } catch (err) {
                      toast(err instanceof Error ? err.message : 'Block failed', 'error');
                    }
                  },
                },
                'Block'
              )
            )
          );
        })
      )
    );

    panel.append(
      addBlockForm,
      bulkBlockCard,
      el('div', { class: 'card stack-sm' }, el('h2', null, `Active Blocks (${blocks.length})`), blocks.length ? el('div', { class: 'table-wrap' }, blocksTable) : el('p', { class: 'muted-sm' }, 'No active blocks.')),
      el('div', { class: 'card stack-sm' }, el('h2', null, `Seen Addresses (${addresses.length})`), addresses.length ? el('div', { class: 'table-wrap' }, addrTable) : el('p', { class: 'muted-sm' }, 'No addresses recorded yet.'))
    );
  }

  // ---- 5. Games ----

  function renderGames(panel: HTMLElement): void {
    const table = el(
      'table',
      { class: 'data-table' },
      el(
        'thead',
        null,
        el('tr', null, el('th', null, 'ID'), el('th', null, 'Status'), el('th', null, 'Map'), el('th', null, 'Seats'), el('th', null, 'Created'), el('th', { class: 'num' }, 'Actions'))
      ),
      el(
        'tbody',
        null,
        ...games.map((g) =>
          el(
            'tr',
            null,
            el('td', { class: 'mono muted-xs' }, g.id),
            el('td', null, el('span', { class: `badge badge-${g.status}` }, g.status.toUpperCase())),
            el('td', null, g.map),
            el('td', null, `${g.seats.length}/${g.players}`),
            el('td', { class: 'muted-xs' }, formatRelativeTime(g.created_at)),
            el(
              'td',
              { class: 'num' },
              el(
                'div',
                { class: 'row-gap-xs justify-end' },
                g.status === 'running' || g.status === 'finished'
                  ? el(
                      'button',
                      {
                        type: 'button',
                        class: 'btn btn-xs btn-secondary',
                        onClick: () => navigate(`/matches/${encodeURIComponent(g.match_id ?? g.id)}`),
                      },
                      'Watch'
                    )
                  : null,
                g.status === 'open' || g.status === 'queued' || g.status === 'running'
                  ? el(
                      'button',
                      {
                        type: 'button',
                        class: 'btn btn-xs btn-danger',
                        onClick: async () => {
                          const ok = await showDialog({
                            title: `Cancel game "${g.id}"?`,
                            body: 'This voids the game and stops its worker if running.',
                            confirmLabel: 'Cancel game',
                            danger: true,
                          });
                          if (!ok) return;
                          try {
                            await api.admin.cancelGame(g.id);
                            toast('Game cancelled', 'info');
                            await loadAll();
                            renderShell();
                          } catch (err) {
                            toast(err instanceof Error ? err.message : 'Cancel failed', 'error');
                          }
                        },
                      },
                      'Cancel'
                    )
                  : null
              )
            )
          )
        )
      )
    );
    panel.appendChild(
      el('div', { class: 'card' }, games.length ? el('div', { class: 'table-wrap' }, table) : el('p', { class: 'muted-sm' }, 'No games found.'))
    );
  }

  // ---- 6. Step-Up & Limits Settings ----

  function renderSettings(panel: HTMLElement): void {
    const numField = (label: string, val: number, min = 1, max = 10000) => {
      const inp = el('input', { type: 'number', class: 'input mono', value: String(val), min: String(min), max: String(max) }) as HTMLInputElement;
      return { inp, wrap: el('label', { class: 'field-label' }, label, inp) };
    };

    const autoStepCb = el('input', { type: 'checkbox', checked: settings.auto_step_up }) as HTMLInputElement;
    const ladderCb = el('input', { type: 'checkbox', checked: settings.ladder }) as HTMLInputElement;
    const partCb = el('input', { type: 'checkbox', checked: settings.participants_only }) as HTMLInputElement;

    const powTh = numField('PoW step-up threshold (signups/min)', settings.pow_threshold);
    const invTh = numField('Invite step-up threshold (signups/min)', settings.invite_threshold);
    const sigLim = numField('Signup limit / min / subnet', settings.signup_limit);
    const apiLim = numField('API limit / min / subnet', settings.api_limit);
    const testLim = numField('Test & upload limit / min / subnet', settings.test_limit);
    const sockLim = numField('Concurrent sockets / subnet', settings.socket_limit);
    const maxM = numField('Max simultaneous matches (1–8)', settings.max_matches, 1, 8);
    const cpuT = numField('CPU target for fast ladder matches (%, 20–90)', settings.cpu_target ?? 65, 20, 90);
    const expD = numField('Account/replay expiry (days)', settings.expire_days, 1, 3650);

    const form = el(
      'form',
      { class: 'card stack-sm' },
      el('h2', null, 'Step-Up & Rate Limit Settings'),
      el('label', { class: 'check-row' }, autoStepCb, 'Automatic signup step-up on traffic spikes'),
      el('label', { class: 'check-row' }, ladderCb, 'Automatic ladder matches enabled'),
      el('label', { class: 'check-row' }, partCb, 'Participants-only lockdown mode'),
      el('div', { class: 'form-grid-2' }, powTh.wrap, invTh.wrap, sigLim.wrap, apiLim.wrap, testLim.wrap, sockLim.wrap, maxM.wrap, cpuT.wrap, expD.wrap),
      el('div', { class: 'row-gap' }, el('button', { type: 'submit', class: 'btn btn-primary' }, 'Save settings'))
    );

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const updated = await api.admin.putSettings({
          auto_step_up: autoStepCb.checked,
          ladder: ladderCb.checked,
          participants_only: partCb.checked,
          pow_threshold: Number(powTh.inp.value),
          invite_threshold: Number(invTh.inp.value),
          signup_limit: Number(sigLim.inp.value),
          api_limit: Number(apiLim.inp.value),
          test_limit: Number(testLim.inp.value),
          socket_limit: Number(sockLim.inp.value),
          max_matches: Number(maxM.inp.value),
          cpu_target: Number(cpuT.inp.value),
          expire_days: Number(expD.inp.value),
        });
        settings = { ...settings, ...updated };
        toast('Settings saved', 'success');
        renderShell();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not save settings', 'error');
      }
    });

    panel.appendChild(form);
  }

  // ---- 7. Audit Log ----

  function renderAudit(panel: HTMLElement): void {
    const table = el(
      'table',
      { class: 'data-table' },
      el(
        'thead',
        null,
        el('tr', null, el('th', null, 'Time'), el('th', null, 'Actor IP'), el('th', null, 'Action'), el('th', null, 'Details'))
      ),
      el(
        'tbody',
        null,
        ...audit.map((entry) => {
          const ts = entry.at ?? entry.ts ?? entry.created_at;
          const ip = (entry as unknown as { ip?: string }).ip ?? entry.actor ?? '—';
          const detail = entry.detail ?? (entry.details ? JSON.stringify(entry.details) : '—');
          return el(
            'tr',
            null,
            el('td', { class: 'muted-xs mono' }, formatTimestamp(ts)),
            el('td', { class: 'mono muted-xs' }, ip),
            el('td', null, el('strong', { class: 'mono' }, entry.action)),
            el('td', { class: 'mono muted-xs audit-detail' }, detail)
          );
        })
      )
    );
    panel.appendChild(
      el('div', { class: 'card' }, audit.length ? el('div', { class: 'table-wrap' }, table) : el('p', { class: 'muted-sm' }, 'No audit entries yet.'))
    );
  }

  // Initial session probe
  void loadAll().then(() => {
    if (!disposed) renderShell();
  });

  return {
    root,
    dispose: () => {
      disposed = true;
    },
  };
}
