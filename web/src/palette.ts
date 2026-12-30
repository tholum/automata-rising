// 8 colour-blind-friendly player colours (Okabe-Ito inspired + distinct luminance & geometric emblems).

export interface PlayerPalette {
  seat: number;
  name: string;
  hex: string;
  hexNum: number;
  darkHex: string;
  glowHex: string;
  emblem: 'gear' | 'bolt' | 'crown' | 'diamond' | 'star' | 'chevron' | 'shield' | 'cross';
}

export const PLAYER_PALETTE: readonly PlayerPalette[] = [
  { seat: 0, name: 'Ember',     hex: '#e6553b', hexNum: 0xe6553b, darkHex: '#8d2a19', glowHex: '#ff8a73', emblem: 'gear' },
  { seat: 1, name: 'Azure',     hex: '#3fa7e8', hexNum: 0x3fa7e8, darkHex: '#185c8a', glowHex: '#85cdfa', emblem: 'bolt' },
  { seat: 2, name: 'Gold',      hex: '#f0be38', hexNum: 0xf0be38, darkHex: '#946e10', glowHex: '#ffe085', emblem: 'crown' },
  { seat: 3, name: 'Verdigris', hex: '#2ec4a6', hexNum: 0x2ec4a6, darkHex: '#146e5c', glowHex: '#7ef0d8', emblem: 'diamond' },
  { seat: 4, name: 'Orchid',    hex: '#b97aff', hexNum: 0xb97aff, darkHex: '#633599', glowHex: '#d9b5ff', emblem: 'star' },
  { seat: 5, name: 'Rose',      hex: '#f274a8', hexNum: 0xf274a8, darkHex: '#8f2e57', glowHex: '#ffadd0', emblem: 'chevron' },
  { seat: 6, name: 'Chartreuse',hex: '#a6d843', hexNum: 0xa6d843, darkHex: '#597a19', glowHex: '#d1f285', emblem: 'shield' },
  { seat: 7, name: 'Ivory',     hex: '#e8e4dc', hexNum: 0xe8e4dc, darkHex: '#7d776c', glowHex: '#ffffff', emblem: 'cross' },
] as const;

export function seatPalette(seat: number): PlayerPalette {
  const idx = ((seat % PLAYER_PALETTE.length) + PLAYER_PALETTE.length) % PLAYER_PALETTE.length;
  return PLAYER_PALETTE[idx];
}

export function createEmblemSvg(seat: number, size = 14): SVGSVGElement {
  const pal = seatPalette(seat);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('seat-emblem');

  const path = document.createElementNS(ns, 'path');
  path.setAttribute('fill', pal.hex);
  let d = '';
  switch (pal.emblem) {
    case 'gear':
      d = 'M8 1.5l1.3 1.7 2.1-.4.4 2.1 1.7 1.3-1 1.9 1 1.9-1.7 1.3-.4 2.1-2.1-.4L8 14.5l-1.3-1.7-2.1.4-.4-2.1-1.7-1.3 1-1.9-1-1.9 1.7-1.3.4-2.1 2.1.4zM8 5.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z';
      break;
    case 'bolt':
      d = 'M9.5 1L3 9h4.4L6.2 15 13 7H8.6z';
      break;
    case 'crown':
      d = 'M2 12.5h12l1-7.5-3.5 3L8 3 4.5 8 1 5z';
      break;
    case 'diamond':
      d = 'M8 1.2L14.5 8 8 14.8 1.5 8z';
      break;
    case 'star':
      d = 'M8 1.2l2.1 4.4 4.8.7-3.5 3.3.8 4.8L8 12.1 3.8 14.4l.8-4.8-3.5-3.3 4.8-.7z';
      break;
    case 'chevron':
      d = 'M2 11.5L8 3.5l6 8-2.4 1.3L8 8l-3.6 4.8z';
      break;
    case 'shield':
      d = 'M8 1.3L14 3.5v4.3c0 3.4-2.5 5.8-6 7-3.5-1.2-6-3.6-6-7V3.5z';
      break;
    case 'cross':
      d = 'M6 1.5h4v4.5h4.5v4H10v4.5H6V10H1.5V6H6z';
      break;
  }
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}
