// Script Lab (/lab): line-numbered editor, /test runner, script slot management, logs with line numbers, match viewer.

import { ApiError, api, getApiKey, parseReplayJsonl } from '../api';
import { ArenaView } from '../arena/arenaView';
import { navigate } from '../router';
import type { ScriptMeta, TestResponse } from '../types';
import { clear, el, showDialog, toast } from '../ui';

const STARTER_SCRIPT = `// AutomataRising starter bot
// Read /LLM.md for the full scripting API.
function think(g) {
  const orders = [];
  const idleTinkers = g.units
    .filter((u) => u.kind === 'tinker' && u.state === 'idle')
    .map((u) => u.id);

  if (idleTinkers.length > 0) {
    orders.push({ do: 'mine', units: idleTinkers });
  }

  const hasBarracks = g.buildings.some((b) => b.kind === 'barracks');
  if (!hasBarracks && g.brass >= 120) {
    orders.push({ do: 'build', kind: 'barracks' });
  }

  if (g.steam_cap - g.steam_used <= 2 && g.brass >= 90) {
    orders.push({ do: 'build', kind: 'boiler' });
  }

  if (hasBarracks && g.brass >= 60 && g.steam_used < g.steam_cap) {
    orders.push({ do: 'train', kind: 'rifleman', count: 1 });
  }

  const army = g.units
    .filter((u) => u.kind !== 'tinker')
    .map((u) => u.id);

  if (army.length >= 6) {
    orders.push({ do: 'attack', units: army, x: 0, y: 0 });
  }

  return orders;
}
`;

