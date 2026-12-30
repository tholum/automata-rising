// The 3D Arena: turns simulation states (10 a second) into a moving picture.
// Terrain, models, particles and the final picture live in terrain.ts, models.ts, fx.ts and post.ts.
// The simulation's (x, y) with y north is (x, height, -y) here.

import * as THREE from 'three';
import { seatPalette } from '../palette';
import type { BuildingKind, Fx, MapInfo, RenderState, UnitKind } from '../types';
import { prefersReducedMotion } from '../ui';
import type { CameraSnapshot } from './camera';
import { Effects } from './fx';
import { ModelBank, SHARED, type Model } from './models';
import { Post } from './post';
import { Governor, guessQuality, isSoftware, savedQuality, type QualityLevel, type QualitySetting } from './quality';
import type { ArenaRenderer } from './renderer2d';
import { Terrain, noiseTexture, type Look } from './terrain';

/** what the picture remembers about a unit between states */
interface UnitVis {
  id: number; owner: number; kind: UnitKind; x: number; z: number; px: number; pz: number; dir: number; to: number; speed: number; phase: number; aim: number; aimT: number; rec: number; roll: number; hp: number; max: number; flash: number; carry: boolean; puff: number; tick: number; work: number; workDir: number; shots: number;
}
interface BuildVis { id: number; owner: number; kind: BuildingKind; x: number; z: number; prog: number; built: number; hp: number; max: number; flash: number; aim: number; aimT: number; rec: number; puff: number; burn: number; busy: boolean; tick: number }
/** something dead that is still to be seen */
interface Ghost { model: string; owner: number; x: number; y: number; z: number; dir: number; t: number; life: number; mode: 'soldier' | 'hulk' | 'gyro' | 'building' | 'citadel'; vy: number; roll: number; puff: number }

const R_BUILD: Record<BuildingKind, number> = { citadel: 2.5, boiler: 1.4, pump: 1.4, barracks: 2.0, works: 2.1, skydock: 2.0, tower: 1.0 };
const RING: Record<UnitKind, number> = { tinker: 0.72, rifleman: 0.78, furnace: 0.95, tank: 1.5, walker: 1.3, gyro: 1.15 };
const TALL: Record<UnitKind, number> = { tinker: 2.25, rifleman: 2.6, furnace: 3.0, tank: 2.4, walker: 3.8, gyro: 1.5 };
const MUZZLE: Record<string, number> = { tinker: 0.9, rifleman: 1.5, furnace: 1.55, tank: 1.45, walker: 2.45, gyro: 3.8, tower: 2.35, citadel: 5.2 };
const STAND = 0.13;
const TAU = Math.PI * 2;
const lerpA = (a: number, b: number, k: number): number => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return a + d * k; };
const NONE = [0, 0, 0];

