// Circular interactive tactical minimap for the Arena.

import { seatPalette } from '../palette';
import type { MapInfo, RenderState } from '../types';
import type { CameraSnapshot } from './camera';

export class ArenaMinimap {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private map: MapInfo | null = null;
  private dragging = false;
  private size = 160;
  private onJump: (wx: number, wy: number) => void;

  constructor(onJump: (wx: number, wy: number) => void, size = 160) {
    this.onJump = onJump;
    this.size = size;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'arena-minimap';
    this.canvas.width = size * 2;
    this.canvas.height = size * 2;
    this.canvas.style.width = `${size}px`;
    this.canvas.style.height = `${size}px`;
    this.canvas.setAttribute('aria-label', 'Tactical minimap — click or drag to move camera');
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.scale(2, 2);

    this.canvas.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      this.jumpFromEvent(e);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      e.stopPropagation();
      this.jumpFromEvent(e);
    });
    const endDrag = () => {
      this.dragging = false;
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
  }

  setMap(map: MapInfo): void {
    this.map = map;
  }

  private jumpFromEvent(e: PointerEvent): void {
    if (!this.map) return;
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    const wr = this.map.world_radius;
    this.onJump(nx * wr, ny * wr);
  }

  draw(state: RenderState | null, cam: CameraSnapshot): void {
    const ctx = this.ctx;
    const s = this.size;
    const half = s * 0.5;
    const rad = half - 5;
    ctx.clearRect(0, 0, s, s);

    if (!this.map || !state) return;
    const wr = this.map.world_radius;
    const toPx = (wx: number, wy: number): [number, number] => [
      half + (wx / wr) * rad,
      half - (wy / wr) * rad,
    ];

    // Circular radar background
    ctx.save();
    ctx.beginPath();
    ctx.arc(half, half, rad, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(17, 13, 10, 0.88)';
    ctx.fill();
    ctx.clip();

    // Walls / chasms
    ctx.lineCap = 'round';
    for (const w of this.map.walls) {
      const [x1, y1] = toPx(w.x1, w.y1);
      const [x2, y2] = toPx(w.x2, w.y2);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = w.chasm ? 'rgba(217, 75, 32, 0.45)' : 'rgba(148, 124, 92, 0.55)';
      ctx.lineWidth = Math.max(1.5, (w.r / wr) * rad * 1.8);
      ctx.stroke();
    }

    // Relays
    for (const r of state.relays) {
      const [rx, ry] = toPx(r.x, r.y);
      ctx.beginPath();
      ctx.arc(rx, ry, r.worth > 1 ? 4.2 : 3.0, 0, Math.PI * 2);
      ctx.fillStyle = r.owner !== null ? seatPalette(r.owner).hex : '#c99b49';
      ctx.fill();
    }

    // Buildings
    for (const b of state.buildings) {
      const [bx, by] = toPx(b.x, b.y);
      const sz = b.kind === 'citadel' ? 4.5 : 2.3;
      ctx.fillStyle = seatPalette(b.owner).hex;
      ctx.fillRect(bx - sz / 2, by - sz / 2, sz, sz);
    }

    // Units
    for (const u of state.units) {
      const [ux, uy] = toPx(u.x, u.y);
      ctx.fillStyle = seatPalette(u.owner).hex;
      ctx.fillRect(ux - 1.1, uy - 1.1, 2.2, 2.2);
    }

    // Camera viewport box
    const [cx, cy] = toPx(cam.x, cam.y);
    const boxH = Math.max(12, (cam.zoom / (wr * 2)) * rad * 2);
    const boxW = boxH * 1.4;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-cam.yaw);
    ctx.strokeStyle = 'rgba(245, 224, 174, 0.85)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(-boxW / 2, -boxH / 2, boxW, boxH);
    ctx.restore();

    ctx.restore();

    // Outer brass bezel
    ctx.beginPath();
    ctx.arc(half, half, rad, 0, Math.PI * 2);
    ctx.strokeStyle = '#a87d38';
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }
}
