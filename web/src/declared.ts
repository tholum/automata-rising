// What a bot's owner says about it: its version, who wrote it and who runs it.

import type { Declared } from './types';

/** "—" when nothing is declared, "None" when the owner says no model was used. */
export function modelList(names: string[] | null | undefined): string {
  if (!names) return '—';
  return names.length ? names.join(', ') : 'None';
}

/** Text for a form field that the server reads back as the same value. */
export function modelField(names: string[] | null | undefined): string {
  if (!names) return '';
  return names.length ? names.join(', ') : 'none';
}

/** One short line for a scoreboard or lobby seat, or '' when nothing is declared. */
export function modelLine(d: Declared | undefined): string {
  if (!d) return '';
  if (d.run_by?.length) return `Run by ${d.run_by.join(', ')}`;
  if (d.written_by?.length) return `Written by ${d.written_by.join(', ')}`;
  return '';
}

/** The whole declaration, for tooltips. */
export function modelDetail(d: Declared | undefined): string {
  if (!d) return '';
  return [
    d.version ? `Version ${d.version}` : '',
    d.written_by ? `Written by: ${modelList(d.written_by)}` : '',
    d.run_by ? `Run by: ${modelList(d.run_by)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
