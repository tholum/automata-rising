// Centralized artwork helpers for /art/ assets (lazy-loaded, explicit dimensions to prevent layout shift).

import { seatPalette } from './palette';

export type ArtIconName =
  | 'tinker'
  | 'rifleman'
  | 'furnace'
  | 'tank'
  | 'walker'
  | 'gyro'
  | 'citadel'
  | 'boiler'
  | 'pump'
  | 'barracks'
  | 'works'
  | 'skydock'
  | 'tower'
  | 'brass'
  | 'aether'
  | 'steam'
  | 'relay'
  | 'knockout';

export function emblemUrl(seat: number): string {
  const pal = seatPalette(seat);
  return `/art/emblems/${pal.name.toLowerCase()}.webp`;
}

export function createEmblemImg(seat: number, size = 24): HTMLImageElement {
  const pal = seatPalette(seat);
  const img = document.createElement('img');
  img.src = emblemUrl(seat);
  img.alt = '';
  img.width = size;
  img.height = size;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.className = 'emblem-img';
  img.setAttribute('aria-hidden', 'true');
  img.title = pal.name;
  return img;
}

export function iconUrl(name: ArtIconName): string {
  return `/art/icons/${name}.webp`;
}

export function createIconImg(name: ArtIconName, size = 24, alt = ''): HTMLImageElement {
  const img = document.createElement('img');
  img.src = iconUrl(name);
  img.alt = alt;
  img.width = size;
  img.height = size;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.className = 'art-icon';
  if (!alt) img.setAttribute('aria-hidden', 'true');
  return img;
}

export function mapBannerUrl(mapName: string): string {
  const clean = mapName.toLowerCase().trim();
  if (clean === 'foundry' || clean === 'gearworks' || clean === 'causeway') {
    return `/art/sky/${clean}.webp`;
  }
  return '/art/listing.webp';
}

export function mapDisplayName(mapName: string): string {
  const clean = mapName.toLowerCase().trim();
  if (clean === 'foundry') return 'Foundry Ring';
  if (clean === 'gearworks') return 'The Gearworks';
  if (clean === 'causeway') return 'Broken Causeway';
  if (clean === 'random') return 'Random Map';
  return mapName;
}

export function accountSeatIndex(idOrName: number | string): number {
  if (typeof idOrName === 'number' && Number.isFinite(idOrName)) {
    return Math.abs(idOrName) % 8;
  }
  let h = 0;
  const s = String(idOrName);
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return h % 8;
}
