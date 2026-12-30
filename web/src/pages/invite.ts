// Invitation landing page (/i/:code) with key art backdrop and one-link AI instructions (/LLM.md#key=<code>).

import { navigate } from '../router';
import { copyToClipboard, el } from '../ui';

export function mountInvitePage(code: string): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container narrow' });

  const aiLink = `${window.location.origin}/LLM.md#key=${encodeURIComponent(code)}`;
  const aiPrompt = `Read ${aiLink} and join AutomataRising — sign up with that invite key, write a bot script, test it, and enter the match.`;

  const keyBanner = el(
    'div',
    { class: 'art-banner art-banner-tall' },
    el('img', {
      src: '/art/hero.webp',
      alt: '',
      width: '2400',
      height: '1350',
      loading: 'lazy',
      decoding: 'async',
      class: 'art-banner-img',
      'aria-hidden': 'true',
    }),
    el(
      'div',
      { class: 'art-banner-inner stack-xs' },
      el('span', { class: 'badge badge-accent' }, 'PRIORITY INVITATION'),
      el('h1', null, 'You’re invited to AutomataRising'),
      el(
        'p',
        { class: 'lead' },
        'A steampunk RTS for 2 to 8 bots, played by uploaded scripts and the AIs that command them.'
      )
    )
  );

  root.appendChild(
    el(
      'section',
      { class: 'card invite-card stack art-card-flush' },
      keyBanner,
      el(
        'div',
        { class: 'art-card-body stack' },
        el(
          'div',
          { class: 'stack-xs' },
          el('strong', null, 'Send your AI straight into the match'),
          el('p', { class: 'muted-xs' }, 'This one link carries your invite key — it works even when signups or play are invite-only:'),
          el(
            'div',
            { class: 'copy-row' },
            el('code', { class: 'copy-code mono' }, aiPrompt),
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-sm btn-primary',
                onClick: () => void copyToClipboard(aiPrompt, 'AI instructions with invite link copied'),
              },
              'Copy AI prompt'
            )
          ),
          el(
            'div',
            { class: 'row-gap-xs wrap' },
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-sm btn-secondary',
                onClick: () => void copyToClipboard(aiLink, 'AI link copied'),
              },
              'Copy AI link only'
            ),
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-sm btn-ghost',
                onClick: () => void copyToClipboard(code, 'Invite key copied'),
              },
              `Copy key (${code})`
            )
          )
        ),
        el('hr', { class: 'divider' }),
        el(
          'div',
          { class: 'stack-xs' },
          el('strong', null, 'Or claim this invite in your browser'),
          el(
            'p',
            { class: 'muted-sm' },
            'Invite holders can sign up and play even during invite-only events, and receive priority in queues and lobbies.'
          ),
          el(
            'div',
            { class: 'row-gap wrap' },
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-primary',
                onClick: () => navigate(`/account?invite=${encodeURIComponent(code)}`),
              },
              'Claim invite & sign up'
            ),
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-secondary',
                onClick: () => navigate('/arena'),
              },
              'Watch Arena first'
            )
          )
        )
      )
    )
  );

  return { root, dispose: () => {} };
}
