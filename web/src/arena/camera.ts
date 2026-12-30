import type { MapInfo, RenderState } from '../types';
import { prefersReducedMotion } from '../ui';

export type CameraMode = 'auto' | 'follow' | 'free';

export interface CameraSnapshot {
  x: number;
  y: number;
  zoom: number; // world units visible vertically (smaller = zoomed in)
  yaw: number;  // radians
  pitch: number; // radians from horizontal (0.72..1.32)
  shakeX: number;
  shakeY: number;
}

interface Spot { x: number; y: number; w: number; t: number }

export class CameraController {
  mode: CameraMode = 'auto';
  followSeat: number | null = null;

  x = 0;
  y = 0;
  zoom = 66;
  yaw = 0.25;
  pitch = 0.92;

  private targetX = 0;
  private targetY = 0;
  private targetZoom = 66;
  private targetYaw = 0.25;

  private worldRadius = 52;
  private shakeMag = 0;
  private heat: Spot[] = [];
  private lastTick = 0;
  private tour = 0;
  private fighting = false;
  private ease = 5.5;
  private seen = false;
  private directorHoldUntil = 0;
  private keys = new Set<string>();

  onModeChange?: (mode: CameraMode, seat: number | null) => void;

  configureMap(map: MapInfo): void {
    this.worldRadius = map.world_radius;
    const overview = Math.max(36, map.world_radius * 1.06);
    this.zoom = overview;
    this.targetZoom = overview;
    this.x = 0;
    this.y = 0;
    this.targetX = 0;
    this.targetY = 0;
    this.heat = [];
    this.fighting = false;
    this.tour = 0;
    // one wide look at the map before the director goes to work
    this.directorHoldUntil = performance.now() + (this.seen ? 0 : 900);
    this.seen = true;
  }

  /** put the camera somewhere at once (seeking, screenshots) */
  jump(x: number, y: number, zoom: number, yaw?: number): void {
    this.x = this.targetX = x; this.y = this.targetY = y; this.zoom = this.targetZoom = zoom;
    if (yaw !== undefined) this.yaw = this.targetYaw = yaw;
  }
  /** skip the glide to where the camera wants to be */
  settle(): void { this.jump(this.targetX, this.targetY, this.targetZoom, this.targetYaw); }

  setMode(mode: CameraMode, seat: number | null = null): void {
    this.mode = mode;
    this.followSeat = mode === 'follow' ? seat : null;
    this.onModeChange?.(this.mode, this.followSeat);
  }

  resetView(): void {
    this.targetX = 0;
    this.targetY = 0;
    this.targetZoom = Math.max(36, this.worldRadius * 1.06);
    this.targetYaw = 0.25;
  }

  focusPoint(wx: number, wy: number, zoom?: number, switchToFree = true): void {
    this.targetX = this.clampCoord(wx);
    this.targetY = this.clampCoord(wy);
    if (zoom !== undefined) {
      this.targetZoom = this.clampZoom(zoom);
    }
    if (switchToFree) {
      this.setMode('free', null);
    }
  }

  triggerKnockoutFocus(wx: number, wy: number): void {
    this.triggerShake(2.2);
    if (this.mode === 'auto') {
      this.targetX = this.clampCoord(wx);
      this.targetY = this.clampCoord(wy);
      this.targetZoom = this.clampZoom(27);
      this.fighting = true;
      this.directorHoldUntil = performance.now() + 5200;
      this.cut();
    }
  }

  triggerShake(amount: number): void {
    if (prefersReducedMotion()) return;
    this.shakeMag = Math.min(3.0, Math.max(this.shakeMag, amount));
  }

  panByScreenDelta(dxPx: number, dyPx: number, viewportHeight: number): void {
    if (this.mode !== 'free') this.setMode('free', null);
    const scale = this.zoom / Math.max(200, viewportHeight);
    const cos = Math.cos(this.yaw);
    const sin = Math.sin(this.yaw);
    // Screen right -> (+cos, -sin) in world, screen down -> (+sin, +cos)
    const wx = (-dxPx * cos + dyPx * sin) * scale;
    const wy = (-dxPx * sin - dyPx * cos) * scale;
    this.targetX = this.clampCoord(this.targetX + wx);
    this.targetY = this.clampCoord(this.targetY + wy);
  }

  rotateBy(deltaYaw: number): void {
    if (this.mode === 'auto') this.setMode('free', null);
    this.targetYaw += deltaYaw;
  }

  zoomByFactor(factor: number): void {
    this.targetZoom = this.clampZoom(this.targetZoom * factor);
  }