export class Renderer3D implements ArenaRenderer {
  readonly kind = '3d' as const;
  private r: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 16 / 9, 1.5, 600);
  private sun = new THREE.DirectionalLight(0xffffff, 3);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  private post: Post;
  private bank: ModelBank;
  private fx: Effects;
  private noise = noiseTexture();
  private terrain: Terrain | null = null;
  private vents: THREE.InstancedMesh;
  private env: THREE.WebGLRenderTarget | null = null;
  private labels = new Map<number, THREE.Sprite>();
  private gov: Governor;
  private setting: QualitySetting = savedQuality();
  private calm = prefersReducedMotion();

  private state: RenderState | null = null;
  private names: string[] = [];
  private units = new Map<number, UnitVis>();
  private builds = new Map<number, BuildVis>();
  private ghosts: Ghost[] = [];
  private colors: THREE.Color[] = [];
  private team: number[][] = [];
  private time = 0; private w = 800; private h = 500; private loading = false; private gone = false; private lost = false; private emitT = 0;
  private frustum = new THREE.Frustum();
  private m = new THREE.Matrix4(); private m2 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private q2 = new THREE.Quaternion(); private e = new THREE.Euler(0, 0, 0, 'YXZ'); private v = new THREE.Vector3(); private s = new THREE.Vector3(); private sphere = new THREE.Sphere();

  constructor(container: HTMLElement) {
    this.r = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
    const el = this.r.domElement; el.className = 'arena-canvas'; container.appendChild(el);
    this.r.toneMapping = THREE.NoToneMapping; this.r.shadowMap.type = THREE.PCFSoftShadowMap; this.r.info.autoReset = false;
    this.gov = new Governor(this.setting === 'auto' ? guessQuality(this.r.getContext()) : this.setting, this.setting === 'auto');
    this.r.shadowMap.enabled = this.gov.level > 0;
    for (let i = 0; i < 8; i++) { const c = new THREE.Color(seatPalette(i).hexNum), hsl = { h: 0, s: 0, l: 0 }; c.getHSL(hsl); if (i < 7) c.setHSL(hsl.h, Math.min(1, hsl.s * 1.25), hsl.l * 0.96); this.colors.push(c); this.team.push([c.r, c.g, c.b]); }
    const s = this.sun; s.castShadow = true; s.shadow.bias = -0.0007; s.shadow.normalBias = 0.05; s.shadow.radius = 2.5; this.scene.add(s, s.target, this.hemi); this.scene.fog = new THREE.Fog(0, 60, 200);
    this.post = new Post(this.r); this.bank = new ModelBank(this.scene); this.fx = new Effects(this.scene, [0, 2, 4][this.gov.level], this.calm);
    this.vents = this.makeVents(); this.applyQuality();
    el.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    el.addEventListener('webglcontextrestored', () => { this.lost = false; if (this.terrain) this.makeEnv(this.terrain.look); });
  }

  // ---------- quality

  get quality(): { setting: QualitySetting; level: QualityLevel; scale: number } { return { setting: this.setting, level: this.gov.level, scale: this.gov.scale }; }
  setQuality(q: QualitySetting): void { this.setting = q; if (q !== 'auto') this.gov.level = q; this.gov.setAuto(q === 'auto'); this.applyQuality(); }
  private applyQuality(): void {
    // Shadows on or off means new shaders and a hitch, so an automatic step down in the middle of a match keeps the small shadow map.
    const q = this.gov.level, sh = [1024, 1024, 2048][q], on = q > 0 || (this.setting === 'auto' && this.r.shadowMap.enabled);
    if (this.r.shadowMap.enabled !== on) { this.r.shadowMap.enabled = on; this.scene.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m && !Array.isArray(m)) m.needsUpdate = true; }); }
    this.sun.castShadow = on; if (on && this.sun.shadow.mapSize.x !== sh) { this.sun.shadow.mapSize.set(sh, sh); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null; }
    this.fx.scale = [0.45, 0.75, 1][q] * (this.calm ? 0.6 : 1); this.resize(this.w, this.h);
  }
  resize(width: number, height: number): void {
    this.w = Math.max(1, width); this.h = Math.max(1, height); const q = this.gov.level;
    const pr = Math.min(Math.min(window.devicePixelRatio || 1, [1, 1.5, 2][q]) * this.gov.scale, Math.sqrt([1.1e6, 2.2e6, 5e6][q] / (this.w * this.h)));
    this.r.setPixelRatio(pr); this.r.setSize(this.w, this.h, false); this.post.resize(Math.round(this.w * pr), Math.round(this.h * pr), [0, 2, 4][q]);
    this.camera.aspect = this.w / this.h; this.camera.updateProjectionMatrix();
  }

  // ---------- scene

  private makeVents(): THREE.InstancedMesh {
    const g = new THREE.CircleGeometry(1.7, 40).rotateX(-Math.PI / 2);
    const m = new THREE.InstancedMesh(g, new THREE.ShaderMaterial({ uniforms: { uTime: SHARED.uTime, tNoise: { value: this.noise } }, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6, vertexShader: 'varying vec2 vU,vP; void main(){ vU=position.xz; vec4 w=instanceMatrix*vec4(position,1.); vP=w.xz; gl_Position=projectionMatrix*viewMatrix*w; }', fragmentShader: 'varying vec2 vU,vP; uniform float uTime; uniform sampler2D tNoise; float n(vec2 p){ return texture2D(tNoise,p*.1).r; } void main(){ float r=length(vU); float a=uTime*.5+2.4*(1.-r); vec2 s=mat2(cos(a),-sin(a),sin(a),cos(a))*vU; float w=n(s*2.4)*1.1+.5*n(s*6.+uTime*.4)-.15; float e=r+(n(vU*4.+vP)-.5)*.9; float k=1.-smoothstep(.95,1.5,e); float hot=pow(max(w,0.),3.); gl_FragColor=vec4((vec3(.02,.95,.8)*hot*2.6+vec3(0.,.06,.06))*k+vec3(.0,.10,.09)*(1.-k),max(k,(1.-smoothstep(1.,1.7,r))*.4)); }' }), 40);
    m.count = 0; m.frustumCulled = false; m.renderOrder = 1; this.scene.add(m); return m;
  }
  /** a small painted sky, only used for reflections */
  private makeEnv(l: Look): void {
    const pm = new THREE.PMREMGenerator(this.r), sc = new THREE.Scene(), c = l.env.map((h) => new THREE.Color(h)), d = new THREE.Vector3(...l.sunDir).normalize();
    const dome = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 20), new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: { a: { value: c[0] }, b: { value: c[1] }, g: { value: c[2] }, d: { value: d } }, vertexShader: 'varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }', fragmentShader: 'varying vec3 p; uniform vec3 a,b,g,d; void main(){ vec3 q = normalize(p); float h = q.y, az = atan(q.z,q.x); vec3 c = mix(a*1.7, b*.9, smoothstep(0.,.55,h)); c = mix(c, g*.55, smoothstep(.02,-.25,h)); c *= .72+.5*smoothstep(-.2,.6,sin(az*3.+h*4.)*sin(az*7.-h*9.)); c += a*9.*pow(max(0.,dot(q,d)),60.) + a*1.6*pow(max(0.,dot(q,d)),5.); float w = smoothstep(.90,.96,sin(az*5.))*smoothstep(.10,.2,h)*smoothstep(.62,.4,h); c += vec3(1.6,1.45,1.25)*w; gl_FragColor = vec4(c,1.); }' }));
    sc.add(dome); const old = this.env; this.env = pm.fromScene(sc, 0.02); this.scene.environment = this.env.texture; this.scene.environmentIntensity = l.envI; old?.dispose(); dome.geometry.dispose(); (dome.material as THREE.Material).dispose(); pm.dispose();
  }

  setMap(map: MapInfo, names: string[]): void {
    this.names = names; this.state = null; this.units.clear(); this.builds.clear(); this.ghosts = []; this.fx.reset(); this.clearLabels();
    this.terrain?.dispose(); const t = (this.terrain = new Terrain(map, this.noise, this.gov.level)), l = t.look; this.scene.add(t.group);
    this.scene.background = new THREE.Color(l.sky); (this.scene.fog as THREE.Fog).color.setHex(l.fog); this.sun.color.setHex(l.sun); this.sun.intensity = l.sunI; this.hemi.color.setHex(l.hemiSky); this.hemi.groundColor.setHex(l.hemiGround); this.hemi.intensity = l.hemiI; SHARED.uRim.value.setHex(l.rim).multiplyScalar(0.55); this.post.look(l); this.makeEnv(l);
    t.vents.forEach((p, i) => { this.m.makeTranslation(p.x, 0.04, p.z); this.vents.setMatrixAt(i, this.m); }); this.vents.count = Math.min(40, t.vents.length); this.vents.instanceMatrix.needsUpdate = true;
    this.gov.rest(90);
  }

  /** compiles the shaders without freezing the page; the first picture can be drawn when it resolves */
  async warmUp(): Promise<void> { await this.r.compileAsync(this.scene, this.camera); }

  // ---------- simulation -> memory

  pushState(st: RenderState): void {
    const last = this.state, jump = !last || st.tick < last.tick || st.tick > last.tick + 12;
    if (jump) { this.units.clear(); this.builds.clear(); this.ghosts = []; this.fx.reset(); }
    this.state = st;
    for (const u of st.units) {
      const x = u.x, z = -u.y; let v = this.units.get(u.id);
      if (!v || v.kind !== u.kind || v.owner !== u.owner) { v = { id: u.id, owner: u.owner, kind: u.kind, x, z, px: x, pz: z, dir: u.dir, to: u.dir, speed: 0, phase: (u.id * 0.618) % 1, aim: u.dir, aimT: 9, rec: 0, roll: 0, hp: u.hp, max: u.max_hp, flash: 0, carry: u.carrying, puff: Math.random(), tick: st.tick, work: 0, workDir: 0, shots: 0 }; this.units.set(u.id, v); }
      v.px = v.x; v.pz = v.z; v.x = x; v.z = z; const d = Math.hypot(x - v.px, z - v.pz); if (d > 3) { v.px = x; v.pz = z; }
      v.speed = v.speed * 0.55 + Math.min(8, d * 10) * 0.45; if (d > 0.04) v.to = Math.atan2(-(z - v.pz), x - v.px); else if (v.aimT > 0.8) v.to = u.dir;
      if (u.hp < v.hp - 0.5) v.flash = 1; v.hp = u.hp; v.max = u.max_hp; v.carry = u.carrying; v.tick = st.tick;
      if (u.kind === 'tinker') { v.work = 0; if (v.speed < 0.6) { for (const o of st.ores) if (o.amount > 0 && Math.abs(o.x - u.x) < 2.2 && Math.abs(o.y - u.y) < 2.2) { v.work = 1; v.workDir = Math.atan2(o.y - u.y, o.x - u.x); break; } if (!v.work) for (const b of st.buildings) if (b.owner === u.owner && (b.built < 1 || b.hp < b.max_hp) && Math.hypot(b.x - u.x, b.y - u.y) < R_BUILD[b.kind] + 1.8) { v.work = 2; v.workDir = Math.atan2(b.y - u.y, b.x - u.x); break; } } }
    }
    for (const b of st.buildings) {
      let v = this.builds.get(b.id);
      if (!v) { v = { id: b.id, owner: b.owner, kind: b.kind, x: b.x, z: -b.y, prog: b.built >= 1 || jump ? b.built : 0.02, built: b.built, hp: b.hp, max: b.max_hp, flash: 0, aim: Math.random() * TAU, aimT: 9, rec: 0, puff: Math.random(), burn: 0, busy: false, tick: st.tick }; this.builds.set(b.id, v); if (!jump) for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU, r = R_BUILD[b.kind]; this.fx.puff(b.x + Math.cos(a) * r, 0.2, -b.y + Math.sin(a) * r, 0.4, 0.4, 1.2, 0.3, 0.4); } }
      if (b.built >= 1 && v.built < 1) { this.fx.sparks(v.x, 2.4, v.z, 24, 5, 5, 3.4, 0.9); this.fx.steam(v.x, 1.6, v.z, 12); }
      if (b.hp < v.hp - 0.5) v.flash = 1; v.hp = b.hp; v.max = b.max_hp; v.built = b.built; v.busy = b.queue.length > 0; v.tick = st.tick;
    }
    if (!jump) for (const f of st.fx) this.event(f, st);
    // whatever is gone without a word (its owner was knocked out) still gets an end
    for (const u of this.units.values()) if (u.tick !== st.tick) { this.units.delete(u.id); if (!jump) this.fx.after(Math.random() * 1.6, () => this.killUnit(u)); }
    for (const b of this.builds.values()) if (b.tick !== st.tick) { this.builds.delete(b.id); if (!jump) this.killBuilding(b, st.players[b.owner]?.alive === false); }
  }

  private nearestUnit(x: number, z: number, max: number, owner = -1, kind = ''): UnitVis | null { let best: UnitVis | null = null, d = max; for (const u of this.units.values()) { if ((owner >= 0 && u.owner !== owner) || (kind && u.kind !== kind)) continue; const q = Math.abs(u.x - x) + Math.abs(u.z - z); if (q < d) { d = q; best = u; } } return best; }

  private event(f: Fx, st: RenderState): void {
    const { fx } = this;
    switch (f.type) {
      case 'shot': case 'flame': {
        const x = f.from.x, z = -f.from.y, tx = f.to.x, tz = -f.to.y, L = Math.hypot(tx - x, tz - z) || 1, ux = (tx - x) / L, uz = (tz - z) / L, kind = f.type === 'flame' ? 'furnace' : f.kind, a = Math.atan2(-uz, ux);
        let r = 0.6, h = MUZZLE[kind] ?? 1; const b = kind === 'tower' || kind === 'citadel';
        if (b) { for (const v of this.builds.values()) if (v.owner === f.owner && Math.abs(v.x - x) + Math.abs(v.z - z) < 2.5) { v.aim = a; v.aimT = 0; v.rec = 1; r = kind === 'tower' ? 1.3 : 1.6; break; } }
        else { const u = this.nearestUnit(x, z, 1.4, f.owner, kind); if (u) { u.aim = a; u.aimT = 0; u.rec = 1; u.shots++; if (u.speed < 0.8) u.to = a; } r = kind === 'tank' ? 2.0 : kind === 'walker' ? 0.95 : kind === 'gyro' ? 1.5 : kind === 'furnace' ? 0.9 : 0.85; }
        if (!fx.near(x, z) && !fx.near(tx, tz)) return;
        const tu = this.nearestUnit(tx, tz, 1.2), th = tu?.kind === 'gyro' ? 4.2 : tu ? TALL[tu.kind] * 0.5 : 1.2, side = kind === 'walker' ? (st.tick % 2 ? 0.55 : -0.55) : 0, mx = x + ux * r - uz * side, mz = z + uz * r + ux * side, c = this.team[f.owner] ?? NONE;
        if (f.type === 'flame') { fx.flame(mx, h * 0.92, mz, tx, 0.6, tz); if (Math.random() < 0.4) fx.flash(tx, 1.4, tz, 0xff7a20, 26, 0.3); }
        else if (kind === 'tinker') fx.sparks(tx, 0.8, tz, 4, 3);
        else if (kind === 'tank') { fx.muzzle(mx, h, mz, ux, uz, 1.5); fx.flash(mx, h + 0.4, mz, 0xffb060, 45, 0.16); }
        else { const big = kind !== 'rifleman'; fx.muzzle(mx, h, mz, ux, uz, big ? 0.75 : 0.55); fx.tracer(mx, h, mz, tx, th, tz, big, c); if (Math.random() < 0.18) fx.flash(mx, h, mz, 0xffc060, 12, 0.08); }
        return;
      }
      case 'boom': if (fx.near(f.at.x, -f.at.y, 12)) fx.explode(f.at.x, 0.1, -f.at.y, Math.max(0.75, f.size * 0.72)); return;
      case 'death': {
        const x = f.at.x, z = -f.at.y;
        if (f.kind in R_BUILD) { for (const b of this.builds.values()) if (b.owner === f.owner && b.kind === f.kind && b.tick !== st.tick && Math.abs(b.x - x) + Math.abs(b.z - z) < 1) { this.builds.delete(b.id); this.killBuilding(b, false); return; } return; }
        let best: UnitVis | null = null, d = 2.5; for (const u of this.units.values()) if (u.owner === f.owner && u.kind === f.kind && u.tick !== st.tick) { const q = Math.hypot(u.x - x, u.z - z); if (q < d) { d = q; best = u; } }
        if (best) { this.units.delete(best.id); this.killUnit(best); } return;
      }
      case 'knockout': { const x = f.at.x, z = -f.at.y; for (const b of this.builds.values()) if (b.kind === 'citadel' && b.owner === f.seat) this.builds.delete(b.id); this.ghosts.push({ model: 'citadel', owner: f.seat, x, y: STAND, z, dir: 0, t: 0, life: 40, mode: 'citadel', vy: 0, roll: 0, puff: 0 }); this.fx.citadel(x, z, this.team[f.seat] ?? NONE); return; }
    }
  }
  private killUnit(u: UnitVis): void {
    const { fx } = this, air = u.kind === 'gyro', man = u.kind === 'tinker' || u.kind === 'rifleman' || u.kind === 'furnace', seen = fx.near(u.x, u.z, 10);
    if (this.ghosts.length > 90) this.ghosts.splice(this.ghosts.findIndex((g) => g.mode !== 'citadel'), 1);
    this.ghosts.push({ model: u.kind, owner: u.owner, x: u.x, y: air ? this.bank.models.gyro.cfg.lift! : 0, z: u.z, dir: u.dir, t: 0, life: man ? 5 : air ? 9 : 16, mode: man ? 'soldier' : air ? 'gyro' : 'hulk', vy: 0, roll: 0, puff: 0 });
    if (!seen) return;
    if (man) { fx.steam(u.x, 1.1, u.z, 4); fx.sparks(u.x, 1.1, u.z, 7, 3.4); if (u.kind === 'furnace') fx.explode(u.x, 0.4, u.z, 0.8); return; }
    if (air) { fx.explode(u.x, 4.1, u.z, 0.8, false); return; }
    fx.explode(u.x, 0.5, u.z, 1.35); fx.debris(u.x, 0.8, u.z, 16, 1.2, true);
  }
  private killBuilding(b: BuildVis, late: boolean): void {
    const { fx } = this, r = R_BUILD[b.kind];
    if (b.kind === 'citadel') return;
    fx.after(late ? 0.9 + Math.random() * 1.3 : 0, () => { this.ghosts.push({ model: b.kind, owner: b.owner, x: b.x, y: STAND, z: b.z, dir: 0, t: 0, life: 30, mode: 'building', vy: 0, roll: Math.random() < 0.5 ? 1 : -1, puff: 0 }); if (!fx.near(b.x, b.z, 14)) return; for (let i = 0; i < 3 + r; i++) fx.after(i * 0.12, () => fx.explode(b.x + (Math.random() - 0.5) * r * 1.4, 0.4 + Math.random() * 1.6, b.z + (Math.random() - 0.5) * r * 1.4, 0.7 + r * 0.25, i === 0)); fx.debris(b.x, 1.2, b.z, 14 + r * 12, 1.6, true); });
  }

  // ---------- memory -> picture

  private seen = (x: number, y: number, z: number, r: number): boolean => this.frustum.intersectsSphere(this.sphere.set(this.v.set(x, y, z), r));
  /** detail level from the size on screen */
  private lod(m: Model, x: number, z: number, big = 1): number {
    const n = m.lods.length; if (n === 1) return 0;
    const px = (m.cfg.size * this.h * 1.37) / Math.hypot(x - this.camera.position.x, this.camera.position.y, z - this.camera.position.z), q = this.gov.level, k = [1.9, 1.15, 0.8][q] * big * (this.units.size > 220 ? 1.25 : 1);
    return Math.min(n - 1, px > 125 * k ? 0 : px > 40 * k ? 1 : 2);
  }
  private put(m: Model, lod: number, x: number, y: number, z: number, turn: number, pitch: number, roll: number, scale: number, c: ArrayLike<number>, flash: number, a0: number, a1: number, a2: number, a3: number): void {
    this.q.setFromEuler(this.e.set(pitch, turn, roll)); if (m.cfg.yaw) this.q.multiply(this.q2.setFromAxisAngle(UP, m.cfg.yaw));
    this.m.compose(this.v.set(x, y, z), this.q, this.s.setScalar(m.scale * scale)); m.lods[lod].add(this.m, c, flash, a0, a1, a2, a3);
  }
  private prop(k: string, x: number, y: number, z: number, turn: number, sx: number, sy: number, sz: number, c: ArrayLike<number> = NONE, a0 = 0, a1 = 0, rx = 0, rz = 0): void { this.q.setFromEuler(this.e.set(rx, turn, rz)); this.bank.props[k].add(this.m.compose(this.v.set(x, y, z), this.q, this.s.set(sx, sy, sz)), c, 0, a0, a1, 1, 0); }
  /** writes frame numbers for a clip: LOD 0 blends two frames, the others take the nearest */
  private f0 = 0; private f1 = 0;
  private clip(m: Model, name: string, t: number, loop: boolean): void { const c = m.clips?.[name]; if (!c) { this.f0 = this.f1 = 0; return; } const f = loop ? ((t * c.fps) % c.n + c.n) % c.n : Math.min(c.n - 1.001, t * c.fps), i = Math.floor(f); this.f0 = c.start + f; this.f1 = c.start + (loop ? (i + 1) % c.n : Math.min(c.n - 1, i + 1)); }

  render(alpha: number, dt: number, cam: CameraSnapshot): void {
    if (this.lost || this.gone) return;
    this.time += dt; const { fx, bank, camera, time } = this; SHARED.uTime.value = time;
    // camera round the point it looks at; tall screens step back so that the width still shows enough
    const dist = cam.zoom * 1.18 * (camera.aspect < 1 ? 1 + (1 - camera.aspect) * 0.55 : 1), sh = this.calm ? 0 : fx.shake * Math.min(1.4, dist * 0.02), sx = cam.x + cam.shakeX * 0.4 + Math.sin(time * 47) * sh, sz = -cam.y - cam.shakeY * 0.4 + Math.cos(time * 53) * sh;
    camera.position.set(sx + Math.sin(cam.yaw) * Math.cos(cam.pitch) * dist, Math.sin(cam.pitch) * dist, sz + Math.cos(cam.yaw) * Math.cos(cam.pitch) * dist); camera.lookAt(sx, 0.6, sz); camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.m2.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const half = dist * 0.5 * Math.max(1, camera.aspect) + 8; fx.focus = { x: sx, z: sz, r: half };
    const fog = this.scene.fog as THREE.Fog; fog.near = dist * 1.12; fog.far = dist * 3.4 + 70;
    if (this.terrain) this.light(sx, sz, half, this.terrain.look);

    if (this.terrain) { this.terrain.draw(bank.props, time, this.seen); this.ambience(dt); }
    if (this.state) { this.drawUnits(dt, alpha, cam); this.drawBuildings(dt, cam); this.drawGhosts(dt); this.drawField(this.state, alpha, dt); }
    bank.commit(); fx.update(dt);
    this.r.info.reset(); this.post.render(this.scene, camera, time);
    if (!this.loading) { this.loading = true; void bank.load((o) => { this.scene.add(o); o.visible = true; const p = this.r.compileAsync(o, camera, this.scene); this.scene.remove(o); return p; }, Math.min(4, this.r.capabilities.getMaxAnisotropy()), () => this.gov.rest(12)); }
  }
  /** call with the real time between two frames, so that the quality can follow */
  measure(ms: number): void { if (this.gov.frame(ms)) this.applyQuality(); }

  private light(x: number, z: number, half: number, l: Look): void {
    const s = this.sun, c = s.shadow.camera, e = Math.min(half, 95); s.target.position.set(x, 0, z);
    // move in whole shadow pixels, or the edges crawl while the camera glides
    const t = (e * 2) / s.shadow.mapSize.x; s.target.position.x = Math.round(x / t) * t; s.target.position.z = Math.round(z / t) * t;
    s.position.set(...l.sunDir).normalize().multiplyScalar(90).add(s.target.position); s.target.updateMatrixWorld(); if (Math.abs(c.right - e) > 0.5) { c.left = c.bottom = -e; c.right = c.top = e; c.near = 20; c.far = 190; c.updateProjectionMatrix(); }
  }
  private ambience(dt: number): void {
    const { fx, terrain } = this; this.emitT += dt; if (this.emitT < 0.09 || !terrain) return; this.emitT = 0;
    for (const e of terrain.emitters) { if (!fx.near(e.x, e.z, 14)) continue; const p = Math.random(); if (e.kind === 'ember' ? p < 0.10 : e.kind === 'smoke' ? p < 0.10 : p < 0.05) { if (e.kind === 'ember') fx.ember(e.x, e.y, e.z); else if (e.kind === 'smoke') fx.puff(e.x, e.y, e.z, e.y < 0 ? 1.3 : 0.5, e.y < 0 ? 0.13 : 0.1, 4.5, 1.1, 0.35); else fx.steam(e.x, e.y, e.z, 7); } }
    for (const v of terrain.vents) if (fx.near(v.x, v.z, 2) && Math.random() < 0.35) fx.fire.emit({ x: v.x + (Math.random() - 0.5) * 2, y: 0.1, z: v.z + (Math.random() - 0.5) * 2, vy: 1.1 + Math.random(), s0: 0.09, s1: 0.32, life: 1.6, r: 0.15, g: 1.9, b: 1.6, r1: 0, g1: 0.5, b1: 0.6, k: 4 });
  }

  private drawUnits(dt: number, al: number, cam: CameraSnapshot): void {
    const { fx, bank, time } = this, blob = this.gov.level === 0 ? 0.62 : 0.34, far = cam.zoom > 75;
    for (const u of this.units.values()) {
      const x = u.px + (u.x - u.px) * al, z = u.pz + (u.z - u.pz) * al, m = bank.models[u.kind], air = u.kind === 'gyro', c = this.team[u.owner] ?? NONE;
      u.aimT += dt; u.rec = Math.max(0, u.rec - dt * 6); u.flash = Math.max(0, u.flash - dt * 6); const old = u.dir; u.dir = lerpA(u.dir, u.work ? u.workDir : u.to, Math.min(1, dt * (air ? 5 : 9)));
      if (!this.seen(x, air ? 4 : 1, z, 3.5)) continue;
      const fl = u.flash * 0.22, turn = u.dir + Math.PI / 2, lod = this.lod(m, x, z); let top = TALL[u.kind];
      fx.marks.add(x, z, RING[u.kind] * (air ? 1.1 : 1.35), NONE, blob * (air ? 0.8 : 1), 1, 0); fx.marks.add(x, z, RING[u.kind], [c[0] * 1.35, c[1] * 1.35, c[2] * 1.35], air ? 0.6 : 0.95, 0, far ? 0.11 : 0.065);
      if (m.clips || u.kind === 'tinker' || u.kind === 'rifleman' || u.kind === 'furnace') {
        const walk = u.speed > 0.45; u.phase += dt * (walk ? u.speed * 0.52 : 1);
        if (walk) this.clip(m, 'walk', u.phase, true); else if (u.aimT < 0.55) this.clip(m, 'attack', 0.25 + u.aimT * 0.9, false); else if (u.work) this.clip(m, 'attack', u.phase * 1.1, true); else this.clip(m, 'idle', u.phase, true);
        this.put(m, lod, x, m.real ? 0 : Math.abs(Math.sin(u.phase * 7)) * (walk ? 0.1 : 0), z, turn, 0, 0, 1, c, fl, lod ? Math.floor(this.f0) : this.f0, this.f1, 1, 0);
        if (u.carry) this.prop('nugget', x - Math.cos(u.dir) * 0.42, 1.5, z + Math.sin(u.dir) * 0.42, u.dir + time, 1.25, 1.25, 1.25);
        if (u.work && Math.random() < dt * 3) fx.sparks(x + Math.cos(u.workDir) * 0.8, 0.8, z - Math.sin(u.workDir) * 0.8, 3, 2.6, 4, 2.6, 0.9);
      } else if (u.kind === 'tank') {
        const rel = u.aimT < 2.5 ? u.aim - u.dir : 0; u.roll = lerpA(u.roll, rel, Math.min(1, dt * 8)); const rock = u.rec * u.rec * 0.05, sh = u.speed > 0.3 ? Math.sin(time * 31 + u.id) * 0.012 : 0;
        this.put(m, lod, x - Math.cos(u.aim) * u.rec * 0.12, sh, z + Math.sin(u.aim) * u.rec * 0.12, turn, -rock, 0, 1, c, fl, 0, u.roll, 1, 0); this.stack(u, x, z, 0.62, 1.9, dt, 0.12);
        if (u.speed > 0.5 && Math.random() < dt * 5) fx.puff(x - Math.cos(u.dir) * 1.4, 0.15, z + Math.sin(u.dir) * 1.4, 0.3, 0.26, 1, 0.3, 0.3);
      } else if (u.kind === 'walker') {
        const amp = Math.min(1, u.speed / 1.6); u.phase += dt * u.speed * 1.55; const face = u.aimT < 1.2 && u.speed < 0.8 ? u.aim + Math.PI / 2 : turn;
        this.put(m, lod, x, Math.abs(Math.sin(u.phase)) * 0.1 * amp, z, face, u.rec * -0.05, Math.sin(u.phase) * 0.035 * amp, 1, c, fl, u.phase, 0, 1, amp); this.stack(u, x, z, -0.3, 3.4, dt, 0.16);
      } else {
        const y = m.cfg.lift! + Math.sin(time * 2.2 + u.id) * 0.18, turnRate = Math.max(-1, Math.min(1, (((old - u.dir + 3 * Math.PI) % TAU) - Math.PI) / Math.max(dt, 0.005) / 2.5)); u.roll += (turnRate * 0.5 - u.roll) * Math.min(1, dt * 4);
        this.put(m, lod, x, y - 0.6, z, turn, Math.min(0.24, u.speed * 0.045), u.roll, 1, c, fl, 0, time * 27 + u.id, 1, 0); top += y - 0.3;
        // its colour also hangs in the air, tied to the shadow on the ground
        if (lod < 2) fx.fire.emit({ x: x - Math.cos(u.dir) * 1.6, y, z: z + Math.sin(u.dir) * 1.6, s0: 0.16, s1: 0.05, life: 0.35, r: c[0] * 1.6, g: c[1] * 1.6, b: c[2] * 1.6, a: 0.5 * Math.min(1, dt * 60), k: 4 });
      }
      const f = u.hp / u.max; if (f < 0.995 && !far) fx.bars.add(x, top + 0.35, z, u.kind === 'tank' || u.kind === 'walker' ? 0.95 : 0.65, f, f > 0.35 ? [c[0] * 1.2, c[1] * 1.2, c[2] * 1.2] : [0.95, 0.09, 0.03]);
      if (f < 0.45 && Math.random() < dt * 4 && (u.kind === 'tank' || u.kind === 'walker' || air)) fx.puff(x, air ? m.cfg.lift! : 1.6, z, 0.3, 0.09, 1.6, 1.1, 0.55);
    }
  }
  private stack(u: UnitVis, x: number, z: number, back: number, h: number, dt: number, s: number): void { u.puff += dt * (u.speed > 0.4 ? 4 : 1.2) * this.fx.scale; if (u.puff > 1) { u.puff = 0; this.fx.puff(x - Math.cos(u.dir) * back, h, z + Math.sin(u.dir) * back, s, 0.28, 1.5, 1, 0.32); } }

  private drawBuildings(dt: number, cam: CameraSnapshot): void {
    const { fx, bank, time } = this, shown = new Set<number>(), face = 0.35;
    for (const b of this.builds.values()) {
      const m = bank.models[b.kind], r = R_BUILD[b.kind], c = this.team[b.owner] ?? NONE, vis = this.seen(b.x, 2, b.z, r + 5);
      b.prog += (Math.max(0.05, b.built) - b.prog) * Math.min(1, dt * 5); b.flash = Math.max(0, b.flash - dt * 5); b.aimT += dt; b.rec = Math.max(0, b.rec - dt * 7);
      if (b.kind === 'citadel') { this.label(b); shown.add(b.owner); }
      if (!vis) continue;
      const lod = this.lod(m, b.x, b.z, 2), p = b.prog > 0.995 ? 1 : b.prog, fl = b.flash * 0.1, H = m.dim[1] * m.scale, busy = b.busy && b.built >= 1;
      fx.marks.add(b.x, b.z, r * 1.75, NONE, 0.62, 1, 0); this.prop('plinth', b.x, 0, b.z, 0, r * 1.24, 1, r * 1.24, c);
      this.put(m, lod, b.x, STAND, b.z, 0, 0, 0, 1 + (busy ? Math.sin(time * 9) * 0.004 : 0), c, fl, 0, 0, p, 0);
      if (b.kind === 'citadel') for (const [fx2, fz, k] of FLAGS) this.prop('flag', b.x + fx2, STAND, b.z + fz, face, 1.5 * k, 1.5 * k, 1.5 * k, c, fx2 * 3);
      else if (p === 1) this.prop('flag', b.x - r * 0.98, STAND, b.z + r * 0.62, face, 1.15, 1.15, 1.15, c, b.id);
      if (b.kind === 'tower' && p > 0.9) { const g = bank.models.gun; if (b.aimT > 3) b.aim += dt * 0.35; this.put(g, Math.min(lod, g.lods.length - 1), b.x - Math.cos(b.aim) * b.rec * 0.18, STAND + H - 0.12, b.z + Math.sin(b.aim) * b.rec * 0.18, b.aim + Math.PI / 2, 0, 0, 1, c, fl, 0, 0, 1, 0); }
      if (b.built < 1) {
        const w = Math.max(m.dim[0], 0.4) * m.scale + 0.7, d = Math.max(m.dim[2], 0.4) * m.scale + 0.7; this.prop('scaffold', b.x, STAND, b.z, 0, w, H * 1.02, d); this.prop('crane', b.x + w * 0.5 + 0.4, 0, b.z - d * 0.4, 0, 1, Math.max(1, H / 3.6), 1, c, 0, 2.6 + Math.sin(time * 0.7 + b.id) * 0.9);
        if (Math.random() < dt * 9) { const a = Math.random() * TAU; fx.sparks(b.x + (Math.cos(a) * w) / 2, STAND + H * p, b.z + (Math.sin(a) * d) / 2, 5, 2.4, 5, 3, 1); }
        continue;
      }
      const f = b.hp / b.max; b.puff += dt * (b.kind === 'boiler' ? 4 : busy ? 5 : b.kind === 'citadel' ? 3 : 1.4) * fx.scale;
      if (b.puff > 1 && m.cfg.smoke && m.tops.length) { b.puff = 0; const t = m.tops[Math.floor(Math.random() * Math.min(m.cfg.smoke, m.tops.length))]; fx.puff(b.x + t[0] * m.scale, STAND + t[1] * m.scale, b.z + t[2] * m.scale, 0.27, busy || b.kind === 'boiler' ? 0.3 : 0.5, 3.4, 1.1, 0.36); }
      if (busy && (b.kind === 'works' || b.kind === 'barracks') && Math.random() < dt * 2.2) fx.sparks(b.x + (Math.random() - 0.5) * 2, 0.8, b.z + r, 5, 3);
      if (b.kind === 'pump' && Math.random() < dt * 5) fx.fire.emit({ x: b.x + (Math.random() - 0.5) * 2.4, y: 0.4, z: b.z + (Math.random() - 0.5) * 2.4, vy: 1.3, s0: 0.1, s1: 0.3, life: 1.4, r: 0.1, g: 1.8, b: 1.5, k: 4 });
      if (f < 0.7 && Math.random() < dt * (f < 0.35 ? 20 : 8) * fx.scale) { const n = f < 0.35 ? 3 : 1, i = Math.floor(Math.random() * n), ox = Math.sin(b.id * 7 + i * 2.1) * r * 0.55, oz = Math.cos(b.id * 5 + i * 2.6) * r * 0.55, y = H * (0.45 + 0.12 * i); fx.puff(b.x + ox, y + 0.5, b.z + oz, 0.5, 0.075, 2.8, 1.7, 0.7); if (f < 0.5) for (let k = 0; k < 2; k++) fx.fire.emit({ x: b.x + ox + (Math.random() - 0.5) * 0.6, y, z: b.z + oz + (Math.random() - 0.5) * 0.6, vy: 2, s0: 0.5, s1: 0.2, life: 0.7, r: 3.2, g: 1.1, b: 0.2, r1: 1, g1: 0.1, b1: 0, k: 7 }); }
      if (f < 0.995) fx.bars.add(b.x, H + (b.kind === 'citadel' ? 1.0 : b.kind === 'tower' ? 2 : 0.7), b.z, b.kind === 'citadel' ? 2.1 : 1.3, f, f > 0.35 ? [c[0] * 1.2, c[1] * 1.2, c[2] * 1.2] : [0.95, 0.09, 0.03]);
    }
    for (const [seat, s] of this.labels) if (!shown.has(seat)) s.visible = false;
    void cam;
  }

  private drawGhosts(dt: number): void {
    const { fx, bank } = this;
    for (const g of this.ghosts) {
      g.t += dt; const m = bank.models[g.model], c = this.team[g.owner] ?? NONE, end = Math.max(0, g.t - (g.life - 2.5)) * 0.8; if (!this.seen(g.x, 1, g.z, 7)) continue;
      if (g.mode === 'soldier') { this.clip(m, 'death', g.t, false); const lod = this.lod(m, g.x, g.z), b = m.real ? 0 : Math.min(1.5, g.t * 4); this.put(m, lod, g.x, -end * 0.4, g.z, g.dir + Math.PI / 2, -b, 0, 1, c, -Math.min(0.55, g.t * 0.3), lod ? Math.floor(this.f0) : this.f0, this.f1, 1, 0); }
      else if (g.mode === 'hulk') { g.puff += dt * (g.t < 9 ? 5 : 1.5) * fx.scale; if (g.puff > 1) { g.puff = 0; fx.puff(g.x, 1.3, g.z, 0.42, 0.07, 2.6, 1.5, 0.6); if (g.t < 6) fx.fire.emit({ x: g.x + (Math.random() - 0.5) * 0.7, y: 0.9, z: g.z + (Math.random() - 0.5) * 0.7, vy: 1.6, s0: 0.45, s1: 0.15, life: 0.7, r: 3, g: 1, b: 0.2, r1: 1, g1: 0.1, b1: 0, k: 7 }); } this.put(m, Math.max(1, this.lod(m, g.x, g.z)) % m.lods.length, g.x, -0.12 - end * 0.7, g.z, g.dir + Math.PI / 2, g.model === 'walker' ? Math.min(1.35, g.t * g.t * 2.2) : 0.07, 0.12, 1, c, -0.92, 0, g.owner + 0.6, 1, 0); }
      else if (g.mode === 'gyro') { if (g.y > 0.1) { g.vy += 6 * dt; g.y -= g.vy * dt; g.dir += dt * 7; g.x += Math.cos(g.dir) * dt * 1.5; g.z -= Math.sin(g.dir) * dt * 1.5; if (Math.random() < dt * 30) fx.puff(g.x, g.y + 0.3, g.z, 0.35, 0.08, 1.4, 0.4, 0.6); if (g.y <= 0.1) { g.y = 0; fx.explode(g.x, 0.2, g.z, 1.1); fx.debris(g.x, 0.5, g.z, 10, 1, true); } } this.put(m, Math.min(1, m.lods.length - 1), g.x, g.y - 0.2 - end * 0.6, g.z, g.dir + Math.PI / 2, 0.15, g.y > 0.1 ? 0.3 : 0.45, 1, c, -0.85, 0, g.dir * 3, 1, 0); }
      else {
        const cit = g.mode === 'citadel', H = m.dim[1] * m.scale, r = R_BUILD[g.model as BuildingKind], wait = cit ? 0.98 : 0.05, k = Math.min(1, Math.max(0, g.t - wait) / (cit ? 0.5 : 1.1));
        this.prop('plinth', g.x, -end * 0.1, g.z, 0, r * 1.24, 1, r * 1.24, k > 0.5 ? DEAD : c);
        if (k < 1) { const shakeK = cit && g.t < wait ? g.t / wait : 0; this.put(m, Math.min(1, m.lods.length - 1), g.x + Math.sin(g.t * 60) * 0.08 * shakeK, STAND - H * 0.75 * k * k, g.z + Math.cos(g.t * 71) * 0.08 * shakeK, 0, k * 0.12, k * 0.2 * (g.roll || 1), 1 + shakeK * 0.03, c, cit && g.t < wait ? shakeK * shakeK * 0.7 : -k * 0.8, 0, 0, 1, 0); }
        else { const n = cit ? 7 : 2 + Math.round(r); for (let i = 0; i < n; i++) { const a = i * 2.4 + g.x, d = r * (0.25 + 0.6 * ((i * 0.37) % 1)), s = r * (0.34 + 0.3 * ((i * 0.61) % 1)); this.prop(i % 3 ? 'hulk' : 'slagrock', g.x + Math.cos(a) * d, STAND - end * 0.4, g.z + Math.sin(a) * d, a * 3, s * 1.3, s * (i % 3 ? 1.2 : 0.7), s * 1.1, NONE, 0, 0, Math.sin(a * 5) * 0.3, Math.cos(a * 3) * 0.3); }
          g.puff += dt * (cit ? 9 : 4) * fx.scale * (g.t < 14 ? 1 : 0.3); if (g.puff > 1) { g.puff = 0; const a = Math.random() * TAU, d = Math.random() * r * 0.8; fx.puff(g.x + Math.cos(a) * d, 0.8, g.z + Math.sin(a) * d, cit ? 0.95 : 0.55, 0.06, cit ? 5 : 3.2, 2, 0.62); if (g.t < 12) for (let i = 0; i < 2; i++) fx.fire.emit({ x: g.x + Math.cos(a) * d, y: 0.5, z: g.z + Math.sin(a) * d, vy: 2.2, s0: cit ? 0.9 : 0.55, s1: 0.2, life: 0.9, r: 3, g: 1, b: 0.18, r1: 1, g1: 0.1, b1: 0, k: 7 }); } }
      }
    }
    this.ghosts = this.ghosts.filter((g) => g.t < g.life);
  }

  private drawField(st: RenderState, al: number, dt: number): void {
    const { fx, bank, time } = this, ore = bank.models.ore, now = st.tick - 1 + al;
    for (const o of st.ores) if (o.amount > 0 && this.seen(o.x, 0.5, -o.y, 2)) { const s = 0.5 + 0.5 * Math.min(1, o.amount / 1000); fx.marks.add(o.x, -o.y, 1.7 * s, NONE, 0.5, 1, 0); this.put(ore, this.lod(ore, o.x, -o.y, 1.6), o.x, -0.12, -o.y, o.id * 2.4, 0, 0, s, NONE, 0, 0, 0, 1, 0); if (Math.random() < dt * 0.4) fx.fire.emit({ x: o.x + Math.random() - 0.5, y: 0.6 + Math.random() * 0.8, z: -o.y + Math.random() - 0.5, s0: 0.03, s1: 0.24, life: 0.5, r: 4, g: 2.8, b: 0.9, k: 4 }); }
    st.relays.forEach((r) => {
      const x = r.x, z = -r.y, k = r.worth > 1 ? 1.4 : 1.12; if (!this.seen(x, 6, z, 14)) return;
      const c = r.owner !== null ? this.team[r.owner] : NEUTRAL, own = r.owner !== null;
      fx.marks.add(x, z, 2.7 * k, NONE, 0.55, 1, 0); this.prop('relay', x, 0, z, 0.4, k, k, k, c); const y = 4.55 * k; this.prop('hoop', x, y, z, time * 0.9, k, k, k, c, 0, 0, 0.5, 0); this.prop('hoop', x, y, z, -time * 1.3, k * 1.35, k * 1.35, k * 1.35, c, 0, 0, -0.35, 0.4);
      fx.marks.add(x, z, 5, c, own ? 0.75 : 0.3, 2, 0.07, own ? 36 : 24, own ? 0.6 : 0.15);
      if (own) { const cc = this.colors[r.owner!]; fx.beam(x, y, z, 0.62 * k, 26, cc, 1.5); fx.beam(x, y, z, 0.2 * k, 30, cc, 4); if (Math.random() < dt * 5) fx.fire.emit({ x: x + (Math.random() - 0.5) * 0.8, y, z: z + (Math.random() - 0.5) * 0.8, vy: 4 + Math.random() * 3, s0: 0.12, s1: 0.03, life: 1.8, r: c[0] * 4, g: c[1] * 4, b: c[2] * 4, k: 4 }); }
      if (r.capturing !== null) { const q = this.team[r.capturing]; fx.marks.add(x, z, 4.6, [q[0] * 1.8, q[1] * 1.8, q[2] * 1.8], 1, 3, 0.17, r.progress); }
    });
    for (const s of st.shells) {
      const p = Math.max(0, Math.min(1, (now - s.start_tick) / Math.max(1, s.land_tick - s.start_tick))), c = this.team[s.owner] ?? NONE, tx = s.to.x, tz = -s.to.y, L = Math.hypot(tx - s.from.x, tz + s.from.y);
      if (this.seen(tx, 0, tz, 3)) fx.marks.add(tx, tz, 1.5, [1.6 + c[0], 0.35 + c[1] * 0.6, 0.08 + c[2] * 0.6], 0.55 + p * 0.45, 4, 0.06, p, 0, 0.07);
      const x = s.from.x + (tx - s.from.x) * p, z = -s.from.y + (tz + s.from.y) * p, y = 1.4 * (1 - p) + 0.2 * p + Math.sin(p * Math.PI) * (1.6 + L * 0.28); if (!this.seen(x, y, z, 1)) continue;
      this.prop('shell', x, y, z, time * 9, 1.5, 1.5, 1.5); fx.fire.emit({ x, y, z, s0: 0.3, s1: 0.08, life: 0.24, r: 4.5, g: 1.7, b: 0.35, a: Math.min(1, dt * 50), k: 4 }); if (Math.random() < dt * 34 * fx.scale) fx.smoke.emit({ x, y, z, s0: 0.12, s1: 0.5, life: 0.9, r: 0.42, g: 0.39, b: 0.36, a: 0.45, k: Math.floor(Math.random() * 4) });
    }
  }

  private label(b: BuildVis): void {
    let s = this.labels.get(b.owner);
    if (!s) { s = nameplate(this.names[b.owner] ?? `Bot ${b.owner + 1}`, seatPalette(b.owner).hex); this.labels.set(b.owner, s); this.scene.add(s); }
    s.visible = true; s.position.set(b.x, 8.6, b.z); const k = 0.036 * Math.min(1, 700 / this.h + 0.2) * (this.camera.aspect < 1 ? 0.8 : 1); s.scale.set(k * 5, k, 1);
  }
  private clearLabels(): void { for (const s of this.labels.values()) { s.material.map?.dispose(); s.material.dispose(); s.removeFromParent(); } this.labels.clear(); }

  /** numbers for tests and the bench page */
  stats(): { calls: number; triangles: number; units: number; level: QualityLevel; scale: number; models: number } { return { calls: this.r.info.render.calls, triangles: this.r.info.render.triangles, units: this.units.size, level: this.gov.level, scale: this.gov.scale, models: Object.values(this.bank.models).filter((m) => m.real).length }; }

  dispose(): void {
    if (this.gone) return; this.gone = true;
    this.clearLabels(); this.terrain?.dispose(); this.bank.dispose(); this.fx.dispose(); this.post.dispose(); this.env?.dispose(); this.noise.dispose(); this.vents.geometry.dispose(); (this.vents.material as THREE.Material).dispose(); this.vents.dispose(); this.sun.shadow.map?.dispose();
    this.scene.clear(); this.r.dispose(); this.r.forceContextLoss(); this.r.domElement.remove();
  }
}
const UP = new THREE.Vector3(0, 1, 0), NEUTRAL = [0.42, 0.36, 0.26], DEAD = [0.05, 0.045, 0.04];
const FLAGS: Array<[number, number, number]> = [[-2.75, 1.7, 1.15], [2.75, 1.7, 1.15], [-2.4, -2.3, 1], [2.4, -2.3, 1]];

