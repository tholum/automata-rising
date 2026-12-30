// Crisp 2D Canvas Steampunk renderer (automatic WebGL fallback + user-selectable 2D mode).

import { seatPalette } from '../palette';
import type { BuildingView, Fx, MapInfo, RenderState, RenderUnit } from '../types';
import type { CameraSnapshot } from './camera';

export interface ArenaRenderer {
  readonly kind: '3d' | '2d';
  setMap(map: MapInfo, names: string[]): void;
  pushState(state: RenderState): void;
  resize(width: number, height: number): void;
  render(alpha: number, dtSec: number, cam: CameraSnapshot): void;
  dispose(): void;
}

interface ActiveFx {
  fx: Fx;
  age: number;
  ttl: number;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export class Renderer2D implements ArenaRenderer {
  readonly kind = '2d' as const;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private map: MapInfo | null = null;
  private names: string[] = [];
  private prevState: RenderState | null = null;
  private currState: RenderState | null = null;
  private prevUnits = new Map<number, RenderUnit>();
  private fxPool: ActiveFx[] = [];
  private width = 800;
  private height = 600;
  private time = 0;

  constructor(container: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'arena-canvas';
    container.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
  }

  setMap(map: MapInfo, names: string[]): void {
    this.map = map;
    this.names = names;
    this.prevState = null;
    this.currState = null;
    this.prevUnits.clear();
    this.fxPool = [];
  }

  pushState(state: RenderState): void {
    this.prevState = this.currState;
    this.prevUnits.clear();
    if (this.prevState) {
      for (const u of this.prevState.units) this.prevUnits.set(u.id, u);
    }
    this.currState = state;
    for (const fx of state.fx) {
      const ttl =
        fx.type === 'knockout' ? 1.8 :
        fx.type === 'boom' ? 0.55 :
        fx.type === 'death' ? 0.4 :
        fx.type === 'flame' ? 0.24 : 0.16;
      this.fxPool.push({ fx, age: 0, ttl });
    }
    if (this.fxPool.length > 260) {
      this.fxPool.splice(0, this.fxPool.length - 260);
    }
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  render(alpha: number, dtSec: number, cam: CameraSnapshot): void {
    this.time += dtSec;
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = '#0e0b09';
    ctx.fillRect(0, 0, this.width, this.height);

    const map = this.map;
    const state = this.currState;
    if (!map || !state) {
      ctx.restore();
      return;
    }

    const scale = this.height / Math.max(10, cam.zoom);
    ctx.translate(this.width * 0.5, this.height * 0.5);
    ctx.scale(scale, scale);
    ctx.rotate(-cam.yaw);
    ctx.translate(-(cam.x + cam.shakeX), (cam.y + cam.shakeY));
    // Note: flip Y so +y is north (up on screen)
    ctx.scale(1, -1);

    // Arena disc
    const wr = map.world_radius;
    const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, wr);
    grad.addColorStop(0, '#2a231c');
    grad.addColorStop(0.68, '#1e1914');
    grad.addColorStop(1, '#14100d');
    ctx.beginPath();
    ctx.arc(0, 0, wr, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Subtle brass survey rings & radial spokes
    ctx.strokeStyle = 'rgba(212, 162, 76, 0.12)';
    ctx.lineWidth = 0.25;
    for (const frac of [0.33, 0.66, 0.94]) {
      ctx.beginPath();
      ctx.arc(0, 0, wr * frac, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (let i = 0; i < map.players; i++) {
      const a = (i * Math.PI * 2) / map.players;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * wr, Math.sin(a) * wr);
      ctx.stroke();
    }

    // Outer riveted brass rim
    ctx.strokeStyle = '#9e7432';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, wr, 0, Math.PI * 2);
    ctx.stroke();

    // Walls & chasms
    for (const w of map.walls) {
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(w.x1, w.y1);
      ctx.lineTo(w.x2, w.y2);
      if (w.chasm) {
        ctx.strokeStyle = '#070504';
        ctx.lineWidth = w.r * 2.1;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(230, 96, 40, 0.42)';
        ctx.lineWidth = w.r * 0.55;
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#473d33';
        ctx.lineWidth = w.r * 2;
        ctx.stroke();
        ctx.strokeStyle = '#b4873e';
        ctx.lineWidth = w.r * 0.45;
        ctx.stroke();
      }
    }

    // Aether vents
    for (const v of map.vents) {
      const pulse = 1 + 0.14 * Math.sin(this.time * 3.5 + v.x);
      ctx.beginPath();
      ctx.arc(v.x, v.y, 1.8 * pulse, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(64, 214, 198, 0.25)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(v.x, v.y, 0.85, 0, Math.PI * 2);
      ctx.fillStyle = '#44e5d2';
      ctx.fill();
    }

    // Ores
    for (const o of state.ores) {
      if (o.amount <= 0) continue;
      const sz = 0.75 + Math.min(1, o.amount / 2000) * 1.1;
      ctx.fillStyle = '#d9a441';
      ctx.beginPath();
      ctx.arc(o.x, o.y, sz, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffe08a';
      ctx.beginPath();
      ctx.arc(o.x - sz * 0.25, o.y + sz * 0.25, sz * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }

    // Relays
    for (const r of state.relays) {
      const ownerPal = r.owner !== null ? seatPalette(r.owner) : null;
      const capPal = r.capturing !== null ? seatPalette(r.capturing) : null;
      const radius = r.worth > 1 ? 5.2 : 4.6;

      ctx.beginPath();
      ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
      ctx.strokeStyle = ownerPal ? `${ownerPal.hex}66` : 'rgba(212,162,76,0.28)';
      ctx.lineWidth = r.worth > 1 ? 0.45 : 0.3;
      ctx.stroke();

      if (r.progress > 0 && (capPal || ownerPal)) {
        ctx.beginPath();
        ctx.arc(r.x, r.y, radius * 0.78, 0, Math.PI * 2 * r.progress);
        ctx.strokeStyle = (capPal ?? ownerPal)!.hex;
        ctx.lineWidth = 0.45;
        ctx.stroke();
      }

      // Beacon core
      const glowR = (r.worth > 1 ? 2.4 : 1.7) * (1 + 0.1 * Math.sin(this.time * 4));
      ctx.beginPath();
      ctx.arc(r.x, r.y, glowR, 0, Math.PI * 2);
      ctx.fillStyle = ownerPal ? `${ownerPal.hex}44` : 'rgba(212, 162, 76, 0.18)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(r.x, r.y, r.worth > 1 ? 1.15 : 0.85, 0, Math.PI * 2);
      ctx.fillStyle = ownerPal ? ownerPal.hex : '#d4a24c';
      ctx.fill();
    }

    // Buildings
    for (const b of state.buildings) {
      this.drawBuilding(ctx, b, cam.yaw);
    }

    // Units (interpolated)
    for (const u of state.units) {
      const prev = this.prevUnits.get(u.id);
      const x = prev ? prev.x + (u.x - prev.x) * alpha : u.x;
      const y = prev ? prev.y + (u.y - prev.y) * alpha : u.y;
      const dir = prev ? lerpAngle(prev.dir, u.dir, alpha) : u.dir;
      this.drawUnit(ctx, u, x, y, dir);
    }

    // Flying shells
    const fracTick = state.tick - 1 + alpha;
    for (const s of state.shells) {
      const dur = Math.max(1, s.land_tick - s.start_tick);
      const p = Math.max(0, Math.min(1, (fracTick - s.start_tick) / dur));
      const sx = s.from.x + (s.to.x - s.from.x) * p;
      const sy = s.from.y + (s.to.y - s.from.y) * p;

      // Impact ring
      ctx.beginPath();
      ctx.arc(s.to.x, s.to.y, 1.5 * (1 - p * 0.4), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 130, 60, 0.42)';
      ctx.lineWidth = 0.2;
      ctx.stroke();

      // Shell glow
      const arcScale = 1 + Math.sin(p * Math.PI) * 0.9;
      ctx.beginPath();
      ctx.arc(sx, sy, 0.48 * arcScale, 0, Math.PI * 2);
      ctx.fillStyle = '#ffdf8c';
      ctx.fill();
    }

    // FX
    const nextFx: ActiveFx[] = [];
    for (const item of this.fxPool) {
      item.age += dtSec;
      if (item.age >= item.ttl) continue;
      nextFx.push(item);
      const t = item.age / item.ttl;
      const fx = item.fx;
      if (fx.type === 'shot') {
        const pal = seatPalette(fx.owner);
        ctx.strokeStyle = fx.kind === 'tank' ? '#ffd27a' : pal.glowHex;
        ctx.globalAlpha = 1 - t;
        ctx.lineWidth = fx.kind === 'tank' ? 0.45 : 0.22;
        ctx.beginPath();
        ctx.moveTo(fx.from.x, fx.from.y);
        ctx.lineTo(fx.to.x, fx.to.y);
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else if (fx.type === 'flame') {
        ctx.strokeStyle = `rgba(255, 128, 36, ${0.85 * (1 - t)})`;
        ctx.lineWidth = 0.9 + t * 0.8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(fx.from.x, fx.from.y);
        ctx.lineTo(fx.to.x, fx.to.y);
        ctx.stroke();
      } else if (fx.type === 'boom' || fx.type === 'death') {
        const r = (fx.type === 'boom' ? fx.size : 1.3) * (0.35 + t * 0.85);
        ctx.beginPath();
        ctx.arc(fx.at.x, fx.at.y, r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 152, 54, ${(1 - t) * 0.55})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 224, 136, ${1 - t})`;
        ctx.lineWidth = 0.25;
        ctx.stroke();
      } else if (fx.type === 'knockout') {
        const r = 2 + t * 18;
        ctx.beginPath();
        ctx.arc(fx.at.x, fx.at.y, r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 204, 92, ${1 - t})`;
        ctx.lineWidth = 0.9 * (1 - t * 0.6);
        ctx.stroke();
        ctx.fillStyle = `rgba(230, 85, 59, ${(1 - t) * 0.28})`;
        ctx.fill();
      }
    }
    this.fxPool = nextFx;

    ctx.restore();
  }

  private drawBuilding(ctx: CanvasRenderingContext2D, b: BuildingView, yaw: number): void {
    const pal = seatPalette(b.owner);
    const r =
      b.kind === 'citadel' ? 2.8 :
      b.kind === 'works' || b.kind === 'barracks' ? 1.85 :
      b.kind === 'skydock' ? 1.9 : 1.4;

    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.globalAlpha = 0.45 + b.built * 0.55;

    ctx.fillStyle = '#312820';
    ctx.strokeStyle = pal.hex;
    ctx.lineWidth = b.kind === 'citadel' ? 0.52 : 0.34;

    if (b.kind === 'citadel') {
      // Octagon citadel + glowing furnace core
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4 + Math.PI / 8;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 1.05, 0, Math.PI * 2);
      ctx.fillStyle = '#ff9838';
      ctx.fill();
    } else if (b.kind === 'boiler' || b.kind === 'skydock' || b.kind === 'pump') {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (b.kind === 'pump') {
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.45, 0, Math.PI * 2);
        ctx.fillStyle = '#50f0de';
        ctx.fill();
      }
    } else {
      ctx.fillRect(-r, -r * 0.85, r * 2, r * 1.7);
      ctx.strokeRect(-r, -r * 0.85, r * 2, r * 1.7);
    }

    // Damage bar
    if (b.hp < b.max_hp) {
      const frac = Math.max(0, b.hp / b.max_hp);
      const bw = r * 2.1;
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(-bw / 2, r + 0.5, bw, 0.48);
      ctx.fillStyle = frac > 0.4 ? pal.hex : '#e6553b';
      ctx.fillRect(-bw / 2, r + 0.5, bw * frac, 0.48);
    }

    // Player banner label above Citadel
    if (b.kind === 'citadel') {
      const label = this.names[b.owner] ?? `Bot ${b.owner + 1}`;
      ctx.save();
      ctx.scale(1, -1);
      ctx.rotate(yaw);
      ctx.font = 'bold 1.55px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(14, 11, 9, 0.82)';
      const tw = ctx.measureText(label).width + 1.4;
      ctx.fillRect(-tw / 2, -r - 2.6, tw, 2.0);
      ctx.fillStyle = pal.hex;
      ctx.fillText(label, 0, -r - 1.05);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawUnit(ctx: CanvasRenderingContext2D, u: RenderUnit, x: number, y: number, dir: number): void {
    const pal = seatPalette(u.owner);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(dir);

    ctx.fillStyle = pal.hex;
    ctx.strokeStyle = '#14100d';
    ctx.lineWidth = 0.16;

    switch (u.kind) {
      case 'tinker':
        ctx.beginPath();
        ctx.arc(0, 0, 0.55, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (u.carrying) {
          ctx.fillStyle = '#ffe082';
          ctx.beginPath();
          ctx.arc(0.35, 0, 0.25, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      case 'rifleman':
        ctx.beginPath();
        ctx.moveTo(0.85, 0);
        ctx.lineTo(-0.55, 0.52);
        ctx.lineTo(-0.55, -0.52);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      case 'furnace':
        ctx.beginPath();
        ctx.arc(0, 0, 0.78, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ff8b2b';
        ctx.beginPath();
        ctx.arc(0.35, 0, 0.34, 0, Math.PI * 2);
        ctx.fill();
        break;
      case 'tank':
        ctx.fillRect(-0.95, -0.68, 1.9, 1.36);
        ctx.strokeRect(-0.95, -0.68, 1.9, 1.36);
        ctx.fillStyle = '#d4a24c';
        ctx.fillRect(0.2, -0.18, 1.15, 0.36);
        break;
      case 'walker':
        ctx.beginPath();
        ctx.moveTo(0.9, 0.45);
        ctx.lineTo(0.9, -0.45);
        ctx.lineTo(-0.7, -0.78);
        ctx.lineTo(-0.7, 0.78);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        break;
      case 'gyro': {
        // Soft ground offset shadow
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath();
        ctx.arc(-0.3, -0.5, 0.65, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = pal.hex;
        ctx.beginPath();
        ctx.moveTo(1.0, 0);
        ctx.lineTo(-0.7, 0.68);
        ctx.lineTo(-0.35, 0);
        ctx.lineTo(-0.7, -0.68);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Spinning rotor line
        ctx.rotate(this.time * 16 + u.id);
        ctx.strokeStyle = '#f5dfb3';
        ctx.lineWidth = 0.14;
        ctx.beginPath();
        ctx.moveTo(-0.9, 0);
        ctx.lineTo(0.9, 0);
        ctx.stroke();
        break;
      }
    }

    ctx.restore();

    if (u.hp < u.max_hp) {
      const frac = Math.max(0, u.hp / u.max_hp);
      ctx.fillStyle = 'rgba(0,0,0,0.72)';
      ctx.fillRect(x - 0.8, y + 1.05, 1.6, 0.28);
      ctx.fillStyle = frac > 0.38 ? pal.hex : '#e6553b';
      ctx.fillRect(x - 0.8, y + 1.05, 1.6 * frac, 0.28);
    }
  }

  dispose(): void {
    this.canvas.remove();
  }
}