  setKey(key: string, down: boolean): void {
    const k = key.toLowerCase();
    if (down) this.keys.add(k);
    else this.keys.delete(k);
  }

  clearKeys(): void {
    this.keys.clear();
  }

  observeState(state: RenderState): void {
    // Trigger mild shake on big booms or knockouts
    for (const fx of state.fx) {
      if (fx.type === 'knockout') {
        this.triggerKnockoutFocus(fx.at.x, fx.at.y);
      } else if (fx.type === 'boom' && fx.size >= 4) {
        this.triggerShake(0.65);
      }
    }

    if (this.mode === 'follow' && this.followSeat !== null) {
      this.updateFollowTarget(state, this.followSeat);
      return;
    }

    if (this.mode === 'auto') {
      this.updateAutoDirector(state);
    }
  }

  private updateFollowTarget(state: RenderState, seat: number): void {
    const army = state.units.filter((u) => u.owner === seat && u.kind !== 'tinker');
    if (army.length > 0) {
      // the biggest group, not the average of two groups with nothing between them
      const c = this.densest(army.map((u) => ({ x: u.x, y: u.y, w: 1, t: 0 })), 11)!;
      this.targetX = this.clampCoord(c.x);
      this.targetY = this.clampCoord(c.y);
      this.targetZoom = this.clampZoom(Math.min(44, 25 + Math.sqrt(c.score) * 2.2));
      return;
    }
    const cit = state.buildings.find((b) => b.owner === seat && b.kind === 'citadel');
    if (cit) {
      this.targetX = cit.x;
      this.targetY = cit.y;
      this.targetZoom = this.clampZoom(33);
    }
  }

  private densest(spots: Spot[], radius: number): { x: number; y: number; score: number; spread: number } | null {
    let best: { x: number; y: number; score: number; spread: number } | null = null;
    const step = Math.max(1, Math.floor(spots.length / 60));
    for (let i = 0; i < spots.length; i += step) {
      const a = spots[i];
      let score = 0, x = 0, y = 0, d2 = 0;
      for (const b of spots) {
        const d = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
        if (d < radius * radius) { score += b.w; x += b.x * b.w; y += b.y * b.w; d2 += d * b.w; }
      }
      if (!best || score > best.score) best = { x: x / score, y: y / score, score, spread: Math.sqrt(d2 / score) };
    }
    return best;
  }

  /** The director: goes where the fighting is, stays a few seconds, and only leaves for something clearly better. */
  private updateAutoDirector(state: RenderState): void {
    const now = performance.now();
    if (state.tick < this.lastTick || state.tick > this.lastTick + 30) this.heat = [];
    this.lastTick = state.tick;
    for (const h of this.heat) h.w *= 0.94;
    this.heat = this.heat.filter((h) => h.w > 0.25);
    const add = (x: number, y: number, w: number): void => { this.heat.push({ x, y, w, t: state.tick }); };
    for (const fx of state.fx) {
      if (fx.type === 'boom') add(fx.at.x, fx.at.y, 3 + fx.size);
      else if (fx.type === 'flame') add((fx.to.x + fx.from.x) / 2, (fx.to.y + fx.from.y) / 2, 1.2);
      else if (fx.type === 'shot' && fx.kind !== 'tinker') add((fx.to.x + fx.from.x) / 2, (fx.to.y + fx.from.y) / 2, 1);
      else if (fx.type === 'death') add(fx.at.x, fx.at.y, 5);
    }
    if (this.heat.length > 400) this.heat.splice(0, this.heat.length - 400);
    if (now < this.directorHoldUntil) return;

    const best = this.densest(this.heat, 11);
    if (best && best.score >= 7) {
      const near = Math.hypot(best.x - this.targetX, best.y - this.targetY) < 13;
      if (!near && this.fighting) {
        const here = this.densest(this.heat.filter((h) => Math.hypot(h.x - this.targetX, h.y - this.targetY) < 14), 14);
        if (here && here.score > 5 && best.score < here.score * 1.5) { this.directorHoldUntil = now + 700; return; }
      }
      this.fighting = true;
      this.targetX = this.clampCoord(best.x);
      this.targetY = this.clampCoord(best.y);
      this.targetZoom = this.clampZoom(Math.max(21, Math.min(33, 17 + best.spread * 2.1)));
      this.directorHoldUntil = now + (near ? 500 : 3600);
      this.cut();
      return;
    }
    if (best && best.score > 2.5 && this.fighting) return;

    // nobody is fighting: visit what is worth seeing, one place after another
    this.fighting = false;
    const spots: Array<{ x: number; y: number; zoom: number }> = [];
    const army = state.units.filter((u) => u.kind !== 'tinker');
    const group = army.length > 5 ? this.densest(army.map((u) => ({ x: u.x, y: u.y, w: 1, t: 0 })), 9) : null;
    if (group) spots.push({ x: group.x, y: group.y, zoom: 27 });
    for (const r of state.relays) if (r.capturing !== null) { spots.push({ x: r.x, y: r.y, zoom: 27 }); break; }
    const homes = state.buildings.filter((b) => b.kind === 'citadel');
    if (homes.length) {
      const h = homes[this.tour % homes.length];
      const near = state.buildings.filter((b) => b.owner === h.owner && Math.hypot(b.x - h.x, b.y - h.y) < 16);
      const m = Math.max(1, near.length);
      spots.push({ x: (h.x + near.reduce((s, b) => s + b.x, 0) / m) / 2, y: (h.y + near.reduce((s, b) => s + b.y, 0) / m) / 2, zoom: 31 });
    }
    if (state.units.some((u) => Math.hypot(u.x, u.y) < 12) || !spots.length) spots.push({ x: 0, y: 0, zoom: 32 });
    const s = spots[this.tour++ % spots.length];
    this.targetX = this.clampCoord(s.x);
    this.targetY = this.clampCoord(s.y);
    this.targetZoom = this.clampZoom(s.zoom);
    this.directorHoldUntil = now + 5500;
    this.cut();
  }

