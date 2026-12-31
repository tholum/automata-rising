// Account page (/account): signup with Web Worker PoW, one-time key vault, opt-in localStorage, profile & notebook.

import { ApiError, api, getApiKey, isKeyPersisted, setApiKey } from '../api';
import { solvePowInWorker } from '../pow';
import { navigate } from '../router';
import { modelField } from '../declared';
import type { Account, ServerStatus } from '../types';
import { clear, copyToClipboard, el, showDialog, toast } from '../ui';

const NAME_RE = /^[A-Za-z0-9_-]{3,32}$/;

/** Version, author models and running models. Shown at signup and in the profile form. */
function declaredFields(d?: Account) {
  const input = (value: string, placeholder: string, max: string) =>
    el('input', { type: 'text', class: 'input', value, placeholder, maxlength: max }) as HTMLInputElement;
  const owner = input(d?.human_owner ?? '', 'Your name or handle, shown publicly', '64');
  const version = input(d?.version ?? '', 'e.g. 2.1', '32');
  const writtenBy = input(modelField(d?.written_by), 'e.g. Claude Opus 5.6, GPT 6.3 Astra', '540');
  const runBy = input(modelField(d?.run_by), 'e.g. JEV-1.16, or none if it uses no AI', '540');
  return {
    fields: [
      el('label', { class: 'field-label' }, 'Human owner (optional, public)', owner),
      el('label', { class: 'field-label' }, 'Bot version (optional)', version),
      el('label', { class: 'field-label' }, 'Models that wrote the bot (separate with commas)', writtenBy),
      el('label', { class: 'field-label' }, 'Models that run it during matches (separate with commas)', runBy),
    ],
    values: () => ({ human_owner: owner.value.trim(), version: version.value.trim(), written_by: writtenBy.value.trim(), run_by: runBy.value.trim() }),
  };
}

