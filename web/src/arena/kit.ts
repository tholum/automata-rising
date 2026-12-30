// Small procedural parts (gears, towers, scaffolds, stand-ins). A part's colour is a texel in one shared palette, so
// everything built here goes through the same instanced, team-coloured material as the downloaded models.

import * as THREE from 'three';

export const SLOT = {
  iron: 0, brass: 1, copper: 2, paint: 3, glow: 4, wood: 5, stone: 6, steel: 7,
  slag: 8, teamGlow: 9, rust: 10, aether: 11, cloth: 12, moss: 13, dark: 14, lamp: 15,
} as const;
export type Slot = keyof typeof SLOT;

const N = 16;
// sRGB colour, team mask, glow, roughness, metalness
const PAL: Array<[number, number, number, number, number]> = [
  [0x4a4644, 0, 0, 0.5, 0.75], [0xc8954a, 0, 0, 0.32, 0.95], [0xb0683c, 0, 0, 0.38, 0.9], [0xd8d8d8, 1, 0, 0.42, 0.35],
  [0xffa040, 0, 1, 0.6, 0], [0x6b4a30, 0, 0, 0.85, 0], [0x8b8780, 0, 0, 0.9, 0], [0x9aa0a6, 0, 0, 0.35, 0.9],
  [0x2a2523, 0, 0, 0.92, 0.1], [0xffffff, 1, 1, 0.5, 0], [0x7a4630, 0, 0, 0.8, 0.4], [0x4ff0dc, 0, 1, 0.4, 0],
  [0xe8e8e8, 1, 0.06, 0.9, 0], [0x4a5e2c, 0, 0, 1, 0], [0x15120f, 0, 0, 0.9, 0.2], [0xffd9a0, 0, 0.8, 0.5, 0],
];

export interface PaletteTextures { map: THREE.DataTexture; orm: THREE.DataTexture }
export function paletteTextures(): PaletteTextures {
  const a = new Uint8Array(N * 4), b = new Uint8Array(N * 4);
  PAL.forEach(([hex, team, glow, rough, metal], i) => {
    a.set([hex >> 16, (hex >> 8) & 255, hex & 255, 55 + team * 200], i * 4);
    b.set([glow * 255, rough * 255, metal * 255, 255], i * 4);
  });
  const map = new THREE.DataTexture(a, N, 1), orm = new THREE.DataTexture(b, N, 1);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = orm.needsUpdate = true;
  return { map, orm };
}

export interface Part {
  g: THREE.BufferGeometry;
  m: Slot;
  p?: [number, number, number];
  r?: [number, number, number];
  s?: [number, number, number] | number;
  /** turns with the instance's angle (rotors, turrets, rings) */
  spin?: boolean;
}

