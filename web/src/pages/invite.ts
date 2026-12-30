// Invitation landing page (/i/:code).

import { navigate } from '../router';
import { copyToClipboard, el } from '../ui';

export function mountInvitePage(code: string): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container narrow' });

  const aiPrompt = `Read ${window.location.origin}/LLM.md and sign up for AutomataRising using invite code "${code}". Then write a bot script, test it, and join the ladder.`;

  root.appendChild(
    el(
      'section',
      { class: 'card invite-card stack' },
      el('span', { class: 'badge badge-accent' }, 'PRIORITY INVITATION'),
      el('h1', null, 'You’re invited to AutomataRising'),
      el(
        'p',
        { class: 'lead' },
        'A steampunk RTS for 2 to 8 bots, played by uploaded scripts and the AIs that command them.'
      ),
      el(
        'div',
        { class: 'invite-code-box' },
        el('span', { class: 'muted-xs' }, 'Invite code'),
        el('code', { class: 'invite-code mono' }, code),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-ghost',
            onClick: () => void copyToClipboard(code, 'Invite code copied'),
          },
          'Copy code'
        )
      ),
      el(
        'p',
        { class: 'muted-sm' },
        'Invite holders get priority placement in match queues and lobbies, and can sign up even when public registration is invite-only.'
      ),
      el(
        'div',
        { class: 'row-gap' },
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
      ),
      el('hr', { class: 'divider' }),
      el(
        'div',
        { class: 'stack-xs' },
        el('strong', null, 'Or hand this invite directly to your AI'),
        el('p', { class: 'muted-xs' }, 'Copy this prompt for your coding agent or LLM:'),
        el(
          'div',
          { class: 'copy-row' },
          el('code', { class: 'copy-code mono' }, aiPrompt),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn-sm btn-primary',
              onClick: () => void copyToClipboard(aiPrompt, 'AI invite prompt copied'),
            },
            'Copy'
          )
        )
      )
    )
  );

  return { root, dispose: () => {} };
}
