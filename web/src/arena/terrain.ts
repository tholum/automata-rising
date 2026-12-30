// The three battlefields, built from MapInfo: a distance field of all walls and chasms drives the ground shader, and its
// outline is turned into walls, cliffs and kerbs, so what you see is exactly what the simulation blocks.

import * as THREE from 'three';
import type { MapInfo, MapKind, Wall } from '../types';
import type { Pool } from './models';

export interface Look {
  sky: number; fog: number; sun: number; sunI: number; sunDir: [number, number, number]; hemiSky: number; hemiGround: number; hemiI: number;
  env: [number, number, number]; envI: number; rim: number; exposure: number; bloom: number; lift: [number, number, number]; gain: [number, number, number]; sat: number;
}
export const LOOKS: Record<MapKind, Look> = {
  foundry: { sky: 0x1b0d08, fog: 0x3a1a0e, sun: 0xffe4c4, sunI: 3.3, sunDir: [-0.55, 1, 0.42], hemiSky: 0x9aa0b4, hemiGround: 0x5a3020, hemiI: 1.35, env: [0xffb070, 0x59525e, 0xc04a12], envI: 0.62, rim: 0xff9a5a, exposure: 1.06, bloom: 0.42, lift: [0.008, 0.004, 0.004], gain: [1.03, 1.0, 0.97], sat: 1.06 },
  gearworks: { sky: 0x17130c, fog: 0x4a3a22, sun: 0xffe6b8, sunI: 3.5, sunDir: [0.6, 1, 0.35], hemiSky: 0xb8c0c4, hemiGround: 0x7a5a30, hemiI: 1.3, env: [0xffe0a8, 0x7d8890, 0x8a6030], envI: 0.75, rim: 0xffe2b0, exposure: 0.98, bloom: 0.42, lift: [0.006, 0.006, 0.004], gain: [1.04, 1.0, 0.93], sat: 1.05 },
  causeway: { sky: 0x122029, fog: 0x4f7280, sun: 0xffe0c0, sunI: 2.9, sunDir: [-0.7, 0.9, -0.35], hemiSky: 0xa8d0e8, hemiGround: 0x4a5a58, hemiI: 1.5, env: [0xffc8a0, 0x7fb0c8, 0x35505a], envI: 0.7, rim: 0xa8dcf0, exposure: 1.0, bloom: 0.45, lift: [0, 0.006, 0.014], gain: [0.97, 1.0, 1.05], sat: 1.1 },
};

const STEP = 0.36, FAR = 12;
const rand = (seed: number) => { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };

interface Gap { x: number; y: number; a: number; w: number; d: number }

/** tiling noise: r clouds, g distance to cell edges, b grain, a large blotches */
export function noiseTexture(): THREE.DataTexture {
  const S = 256, d = new Uint8Array(S * S * 4), r = rand(77);
  const layer = (n: number) => { const g = Float32Array.from({ length: n * n }, r); return (x: number, y: number) => { const X = (x / S) * n, Y = (y / S) * n, i = Math.floor(X), j = Math.floor(Y); let u = X - i, v = Y - j; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v); const q = (a: number, b: number) => g[(b % n) * n + (a % n)]; return (q(i, j) * (1 - u) + q(i + 1, j) * u) * (1 - v) + (q(i, j + 1) * (1 - u) + q(i + 1, j + 1) * u) * v; }; };
  const L = [8, 16, 32, 64, 128].map(layer), big = [2, 4, 9].map(layer), C = 9, pts = Array.from({ length: C * C }, () => [r(), r()]);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let c = 0, a = 0.5; for (const l of L) { c += l(x, y) * a; a *= 0.5; }
    let e1 = 9, e2 = 9; const cx = (x / S) * C, cy = (y / S) * C;
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const X = Math.floor(cx) + i, Y = Math.floor(cy) + j, p = pts[((Y + C) % C) * C + ((X + C) % C)], q = Math.hypot(X + p[0] - cx, Y + p[1] - cy); if (q < e1) { e2 = e1; e1 = q; } else if (q < e2) e2 = q; }
    d.set([Math.min(255, c * 262), Math.min(255, (e2 - e1) * 300), r() * 255, (big[0](x, y) * 0.5 + big[1](x, y) * 0.3 + big[2](x, y) * 0.2) * 255], (y * S + x) * 4);
  }
  const t = new THREE.DataTexture(d, S, S); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t;
}

const NOISE = /* glsl */ `
uniform sampler2D tNoise; uniform float uTime;
vec4 ns(vec2 p){ return texture2D(tNoise, p); }
float hash1(vec2 p){ uvec2 q=uvec2(ivec2(p)+4096)*uvec2(1597334673u,3812015801u); uint n=(q.x^q.y)*1597334673u; n^=n>>15; return float(n>>8)/16777216.; }
float line(float d, float w){ float a = fwidth(d); return 1.-smoothstep(w, w+a+.004, abs(d)); }
vec3 lava(vec2 p, float t){ vec2 q = p*.045; float a = ns(q+vec2(t*.006,t*.003)).r, b = ns(q*2.3-vec2(t*.009,-t*.005)+a*.25).r, k = clamp((a*.55+b*.6-.32)*2.1,0.,1.); return mix(mix(vec3(.10,.012,.004),vec3(1.7,.25,.02),smoothstep(.12,.6,k)),vec3(3.4,1.45,.3),smoothstep(.6,1.,k)); }
`;