  /** Far away? Then cut like a film does; gliding over half the map shows nothing. */
  private cut(): void {
    if (Math.hypot(this.targetX - this.x, this.targetY - this.y) < 26) return;
    this.x = this.targetX;
    this.y = this.targetY;
    this.zoom = this.targetZoom * 1.22;
  }

  update(dtSec: number): CameraSnapshot {
    const dt = Math.min(0.05, Math.max(0.001, dtSec));

    // Keyboard pan/rotate
    const panSpeed = this.zoom * 0.85 * dt;
    let mx = 0;
    let my = 0;
    if (this.keys.has('w') || this.keys.has('arrowup')) my += 1;
    if (this.keys.has('s') || this.keys.has('arrowdown')) my -= 1;
    if (this.keys.has('d') || this.keys.has('arrowright')) mx += 1;
    if (this.keys.has('a') || this.keys.has('arrowleft')) mx -= 1;
    if (mx !== 0 || my !== 0) {
      if (this.mode !== 'free') this.setMode('free', null);
      const len = Math.hypot(mx, my);
      mx /= len;
      my /= len;
      const cos = Math.cos(this.yaw);
      const sin = Math.sin(this.yaw);
      this.targetX = this.clampCoord(this.targetX + (mx * cos - my * sin) * panSpeed);
      this.targetY = this.clampCoord(this.targetY + (mx * sin + my * cos) * panSpeed);
    }
    if (this.keys.has('q')) this.rotateBy(-1.3 * dt);
    if (this.keys.has('e')) this.rotateBy(1.3 * dt);

    // Subtle slow orbit in auto mode when reduced motion is off
    if (this.mode === 'auto' && !prefersReducedMotion()) {
      this.targetYaw += 0.03 * dt;
    }

    // people steer quickly, the director glides
    this.ease += ((this.mode === 'free' ? 7 : this.mode === 'follow' ? 2.4 : 1.7) - this.ease) * Math.min(1, dt * 3);
    const smooth = 1 - Math.exp(-this.ease * dt);
    this.x += (this.targetX - this.x) * smooth;
    this.y += (this.targetY - this.y) * smooth;
    this.zoom += (this.targetZoom - this.zoom) * smooth;
    this.yaw += (this.targetYaw - this.yaw) * smooth;

    // low and close in a fight, steeper from far away
    this.pitch = 0.74 + 0.30 * Math.max(0, Math.min(1, (this.zoom - 22) / 60));

    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeMag > 0.01) {
      shakeX = (Math.random() * 2 - 1) * this.shakeMag;
      shakeY = (Math.random() * 2 - 1) * this.shakeMag;
      this.shakeMag *= Math.exp(-6.5 * dt);
    } else {
      this.shakeMag = 0;
    }

    return {
      x: this.x,
      y: this.y,
      zoom: this.zoom,
      yaw: this.yaw,
      pitch: this.pitch,
      shakeX,
      shakeY,
    };
  }

  private clampCoord(v: number): number {
    const limit = this.worldRadius * 0.95;
    return Math.max(-limit, Math.min(limit, v));
  }

  private clampZoom(z: number): number {
    return Math.max(12, Math.min(this.worldRadius * 2.15, z));
  }
}