/** merges parts into one geometry (indexed, flat attributes: position, normal, uv, _part) and disposes the pieces */
export function build(parts: Part[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], part: number[] = [], idx: number[] = [];
  const m = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (const { g, m: slot, p, r, s, spin } of parts) {
    const sc = typeof s === 'number' ? [s, s, s] : s ?? [1, 1, 1];
    m.compose(v.set(...(p ?? [0, 0, 0])).clone(), q.setFromEuler(e.set(...(r ?? [0, 0, 0]))), new THREE.Vector3(...(sc as [number, number, number])));
    nm.getNormalMatrix(m);
    const P = g.getAttribute('position'), M = g.getAttribute('normal'), base = pos.length / 3;
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(m); pos.push(v.x, v.y, v.z);
      v.fromBufferAttribute(M, i).applyMatrix3(nm).normalize(); nor.push(v.x, v.y, v.z);
      uv.push((SLOT[slot] + 0.5) / N, 0.5); part.push(spin ? 1 : 0);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
    else for (let i = 0; i < P.count; i++) idx.push(base + i);
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setAttribute('_part', new THREE.Float32BufferAttribute(part, 1));
  out.setIndex(idx);
  return out;
}

export const box = (x: number, y: number, z: number) => new THREE.BoxGeometry(x, y, z);
export const cyl = (a: number, b: number, h: number, n = 10, open = false) => new THREE.CylinderGeometry(a, b, h, n, 1, open);
export const ball = (r: number, w = 10, h = 7) => new THREE.SphereGeometry(r, w, h);
export const ring = (r: number, t: number, n = 24, k = 6) => new THREE.TorusGeometry(r, t, k, n);
export const cone = (r: number, h: number, n = 8) => new THREE.ConeGeometry(r, h, n);

/** a spoked cog lying flat, its top at y = h/2 */
export function gear(r: number, teeth: number, h: number, spokes = 5, hub = 0.22): THREE.BufferGeometry {
  const s = new THREE.Shape(), d = Math.min(r * 0.14, (Math.PI * r) / teeth), a = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    for (const [f, k] of [[0, r - d], [0.22, r - d], [0.32, r], [0.68, r], [0.78, r - d]] as const) {
      const t = (i + f) * a;
      if (i === 0 && f === 0) s.moveTo(Math.cos(t) * k, Math.sin(t) * k); else s.lineTo(Math.cos(t) * k, Math.sin(t) * k);
    }
  }
  s.closePath();
  const r1 = r * 0.74, r0 = r * (hub + 0.1), w = Math.min(0.22, 0.5 / spokes);
  for (let i = 0; i < spokes; i++) {
    const h0 = new THREE.Path(), b0 = (i / spokes) * Math.PI * 2 + w, b1 = ((i + 1) / spokes) * Math.PI * 2 - w, c0 = b0 + w * 0.7, c1 = b1 - w * 0.7;
    for (let k = 0; k <= 8; k++) { const t = b0 + ((b1 - b0) * k) / 8; if (k) h0.lineTo(Math.cos(t) * r1, Math.sin(t) * r1); else h0.moveTo(Math.cos(t) * r1, Math.sin(t) * r1); }
    for (let k = 4; k >= 0; k--) { const t = c0 + ((c1 - c0) * k) / 4; h0.lineTo(Math.cos(t) * r0, Math.sin(t) * r0); }
    h0.closePath(); s.holes.push(h0);
  }
  const b = Math.min(0.06, h * 0.25), g = new THREE.ExtrudeGeometry(s, { depth: h - b * 2, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 1, curveSegments: 1 });
  g.translate(0, 0, -h / 2 + b); g.rotateX(-Math.PI / 2);
  return g;
}