function nameplate(text: string, color: string): THREE.Sprite {
  const c = document.createElement('canvas'); c.width = 400; c.height = 80; const g = c.getContext('2d')!; g.font = '600 40px Georgia, "Times New Roman", serif';
  const t = text.length > 16 ? `${text.slice(0, 15)}…` : text, w = Math.min(388, g.measureText(t).width + 62), x = (400 - w) / 2;
  g.fillStyle = 'rgba(14,11,8,.82)'; g.beginPath(); g.roundRect(x, 10, w, 60, 10); g.fill(); g.strokeStyle = 'rgba(212,162,76,.55)'; g.lineWidth = 2.5; g.stroke(); g.fillStyle = color; g.beginPath(); g.roundRect(x + 10, 20, 12, 40, 4); g.fill(); g.fillStyle = '#fff3dc'; g.textBaseline = 'middle'; g.fillText(t, x + 36, 42);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false, fog: false })); s.renderOrder = 21; return s;
}

/** WebGL2 on a real graphics chip. A processor drawing 3D by itself is far too slow, so those get the 2D view (?render=3d insists). */
export function isWebGLAvailable(): boolean {
  try {
    const g = document.createElement('canvas').getContext('webgl2'); if (!g) return false;
    const soft = isSoftware(g); g.getExtension('WEBGL_lose_context')?.loseContext();
    return !soft || new URLSearchParams(location.search).get('render') === '3d';
  } catch { return false; }
}
