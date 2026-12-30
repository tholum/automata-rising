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
  private directorHoldUntil = 0;
  private keys = new Set<string>();

  onModeChange?: (mode: CameraMode, seat: number | null) => void;

  configureMap(map: MapInfo): void {
    this.worldRadius = map.world_radius;
    const overview = Math.max(48, map.world_radius * 1.42);
    this.zoom = overview;
    this.targetZoom = overview;
    this.x = 0;
    this.y = 0;
    this.targetX = 0;
    this.targetY = 0;
  }

  setMode(mode: CameraMode, seat: number | null = null): void {
    this.mode = mode;
    this.followSeat = mode === 'follow' ? seat : null;
    this.onModeChange?.(this.mode, this.followSeat);
  }

  resetView(): void {
    this.targetX = 0;
    this.targetY = 0;
    this.targetZoom = Math.max(48, this.worldRadius * 1.42);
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
      this.targetZoom = this.clampZoom(32);
      this.directorHoldUntil = performance.now() + 3400;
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
    const combat = state.units.filter((u) => u.owner === seat && u.kind !== 'tinker');
    if (combat.length > 0) {
      let sx = 0;
      let sy = 0;
      for (const u of combat) {
        sx += u.x;
        sy += u.y;
      }
      this.targetX = this.clampCoord(sx / combat.length);
      this.targetY = this.clampCoord(sy / combat.length);
      this.targetZoom = this.clampZoom(Math.max(36, Math.min(58, 34 + combat.length * 0.6)));
      return;
    }
    const cit = state.buildings.find((b) => b.owner === seat && b.kind === 'citadel');
    if (cit) {
      this.targetX = cit.x;
      this.targetY = cit.y;
      this.targetZoom = this.clampZoom(44);
    }
  }

  private updateAutoDirector(state: RenderState): void {
    const now = performance.now();
    if (now < this.directorHoldUntil) return;

    // Score spatial hotspots from combat FX, shells, and contested relays.
    interface Hotspot { x: number; y: number; weight: number }
    const spots: Hotspot[] = [];

    for (const fx of state.fx) {
      if (fx.type === 'knockout') {
        spots.push({ x: fx.at.x, y: fx.at.y, weight: 40 });
      } else if (fx.type === 'boom') {
        spots.push({ x: fx.at.x, y: fx.at.y, weight: 6 + fx.size });
      } else if (fx.type === 'flame') {
        spots.push({ x: fx.to.x, y: fx.to.y, weight: 5 });
      } else if (fx.type === 'shot') {
        spots.push({ x: fx.to.x, y: fx.to.y, weight: 3.5 });
      } else if (fx.type === 'death') {
        spots.push({ x: fx.at.x, y: fx.at.y, weight: 4.5 });
      }
    }

    for (const s of state.shells) {
      spots.push({ x: s.to.x, y: s.to.y, weight: 3 });
    }

    for (const r of state.relays) {
      if (r.capturing !== null) {
        spots.push({ x: r.x, y: r.y, weight: 4 });
      }
    }

    if (spots.length === 0) {
      // Gentle overview orbit when calm
      this.targetX = 0;
      this.targetY = 0;
      this.targetZoom = this.clampZoom(this.worldRadius * 1.45);
      return;
    }

    // Find densest cluster within radius 16
    let bestScore = -1;
    let bestX = 0;
    let bestY = 0;
    for (let i = 0; i < spots.length; i++) {
      const a = spots[i];
      let score = 0;
      let wx = 0;
      let wy = 0;
      for (let j = 0; j < spots.length; j++) {
        const b = spots[j];
        if (Math.hypot(b.x - a.x, b.y - a.y) < 16) {
          score += b.weight;
          wx += b.x * b.weight;
          wy += b.y * b.weight;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestX = wx / score;
        bestY = wy / score;
      }
    }

    if (bestScore >= 5) {
      this.targetX = this.clampCoord(bestX);
      this.targetY = this.clampCoord(bestY);
      this.targetZoom = this.clampZoom(Math.max(38, Math.min(64, 58 - Math.min(20, bestScore * 0.35))));
      this.directorHoldUntil = now + 1500;
    }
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
      this.targetYaw += 0.025 * dt;
    }

    const smooth = 1 - Math.exp(-5.5 * dt);
    this.x += (this.targetX - this.x) * smooth;
    this.y += (this.targetY - this.y) * smooth;
    this.zoom += (this.targetZoom - this.zoom) * smooth;
    this.yaw += (this.targetYaw - this.yaw) * smooth;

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
    return Math.max(20, Math.min(this.worldRadius * 2.15, z));
  }
}