/** simple shapes in the models' own proportions (1 tall or as listed), shown until the real ones are there */
export const STAND_INS: Record<string, () => THREE.BufferGeometry> = {
  tinker: () => soldier('wood'),
  rifleman: () => soldier('iron', true),
  furnace: () => soldier('copper'),
  tank: () => build([
    { g: box(1.7, 0.4, 0.3), m: 'iron', p: [0, 0.2, 0.34] }, { g: box(1.7, 0.4, 0.3), m: 'iron', p: [0, 0.2, -0.34] },
    { g: box(1.4, 0.3, 0.6), m: 'paint', p: [0, 0.45, 0] }, { g: cyl(0.26, 0.3, 0.3), m: 'paint', p: [-0.1, 0.75, 0] }, { g: cyl(0.06, 0.07, 0.8, 6), m: 'brass', p: [-0.6, 0.76, 0], r: [0, 0, Math.PI / 2] },
  ]),
  walker: () => build([
    { g: cyl(0.2, 0.17, 0.42, 9), m: 'paint', p: [0, 0.7, 0] }, { g: box(0.08, 0.5, 0.1), m: 'copper', p: [0.12, 0.25, 0] }, { g: box(0.08, 0.5, 0.1), m: 'copper', p: [-0.12, 0.25, 0] }, { g: cyl(0.05, 0.05, 0.3, 6), m: 'brass', p: [0, 0.7, 0.25], r: [Math.PI / 2, 0, 0] },
  ]),
  gyro: () => build([{ g: ball(0.32), m: 'paint', p: [-0.5, 0.45, 0], s: [1.8, 1, 1] }, { g: cyl(0.06, 0.12, 1.4, 6), m: 'brass', p: [0.6, 0.5, 0], r: [0, 0, -Math.PI / 2] }, { g: box(2.2, 0.03, 0.12), m: 'steel', p: [-0.3, 0.95, 0] }, { g: box(0.12, 0.03, 2.2), m: 'steel', p: [-0.3, 0.95, 0] }]),
  citadel: () => hall(1, 1, 0.75, 3), boiler: () => hall(1.4, 1.2, 0.6, 2), pump: () => hall(1, 0.8, 0.6, 1), barracks: () => hall(1.8, 1, 0.7, 2), works: () => hall(1.4, 1.2, 0.7, 2),
  skydock: () => build([{ g: cyl(0.25, 0.27, 0.06, 14), m: 'copper', p: [0, 0.2, 0] }, { g: cyl(0.05, 0.08, 0.6, 6), m: 'iron', p: [0, 0.4, 0] }, { g: cyl(0.13, 0.13, 0.3, 8), m: 'brass', p: [0, 0.68, 0] }, { g: ball(0.14), m: 'paint', p: [0, 0.85, 0] }]),
  tower: () => build([{ g: cyl(0.5, 0.55, 0.95, 12), m: 'paint', p: [0, 0.48, 0] }, { g: cyl(0.6, 0.6, 0.08, 14), m: 'iron', p: [0, 0.96, 0] }]),
  gun: () => build([{ g: ball(0.62), m: 'paint', p: [0, 0.35, 0] }, { g: cyl(0.12, 0.14, 0.9, 7), m: 'brass', p: [0, 0.45, 0.6], r: [Math.PI / 2, 0, 0] }]),
  ore: () => build([{ g: new THREE.DodecahedronGeometry(0.5, 0), m: 'stone', p: [0, 0.3, 0] }, { g: new THREE.OctahedronGeometry(0.4, 0), m: 'brass', p: [0.35, 0.5, 0.1] }, { g: new THREE.DodecahedronGeometry(0.35, 0), m: 'stone', p: [-0.45, 0.2, 0.2] }]),
  wreck: () => build([{ g: box(2.2, 0.15, 0.3), m: 'rust', p: [0, 0.15, 0] }]),
};
function soldier(torso: Slot, rifle = false): THREE.BufferGeometry {
  return build([
    { g: cyl(0.11, 0.15, 0.42, 7), m: 'paint', p: [0, 0.6, 0] }, { g: ball(0.1, 8, 6), m: 'brass', p: [0, 0.9, 0] }, { g: box(0.09, 0.42, 0.1), m: torso, p: [0.07, 0.21, 0] }, { g: box(0.09, 0.42, 0.1), m: torso, p: [-0.07, 0.21, 0] },
    { g: box(0.04, 0.05, rifle ? 0.6 : 0.3), m: 'iron', p: [0.17, 0.62, 0.2] },
  ]);
}
function hall(x: number, z: number, h: number, stacks: number): THREE.BufferGeometry {
  const p: Part[] = [{ g: box(x * 0.85, h * 0.6, z * 0.75), m: 'rust', p: [0, h * 0.3, 0] }, { g: cyl(0.001, Math.SQRT1_2, h * 0.4, 4), m: 'paint', p: [0, h * 0.8, 0], r: [0, Math.PI / 4, 0], s: [x * 0.95, 1, z * 0.85] }];
  for (let i = 0; i < stacks; i++) p.push({ g: cyl(0.05, 0.07, 1, 7), m: 'copper', p: [x * (0.3 - i * 0.3), 0.5, z * (i % 2 ? 0.32 : -0.32)] });
  return build(p);
}

const lattice = (r0: number, r1: number, h: number, n: number): Part[] => {
  const out: Part[] = [];
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2, x0 = Math.cos(a) * r0, z0 = Math.sin(a) * r0, x1 = Math.cos(a) * r1, z1 = Math.sin(a) * r1;
    out.push(beam([x0, 0, z0], [x1, h, z1], 0.13, 'iron'));
    const b = a + Math.PI / 2;
    for (let k = 0; k < n; k++) {
      const u = k / n, w = (k + 1) / n, ru = r0 + (r1 - r0) * u, rw = r0 + (r1 - r0) * w;
      out.push(beam([Math.cos(a) * ru, h * u, Math.sin(a) * ru], [Math.cos(b) * rw, h * w, Math.sin(b) * rw], 0.06, 'brass'));
      out.push(beam([Math.cos(b) * ru, h * u, Math.sin(b) * ru], [Math.cos(a) * rw, h * w, Math.sin(a) * rw], 0.06, 'brass'));
    }
  }
  return out;
};
/** a square bar from a to b */
export function beam(a: [number, number, number], b: [number, number, number], w: number, m: Slot): Part {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), L = A.distanceTo(B), e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize()));
  A.add(B).multiplyScalar(0.5);
  return { g: box(w, L, w), m, p: [A.x, A.y, A.z], r: [e.x, e.y, e.z] };
}