// Each map paints: colour, roughness, metalness, glow and a height for the bumps. p is the world (x, z); s = distance to walls, chasms, open centre of bases.
const GROUND: Record<MapKind, string> = {
  foundry: /* glsl */ `
  float r = length(p), th = atan(p.y,p.x); vec4 a = ns(p*.021), b = ns(p*.13+.3), c = ns(p*.5);
  // cast plates laid in rings round the crucible
  float rw = 5.2, ri = floor(r/rw), rf = fract(r/rw)*rw, cnt = max(6.,floor((ri+.5)*rw*6.2832/6.4)), tf = (fract(th/6.2832*cnt+ri*.37))*((ri+.5)*rw*6.2832/cnt), tl = (ri+.5)*rw*6.2832/cnt;
  float ex = min(tf,tl-tf), ey = min(rf,rw-rf), e = min(ex,ey), id = hash1(vec2(ri, floor(th/6.2832*cnt+ri*.37)+9.));
  float worn = smoothstep(.35,.75,a.r*.55+b.r*.6), soot = smoothstep(.35,.72,a.a+(b.r-.5)*.5);
  col = mix(vec3(.082,.082,.088), vec3(.165,.158,.155), id*.6+worn*.5); col = mix(col, vec3(.17,.092,.058), smoothstep(.58,.85,b.r+(id-.5)*.35)*.5); col *= .72+.5*c.r;
  rough = .62-.2*worn+.25*soot; metal = .55-.35*soot; h = -.10*line(e,.05)+(b.r-.5)*.05+.03*smoothstep(.1,.2,e);
  col *= 1.-.7*line(e,.05); col += vec3(.09,.07,.055)*line(e-.16,.03);
  vec2 rv = abs(vec2(ex,ey)-.42); float rivet = 1.-smoothstep(.07,.10,length(rv)); h += rivet*.05; col += rivet*.05;
  col = mix(col, vec3(.05,.042,.04), soot*.55);
  // runners of molten metal under iron grates: two rings and one spoke for each half sector
  float R = uWorld, ch = min(abs(r-R*.3), abs(r-R*.66)); float sp = 6.2832/(uSeats*2.), ta = mod(th-uTurn+sp*.5, sp)-sp*.5; float spoke = abs(sin(ta))*r; if (r > R*.3 && r < R*.66) ch = min(ch, spoke);
  float inCh = 1.-smoothstep(.36,.40,ch), kerb = line(ch-.5,.09); float bar = smoothstep(.42,.5,abs(fract((abs(r-R*.3)<.45||abs(r-R*.66)<.45 ? th*r : r)*1.25)-.5));
  vec3 lv = lava(p*3.,uTime*5.); float vis = inCh*(1.-bar); emi += lv*vis*.34; col = mix(col, vec3(.05), inCh); col = mix(col, vec3(.24,.17,.1), kerb); h += kerb*.08 - inCh*.1; metal = mix(metal,.8,kerb);
  emi += vec3(1.2,.24,.03)*exp(-max(0.,ch-.4)*2.6)*.05;
  // the outer crust cools and cracks
  float crust = smoothstep(R*.80,R*.93,r+(a.r-.5)*14.); vec4 v = ns(p*.045+.1); float ck = 1.-smoothstep(.015,.10,v.g+(c.r-.5)*.05); col = mix(col, vec3(.055,.045,.042)*(.6+c.r), crust); rough = mix(rough,.95,crust); metal *= 1.-crust; h += crust*(v.g*.22+c.r*.05); emi += vec3(.62,.12,.016)*ck*crust*(.55+.45*sin(uTime*.9+a.r*20.));
  emi += vec3(1.,.20,.025)*exp(-max(0.,s.x)*1.8)*.11*(.6+b.r); col *= .55+.45*smoothstep(0.,1.4,s.x);`,
  gearworks: /* glsl */ `
  float r = length(p), th = atan(p.y,p.x); vec4 a = ns(p*.017), b = ns(p*.11+.3), c = ns(p*.6);
  // square deck panels: tread plate, planking and bare brass, picked per panel
  vec2 g = p/4.4, gi = floor(g), gf = (fract(g)-.5)*4.4; float e = 2.2-max(abs(gf.x),abs(gf.y)), id = hash1(gi), k2 = hash1(gi+31.);
  float pol = smoothstep(.3,.7,b.r); vec3 brass = mix(vec3(.30,.19,.075),vec3(.46,.31,.13),pol), iron = mix(vec3(.13,.125,.12),vec3(.2,.19,.18),pol), wood = mix(vec3(.15,.085,.045),vec3(.24,.14,.075),ns(vec2(p.x*.02,p.y*.35)).r);
  vec2 dq = mat2(.7071,.7071,-.7071,.7071)*p*2.6; vec2 df = fract(dq)-.5; float alt = mod(floor(dq.x)+floor(dq.y),2.); float tread = (1.-smoothstep(.08,.18,length(alt>.5?df*vec2(.42,1.5):df*vec2(1.5,.42))))*step(id,.22);
  float isW = step(.62,id)*step(id,.86), isB = step(.86,id); col = mix(iron, vec3(.13,.155,.17), .55); metal = .45; rough = .6-.1*pol;
  float pl = abs(fract((k2>.5?p.x:p.y)*1.8)-.5)*2.; col = mix(col, wood*(1.-.5*smoothstep(.88,.97,pl)), isW); metal = mix(metal,.0,isW); rough = mix(rough,.82,isW); h = -.03*smoothstep(.88,.97,pl)*isW;
  col = mix(col, brass, isB); metal = mix(metal,.85,isB); rough = mix(rough,.36,isB); float tr = tread*(1.-isW)*(1.-isB); h += tr*.010; col += tr*vec3(.06,.058,.055);
  float seam = line(e,.045); h -= seam*.09; col *= 1.-seam*.75; float fr = line(e-.17,.10); col = mix(col, brass*.8, fr*.9); metal = mix(metal,.85,fr); rough = mix(rough,.38,fr); h += fr*.012; rough = mix(rough,.5,fr); vec2 rv = abs(abs(gf)-vec2(2.03)); float fine = 1.-smoothstep(.03,.10,fwidth(p.x)+fwidth(p.y)); float rivet = (1.-smoothstep(.05,.08,length(rv)))*fine; h += rivet*.05; col += rivet*.12;
  float oil = smoothstep(.62,.8,a.r*.6+b.a*.55); col *= 1.-oil*.55; rough = mix(rough,.24,oil*.7); col *= .8+.35*c.r;
  // verdigris in the damp corners
  float pat = smoothstep(.55,.75,a.a+(c.r-.5)*.4); col = mix(col, vec3(.09,.19,.155), pat*.35*(1.-isW));
  col *= .5+.5*smoothstep(0.,1.5,s.x); emi += vec3(1.,.55,.16)*exp(-max(0.,s.x)*2.6)*.06;
  // wells in the deck for the turning cogs
  for (int i = 0; i < 24; i++) { vec3 w = uWells[i]; if (w.z < .1) break; float q = length(p-w.xy); float in1 = 1.-smoothstep(w.z,w.z+.03,q); col = mix(col, vec3(.018,.015,.012), in1); metal *= 1.-in1; rough = mix(rough,.9,in1); emi += vec3(.9,.42,.10)*in1*.05*(1.-q/w.z*.7); float kb = line(q-w.z-.2,.2); col = mix(col, brass, kb); metal = mix(metal,.9,kb); rough = mix(rough,.3,kb); h = mix(h, .1, kb)*(1.-in1); }`,
  causeway: /* glsl */ `
  float r = length(p); vec4 a = ns(p*.014), b = ns(p*.085+.3), c = ns(p*.55), v = ns(p*.075), v2 = ns(p*.03+.4);
  float moss = smoothstep(.42,.66,a.a*.75+b.r*.35), path = 1.-smoothstep(1.6,3.4,uPath);
  // old flagstones under grass and moss
  float jt = 1.-smoothstep(.03,.13,v.g+(c.r-.5)*.05); vec3 st = mix(vec3(.21,.215,.21),vec3(.36,.35,.32),ns(floor(p*.7)*.13).b*.35+b.r*.6); st *= .7+.55*c.r; st *= 1.-.55*jt;
  vec3 gr = mix(vec3(.055,.105,.055),vec3(.15,.20,.075),b.r*.8+c.r*.35); gr = mix(gr, vec3(.20,.19,.07), smoothstep(.6,.85,v2.r)*.6); gr *= .55+.8*c.r;
  float gk = clamp(moss*1.15+jt*.45-path*.8,0.,1.); gk = smoothstep(.3,.62,gk+(c.r-.5)*.35);
  col = mix(st, gr, gk); rough = mix(.82,1.,gk); metal = 0.; h = mix((1.-jt)*.09+c.r*.03, .10+c.r*.09, gk);
  float wet = smoothstep(.60,.72,a.r*.7+b.a*.45)*(1.-gk); rough = mix(rough,.18,wet*.8); col *= 1.-wet*.45;
  // bare cracked rock along the drops
  float lip = 1.-smoothstep(.0,1.8,min(s.y,uWorld-r)+(b.r-.5)*1.6); vec3 rk = mix(vec3(.15,.16,.165),vec3(.31,.31,.30),c.r*.6+b.r*.5); col = mix(col, rk, lip); h = mix(h, b.r*.25+c.r*.06, lip); rough = mix(rough,.9,lip);`,
};