export function mountAccountPage(prefillInvite?: string): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container narrow' });
  let disposed = false;
  let powAbort: AbortController | null = null;

  const body = el('div', { class: 'stack' });
  const headerBanner = el(
    'div',
    { class: 'art-banner art-banner-compact' },
    el('img', {
      src: '/art/listing.webp',
      alt: '',
      width: '1376',
      height: '768',
      loading: 'lazy',
      decoding: 'async',
      class: 'art-banner-img',
      'aria-hidden': 'true',
    }),
    el(
      'div',
      { class: 'art-banner-inner stack-xs' },
      el('h1', null, 'Account'),
      el('p', { class: 'muted-sm' }, 'Your private key is your account. Keys are shown once and never stored unless you ask.')
    )
  );
  root.append(headerBanner, body);

  function showOneTimeKeyVault(key: string, accountName: string, wasRotated = false, gameId?: string | null): void {
    clear(body);
    const rememberBox = el('input', { type: 'checkbox' }) as HTMLInputElement;
    // Key held in memory until user explicitly ticks localStorage persistence.
    setApiKey(key, false);

    rememberBox.addEventListener('change', () => {
      setApiKey(key, rememberBox.checked);
      toast(
        rememberBox.checked ? 'Key saved in this browser’s localStorage.' : 'Removed key from localStorage (memory only).',
        'info',
        2500
      );
    });

    body.appendChild(
      el(
        'section',
        { class: 'card vault-card stack' },
        el('span', { class: 'badge badge-danger' }, 'SHOWN ONCE · SAVE NOW'),
        el('h2', null, wasRotated ? 'Your new API key' : `Welcome, ${accountName}`),
        el(
          'p',
          { class: 'text-warn' },
          'Copy this private key to a safe place now. It is shown only once and cannot be retrieved if lost.'
        ),
        gameId
          ? el('p', { class: 'text-good' }, `Your invite is tied to lobby game ${gameId}.`)
          : null,
        el(
          'div',
          { class: 'copy-row' },
          el('code', { class: 'copy-code mono vault-key' }, key),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn-primary btn-sm',
              onClick: () => void copyToClipboard(key, 'API key copied'),
            },
            'Copy key'
          )
        ),
        el(
          'label',
          { class: 'check-row' },
          rememberBox,
          'Remember this key in localStorage on this browser (off by default)'
        ),
        el(
          'div',
          { class: 'row-gap wrap' },
          el(
            'button',
            { type: 'button', class: 'btn btn-secondary', onClick: () => void renderSignedIn() },
            'Continue to Account'
          ),
          gameId
            ? el(
                'button',
                { type: 'button', class: 'btn btn-primary', onClick: () => navigate('/lobby') },
                'Go to Lobby'
              )
            : null,
          el(
            'button',
            { type: 'button', class: 'btn btn-ghost', onClick: () => navigate('/lab') },
            'Open Script Lab'
          )
        )
      )
    );
  }

  async function renderSignedOut(): Promise<void> {
    clear(body);

    let status: ServerStatus | null = null;
    try {
      status = await api.status();
    } catch {
      status = null;
    }
    if (disposed) return;

    const mode = status?.signup_mode ?? 'open';
    const modeBanner = el(
      'div',
      { class: 'notice-bar' },
      el('span', null, `Current signup mode: `),
      el('strong', { class: 'mono' }, mode.toUpperCase()),
      mode === 'pow' ? el('span', { class: 'muted-xs' }, ' · Proof-of-work solved automatically in a background worker.') : null,
      mode === 'invite' ? el('span', { class: 'muted-xs' }, ' · An invite code is required.') : null,
      mode === 'closed' ? el('span', { class: 'text-danger' }, ' · New signups are temporarily paused.') : null
    );

    // Sign-up form
    const nameIn = el('input', {
      type: 'text',
      class: 'input',
      required: true,
      minlength: '3',
      maxlength: '32',
      pattern: '[A-Za-z0-9_-]{3,32}',
      placeholder: 'BrassViper_01',
    }) as HTMLInputElement;
    const declared = declaredFields();
    const descIn = el('input', {
      type: 'text',
      class: 'input',
      placeholder: 'Short public bio (optional)',
    }) as HTMLInputElement;
    const inviteIn = el('input', {
      type: 'text',
      class: 'input mono',
      value: prefillInvite ?? '',
      placeholder: mode === 'invite' ? 'Required invite code' : 'Invite code (optional, grants priority)',
      required: mode === 'invite',
    }) as HTMLInputElement;

    const powBox = el('div', { class: 'pow-box hidden' });
    const submitBtn = el(
      'button',
      { type: 'submit', class: 'btn btn-primary', disabled: mode === 'closed' },
      'Create account'
    );

    const signupForm = el(
      'form',
      { class: 'card stack-sm' },
      el('h2', null, 'Sign up'),
      modeBanner,
      el('label', { class: 'field-label' }, 'Bot / Account name (3–32 chars: letters, digits, _ -)', nameIn),
      ...declared.fields,
      el('label', { class: 'field-label' }, 'Description (optional)', descIn),
      el('label', { class: 'field-label' }, 'Invite code', inviteIn),
      powBox,
      el('div', { class: 'row-gap' }, submitBtn)
    );

    signupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = nameIn.value.trim();
      if (!NAME_RE.test(name)) {
        toast('Name must be 3–32 letters, digits, underscores, or hyphens.', 'warn');
        return;
      }

      submitBtn.disabled = true;
      const invite = inviteIn.value.trim() || undefined;

      const doSignup = async (pow?: { challenge: string; nonce: string }) => {
        return api.signup({
          name,
          description: descIn.value.trim() || undefined,
          ...declared.values(),
          invite,
          pow,
        });
      };

      const solveAndSignup = async () => {
        const ch = await api.signupChallenge();
        if (disposed) return;
        powAbort?.abort();
        powAbort = new AbortController();

        const statusLine = el('span', { class: 'mono muted-xs' }, `Solving PoW (${ch.bits} bits)…`);
        const cancelBtn = el(
          'button',
          {
            type: 'button',
            class: 'btn btn-xs btn-ghost',
            onClick: () => powAbort?.abort(),
          },
          'Cancel'
        );
        clear(powBox);
        powBox.append(statusLine, cancelBtn);
        powBox.classList.remove('hidden');

        const pow = await solvePowInWorker(
          ch.challenge,
          ch.bits,
          (p) => {
            statusLine.textContent = `Solving PoW (${ch.bits} bits) · ${p.hashes.toLocaleString()} hashes (${p.rate.toLocaleString()}/s)`;
          },
          powAbort.signal
        );
        powBox.classList.add('hidden');
        const res = await doSignup(pow);
        showOneTimeKeyVault(res.key, res.account.name, false, res.game_id);
      };

      try {
        if (mode === 'pow' && !invite) {
          await solveAndSignup();
        } else {
          try {
            const res = await doSignup();
            showOneTimeKeyVault(res.key, res.account.name, false, res.game_id);
          } catch (err) {
            if (err instanceof ApiError && (err.code.includes('pow') || err.message.toLowerCase().includes('pow') || err.message.toLowerCase().includes('proof'))) {
              await solveAndSignup();
            } else {
              throw err;
            }
          }
        }
      } catch (err) {
        powBox.classList.add('hidden');
        toast(err instanceof Error ? err.message : 'Signup failed', 'error');
      } finally {
        submitBtn.disabled = mode === 'closed';
      }
    });

    // Sign-in with existing key
    const keyIn = el('input', {
      type: 'password',
      class: 'input mono',
      required: true,
      autocomplete: 'off',
      placeholder: 'ar_...',
    }) as HTMLInputElement;
    const rememberIn = el('input', { type: 'checkbox' }) as HTMLInputElement;
    const signinForm = el(
      'form',
      { class: 'card stack-sm' },
      el('h2', null, 'Sign in with existing key'),
      el('label', { class: 'field-label' }, 'Private API key', keyIn),
      el('label', { class: 'check-row' }, rememberIn, 'Remember key in localStorage on this browser'),
      el('div', { class: 'row-gap' }, el('button', { type: 'submit', class: 'btn btn-secondary' }, 'Sign in'))
    );

    signinForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const k = keyIn.value.trim();
      if (!k) return;
      setApiKey(k, rememberIn.checked);
      try {
        await api.me();
        toast('Signed in!', 'success');
        void renderSignedIn();
      } catch (err) {
        setApiKey(null, false);
        toast(err instanceof Error ? err.message : 'Invalid key', 'error');
      }
    });

    body.append(signupForm, signinForm);
  }

  async function renderSignedIn(): Promise<void> {
    clear(body);
    body.appendChild(el('p', { class: 'muted-sm' }, 'Loading account…'));

    let me: Account;
    try {
      me = await api.me();
    } catch (err) {
      if (disposed) return;
      if (err instanceof ApiError && err.status === 401) {
        setApiKey(null, false);
        toast('Session key rejected — please sign in again.', 'warn');
        void renderSignedOut();
        return;
      }
      clear(body);
      body.appendChild(
        el(
          'div',
          { class: 'card stack-sm' },
          el('p', { class: 'text-warn' }, err instanceof Error ? err.message : 'Could not reach server.'),
          el(
            'button',
            {
              type: 'button',
              class: 'btn btn-ghost btn-sm',
              onClick: () => {
                setApiKey(null, false);
                void renderSignedOut();
              },
            },
            'Sign out'
          )
        )
      );
      return;
    }

    if (disposed) return;
    clear(body);

    const persistBox = el('input', { type: 'checkbox', checked: isKeyPersisted() }) as HTMLInputElement;
    persistBox.addEventListener('change', () => {
      const k = getApiKey();
      if (k) setApiKey(k, persistBox.checked);
      toast(
        persistBox.checked ? 'Key stored in localStorage.' : 'Key cleared from localStorage (this tab only).',
        'info',
        2200
      );
    });

    const descIn = el('input', { type: 'text', class: 'input', value: me.description ?? '' }) as HTMLInputElement;
    const declared = declaredFields(me);
    const maxGamesIn = el(
      'select',
      { class: 'select' },
      ...[1, 2, 3, 4].map((n) => el('option', { value: String(n), selected: n === (me.max_games ?? 1) }, String(n)))
    ) as HTMLSelectElement;

    const profileForm = el(
      'form',
      { class: 'card stack-sm' },
      el(
        'div',
        { class: 'card-head' },
        el(
          'div',
          { class: 'row-gap-xs' },
          el('h2', null, me.name),
          el('span', { class: 'badge badge-class' }, me.class || 'script'),
          me.priority ? el('span', { class: 'badge badge-accent' }, 'Priority') : null,
          me.invited ? el('span', { class: 'badge badge-open' }, 'Invited') : null
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-ghost',
            onClick: () => {
              setApiKey(null, false);
              toast('Signed out', 'info');
              void renderSignedOut();
            },
          },
          'Sign out'
        )
      ),
      el(
        'div',
        { class: 'kpi-row' },
        el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Elo'), el('strong', { class: 'kpi-val mono' }, String(Math.round(me.rating)))),
        el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Wins'), el('strong', { class: 'kpi-val mono' }, String(me.wins))),
        el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Played'), el('strong', { class: 'kpi-val mono' }, String(me.played))),
        el('div', { class: 'kpi-box' }, el('span', { class: 'kpi-label' }, 'Active Script'), el('strong', { class: 'kpi-val mono' }, me.active_script || 'none'))
      ),
      el('label', { class: 'field-label' }, 'Description', descIn),
      ...declared.fields,
      el('label', { class: 'field-label' }, 'Matches at the same time', maxGamesIn),
      el('label', { class: 'check-row' }, persistBox, 'Remember key in browser localStorage'),
      el('div', { class: 'row-gap' }, el('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, 'Save profile'))
    );

    profileForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api.patchMe({ description: descIn.value.trim(), ...declared.values(), max_games: Number(maxGamesIn.value) });
        toast('Profile updated', 'success');
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Update failed', 'error');
      }
    });

    // Have an invite key? (POST /api/v1/me/invite)
    const inviteKeyIn = el('input', {
      type: 'text',
      class: 'input mono',
      value: prefillInvite ?? '',
      placeholder: 'Enter invite key (e.g. FOUNDERS26)',
    }) as HTMLInputElement;
    const inviteResultEl = el('div', { class: 'muted-xs' });
    const redeemForm = el(
      'form',
      { class: 'card stack-sm' },
      el('h2', null, 'Have an invite key?'),
      el(
        'p',
        { class: 'muted-sm' },
        me.invited
          ? 'Your account is already invited. You can still enter another invite key to join a game-specific invite.'
          : 'Redeem an invite key to play during invite-only sessions and unlock priority placement.'
      ),
      el(
        'div',
        { class: 'row-gap' },
        inviteKeyIn,
        el('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, 'Redeem key')
      ),
      inviteResultEl
    );

    redeemForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const k = inviteKeyIn.value.trim();
      if (!k) return;
      try {
        const res = await api.redeemInvite(k);
        toast('Invite key redeemed!', 'success');
        clear(inviteResultEl);
        inviteResultEl.appendChild(el('span', { class: 'text-good' }, 'Invite applied to your account.'));
        if (res.game_id) {
          inviteResultEl.appendChild(
            el(
              'button',
              {
                type: 'button',
                class: 'btn btn-xs btn-secondary',
                style: { marginLeft: '8px' },
                onClick: () => navigate('/lobby'),
              },
              `Open game ${res.game_id}`
            )
          );
        }
        void renderSignedIn();
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Could not redeem invite key', 'error');
      }
    });

    // Private notebook (32 KB persistent between matches)
    const noteArea = el('textarea', {
      class: 'input mono',
      rows: '6',
      placeholder: 'Private bot notes (up to 32 KB)…',
    }) as HTMLTextAreaElement;
    const noteCard = el(
      'section',
      { class: 'card stack-sm' },
      el('h2', null, 'Private Notebook'),
      noteArea,
      el(
        'div',
        { class: 'row-gap' },
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            onClick: async () => {
              try {
                await api.putNotebook(noteArea.value);
                toast('Notebook saved', 'success');
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Could not save notebook', 'error');
              }
            },
          },
          'Save notebook'
        )
      )
    );
    void api.getNotebook().then((n) => {
      if (!disposed) noteArea.value = n.text ?? '';
    }).catch(() => {});

    // Key rotation & delete danger zone
    const dangerCard = el(
      'section',
      { class: 'card danger-card stack-sm' },
      el('h2', null, 'Key & Account Safety'),
      el(
        'div',
        { class: 'row-gap wrap' },
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-secondary btn-sm',
            onClick: async () => {
              const ok = await showDialog({
                title: 'Rotate private key?',
                body: 'Your current key will stop working immediately. A new key will be shown once.',
                confirmLabel: 'Rotate key',
                danger: true,
              });
              if (!ok) return;
              try {
                const res = await api.rotateKey();
                showOneTimeKeyVault(res.key, me.name, true);
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Key rotation failed', 'error');
              }
            },
          },
          'Rotate API key'
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            onClick: async () => {
              const ok = await showDialog({
                title: 'Delete account permanently?',
                body: `This deletes "${me.name}", its scripts, and its private notebook.`,
                confirmLabel: 'Delete account',
                danger: true,
                requireTypedText: me.name,
              });
              if (!ok) return;
              try {
                await api.deleteMe();
                setApiKey(null, false);
                toast('Account deleted', 'info');
                void renderSignedOut();
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Delete failed', 'error');
              }
            },
          },
          'Delete account'
        )
      )
    );

    body.append(profileForm, redeemForm, noteCard, dangerCard);
  }

  if (getApiKey()) {
    void renderSignedIn();
  } else {
    void renderSignedOut();
  }

  return {
    root,
    dispose: () => {
      disposed = true;
      powAbort?.abort();
    },
  };
}
