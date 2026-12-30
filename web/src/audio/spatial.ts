// Where a world point sits for the listener: the camera's ground target.

import type { Point } from '../types';

export interface Listener {
  x: number;
  y: number;
  /** world units visible vertically */
  zoom: number;
  yaw: number;
}

export interface Placement {
  pan: number;
  gain: number;
}

export function place(at: Point, cam: Listener): Placement {
  const dx = at.x - cam.x;
  const dy = at.y - cam.y;
  // screen right is (cos yaw, sin yaw), as in CameraController's keyboard pan
  const across = dx * Math.cos(cam.yaw) + dy * Math.sin(cam.yaw);
  const pan = Math.max(-0.85, Math.min(0.85, across / (cam.zoom * 0.75)));
  const near = cam.zoom * 0.55;
  const dist = Math.hypot(dx, dy);
  const falloff = dist <= near ? 1 : (near / dist) ** 2;
  // zoomed out, everything is further from the ear
  const height = Math.max(0.5, Math.min(1, 45 / cam.zoom));
  return { pan, gain: falloff * height };
}