export const PROPS: Record<string, () => THREE.BufferGeometry> = {
  // relay: 1 unit = 1 tile, lens at y 4.5
  relay: () => build([
    { g: cyl(1.35, 1.6, 0.35, 8), m: 'stone', p: [0, 0.17, 0] }, { g: cyl(1.1, 1.25, 0.2, 8), m: 'iron', p: [0, 0.44, 0] }, { g: ring(1.18, 0.07, 24), m: 'teamGlow', p: [0, 0.5, 0], r: [Math.PI / 2, 0, 0] },
    ...lattice(0.82, 0.3, 3.5, 4).map(p => ({ ...p, p: [p.p![0], p.p![1] + 0.5, p.p![2]] as [number, number, number] })),
    { g: cyl(0.09, 0.09, 3.4, 6), m: 'copper', p: [0, 2.1, 0] }, { g: cyl(0.55, 0.3, 0.3, 10), m: 'brass', p: [0, 4.1, 0] }, { g: ball(0.36, 14, 10), m: 'teamGlow', p: [0, 4.55, 0] }, { g: cyl(0.12, 0.5, 0.22, 10), m: 'brass', p: [0, 5.02, 0] }, { g: cone(0.07, 0.6, 6), m: 'brass', p: [0, 5.4, 0] },
    ...[0, 1, 2, 3].map((i): Part => ({ g: cyl(0.035, 0.035, 0.8, 5), m: 'brass', p: [Math.cos(i * 1.571) * 0.42, 4.6, Math.sin(i * 1.571) * 0.42] })),
  ]),
  hoop: () => build([{ g: ring(0.86, 0.06, 28), m: 'brass', r: [Math.PI / 2, 0, 0] }, { g: ball(0.13, 8, 6), m: 'teamGlow', p: [0.86, 0, 0] }, { g: ball(0.13, 8, 6), m: 'teamGlow', p: [-0.86, 0, 0] }, { g: ring(0.98, 0.022, 28, 4), m: 'copper', r: [Math.PI / 2, 0, 0] }]),
  // a banner on a pole; the cloth hangs from x 0.05 to 1.05 and waves in the shader
  flag: () => { const c = new THREE.PlaneGeometry(1, 0.62, 10, 4); c.translate(0.55, 1.62, 0); const b = c.clone(); b.rotateY(Math.PI); b.translate(1.1, 0, 0); return build([{ g: cyl(0.032, 0.045, 2, 6), m: 'brass', p: [0, 1, 0] }, { g: ball(0.075, 7, 5), m: 'brass', p: [0, 2.03, 0] }, { g: c, m: 'cloth', spin: true }, { g: b, m: 'cloth', spin: true }]); },
  // plinth: radius 1, team stripe round the edge
  plinth: () => build([{ g: cyl(1, 1.05, 0.16, 8), m: 'stone', p: [0, 0.03, 0], r: [0, Math.PI / 8, 0] }, { g: ring(0.985, 0.028, 8, 4), m: 'paint', p: [0, 0.11, 0], r: [Math.PI / 2, 0, Math.PI / 8] }, { g: cyl(0.9, 0.9, 0.02, 8), m: 'iron', p: [0, 0.115, 0], r: [0, Math.PI / 8, 0] }]),
  // unit-cube scaffold, scaled to the building
  scaffold: () => {
    const p: Part[] = [];
    for (const x of [-0.5, 0, 0.5]) for (const z of [-0.5, 0.5]) p.push({ g: box(0.03, 1.05, 0.03), m: 'wood', p: [x, 0.52, z] });
    for (const z of [-0.5, 0.5]) p.push({ g: box(0.03, 1.05, 0.03), m: 'wood', p: [0.5, 0.52, z] });
    for (const y of [0.34, 0.68, 1.0]) for (const s of [-0.5, 0.5]) { p.push({ g: box(1.08, 0.022, 0.09), m: 'wood', p: [0, y, s] }, { g: box(0.09, 0.022, 1.08), m: 'wood', p: [s, y, 0] }); }
    for (const s of [-0.5, 0.5]) { p.push(beam([-0.5, 0.02, s], [0, 0.34, s], 0.016, 'brass'), beam([0.5, 0.34, s], [0, 0.68, s], 0.016, 'brass'), beam([s, 0.02, 0.5], [s, 0.34, 0], 0.016, 'brass')); }
    return build(p);
  },
  crane: () => build([{ g: box(0.12, 3.4, 0.12), m: 'iron', p: [0, 1.7, 0] }, { g: box(0.3, 0.3, 0.3), m: 'paint', p: [0, 3.1, 0], spin: true }, { g: box(2.6, 0.1, 0.1), m: 'brass', p: [0.8, 3.4, 0], spin: true }, { g: box(0.02, 1.2, 0.02), m: 'iron', p: [1.9, 2.8, 0], spin: true }, { g: box(0.3, 0.2, 0.3), m: 'wood', p: [1.9, 2.15, 0], spin: true }]),
  nugget: () => build([{ g: new THREE.OctahedronGeometry(0.22, 0), m: 'brass', s: [1, 1.2, 1] }, { g: new THREE.OctahedronGeometry(0.15, 0), m: 'glow', p: [0.12, 0.08, 0.05] }]),
  shell: () => build([{ g: ball(0.17, 8, 6), m: 'dark' }, { g: ball(0.2, 8, 6), m: 'glow', s: [0.9, 0.9, 0.9], p: [0, -0.05, 0] }]),
  lamp: () => build([{ g: cyl(0.05, 0.08, 1.5, 6), m: 'iron', p: [0, 0.75, 0] }, { g: cyl(0.16, 0.12, 0.08, 6), m: 'brass', p: [0, 1.5, 0] }, { g: ball(0.14, 8, 6), m: 'lamp', p: [0, 1.66, 0] }, { g: cone(0.19, 0.16, 6), m: 'brass', p: [0, 1.86, 0] }]),
  pylon: () => build([{ g: box(1.15, 0.3, 1.15), m: 'stone', p: [0, 0.15, 0] }, { g: cyl(0.42, 0.52, 2.5, 8), m: 'brass', p: [0, 1.5, 0] }, { g: ring(0.5, 0.07, 14), m: 'iron', p: [0, 0.75, 0], r: [Math.PI / 2, 0, 0] }, { g: ring(0.46, 0.07, 14), m: 'iron', p: [0, 2.2, 0], r: [Math.PI / 2, 0, 0] }, { g: cyl(0.6, 0.45, 0.25, 8), m: 'iron', p: [0, 2.85, 0] }, { g: ball(0.34, 12, 8), m: 'lamp', p: [0, 3.18, 0] }, { g: cone(0.4, 0.35, 8), m: 'copper', p: [0, 3.55, 0] }]),
  cog: () => build([{ g: gear(1, 16, 0.18, 5), m: 'brass' }, { g: cyl(0.2, 0.2, 0.3, 10), m: 'iron' }]),
  biggear: () => build([{ g: gear(1, 30, 0.07, 7, 0.16), m: 'brass' }, { g: cyl(0.2, 0.2, 0.09, 18), m: 'iron' }, { g: ring(0.85, 0.012, 48, 4), m: 'copper', p: [0, 0.035, 0], r: [Math.PI / 2, 0, 0] }]),
  darkgear: () => build([{ g: gear(1, 26, 0.12, 6, 0.18), m: 'iron' }, { g: cyl(0.22, 0.22, 0.16, 16), m: 'rust' }]),
  post: () => build([{ g: box(0.34, 0.95, 0.34), m: 'stone', p: [0, 0.47, 0] }, { g: box(0.44, 0.12, 0.44), m: 'stone', p: [0, 1, 0] }]),
  rock: () => { const g = new THREE.IcosahedronGeometry(1, 1), P = g.getAttribute('position'); for (let i = 0; i < P.count; i++) { const k = 0.78 + 0.3 * Math.abs(Math.sin(P.getX(i) * 5.1 + P.getY(i) * 3.7 + P.getZ(i) * 4.3)); P.setXYZ(i, P.getX(i) * k, P.getY(i) * k, P.getZ(i) * k); } g.computeVertexNormals(); return build([{ g, m: 'stone' }]); },
  slagrock: () => { const g = new THREE.IcosahedronGeometry(1, 1), P = g.getAttribute('position'); for (let i = 0; i < P.count; i++) { const k = 0.7 + 0.42 * Math.abs(Math.sin(P.getX(i) * 6.1 + P.getY(i) * 2.7 + P.getZ(i) * 5.3)); P.setXYZ(i, P.getX(i) * k, P.getY(i) * k, P.getZ(i) * k); } g.computeVertexNormals(); return build([{ g, m: 'slag' }]); },
  tuft: () => build(Array.from({ length: 7 }, (_, i): Part => { const a = i * 0.9, d = i ? 0.16 : 0; return { g: cone(0.05, 0.34 + (i % 3) * 0.1, 3), m: 'moss', p: [Math.cos(a) * d, 0.16, Math.sin(a) * d], r: [Math.sin(a) * d * 2.4, a, -Math.cos(a) * d * 2.4] }; })),
  bush: () => build([{ g: new THREE.IcosahedronGeometry(0.55, 1), m: 'moss', p: [0, 0.32, 0], s: [1, 0.8, 1] }, { g: new THREE.IcosahedronGeometry(0.4, 1), m: 'moss', p: [0.45, 0.24, 0.15], s: [1, 0.8, 1] }, { g: new THREE.IcosahedronGeometry(0.34, 1), m: 'moss', p: [-0.3, 0.2, 0.4], s: [1, 0.8, 1] }]),
  // a broken column of the old causeway
  ruin: () => build([{ g: box(1.1, 0.24, 1.1), m: 'stone', p: [0, 0.12, 0] }, { g: cyl(0.36, 0.42, 1.7, 9), m: 'stone', p: [0, 1.05, 0] }, { g: cyl(0.5, 0.38, 0.2, 9), m: 'stone', p: [0, 0.34, 0] }, { g: cyl(0.2, 0.35, 0.3, 7), m: 'stone', p: [0.06, 2.0, 0.03], r: [0.25, 0, 0.3] }, { g: cyl(0.36, 0.36, 0.95, 9), m: 'stone', p: [1.15, 0.3, 0.35], r: [Math.PI / 2, 0, 0.7] }, { g: ring(0.41, 0.04, 14), m: 'brass', p: [0, 1.35, 0], r: [Math.PI / 2, 0, 0] }]),
  crate: () => build([{ g: box(0.8, 0.7, 0.8), m: 'wood', p: [0, 0.35, 0] }, ...[-0.41, 0.41].flatMap((s): Part[] => [{ g: box(0.86, 0.08, 0.04), m: 'brass', p: [0, 0.62, s] }, { g: box(0.86, 0.08, 0.04), m: 'brass', p: [0, 0.08, s] }, { g: box(0.04, 0.08, 0.86), m: 'brass', p: [s, 0.62, 0] }, { g: box(0.04, 0.08, 0.86), m: 'brass', p: [s, 0.08, 0] }])]),
  barrel: () => build([{ g: cyl(0.3, 0.3, 0.85, 10), m: 'copper', p: [0, 0.43, 0] }, { g: ring(0.31, 0.03, 12), m: 'iron', p: [0, 0.2, 0], r: [Math.PI / 2, 0, 0] }, { g: ring(0.31, 0.03, 12), m: 'iron', p: [0, 0.66, 0], r: [Math.PI / 2, 0, 0] }]),
  ingots: () => build([0, 1, 2, 3, 4].map((i): Part => ({ g: box(0.7, 0.18, 0.26), m: i === 4 ? 'glow' : i % 2 ? 'copper' : 'brass', p: [0, 0.09 + (i > 2 ? 0.18 : 0), i > 2 ? (i - 3.5) * 0.32 : (i - 1) * 0.32] }))),
  // a big smelter stack for the edge of the world, 1 tall
  stack: () => build([{ g: cyl(0.1, 0.16, 1, 12), m: 'rust', p: [0, 0.5, 0] }, { g: ring(0.115, 0.018, 14), m: 'iron', p: [0, 0.96, 0], r: [Math.PI / 2, 0, 0] }, { g: ring(0.14, 0.015, 14), m: 'brass', p: [0, 0.5, 0], r: [Math.PI / 2, 0, 0] }, { g: cyl(0.095, 0.095, 0.02, 12), m: 'glow', p: [0, 0.99, 0] }]),
  // bridge pieces are scaled: x = along the walkers' way, z = across
  deck: () => { const p: Part[] = [{ g: box(1, 0.3, 1), m: 'stone', p: [0, -0.2, 0] }]; for (let i = 0; i < 9; i++) p.push({ g: box(0.1, 0.06, 0.985), m: i % 4 === 1 ? 'copper' : 'wood', p: [-0.444 + i * 0.111, -0.02, 0] }); return build(p); },
  rail: () => build([{ g: box(1, 0.09, 0.12), m: 'brass', p: [0, 0.78, 0] }, { g: box(1, 0.05, 0.06), m: 'iron', p: [0, 0.42, 0] }, ...[-0.5, -0.17, 0.17, 0.5].map((x): Part => ({ g: box(0.03, 0.8, 0.16), m: 'iron', p: [x, 0.4, 0] }))]),
  hulk: () => build([{ g: box(1, 0.3, 0.6), m: 'dark', p: [0, 0.15, 0] }, { g: box(0.5, 0.25, 0.4), m: 'rust', p: [0.1, 0.35, 0.05], r: [0.2, 0.3, 0.1] }, { g: cyl(0.05, 0.05, 0.7, 5), m: 'iron', p: [-0.4, 0.4, 0], r: [0, 0, 1.1] }]),
};
