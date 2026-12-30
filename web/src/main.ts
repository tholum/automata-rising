// Main entry point: navigation bar, announcement banner, SPA router, lazy page mounting.

import './styles.css';
import { api, getApiKey, onAuthChange } from './api';
import { ArenaView, type ArenaSource } from './arena/arenaView';
import { mountAccountPage } from './pages/account';
import { mountHomePage } from './pages/home';
import { mountInvitePage } from './pages/invite';
import { mountLabPage } from './pages/lab';
import { mountLadderPage } from './pages/ladder';
import { mountLobbyPage } from './pages/lobby';
import { mountProfilePage } from './pages/profile';
import { mountReplaysPage } from './pages/replays';
import { currentRoute, initRouter, navigate, navLink, onRoute, type RouteMatch } from './router';
import { clear, el } from './ui';

const app = document.getElementById('app')!;

const inviteOnlyEl = el('div', { class: 'invite-only-bar hidden', role: 'status' }, 'Invite only right now — use an invite link or enter an invite key on Account to play.');
const announcementEl = el('div', { class: 'announcement-bar hidden', role: 'status' });
const navLinksWrap = el('nav', { class: 'nav-links', 'aria-label': 'Primary navigation' });
const mobileMenuBtn = el(
  'button',
  {
    type: 'button',
    class: 'nav-menu-btn',
    'aria-label': 'Toggle navigation menu',
    'aria-expanded': 'false',
    onClick: () => {
      const open = headerEl.classList.toggle('nav-open');
      mobileMenuBtn.setAttribute('aria-expanded', String(open));
    },
  },
  'Menu'
);

const brandLink = navLink('/', '', 'brand');
const logoImg = el('img', {
  src: '/art/logo.webp',
  alt: '',
  width: '28',
  height: '28',
  decoding: 'async',
  class: 'brand-logo',
  'aria-hidden': 'true',
});
brandLink.append(logoImg, el('span', null, 'AutomataRising'));

const headerEl = el(
  'header',
  { class: 'site-header' },
  el(
    'div',
    { class: 'header-inner' },
    brandLink,
    mobileMenuBtn,
    navLinksWrap
  )
);

const mainEl = el('main', { id: 'main-content', class: 'site-main' });

app.append(inviteOnlyEl, announcementEl, headerEl, mainEl);

const NAV_ITEMS: Array<{ href: string; label: string; page: RouteMatch['page'] }> = [
  { href: '/arena', label: 'Arena', page: 'arena' },
  { href: '/lobby', label: 'Lobby', page: 'lobby' },
  { href: '/ladder', label: 'Ladder', page: 'ladder' },
  { href: '/replays', label: 'Replays', page: 'replays' },
  { href: '/lab', label: 'Lab', page: 'lab' },
  { href: '/account', label: 'Account', page: 'account' },
  { href: '/admin', label: 'Admin', page: 'admin' },
];

function renderNav(activePage: RouteMatch['page']): void {
  clear(navLinksWrap);
  const signedIn = Boolean(getApiKey());
  for (const item of NAV_ITEMS) {
    const label = item.page === 'account' && signedIn ? 'Account ●' : item.label;
    const link = navLink(item.href, label, `nav-link${item.page === activePage ? ' nav-active' : ''}`);
    link.addEventListener('click', () => {
      headerEl.classList.remove('nav-open');
      mobileMenuBtn.setAttribute('aria-expanded', 'false');
    });
    navLinksWrap.appendChild(link);
  }
}

function updateAnnouncement(text?: string | null): void {
  if (text && text.trim()) {
    announcementEl.textContent = text.trim();
    announcementEl.classList.remove('hidden');
  } else {
    announcementEl.textContent = '';
    announcementEl.classList.add('hidden');
  }
}

function updateInviteOnlyBanner(signupMode?: string, play?: string): void {
  const show = play === 'invited' || signupMode === 'invite';
  inviteOnlyEl.classList.toggle('hidden', !show);
}

window.addEventListener('ar:announcement', (ev: Event) => {
  updateAnnouncement((ev as CustomEvent<string>).detail);
});

window.addEventListener('ar:site-status', (ev: Event) => {
  const d = (ev as CustomEvent<{ signup_mode?: string; play?: string }>).detail;
  updateInviteOnlyBanner(d?.signup_mode, d?.play);
});

void api.status().then((s) => {
  updateAnnouncement(s.announcement);
  updateInviteOnlyBanner(s.signup_mode, s.play);
}).catch(() => {});

let currentDispose: (() => void) | null = null;
let mountSeq = 0;

async function mountRoute(route: RouteMatch): Promise<void> {
  const seq = ++mountSeq;
  currentDispose?.();
  currentDispose = null;
  clear(mainEl);
  renderNav(route.page);
  document.body.classList.toggle('is-arena', route.page === 'arena');

  if (route.page === 'home') {
    const view = mountHomePage();
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  if (route.page === 'arena') {
    let source: ArenaSource;
    if (route.matchId) {
      // Probe match metadata to see if running (live WS) or finished (replay JSONL)
      let isFinished = false;
      try {
        const meta = await api.matchMeta(route.matchId);
        if (seq !== mountSeq) return;
        isFinished = meta.status === 'finished';
      } catch {
        // Default to live WS (which automatically falls back to replay/demo if closed)
      }
      source = isFinished || route.tick !== undefined
        ? { kind: 'replay', matchId: route.matchId, startTick: route.tick, followSeat: route.seat }
        : { kind: 'live', matchId: route.matchId };
    } else {
      source = { kind: 'demo', config: { map: 'foundry', players: 6, seed: 4207 } };
    }
    const arena = new ArenaView({
      source,
      embedded: false,
      initialTick: route.tick,
      initialSeat: route.seat,
    });
    mainEl.appendChild(arena.root);
    currentDispose = () => arena.dispose();
    return;
  }

  if (route.page === 'lobby') {
    const view = mountLobbyPage();
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  if (route.page === 'ladder') {
    const view = mountLadderPage();
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  if (route.page === 'profile') {
    const view = mountProfilePage(route.name);
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  if (route.page === 'replays') {
    const view = mountReplaysPage();
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  if (route.page === 'lab') {
    const view = mountLabPage();
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  if (route.page === 'account') {
    const view = mountAccountPage(route.invite);
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  if (route.page === 'invite') {
    const view = mountInvitePage(route.code);
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  if (route.page === 'admin') {
    // Lazy-load admin bundle so normal visitors keep initial JS minimal
    const mod = await import('./pages/admin');
    if (seq !== mountSeq) return;
    const view = mod.mountAdminPage();
    mainEl.appendChild(view.root);
    currentDispose = view.dispose;
    return;
  }

  navigate('/', true);
}

initRouter();
onRoute((r) => void mountRoute(r));
onAuthChange(() => renderNav(currentRoute().page));
void mountRoute(currentRoute());