export class Terrain {
  readonly group = new THREE.Group();
  readonly look: Look;
  private uniforms: Record<string, THREE.IUniform>;
  private statics: Array<(put: Put) => void> = [];
  private spinners: Array<{ pool: string; x: number; y: number; z: number; r: number; speed: number; rx: number; rz: number; ry: number; h: number }> = [];
  readonly vents: Array<{ x: number; z: number }>;
  readonly emitters: Array<{ x: number; y: number; z: number; kind: 'smoke' | 'steam' | 'ember' }> = [];
  private gaps: Gap[] = [];
  private solid: Float32Array; private chasm: Float32Array; private N: number; private half: number;

  constructor(readonly map: MapInfo, noise: THREE.Texture, private quality: number) {
    const R = map.world_radius, kind = map.map;
    this.look = LOOKS[kind];
    this.vents = map.vents.map((v) => ({ x: v.x, z: -v.y }));
    this.half = R + 4; this.N = Math.ceil((this.half * 2) / STEP) + 1;
    const n2 = this.N * this.N;
    this.solid = new Float32Array(n2).fill(FAR); this.chasm = new Float32Array(n2).fill(FAR);
    for (const w of map.walls) this.stamp(w.chasm ? this.chasm : this.solid, w);
    this.gaps = findGaps(map);
    // the chasm goes on under the bridges
    if (kind === 'causeway') for (const g of this.gaps) this.stamp(this.chasm, { x1: g.x - (Math.sin(g.a) * g.w) / 2, y1: g.y + (Math.cos(g.a) * g.w) / 2, x2: g.x + (Math.sin(g.a) * g.w) / 2, y2: g.y - (Math.cos(g.a) * g.w) / 2, r: g.d / 2 - 0.12, chasm: true });
    const sdf = new Uint8Array(n2 * 4);
    for (let i = 0; i < n2; i++) { sdf[i * 4] = Math.max(0, Math.min(255, (this.solid[i] / 8) * 200 + 55)); sdf[i * 4 + 1] = Math.max(0, Math.min(255, (this.chasm[i] / 8) * 200 + 55)); }
    const tS = new THREE.DataTexture(sdf, this.N, this.N); tS.magFilter = tS.minFilter = THREE.LinearFilter; tS.needsUpdate = true;

    const wells = kind === 'gearworks' ? this.pickWells() : [];
    const base0 = map.relays[1] ? Math.atan2(-map.relays[1].y, map.relays[1].x) : 0;
    this.uniforms = { tNoise: { value: noise }, uTime: { value: 0 }, tS: { value: tS }, uHalf: { value: this.half }, uWorld: { value: R }, uSeats: { value: map.players }, uTurn: { value: base0 }, uWells: { value: Array.from({ length: 24 }, (_, i) => wells[i] ?? new THREE.Vector3()) }, uDetail: { value: 1 } };

    this.buildGround(kind, R);
    if (kind !== 'causeway') this.buildWalls(kind);
    if (kind === 'causeway') this.buildChasm();
    this.buildRim(kind, R);
    this.buildDepths(kind, R);
    this.decorate(kind, R, wells);
  }

  private stamp(f: Float32Array, w: Wall): void {
    const N = this.N, h = this.half, pad = w.r + 8, lo = (v: number) => Math.max(0, Math.floor((v - pad + h) / STEP)), hi = (v: number) => Math.min(N - 1, Math.ceil((v + pad + h) / STEP));
    const x1 = w.x1, z1 = -w.y1, x2 = w.x2, z2 = -w.y2, dx = x2 - x1, dz = z2 - z1, q = dx * dx + dz * dz || 1;
    for (let j = lo(Math.min(z1, z2)); j <= hi(Math.max(z1, z2)); j++) for (let i = lo(Math.min(x1, x2)); i <= hi(Math.max(x1, x2)); i++) {
      const x = i * STEP - h, z = j * STEP - h, t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / q)), d = Math.hypot(x - x1 - dx * t, z - z1 - dz * t) - w.r;
      if (d < f[j * N + i]) f[j * N + i] = d;
    }
  }
  /** distance to the nearest wall or drop at a world point */
  clear(x: number, z: number): number {
    const i = Math.round((x + this.half) / STEP), j = Math.round((z + this.half) / STEP);
    if (i < 0 || j < 0 || i >= this.N || j >= this.N) return 0;
    return Math.min(this.solid[j * this.N + i], this.chasm[j * this.N + i]);
  }

  private std(p: THREE.MeshStandardMaterialParameters, key: string, frag: string, extra?: { vert?: string; discard?: string; pars?: string }): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, ...p });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.uniforms);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW; varying vec3 vWN;').replace('#include <project_vertex>', '#include <project_vertex>\nvW = (modelMatrix*vec4(transformed,1.)).xyz; vWN = normalize(mat3(modelMatrix)*objectNormal);');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vW; varying vec3 vWN; uniform sampler2D tS; uniform float uHalf, uWorld, uSeats, uTurn, uDetail; uniform vec3 uWells[24]; float gR; float gM; vec3 gE; float gH;${NOISE}
