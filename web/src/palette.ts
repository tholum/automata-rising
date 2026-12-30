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

export function createEmblemSvg(seat: number, size = 22): SVGSVGElement {
  const pal = seatPalette(seat);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('seat-emblem');

  // Painted emblem artwork (72x72 webp, ~1-3 KB each)
  const img = document.createElementNS(ns, 'image');
  img.setAttribute('href', `/art/emblems/${pal.name.toLowerCase()}.webp`);
  img.setAttribute('width', '24');
  img.setAttribute('height', '24');
  img.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.appendChild(img);
  return svg;
}