export function mountLabPage(): { root: HTMLElement; dispose: () => void } {
  const root = el('div', { class: 'page container' });
  let disposed = false;
  let scripts: ScriptMeta[] = [];
  let activeSlot: string | null = null;
  let previewArena: ArenaView | null = null;

  const slotListEl = el('div', { class: 'row-gap-xs wrap' });
  const slotNameIn = el('input', {
    type: 'text',
    class: 'input input-sm mono',
    value: 'main',
    placeholder: 'slot name',
    'aria-label': 'Script slot name',
  }) as HTMLInputElement;

  const mapSel = el(
    'select',
    { class: 'select select-sm', 'aria-label': 'Test map' },
    el('option', { value: 'foundry' }, 'Foundry Ring'),
    el('option', { value: 'gearworks' }, 'The Gearworks'),
    el('option', { value: 'causeway' }, 'Broken Causeway')
  ) as HTMLSelectElement;

  const vsSel = el(
    'select',
    { class: 'select select-sm', 'aria-label': 'Opponent bot' },
    el('option', { value: 'starter' }, 'vs Starter'),
    el('option', { value: 'starter,starter' }, 'vs 2× Starter (3p)'),
    el('option', { value: 'starter,starter,starter' }, 'vs 3× Starter (4p)')
  ) as HTMLSelectElement;

  const seedIn = el('input', {
    type: 'number',
    class: 'input input-sm mono',
    style: { width: '96px' },
    value: '1',
    min: '1',
    'aria-label': 'Seed',
  }) as HTMLInputElement;

  // Line-numbered editor
  const gutterEl = el('pre', { class: 'code-gutter mono', 'aria-hidden': 'true' });
  const editorEl = el('textarea', {
    class: 'code-editor mono',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': 'Bot JavaScript source code',
  }) as HTMLTextAreaElement;
  editorEl.value = STARTER_SCRIPT;

  const updateGutter = () => {
    const lines = editorEl.value.split('\n').length;
    const nums: string[] = [];
    for (let i = 1; i <= lines; i++) nums.push(String(i));
    gutterEl.textContent = nums.join('\n');
  };

  editorEl.addEventListener('input', updateGutter);
  editorEl.addEventListener('scroll', () => {
    gutterEl.scrollTop = editorEl.scrollTop;
  });
  editorEl.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const s = editorEl.selectionStart;
      const end = editorEl.selectionEnd;
      editorEl.value = `${editorEl.value.slice(0, s)}  ${editorEl.value.slice(end)}`;
      editorEl.selectionStart = editorEl.selectionEnd = s + 2;
      updateGutter();
    }
  });
  updateGutter();

  const jumpToLine = (line: number) => {
    const lines = editorEl.value.split('\n');
    const idx = Math.max(0, Math.min(lines.length - 1, line - 1));
    let pos = 0;
    for (let i = 0; i < idx; i++) pos += lines[i].length + 1;
    editorEl.focus();
    editorEl.setSelectionRange(pos, pos + lines[idx].length);
    const lineHeight = 20;
    editorEl.scrollTop = Math.max(0, idx * lineHeight - 80);
  };

  const authNotice = el('div', { class: 'notice-bar hidden' });
  const resultSummaryEl = el('div', { class: 'stack-sm' }, el('p', { class: 'muted-sm' }, 'Run a test to see match results, fuel usage, and logs.'));
  const logsEl = el('div', { class: 'log-box mono' }, el('span', { class: 'muted-xs' }, 'No logs yet.'));
  const previewWrap = el('div', { class: 'lab-preview hidden' });

  const testBtn = el(
    'button',
    { type: 'button', class: 'btn btn-primary', onClick: () => void runTest() },
    'Run /test'
  );
  const saveBtn = el(
    'button',
    { type: 'button', class: 'btn btn-secondary', onClick: () => void saveScript() },
    'Upload slot'
  );
  const activateBtn = el(
    'button',
    { type: 'button', class: 'btn btn-ghost', onClick: () => void activateCurrentSlot() },
    'Activate on ladder'
  );

  const labGrid = el(
    'div',
    { class: 'lab-grid' },
    el(
      'section',
      { class: 'card lab-editor-card' },
      el(
        'div',
        { class: 'toolbar wrap' },
        el('div', { class: 'row-gap-xs wrap' }, el('span', { class: 'muted-xs' }, 'Slot:'), slotNameIn, saveBtn, activateBtn),
        el('div', { class: 'row-gap-xs wrap' }, mapSel, vsSel, seedIn, testBtn)
      ),
      slotListEl,
      el('div', { class: 'editor-wrap' }, gutterEl, editorEl)
    ),
    el(
      'section',
      { class: 'card lab-output-card stack-sm' },
      el('h2', null, 'Test Output & Logs'),
      resultSummaryEl,
      previewWrap,
      el('h3', { class: 'subhead' }, 'Script Logs & Errors'),
      logsEl
    )
  );

  root.append(
    el(
      'header',
      { class: 'page-head' },
      el(
        'div',
        null,
        el('h1', null, 'Script Lab'),
        el('p', { class: 'muted-sm' }, 'Write or paste a JS bot, run offline /test matches, inspect line-numbered errors, and upload to the ladder.')
      ),
      el('a', { href: '/LLM.md', class: 'btn btn-ghost btn-sm', target: '_blank', rel: 'noopener' }, 'Read /LLM.md')
    ),
    authNotice,
    labGrid
  );

  function renderAuthBanner(): void {
    clear(authNotice);
    if (!getApiKey()) {
      authNotice.classList.remove('hidden');
      authNotice.append(
        el('span', null, 'Not signed in — you can edit and try /test (if enabled by the server). Sign in to save slots and enter the ladder.'),
        el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => navigate('/account') }, 'Sign up / Sign in')
      );
      saveBtn.disabled = true;
      activateBtn.disabled = true;
    } else {
      authNotice.classList.add('hidden');
      saveBtn.disabled = false;
      activateBtn.disabled = false;
    }
  }

  function renderSlots(): void {
    clear(slotListEl);
    if (scripts.length === 0) return;
    slotListEl.appendChild(el('span', { class: 'muted-xs' }, 'Saved slots:'));
    for (const s of scripts) {
      const btn = el(
        'button',
        {
          type: 'button',
          class: `chip-btn${s.active ? ' chip-active' : ''}`,
          onClick: () => void loadSlot(s.slot),
        },
        s.slot,
        s.active ? ' ★' : ''
      );
      const del = el(
        'button',
        {
          type: 'button',
          class: 'chip-del',
          title: `Delete slot ${s.slot}`,
          'aria-label': `Delete slot ${s.slot}`,
          onClick: async (e: Event) => {
            e.stopPropagation();
            const ok = await showDialog({
              title: `Delete script "${s.slot}"?`,
              body: 'This removes the stored script from your account.',
              confirmLabel: 'Delete',
              danger: true,
            });
            if (!ok) return;
            try {
              await api.deleteScript(s.slot);
              toast(`Deleted slot "${s.slot}"`, 'info');
              void loadSlots();
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Delete failed', 'error');
            }
          },
        },
        '×'
      );
      slotListEl.appendChild(el('span', { class: 'chip-group' }, btn, del));
    }
    if (activeSlot) {
      slotListEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn-xs btn-ghost',
            onClick: async () => {
              try {
                await api.leaveLadder();
                toast('Removed from automatic ladder', 'info');
                void loadSlots();
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Failed to leave ladder', 'error');
              }
            },
          },
          'Leave ladder'
        )
      );
    }
  }

  async function loadSlots(): Promise<void> {
    if (!getApiKey()) return;
    try {
      const res = await api.scripts();
      if (disposed) return;
      scripts = res.scripts ?? [];
      activeSlot = scripts.find((s) => s.active)?.slot ?? null;
      renderSlots();
    } catch {
      // Ignore if offline or unauthenticated.
    }
  }

  async function loadSlot(slot: string): Promise<void> {
    try {
      const detail = await api.getScript(slot);
      slotNameIn.value = detail.slot;
      editorEl.value = detail.source;
      updateGutter();
      toast(`Loaded slot "${detail.slot}"`, 'info', 1800);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not load script', 'error');
    }
  }

  async function saveScript(): Promise<void> {
    const slot = slotNameIn.value.trim();
    if (!slot) {
      toast('Enter a slot name first', 'warn');
      return;
    }
    saveBtn.disabled = true;
    try {
      await api.putScript(slot, editorEl.value);
      toast(`Uploaded and smoke-tested "${slot}"`, 'success');
      void loadSlots();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      toast(msg, 'error');
      renderLogs([], [msg]);
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function activateCurrentSlot(): Promise<void> {
    const slot = slotNameIn.value.trim();
    if (!slot) return;
    try {
      await api.activateScript(slot);
      toast(`"${slot}" is now active on the automatic ladder`, 'success');
      void loadSlots();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not activate slot', 'error');
    }
  }

  async function runTest(): Promise<void> {
    testBtn.disabled = true;
    testBtn.textContent = 'Running…';
    clear(resultSummaryEl);
    resultSummaryEl.appendChild(el('p', { class: 'muted-sm' }, 'Running test match on server…'));
    previewArena?.dispose();
    previewArena = null;
    clear(previewWrap);
    previewWrap.classList.add('hidden');

    try {
      const vs = vsSel.value.split(',').filter(Boolean);
      const res: TestResponse = await api.testScript({
        source: editorEl.value,
        vs,
        map: mapSel.value,
        seed: Number(seedIn.value) || 1,
      });
      if (disposed) return;

      clear(resultSummaryEl);
      const result = res.result;
      const fuelVal = Array.isArray(res.fuel) ? res.fuel[0] : res.fuel;
      const won = result ? result.winner === (res.seat ?? 0) : res.winner === 0 || res.winner === 'you';

      const summaryRow = el(
        'div',
        { class: 'kpi-row' },
        el(
          'div',
          { class: 'kpi-box' },
          el('span', { class: 'kpi-label' }, 'Outcome'),
          el('strong', { class: `kpi-val ${won ? 'text-good' : 'text-warn'}` }, result ? (won ? 'VICTORY' : `Place #${result.placing.indexOf(res.seat ?? 0) + 1}`) : 'Completed')
        ),
        result
          ? el(
              'div',
              { class: 'kpi-box' },
              el('span', { class: 'kpi-label' }, 'End Tick'),
              el('strong', { class: 'kpi-val mono' }, String(result.end_tick))
            )
          : null,
        fuelVal !== undefined
          ? el(
              'div',
              { class: 'kpi-box' },
              el('span', { class: 'kpi-label' }, 'Fuel Used'),
              el('strong', { class: 'kpi-val mono' }, Number(fuelVal).toLocaleString())
            )
          : null
      );
      resultSummaryEl.appendChild(summaryRow);

      // Show replay viewer if the test returned a replay, frames, or match_id
      if (res.replay || (res.header && res.frames) || res.match_id) {
        const watchBtn = el(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-secondary',
            onClick: () => {
              previewArena?.dispose();
              clear(previewWrap);
              previewWrap.classList.remove('hidden');
              if (res.header && res.frames) {
                previewArena = new ArenaView({
                  source: { kind: 'inline-replay', header: res.header, frames: res.frames },
                  embedded: true,
                });
              } else if (res.replay) {
                const parsed = parseReplayJsonl(res.replay);
                previewArena = new ArenaView({
                  source: { kind: 'inline-replay', header: parsed.header, frames: parsed.frames },
                  embedded: true,
                });
              } else if (res.match_id) {
                previewArena = new ArenaView({
                  source: { kind: 'replay', matchId: res.match_id },
                  embedded: true,
                });
              }
              if (previewArena) previewWrap.appendChild(previewArena.root);
            },
          },
          'Watch test match'
        );
        resultSummaryEl.appendChild(watchBtn);
      }

      renderLogs(res.logs ?? [], res.errors ?? []);
    } catch (err) {
      if (disposed) return;
      clear(resultSummaryEl);
      if (err instanceof ApiError && err.status === 401) {
        resultSummaryEl.append(
          el('p', { class: 'text-warn' }, 'The server requires an account key to run /test.'),
          el('button', { type: 'button', class: 'btn btn-sm btn-primary', onClick: () => navigate('/account') }, 'Sign up in 10 seconds')
        );
      } else {
        const msg = err instanceof Error ? err.message : 'Test request failed';
        resultSummaryEl.appendChild(el('p', { class: 'text-danger' }, msg));
        renderLogs([], [msg]);
      }
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = 'Run /test';
    }
  }

  function extractLineNumber(text: string): number | null {
    const m = text.match(/(?:line\s+|:)(\d+)(?::\d+)?/i);
    return m ? Number(m[1]) : null;
  }

  function renderLogs(
    logs: Array<{ tick?: number; level?: string; text?: string; message?: string; line?: number } | string>,
    errors: Array<{ line?: number; message: string } | string>
  ): void {
    clear(logsEl);
    if (logs.length === 0 && errors.length === 0) {
      logsEl.appendChild(el('span', { class: 'muted-xs' }, 'No console output or errors.'));
      return;
    }

    for (const e of errors) {
      const msg = typeof e === 'string' ? e : e.message;
      const lineNum = typeof e === 'object' && e.line ? e.line : extractLineNumber(msg);
      const row = el(
        'div',
        { class: 'log-line log-error' },
        lineNum
          ? el(
              'button',
              { type: 'button', class: 'log-line-btn', onClick: () => jumpToLine(lineNum) },
              `L${lineNum}`
            )
          : el('span', { class: 'log-tag' }, 'ERR'),
        el('span', null, msg)
      );
      logsEl.appendChild(row);
    }

    for (const l of logs) {
      const text = typeof l === 'string' ? l : (l.text ?? l.message ?? '');
      const tick = typeof l === 'object' && l.tick !== undefined ? `t${l.tick}` : 'log';
      const lineNum = typeof l === 'object' && l.line ? l.line : extractLineNumber(text);
      const level = typeof l === 'object' ? (l.level ?? 'info') : 'info';
      const row = el(
        'div',
        { class: `log-line log-${level}` },
        el('span', { class: 'log-tick' }, tick),
        lineNum
          ? el(
              'button',
              { type: 'button', class: 'log-line-btn', onClick: () => jumpToLine(lineNum) },
              `L${lineNum}`
            )
          : null,
        el('span', null, text)
      );
      logsEl.appendChild(row);
    }
  }

  renderAuthBanner();
  void loadSlots();

  return {
    root,
    dispose: () => {
      disposed = true;
      previewArena?.dispose();
    },
  };
}