vec3 bump(vec3 N, float h){ vec3 P = -vViewPosition, dx = dFdx(P), dy = dFdy(P); float hx = dFdx(h), hy = dFdy(h); vec3 a = cross(dy,N), b = cross(N,dx); float d = dot(dx,a); vec3 g = sign(d)*(hx*a+hy*b); return normalize(abs(d)*N - g); }
vec4 fieldAt(vec2 p){ vec4 s = texture2D(tS, (p+uHalf)/(2.*uHalf)*(1.-1./float(textureSize(tS,0).x))+.5/float(textureSize(tS,0).x)); return vec4((s.xy*255.-55.)/200.*8., 0., 0.); }
${extra?.pars ?? ''}`)
        .replace('#include <map_fragment>', `{ vec2 p = vW.xz; vec3 col = diffuseColor.rgb, emi = vec3(0.); float rough = 1., metal = 0., h = 0.; ${frag} diffuseColor.rgb = col; gR = rough; gM = metal; gE = emi; gH = h; }`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gR,.08,1.);').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = gM;')
        .replace('#include <normal_fragment_maps>', 'normal = bump(normal, gH);').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += gE;');
    };
    m.customProgramCacheKey = () => 'terrain-' + key;
    return m;
  }

  private buildGround(kind: MapKind, R: number): void {
    const g = new THREE.CircleGeometry(R + 0.6, 128); g.rotateX(-Math.PI / 2);
    const frag = `vec4 s = fieldAt(p); ${kind === 'causeway' ? 'if (s.y < 0.) discard; float uPath = min(abs(length(p)-uWorld*.55), abs(sin(mod(atan(p.y,p.x)-uTurn, 6.2832/uSeats)-3.1416/uSeats)*length(p)));' : 'if (s.x < -.25) discard;'} ${GROUND[kind]}`;
    const m = new THREE.Mesh(g, this.std({ envMapIntensity: kind === 'gearworks' ? 1 : 0.8 }, 'ground-' + kind, frag));
    m.receiveShadow = true; this.group.add(m);
  }

  /** the outline of field < level as closed loops, walked with the inside on one side */
  private outline(f: Float32Array, level: number): Array<Array<[number, number]>> {
    const N = this.N, next = new Map<number, number>(), at = new Map<number, [number, number]>(), h = this.half;
    // an edge id: cell corner * 2 + (0 = along x, 1 = along z)
    const pt = (c: number, d: number): number => { const id = c * 2 + d; if (!at.has(id)) { const a = f[c] - level, b = f[c + (d ? N : 1)] - level, t = a / (a - b), i = c % N, j = (c - i) / N; at.set(id, [(i + (d ? 0 : t)) * STEP - h, (j + (d ? t : 0)) * STEP - h]); } return id; };
    for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
      const c = j * N + i, k = (f[c] < level ? 1 : 0) | (f[c + 1] < level ? 2 : 0) | (f[c + N + 1] < level ? 4 : 0) | (f[c + N] < level ? 8 : 0);
      if (!k || k === 15) continue;
      const B = () => pt(c, 0), Rr = () => pt(c + 1, 1), Tt = () => pt(c + N, 0), L = () => pt(c, 1);
      const seg = (a: number, b: number) => next.set(a, b);
      switch (k) {
        case 1: seg(L(), B()); break; case 2: seg(B(), Rr()); break; case 3: seg(L(), Rr()); break; case 4: seg(Rr(), Tt()); break; case 6: seg(B(), Tt()); break; case 7: seg(L(), Tt()); break; case 8: seg(Tt(), L()); break; case 9: seg(Tt(), B()); break; case 11: seg(Tt(), Rr()); break; case 12: seg(Rr(), L()); break; case 13: seg(Rr(), B()); break; case 14: seg(B(), L()); break;
        case 5: seg(L(), B()); seg(Rr(), Tt()); break; case 10: seg(B(), Rr()); seg(Tt(), L()); break;
      }
    }
    const loops: Array<Array<[number, number]>> = [];
    while (next.size) {
      const start = next.keys().next().value as number, loop: Array<[number, number]> = []; let c = start;
      while (next.has(c)) { loop.push(at.get(c)!); const n = next.get(c)!; next.delete(c); c = n; }
      if (loop.length > 6) loops.push(smooth(loop));
    }
    return loops;
  }

  /** sweeps a profile of [outward, height] along loops; u runs along, v is the profile index */
  private sweep(loops: Array<Array<[number, number]>>, profile: Array<[number, number]>, wobble = 0): THREE.BufferGeometry {
    const pos: number[] = [], uv: number[] = [], idx: number[] = [], K = profile.length;
    for (const l of loops) {
      const n = l.length, base = pos.length / 3; let u = 0;
      for (let i = 0; i <= n; i++) {
        const p = l[i % n], a = l[(i + n - 1) % n], b = l[(i + 1) % n]; let nx = b[1] - a[1], nz = -(b[0] - a[0]); const L = Math.hypot(nx, nz) || 1; nx /= L; nz /= L;
        if (i) u += Math.hypot(p[0] - a[0], p[1] - a[1]);
        for (let k = 0; k < K; k++) { const [o, y] = profile[k], w = wobble && k ? wobble * Math.min(1, k / 2) * (Math.sin(p[0] * 1.9 + k * 2.1) * 0.5 + Math.sin(p[1] * 2.3 - k * 1.3) * 0.5 + Math.sin((p[0] + p[1]) * 4.7 + k * 4) * 0.3) : 0; pos.push(p[0] + nx * (o + w), y, p[1] + nz * (o + w)); uv.push(u, k); }
        if (i < n) for (let k = 0; k < K - 1; k++) { const q = base + i * K + k; idx.push(q, q + 1, q + K, q + 1, q + K + 1, q + K); }
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); return g;
  }
  /** fills field < level at a height that may depend on how deep inside a point is */
  private lid(f: Float32Array, level: number, height: (d: number, x: number, z: number) => number): THREE.BufferGeometry {
    const N = this.N, h = this.half, pos: number[] = [], idx: number[] = [], ids = new Map<number, number>();
    const vert = (key: number, x: number, z: number, d: number) => { let v = ids.get(key); if (v === undefined) { v = pos.length / 3; ids.set(key, v); pos.push(x, height(Math.max(0, level - d), x, z), z); } return v; };
    for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
      const c = j * N + i, cs = [c, c + 1, c + N + 1, c + N]; if (cs.every((q) => f[q] >= level)) continue;
      const poly: number[] = [];
      for (let k = 0; k < 4; k++) {
        const a = cs[k], b = cs[(k + 1) % 4], ai = a % N, aj = (a - ai) / N, bi = b % N, bj = (b - bi) / N;
        if (f[a] < level) poly.push(vert(a * 3, ai * STEP - h, aj * STEP - h, f[a]));
        if (f[a] < level !== f[b] < level) { const t = (f[a] - level) / (f[a] - f[b]), lo = Math.min(a, b); poly.push(vert(lo * 3 + (Math.abs(a - b) === 1 ? 1 : 2), (ai + (bi - ai) * t) * STEP - h, (aj + (bj - aj) * t) * STEP - h, level)); }
      }
      for (let k = 1; k < poly.length - 1; k++) idx.push(poly[0], poly[k + 1], poly[k]);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
  }
  private add(g: THREE.BufferGeometry, m: THREE.Material, cast: boolean): THREE.Mesh { const o = new THREE.Mesh(g, m); o.castShadow = cast; o.receiveShadow = true; this.group.add(o); return o; }

  private buildWalls(kind: MapKind): void {
    const loops = this.outline(this.solid, 0); if (!loops.length) return;
    if (kind === 'foundry') {
      // heaps of slag that still glow in the cracks
      const top = (d: number, x: number, z: number) => 0.55 + Math.min(1.9, d * 1.75) * (0.82 + 0.22 * Math.sin(x * 2.1) * Math.sin(z * 1.7)) + 0.22 * Math.sin(x * 3.3 + z * 2.1);
      const rock = this.std({ side: THREE.DoubleSide }, 'slag', /* glsl */ `vec2 q = vW.xz*.9+vW.y*.7; vec4 a = ns(q*.09), b = ns(q*.33), v = ns(q*.10+.2); col = mix(vec3(.05,.042,.04),vec3(.17,.12,.095),b.r*.8)*(.6+.6*a.r); rough = .88-.25*b.a; metal = .15; h = v.g*.35+b.r*.16;
        float ck = 1.-smoothstep(.02,.13,v.g+(b.r-.5)*.08); float low = 1.-smoothstep(.2,2.3,vW.y); emi = vec3(1.25,.25,.03)*ck*(.2+low)*(.6+.4*sin(uTime*1.1+a.r*18.)); emi += vec3(.8,.14,.02)*pow(low,3.)*.12;`);
      this.add(this.sweep(loops, [[0.42, -0.05], [0.2, 0.25], [0, 0.56]], 0.1), rock, true); this.add(this.lid(this.solid, 0, top), rock, true);
    } else {
      const H = 1.9, brick = this.std({}, 'brasswall', /* glsl */ `vec2 q = vec2(vUv2.x, vW.y); vec4 b = ns(q*.2), c = ns(q*.9); float pl = 2.4, x = mod(q.x,pl), e = min(x,pl-x); float y = q.y; col = mix(vec3(.27,.165,.06),vec3(.50,.33,.13),smoothstep(.25,.75,b.r)); metal = .88; rough = .36+.25*b.a; h = 0.;
        float rib = line(e,.09); h += rib*.06; col = mix(col, vec3(.13,.115,.1), rib); float pan = line(y-1.0,.05); h += pan*.05; col = mix(col, vec3(.13,.115,.1), pan); vec2 rv = vec2(abs(e-.24), abs(fract(y*2.4)-.5)/2.4); float rivet = 1.-smoothstep(.035,.055,length(rv)); h += rivet*.04; col += rivet*.14;
        float win = (1.-smoothstep(.16,.18,abs(x-pl*.5)))*(1.-smoothstep(.16,.18,abs(y-.55))); emi = vec3(2.2,1.0,.26)*win*(.6+.4*sin(uTime*2.+floor(q.x/pl)*2.)); col = mix(col, vec3(.12,.24,.19), smoothstep(.55,.75,b.a+(c.r-.5)*.4)*.5); col *= .55+.45*smoothstep(0.,.7,y);`, { pars: 'varying vec2 vUv2;' });
      const add = brick.onBeforeCompile; brick.onBeforeCompile = (s, r) => { add.call(brick, s, r); s.vertexShader = s.vertexShader.replace('varying vec3 vW;', 'varying vec3 vW; varying vec2 vUv2;').replace('vW = (modelMatrix', 'vUv2 = uv; vW = (modelMatrix'); };
      this.add(this.sweep(loops, [[0.16, -0.05], [0.16, 0.22], [0, 0.28], [0, H]]), brick, true);
      const cap = this.std({}, 'wallcap', /* glsl */ `vec4 b = ns(p*.14), c = ns(p*.8); col = mix(vec3(.15,.135,.12),vec3(.25,.22,.19),b.r)*(.7+.5*c.r); metal = .7; rough = .5; vec4 s = fieldAt(p); float g = line(-s.x-.42,.06); col = mix(col, vec3(.55,.36,.14), g); h = g*.05-.04*line(fract(length(p)*.4)-.5,.02);`);
      this.add(this.sweep(loops, [[-0.02, H - 0.02], [0.2, H], [0.2, H + 0.2], [0.02, H + 0.27]]), cap, true); this.add(this.lid(this.solid, 0.03, () => H + 0.26), cap, true);
    }
  }

  private rock(key: string, tint: string, glow: string): THREE.MeshStandardMaterial {
    return this.std({ side: THREE.DoubleSide }, 'rock-' + key, /* glsl */ `vec3 w = abs(vWN); vec2 q = w.x > w.z ? vW.zy : vW.xy; vec4 a = ns(q*vec2(.05,.11)), b = ns(q*vec2(.16,.3)), c = ns(q*.6); float st = ns(vec2(q.x*.012,q.y*.21)).r; col = mix(${tint})*(.55+.75*c.r); col *= .65+.7*st; col *= mix(1.,.22,smoothstep(.5,7.,-vW.y)); rough = .92; h = b.r*.4+c.r*.1+st*.35; ${glow}`);
  }
  private buildChasm(): void {
    const loops = this.outline(this.chasm, 0); if (!loops.length) return;
    this.add(this.sweep(loops, [[0, 0.02], [-0.05, -0.35], [0.12, -0.9], [-0.18, -1.9], [0.1, -3.2], [-0.3, -5.2], [-0.1, -8], [-0.6, -12]], 0.24), this.rock('c', 'vec3(.17,.18,.18),vec3(.40,.38,.34),b.r', 'float lipm = smoothstep(-.7,.0,vW.y); col = mix(col, vec3(.10,.16,.07), lipm*smoothstep(.35,.6,b.r)*.8);'), false);
  }

  private buildRim(kind: MapKind, R: number): void {
    const loop: Array<[number, number]> = Array.from({ length: 160 }, (_, i) => { const a = (-i / 160) * Math.PI * 2; return [Math.cos(a) * R, Math.sin(a) * R]; });
    if (kind === 'causeway') { this.add(this.sweep([loop], [[0.4, 0], [0.7, -0.5], [0.2, -1.4], [0.6, -2.6], [-0.3, -4.6], [-1.2, -8], [-3.5, -14]], 0.6), this.rock('c', 'vec3(.17,.18,.18),vec3(.40,.38,.34),b.r', ''), false); return; }
    const band = this.std({}, 'rim-' + kind, kind === 'foundry'
      ? /* glsl */ `float a = atan(p.y,p.x)*uWorld; vec4 b = ns(vec2(a,vW.y)*.12), c = ns(vec2(a,vW.y)*.6); col = mix(vec3(.09,.075,.07),vec3(.2,.14,.11),b.r)*(.6+.6*c.r); metal = .5; rough = .62; float rb = line(mod(a,3.2)-1.6,.14); h = rb*.1; col *= 1.+rb*.5; float dn = smoothstep(-1.,-8.,vW.y); emi = vec3(1.5,.32,.04)*dn*dn*.8;`
      : /* glsl */ `float a = atan(p.y,p.x)*uWorld; vec4 b = ns(vec2(a,vW.y)*.12), c = ns(vec2(a,vW.y)*.6); col = mix(vec3(.30,.19,.075),vec3(.5,.33,.13),b.r)*(.6+.5*c.r); metal = .85; rough = .4; float rb = line(mod(a,2.6)-1.3,.12); h = rb*.1; col = mix(col, vec3(.14,.12,.1), rb); col *= mix(1.,.3,smoothstep(-1.,-9.,vW.y));`);
    this.add(this.sweep([loop], [[-0.6, 0], [-0.6, 0.42], [-0.42, 0.55], [0.42, 0.55], [0.6, 0.42], [0.6, -0.6], [0.2, -0.8], [0.1, -3.4], [0.6, -3.6], [0.6, -4.2], [-0.4, -4.4], [-1.5, -13]]), band, true);
  }

  private depths: THREE.Mesh[] = [];
  private buildDepths(kind: MapKind, R: number): void {
    const plane = (y: number, frag: string, blend: boolean, order: number) => {
      const g = new THREE.CircleGeometry(R * 2.6, 48); g.rotateX(-Math.PI / 2);
      const m = new THREE.ShaderMaterial({ uniforms: { ...this.uniforms, uFog: { value: new THREE.Color(this.look.fog) } }, transparent: blend, depthWrite: !blend, vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }', fragmentShader: `varying vec3 vW; uniform float uWorld; uniform vec3 uFog;${NOISE} void main(){ vec2 p = vW.xz; float r = length(p); vec4 o = vec4(0.,0.,0.,1.); ${frag} gl_FragColor = o; }` });
      const o = new THREE.Mesh(g, m); o.position.y = y; o.renderOrder = order; this.group.add(o); this.depths.push(o);
    };
    if (kind === 'foundry') plane(-9, 'o.rgb = lava(p,uTime)*.42; vec4 v = ns(p*.017); float cr = smoothstep(.12,.34,v.g+(ns(p*.09).r-.5)*.22); o.rgb = mix(o.rgb, vec3(.05,.02,.014)*(.6+ns(p*.2).r), cr*.93); o.rgb = mix(o.rgb, uFog*.7, smoothstep(uWorld*1.05,uWorld*2.2,r)*.8);', false, 0);
    else if (kind === 'gearworks') { plane(-15, 'float n = ns(p*.02).r; vec2 g = fract(p*.16)-.5, i = floor(p*.16); float l = step(.80,hash1(i)); o.rgb = vec3(.030,.022,.013)*(.4+n) + vec3(1.5,.72,.2)*l*smoothstep(.10,.0,length(g))*(.5+.5*sin(uTime*2.+hash1(i+5.)*20.)); o.rgb = mix(o.rgb, uFog*.35, smoothstep(uWorld,uWorld*2.2,r)*.8);', false, 0); plane(-6.5, 'float n = ns(p*.012+vec2(uTime*.004,0.)).r, m = ns(p*.03-vec2(uTime*.006,uTime*.003)).r; float k = smoothstep(.42,.8,n*.6+m*.5); o = vec4(vec3(.50,.36,.20)*(.5+.6*m), k*.42);', true, 1); }
    else {
      plane(-16, 'o.rgb = mix(vec3(.035,.08,.105),vec3(.09,.17,.21),ns(p*.01+uTime*.002).r);', false, 0);
      const fog = (s: number, a: number) => `float n = ns(p*${s}+vec2(uTime*.0045,uTime*.002)).r, m = ns(p*${s}*2.7-vec2(uTime*.007,-uTime*.003)).r; float k = smoothstep(.30,.80,n*.62+m*.48); o = vec4(mix(vec3(.16,.27,.33),vec3(.50,.62,.66),k*.9+.1*m), k*${a});`;
      plane(-11, fog(0.011, 0.75), true, 1); plane(-8, fog(0.016, 0.42), true, 2); if (this.quality > 0) plane(-5.5, fog(0.021, 0.2), true, 3);
    }
  }

  private pickWells(): THREE.Vector3[] {
    const { map } = this, out: THREE.Vector3[] = [], r = rand(map.players * 7 + Math.round(map.world_radius * 10)), N = map.players, turn = (x: number, z: number, k: number): [number, number] => { const a = (k * Math.PI * 2) / N, c = Math.cos(a), s = Math.sin(a); return [c * x - s * z, s * x + c * z]; };
    const free = (x: number, z: number, rad: number) => Math.hypot(x, z) + rad < map.world_radius - 2 && this.clear(x, z) > rad + 0.7 && map.ores.every((o) => Math.hypot(o.x - x, -o.y - z) > rad + 1.5) && map.vents.every((o) => Math.hypot(o.x - x, -o.y - z) > rad + 2) && out.every((w) => Math.hypot(w.x - x, w.y - z) > rad + w.z + 0.7);
    out.push(new THREE.Vector3(0, 0, 5.4));
    const per = Math.min(3, Math.floor(23 / N));
    for (let t = 0, got = 0; t < 400 && got < per; t++) {
      const rad = got === 0 ? 4.2 : 2.2 + r() * 1.4, a = r() * 6.28, d = 8 + r() * (map.world_radius - 12), x = Math.cos(a) * d, z = Math.sin(a) * d, all = Array.from({ length: N }, (_, k) => turn(x, z, k));
      if (!all.every(([X, Z]) => free(X, Z, rad)) || (N > 1 && Math.hypot(all[0][0] - all[1][0], all[0][1] - all[1][1]) < rad * 2 + 0.7)) continue;
      for (const [X, Z] of all) out.push(new THREE.Vector3(X, Z, rad)); got++;
    }
    return out.slice(0, 24);
  }

  private decorate(kind: MapKind, R: number, wells: THREE.Vector3[]): void {
    const r = rand(Math.round(R * 100) + this.map.walls.length), still = (f: (put: Put) => void) => this.statics.push(f);
    if (kind === 'gearworks') {
      wells.forEach((w, i) => this.spinners.push({ pool: 'biggear', x: w.x, y: 0.0, z: w.y, r: w.z - 0.12, speed: (i % 2 ? -1 : 1) * (1.1 / w.z), rx: 0, rz: 0, ry: i, h: 1 }));
      // the works below: huge wheels that rise beyond the deck
      const n = this.map.players * 2 + 4;
      for (let i = 0; i < n; i++) { const a = (i / n) * 6.283 + 0.2, big = i % 2 === 0, rad = big ? 11 + r() * 5 : 6 + r() * 3; this.spinners.push({ pool: i % 3 ? 'darkgear' : 'cog', x: Math.cos(a) * (R + rad * 0.72), y: big ? -4.4 : -2.6, z: Math.sin(a) * (R + rad * 0.72), r: rad, speed: (i % 2 ? 1 : -1) * (1.5 / rad), rx: (r() - 0.5) * 0.2, rz: (r() - 0.5) * 0.2, ry: r() * 6, h: 5 }); }
      for (const w of this.map.walls) {
        const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1); if (len < 3) continue;
        const a = Math.atan2(-(w.y2 - w.y1), w.x2 - w.x1), cx = (w.x1 + w.x2) / 2, cz = -(w.y1 + w.y2) / 2, s = r() < 0.5 ? 1 : -1;
        // cogs lying on the wall tops
        this.spinners.push({ pool: 'cog', x: cx, y: 2.3, z: cz, r: 1.0, speed: 0.8 * s, rx: 0, rz: 0, ry: r() * 6, h: 1 }, { pool: 'cog', x: cx + Math.cos(a) * 1.62, y: 2.3, z: cz + Math.sin(a) * 1.62, r: 0.66, speed: -1.2 * s, rx: 0, rz: 0, ry: r() * 6, h: 1 });
        if (r() < 0.35) this.emitters.push({ x: cx - Math.cos(a) * 1.6, y: 2.3, z: cz - Math.sin(a) * 1.6, kind: 'steam' });
      }
      const boxes: number[][] = []; for (let t = 0; t < 1500 && boxes.length < 12 + this.map.players * 4; t++) { const a = r() * 6.283, d = Math.sqrt(r()) * (R - 1), x = Math.cos(a) * d, z = Math.sin(a) * d, c = this.clear(x, z); if ((c > 0.3 && c < 0.6) || (d > R - 1.5 && c > 2)) boxes.push([x, z, r() * 6.28, r()]); }
      still((put) => boxes.forEach(([x, z, a, k]) => { put(k < 0.5 ? 'crate' : 'barrel', x, 0, z, a, 0.8, 0.8, 0.8); if (k < 0.2) put('barrel', x + Math.cos(a) * 0.7, 0, z + Math.sin(a) * 0.7, a, 0.7, 0.7, 0.7); }));
      still((put) => { for (const g of this.gaps) for (const s of [-1, 1]) put('pylon', g.x - Math.sin(g.a) * (g.w / 2 + 0.75) * s, 0, -(g.y + Math.cos(g.a) * (g.w / 2 + 0.75) * s), 0, 1, 1, 1); });
    }
    if (kind === 'causeway') {
      still((put) => { for (const g of this.gaps) { const L = g.d + 0.5, a = g.a; put('deck', g.x, 0.02, -g.y, a, L, 1, g.w + 0.25); for (const s of [-1, 1]) { const o = (g.w / 2 + 0.1) * s, x = g.x - Math.sin(a) * o, z = -(g.y + Math.cos(a) * o); put('rail', x, 0, z, a, L, 1, 1); for (const e of [-1, 1]) { const px = x + Math.cos(a) * (L / 2) * e, pz = z - Math.sin(a) * (L / 2) * e; put('post', px, 0, pz, a, 1.1, 1.1, 1.1); put('lamp', px, 0.95, pz, 0, 0.75, 0.75, 0.75); } } } });
      // islands that broke off
      const rocks = Array.from({ length: 26 }, () => { const a = r() * 6.283, d = R + 5 + r() * 26, s = 1.5 + r() * 4.5; return [Math.cos(a) * d, -3 - r() * 6, Math.sin(a) * d, r() * 6, s, s * (0.5 + r() * 0.9), s * (0.7 + r() * 0.6)]; });
      still((put) => rocks.forEach((q) => put('rock', q[0], q[1], q[2], q[3], q[4], q[5], q[6])));
      // boulders and posts along the drops
      const stones: number[][] = []; for (let t = 0; t < 500 && stones.length < 90; t++) { const a = r() * 6.283, d = Math.sqrt(r()) * R, x = Math.cos(a) * d, z = Math.sin(a) * d, c = this.clear(x, z); if ((c > 0.25 && c < 0.8) || (d > R - 1.6 && c > 1)) if (this.gaps.every((g) => Math.hypot(g.x - x, -g.y - z) > g.w / 2 + 2.6)) stones.push([x, z, 0.18 + r() * 0.38, r() * 6]); }
      const spot = (n: number, lo: number, hi: number, f: (x: number, z: number, c: number) => boolean): number[][] => { const o: number[][] = []; for (let t = 0; t < n * 30 && o.length < n; t++) { const a = r() * 6.283, d = Math.sqrt(r()) * (R - 0.8), x = Math.cos(a) * d, z = Math.sin(a) * d, c = this.clear(x, z); if (c > lo && c < hi && f(x, z, c) && this.gaps.every((g) => Math.hypot(g.x - x, -g.y - z) > g.w / 2 + 2.4)) o.push([x, z, r() * 6.28, r()]); } return o; };
      const edge = (x: number, z: number) => Math.hypot(x, z) > R - 2.6;
      const ruins = spot(4 + this.map.players * 2, 1.2, 99, edge), bushes = spot(30 + this.map.players * 8, 0.55, 99, (x, z, c) => c < 1.3 || edge(x, z)), tufts = spot(Math.min(700, Math.round(R * R * 0.16)), 0.35, 99, () => true);
      still((put) => { ruins.forEach(([x, z, a, k]) => put('ruin', x, 0, z, a, 0.85 + k * 0.3, 0.7 + k * 0.6, 0.85 + k * 0.3)); bushes.forEach(([x, z, a, k]) => put('bush', x, 0, z, a, 0.6 + k * 0.6, 0.55 + k * 0.6, 0.6 + k * 0.6)); if (this.quality > 0) tufts.forEach(([x, z, a, k]) => put('tuft', x, 0, z, a, 0.8 + k * 0.6, 0.6 + k * 0.7, 0.8 + k * 0.6)); });
      still((put) => stones.forEach(([x, z, s, a]) => put('rock', x, s * 0.2, z, a, s * 1.3, s * 0.8, s)));
    }
    if (kind === 'foundry') {
      const out: number[][] = [], n = 10 + this.map.players * 2;
      for (let i = 0; i < n; i++) { const a = (i / n) * 6.283 + r() * 0.15, d = R + 6 + r() * 9, h = 7 + r() * 2.5; out.push([Math.cos(a) * d, Math.sin(a) * d, h, r() * 6]); if (i % 2 === 0) this.emitters.push({ x: Math.cos(a) * d, y: h - 9.4, z: Math.sin(a) * d, kind: 'smoke' }); }
      const slag = Array.from({ length: 46 }, () => { const a = r() * 6.283, d = R + 3 + r() * 30; return [Math.cos(a) * d, Math.sin(a) * d, 1.5 + r() * 4, r() * 6]; });
      still((put) => { for (const [x, z, h, a] of out) { put('stack', x, -9.5, z, a, h * 1.2, h, h * 1.2); put('slagrock', x, -9.2, z, a, h * 0.5, h * 0.25, h * 0.45); } for (const [x, z, s, a] of slag) put('slagrock', x, -9.2, z, a, s, s * 0.6, s); });
      const heaps: number[][] = []; for (let t = 0; t < 900 && heaps.length < 14 + this.map.players * 3; t++) { const a = r() * 6.283, d = Math.sqrt(r()) * R, x = Math.cos(a) * d, z = Math.sin(a) * d, c = this.solid[Math.round((z + this.half) / STEP) * this.N + Math.round((x + this.half) / STEP)]; if (c > 0.35 && c < 0.75) heaps.push([x, z, r() * 6, r()]); }
      still((put) => heaps.forEach(([x, z, a, k]) => k < 0.35 ? put('ingots', x, 0, z, a, 1, 1, 1) : put('slagrock', x, 0.05, z, a, 0.35 + k * 0.3, 0.3 + k * 0.2, 0.3 + k * 0.3)));
      for (const w of this.map.walls) { const x = (w.x1 + w.x2) / 2, z = -(w.y1 + w.y2) / 2; this.emitters.push({ x, y: 2, z, kind: r() < 0.5 ? 'ember' : 'smoke' }); }
      for (let i = 0; i < 40; i++) { const a = r() * 6.283, d = R + 1 + r() * 12; this.emitters.push({ x: Math.cos(a) * d, y: -8, z: Math.sin(a) * d, kind: 'ember' }); }
    }
  }

  /** things that stand still or only turn; drawn through the instanced prop pools */
  draw(props: Record<string, Pool>, time: number, visible: (x: number, y: number, z: number, r: number) => boolean): void {
    this.uniforms.uTime.value = time;
    const put: Put = (k, x, y, z, a, sx, sy, sz) => { if (visible(x, y, z, Math.max(sx, sy, sz) * 1.2)) { E.set(0, a, 0); props[k].add(M.compose(V.set(x, y, z), QT.setFromEuler(E), S.set(sx, sy, sz)), NONE, 0, 0, 0, 1, 0); } };
    for (const f of this.statics) f(put);
    for (const s of this.spinners) if (visible(s.x, s.y, s.z, s.r)) { E.set(s.rx, s.ry + time * s.speed, s.rz); props[s.pool].add(M.compose(V.set(s.x, s.y, s.z), QT.setFromEuler(E), S.set(s.r, s.h, s.r)), NONE, 0, 0, 0, 1, 0); }
  }
  dispose(): void { this.group.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } }); (this.uniforms.tS.value as THREE.Texture).dispose(); this.group.removeFromParent(); }
}
type Put = (pool: string, x: number, y: number, z: number, a: number, sx: number, sy: number, sz: number) => void;
const M = new THREE.Matrix4(), V = new THREE.Vector3(), S = new THREE.Vector3(), QT = new THREE.Quaternion(), E = new THREE.Euler(), NONE = [0, 0, 0];

function smooth(l: Array<[number, number]>): Array<[number, number]> { const n = l.length; return l.map((p, i) => { const a = l[(i + n - 1) % n], b = l[(i + 1) % n]; return [p[0] * 0.5 + (a[0] + b[0]) * 0.25, p[1] * 0.5 + (a[1] + b[1]) * 0.25]; }); }

/** openings between two wall ends that face each other: gates and bridges. a = direction you walk through */
function findGaps(map: MapInfo): Gap[] {
  const ends: Array<{ x: number; y: number; w: Wall; dx: number; dy: number }> = [];
  for (const w of map.walls) for (const [x, y, ox, oy] of [[w.x1, w.y1, w.x2, w.y2], [w.x2, w.y2, w.x1, w.y1]]) {
    if (map.walls.some((v) => v !== w && (Math.hypot(v.x1 - x, v.y1 - y) < 0.4 || Math.hypot(v.x2 - x, v.y2 - y) < 0.4))) continue;
    const L = Math.hypot(x - ox, y - oy) || 1; ends.push({ x, y, w, dx: (x - ox) / L, dy: (y - oy) / L });
  }
  const out: Gap[] = [];
  for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
    const a = ends[i], b = ends[j], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy); if (a.w === b.w || L < 5 || L > 14) continue;
    if ((dx * a.dx + dy * a.dy) / L < 0.86 || (-dx * b.dx - dy * b.dy) / L < 0.86) continue;
    out.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, a: Math.atan2(dy, dx) + Math.PI / 2, w: L - a.w.r - b.w.r, d: a.w.r + b.w.r });
  }
  return out;
}
