// Safe DOM creation helpers, toasts, and in-page modal dialogs.
// Never uses innerHTML with untrusted data, never uses window.alert/prompt/confirm.

export type Child = Node | string | number | false | null | undefined;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, unknown> | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === undefined || val === null || val === false) continue;
      if (key === 'className' || key === 'class') {
        node.className = String(val);
      } else if (key === 'textContent') {
        node.textContent = String(val);
      } else if (key === 'style' && typeof val === 'object') {
        Object.assign(node.style, val);
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val as EventListener);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dk, dv] of Object.entries(val as Record<string, string>)) {
          node.dataset[dk] = dv;
        }
      } else if (val === true) {
        node.setAttribute(key, '');
      } else if (key in node && (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected')) {
        (node as unknown as Record<string, unknown>)[key] = val;
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

export function appendChildren(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      parent.appendChild(document.createTextNode(String(child)));
    } else {
      parent.appendChild(child);
    }
  }
}

export function clear(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function formatTickClock(tick: number): string {
  const totalSec = Math.max(0, Math.floor(tick / 10));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function formatRelativeTime(unixSec?: number | null): string {
  if (!unixSec) return '—';
  const diff = Math.floor(Date.now() / 1000) - unixSec;
  if (diff < 5) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(unixSec * 1000).toLocaleDateString();
}

/** Short local date and time, such as "Dec 31, 2026, 9:05 AM". */
export function formatDateTime(unixSec?: number | null): string {
  if (!unixSec) return '—';
  return new Date(unixSec * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatTimestamp(unixSec?: number | null): string {
  if (!unixSec) return '—';
  return new Date(unixSec * 1000).toLocaleString();
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export async function copyToClipboard(text: string, label = 'Copied to clipboard'): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(label, 'success');
    return true;
  } catch {
    toast('Could not copy automatically — select and copy manually.', 'error');
    return false;
  }
}

// ---- Toasts ----

let toastContainer: HTMLElement | null = null;

function ensureToastContainer(): HTMLElement {
  if (!toastContainer || !document.body.contains(toastContainer)) {
    toastContainer = el('div', {
      class: 'toast-stack',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'false',
    });
    document.body.appendChild(toastContainer);
  }
  return toastContainer;
}

export type ToastKind = 'info' | 'success' | 'warn' | 'error';

export function toast(message: string, kind: ToastKind = 'info', durationMs = 3600): void {
  const stack = ensureToastContainer();
  const item = el(
    'div',
    { class: `toast toast-${kind}` },
    el('span', { class: 'toast-msg' }, message),
    el(
      'button',
      {
        type: 'button',
        class: 'toast-close',
        'aria-label': 'Dismiss notification',
        onClick: () => item.remove(),
      },
      '×'
    )
  );
  stack.appendChild(item);
  window.setTimeout(() => {
    item.classList.add('toast-out');
    window.setTimeout(() => item.remove(), 220);
  }, durationMs);
}

// ---- In-page Modal Dialog ----

export interface DialogOptions {
  title: string;
  body: Node | string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  hideCancel?: boolean;
  requireTypedText?: string;
  onConfirm?: () => void | Promise<void>;
}

export function showDialog(opts: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement as HTMLElement | null;
    const backdrop = el('div', {
      class: 'modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'ar-modal-title',
    });

    let typedInput: HTMLInputElement | null = null;
    let confirmBtn: HTMLButtonElement;

    const close = (result: boolean) => {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      if (prevFocus && typeof prevFocus.focus === 'function') {
        prevFocus.focus();
      }
      resolve(result);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(false);
      }
    };

    const bodyWrap = el('div', { class: 'modal-body' });
    if (typeof opts.body === 'string') {
      bodyWrap.appendChild(el('p', null, opts.body));
    } else {
      bodyWrap.appendChild(opts.body);
    }

    if (opts.requireTypedText) {
      const promptLabel = el(
        'label',
        { class: 'field-label modal-type-check' },
        `Type "${opts.requireTypedText}" to confirm:`
      );
      typedInput = el('input', {
        type: 'text',
        class: 'input',
        autocomplete: 'off',
        placeholder: opts.requireTypedText,
        onInput: () => {
          confirmBtn.disabled = typedInput?.value.trim() !== opts.requireTypedText;
        },
      });
      bodyWrap.appendChild(promptLabel);
      bodyWrap.appendChild(typedInput);
    }

    confirmBtn = el(
      'button',
      {
        type: 'button',
        class: opts.danger ? 'btn btn-danger' : 'btn btn-primary',
        disabled: Boolean(opts.requireTypedText),
        onClick: async () => {
          if (opts.onConfirm) {
            confirmBtn.disabled = true;
            try {
              await opts.onConfirm();
            } catch (err) {
              confirmBtn.disabled = false;
              toast(err instanceof Error ? err.message : 'Action failed', 'error');
              return;
            }
          }
          close(true);
        },
      },
      opts.confirmLabel ?? 'Confirm'
    );

    const actions = el('div', { class: 'modal-actions' });
    if (!opts.hideCancel) {
      actions.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-ghost',
            onClick: () => close(false),
          },
          opts.cancelLabel ?? 'Cancel'
        )
      );
    }
    actions.appendChild(confirmBtn);

    const card = el(
      'div',
      { class: 'modal-card' },
      el(
        'div',
        { class: 'modal-header' },
        el('h2', { id: 'ar-modal-title', class: 'modal-title' }, opts.title),
        el(
          'button',
          {
            type: 'button',
            class: 'icon-btn',
            'aria-label': 'Close dialog',
            onClick: () => close(false),
          },
          '×'
        )
      ),
      bodyWrap,
      actions
    );

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close(false);
    });
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey);
    (typedInput ?? confirmBtn).focus();
  });
}

export function showFormModal(
  title: string,
  content: HTMLElement,
  onClose?: () => void
): { close: () => void } {
  const prevFocus = document.activeElement as HTMLElement | null;
  const backdrop = el('div', {
    class: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': 'ar-form-modal-title',
  });

  const close = () => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
    onClose?.();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  const card = el(
    'div',
    { class: 'modal-card modal-wide' },
    el(
      'div',
      { class: 'modal-header' },
      el('h2', { id: 'ar-form-modal-title', class: 'modal-title' }, title),
      el(
        'button',
        {
          type: 'button',
          class: 'icon-btn',
          'aria-label': 'Close dialog',
          onClick: close,
        },
        '×'
      )
    ),
    el('div', { class: 'modal-body' }, content)
  );

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
  document.addEventListener('keydown', onKey);

  const firstInput = content.querySelector<HTMLElement>('input, select, textarea, button');
  firstInput?.focus();

  return { close };
}
