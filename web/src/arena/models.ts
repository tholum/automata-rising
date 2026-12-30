// One instanced draw call per model and detail level. People are animated from baked bone matrices, machines in the vertex shader.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import INFO from './models.gen.json';
import { PROPS, STAND_INS, paletteTextures, type PaletteTextures } from './kit';

export interface Clip { start: number; n: number; fps: number }
interface GenInfo { file: string; dim: number[]; tops: number[][]; tris: number[]; q: number; bones?: number; frames?: number; clips?: Record<string, Clip>; anim?: string }
const GEN = INFO as unknown as Record<string, GenInfo>;

export interface ModelCfg {
  /** world size: height, or the longer side */
  size: number;
  by: 'h' | 'l';
  /** turns the model so that it faces +z */
  yaw: number;
  pivot?: [number, number];
  biped?: boolean;
  lift?: number;
  glow?: number;
  smoke?: number;
  /** where the team colour goes: 1 = people (cape, chest), 2 = machines (upper plates), 3 = buildings (roofs) */
  trim?: 1 | 2 | 3;
}
const Q = Math.PI / 2;
// Units are drawn larger than their collision circle on purpose: they have to read from the default camera.
export const CFG: Record<string, ModelCfg> = {
  tinker: { size: 2.1, by: 'h', trim: 1, yaw: 0 }, rifleman: { size: 2.4, by: 'h', trim: 1, yaw: 0 }, furnace: { size: 2.8, by: 'h', trim: 1, yaw: 0 },
  tank: { size: 3.5, by: 'l', trim: 2, yaw: Q, pivot: [0.02, 0], smoke: 1 }, walker: { size: 3.5, by: 'h', trim: 2, yaw: 0, biped: true, smoke: 1 }, gyro: { size: 3.6, by: 'l', trim: 2, yaw: Q, pivot: [-0.175, 0], lift: 4.2 },
  citadel: { size: 7.4, by: 'l', trim: 3, yaw: 0, smoke: 3, glow: 2.4 }, boiler: { size: 3.7, by: 'l', trim: 3, yaw: 0, smoke: 2, glow: 2.2 }, pump: { size: 3.7, by: 'l', trim: 3, yaw: 0, smoke: 1, glow: 2.2 }, barracks: { size: 5.2, by: 'l', trim: 3, yaw: 0, smoke: 2, glow: 2.2 }, works: { size: 5.2, by: 'l', trim: 3, yaw: 0, smoke: 3, glow: 2.2 }, skydock: { size: 6.2, by: 'h', trim: 3, yaw: 0, glow: 2.4 },
  tower: { size: 2.5, by: 'l', trim: 3, yaw: 0 }, gun: { size: 2.3, by: 'l', trim: 2, yaw: Q },
  ore: { size: 2.3, by: 'l', yaw: 0 }, wreck: { size: 8, by: 'l', yaw: 0 },
};
/** in the order they are fetched */
const ORDER = ['citadel', 'tinker', 'ore', 'rifleman', 'barracks', 'boiler', 'furnace', 'tank', 'pump', 'walker', 'gyro', 'tower', 'gun', 'works', 'skydock', 'wreck'];

const VERT = /* glsl */ `
attribute vec4 aCol; attribute vec4 aAni; varying vec4 vCol; varying float vProg; varying float vLy; varying vec3 vOP; varying float vUp; uniform vec3 uDim; uniform float uTime;
#ifdef BONES
attribute vec4 _joints; attribute vec4 _weights; uniform highp sampler2D boneT;
mat4 bRow(float b, int f){ int x = int(b*BSCALE+.5)*3; vec4 a=texelFetch(boneT,ivec2(x,f),0), c=texelFetch(boneT,ivec2(x+1,f),0), d=texelFetch(boneT,ivec2(x+2,f),0); return mat4(a.x,c.x,d.x,0., a.y,c.y,d.y,0., a.z,c.z,d.z,0., a.w,c.w,d.w,1.); }
mat4 pose(int f){
#if BONES > 1
 return bRow(_joints.x,f)*_weights.x + bRow(_joints.y,f)*_weights.y + bRow(_joints.z,f)*_weights.z + bRow(_joints.w,f)*_weights.w;
#else
 return bRow(_joints.x,f);
#endif
}
#endif
#ifdef PART
attribute float _part; uniform vec2 pivot;
#endif
mat4 deform(vec3 p){ mat4 m = mat4(1.);
#ifdef BONES
#if BONES > 2
 float fr = fract(aAni.x); int f0 = int(aAni.x), f1 = int(aAni.y); mat4 A = pose(f0), B = pose(f1); m = A*(1.-fr) + B*fr;
#else
 m = pose(int(aAni.x));
#endif
#endif
#ifdef PART
 if (_part > .5) { float c = cos(aAni.y), s = sin(aAni.y); m = mat4(c,0.,-s,0., 0.,1.,0.,0., s,0.,c,0., pivot.x-(c*pivot.x+s*pivot.y),0.,pivot.y-(-s*pivot.x+c*pivot.y),1.); }
#endif
#ifdef BIPED
 float hw = (1.-smoothstep(.25,.42,p.y))*aAni.w, sd = p.x>0.?0.:3.1416, an = sin(aAni.x+sd)*.6*hw, c2 = cos(an), s2 = sin(an); m = mat4(1.,0.,0.,0., 0.,c2,s2,0., 0.,-s2,c2,0., 0.,.42*(1.-c2),-.42*s2,1.); m[3].y += max(0.,cos(aAni.x+sd))*.07*hw;
#endif
#ifdef FLAG
 if (_part > .5) { float k = clamp(p.x-.05,0.,1.); m[3].z = sin(p.x*5.-uTime*6.+aAni.x)*.14*k; m[3].y = sin(p.x*3.-uTime*4.+aAni.x)*.05*k; }
#endif
 return m; }`;
const VBODY = '#include <begin_vertex>\nvCol = aCol; vProg = aAni.z; vOP = position; vUp = normal.y; transformed = (deform(position)*vec4(transformed,1.)).xyz; vLy = transformed.y;';

export const SHARED = { uTime: { value: 0 }, uRim: { value: new THREE.Color(0.45, 0.42, 0.4) } };

function material(map: THREE.Texture, orm: THREE.Texture, nor: THREE.Texture | null, defs: Record<string, string | number>, uniforms: Record<string, THREE.IUniform>, glow: number) {
  const m = new THREE.MeshStandardMaterial({ map, roughnessMap: orm, metalnessMap: orm, normalMap: nor, roughness: 1, metalness: 1, envMapIntensity: 1.25 });
  m.defines = { ...m.defines, ...defs };
  const key = JSON.stringify(defs) + (nor ? 'n' : '');
  const vert = (s: THREE.WebGLProgramParametersWithUniforms) => {
    Object.assign(s.uniforms, uniforms, SHARED, { uGlow: { value: glow } });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\n' + VERT).replace('#include <begin_vertex>', VBODY);
  };
  m.onBeforeCompile = (s) => {
    vert(s);
    s.vertexShader = s.vertexShader.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = mat3(deform(position))*objectNormal;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vCol; varying float vProg; varying float vLy; varying vec3 vOP; varying float vUp; uniform vec3 uDim; uniform float uTime; uniform float uGlow; uniform vec3 uRim;')
      .replace('#include <map_fragment>', /* glsl */ `
float edge = vProg > .999 ? 9. : vProg*1.04 - vLy + (fract(sin(dot(floor(vOP*40.),vec3(12.9,78.2,37.7)))*43758.5)-.5)*.035; if (edge < 0.) discard;
vec4 tx = texture2D(map, vMapUv); float team = smoothstep(.04, .6, (tx.a-.2157)/.7843); vec3 dye = pow(vCol.rgb, vec3(1.16));
vec3 bare = vec3(.36,.30,.235);
#if TRIM == 1
 { vec3 h = vOP/uDim; float cape = smoothstep(.00,-.06,h.z), chest = smoothstep(.60,.66,h.y)*(1.-smoothstep(.80,.84,h.y))*(1.-smoothstep(.16,.24,abs(h.x))); team *= .10+.90*clamp(cape*smoothstep(.10,.2,h.y)+chest,0.,1.); bare = vec3(.30,.235,.175); }
#elif TRIM == 2
 { float y = vOP.y/uDim.y; float band = smoothstep(.30,.42,y); float seam = step(.5,fract(y*3.1+vOP.x/uDim.x*1.7)); team *= band*mix(.7,1.,seam); bare = mix(vec3(.25,.24,.235),vec3(.52,.36,.16),.35); }
#elif TRIM == 3
 { float up = smoothstep(.15,.45,vUp); float y = vOP.y/uDim.y; team *= mix(.12,1.,up)*smoothstep(.10,.20,y); bare = mix(vec3(.34,.30,.27),vec3(.40,.27,.20),step(.5,fract(y*5.))*.4); }
#endif
#if TRIM > 0
 { float lum = dot(tx.rgb,vec3(.333)), n = fract(sin(dot(floor(vOP*26./max(uDim.y,.3)),vec3(12.9,78.2,37.7)))*43758.5); float wear = TRIM == 1 ? 0. : smoothstep(.55,.22,lum+n*.10); float mask0 = smoothstep(.04,.6,(tx.a-.2157)/.7843); tx.rgb = mix(tx.rgb, tx.rgb*bare*1.25, mask0*(1.-team)); team *= 1.-wear*(TRIM == 2 ? .35 : .75); }
#endif
diffuseColor.rgb = mix(tx.rgb, dye*(tx.rgb*mix(vec3(.8),tx.rgb,.5)*1.3+.09), team);
float burn = vCol.w < 0. ? -vCol.w : 0.; diffuseColor.rgb *= 1.-burn*.86;`)
      .replace('#include <emissivemap_fragment>', /* glsl */ `
float gl = texture2D(metalnessMap, vMetalnessMapUv).r;
totalEmissiveRadiance += diffuseColor.rgb*gl*uGlow*(1.-burn);
if (vProg < 1.) totalEmissiveRadiance += vec3(3.4,1.3,.25)*(1.-smoothstep(0.,.07,edge));
totalEmissiveRadiance += vec3(1.,.7,.45)*max(0.,vCol.w);
{ float rim = pow(1.-clamp(dot(normal,normalize(vViewPosition)),0.,1.),2.4)*smoothstep(-.35,.7,(vec4(normal,0.)*viewMatrix).y); totalEmissiveRadiance += (uRim*.55 + max(vCol.rgb,vec3(0.))*.45)*rim*(1.-burn)*RIMK; }`);
  };
  m.customProgramCacheKey = () => key;
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  d.defines = { ...d.defines, ...defs };
  d.onBeforeCompile = (s) => {
    vert(s);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vProg; varying float vLy;').replace('#include <map_fragment>', 'if (vProg < .999 && vLy > vProg*1.04) discard;');
  };
  d.customProgramCacheKey = () => key + 'd';
  return { m, d };
}

/** a growing batch of instances */
export class Pool {
  mesh!: THREE.InstancedMesh;
  n = 0;
  private cap = 0;
  private col!: THREE.InstancedBufferAttribute;
  private ani!: THREE.InstancedBufferAttribute;
  constructor(private scene: THREE.Object3D, readonly geo: THREE.BufferGeometry, readonly mat: THREE.Material, readonly dep: THREE.Material, private shadow: boolean) { this.grow(8); }
  private grow(c: number): void {
    const old = this.mesh, oc = this.col, oa = this.ani;
    this.cap = c;
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, c);
    this.mesh.customDepthMaterial = this.dep;
    this.mesh.castShadow = this.shadow; this.mesh.receiveShadow = true; this.mesh.frustumCulled = false;
    const dyn = () => new THREE.InstancedBufferAttribute(new Float32Array(c * 4), 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.col = dyn(); this.ani = dyn();
    if (old) { this.mesh.instanceMatrix.array.set(old.instanceMatrix.array); this.col.array.set(oc.array); this.ani.array.set(oa.array); this.scene.remove(old); old.dispose(); }
    this.geo.setAttribute('aCol', this.col); this.geo.setAttribute('aAni', this.ani);
    this.scene.add(this.mesh);
  }
  add(m: THREE.Matrix4, c: ArrayLike<number>, flash: number, a0: number, a1: number, a2: number, a3: number): void {
    if (this.n >= this.cap) this.grow(this.cap * 2);
    const i = this.n++ * 4, C = this.col.array, A = this.ani.array;
    m.toArray(this.mesh.instanceMatrix.array, i * 4);
    C[i] = c[0]; C[i + 1] = c[1]; C[i + 2] = c[2]; C[i + 3] = flash;
    A[i] = a0; A[i + 1] = a1; A[i + 2] = a2; A[i + 3] = a3;
  }
  /** upload what was added since the last commit and start over */
  commit(): void {
    const m = this.mesh;
    m.count = this.n; m.visible = this.n > 0;
    if (this.n) for (const a of [m.instanceMatrix, this.col, this.ani]) { a.clearUpdateRanges(); a.addUpdateRange(0, this.n * a.itemSize); a.needsUpdate = true; }
    this.n = 0;
  }
  dispose(): void { this.scene.remove(this.mesh); this.mesh.dispose(); this.geo.dispose(); this.mat.dispose(); this.dep.dispose(); }
}

export interface Model {
  cfg: ModelCfg;
  /** model units to tiles */
  scale: number;
  dim: number[];
  tops: number[][];
  lods: Pool[];
  clips?: Record<string, Clip>;
  real: boolean;
}

export class ModelBank {
  models: Record<string, Model> = {};
  props: Record<string, Pool> = {};
  private pal: PaletteTextures = paletteTextures();
  private loaded: THREE.Texture[] = [];
  private gone = false;

  constructor(private scene: THREE.Object3D) {
    for (const k of Object.keys(CFG)) {
      const geo = STAND_INS[k](), inf = GEN[k];
      const { m, d } = material(this.pal.map, this.pal.orm, null, { RIMK: '1.', TRIM: 0 }, {}, 2);
      this.models[k] = this.model(k, inf.dim, inf.tops, [new Pool(scene, geo, m, d, true)], false);
    }
    for (const [k, make] of Object.entries(PROPS)) {
      const defs: Record<string, string | number> = { TRIM: 0, RIMK: k === 'relay' || k === 'plinth' ? '.6' : '.15' };
      if (k === 'flag') defs.FLAG = ''; if (k === 'flag' || k === 'crane') defs.PART = '';
      const { m, d } = material(this.pal.map, this.pal.orm, null, defs, { pivot: { value: new THREE.Vector2() } }, k === 'relay' || k === 'hoop' ? 3 : 2.6);
      this.props[k] = new Pool(scene, make(), m, d, k !== 'nugget' && k !== 'shell');
    }
  }
  private model(k: string, dim: number[], tops: number[][], lods: Pool[], real: boolean): Model {
    const cfg = CFG[k];
    return { cfg, dim, tops, lods, real, scale: cfg.by === 'h' ? cfg.size / dim[1] : cfg.size / Math.max(dim[0], dim[2]), clips: real ? GEN[k].clips : undefined };
  }

  /** fetches the real models one after another (two at a time) and swaps each in when its shaders are ready */
  async load(ready: (scene: THREE.Object3D) => Promise<unknown>, aniso: number, onModel: (name: string, done: number, of: number) => void): Promise<void> {
    const L = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder), base = `${import.meta.env.BASE_URL}models/`, queue = [...ORDER];
    let done = 0;
    const one = async (k: string): Promise<void> => {
      const inf = GEN[k], cfg = CFG[k];
      const [g, anim] = await Promise.all([retry(() => L.loadAsync(base + inf.file)), inf.anim ? retry(async () => { const r = await fetch(base + inf.anim); if (!r.ok) throw new Error(String(r.status)); return new Uint16Array(await r.arrayBuffer()); }) : null]);
      const meshes: THREE.Mesh[] = [];
      g.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
      const src = meshes[0].material as THREE.MeshStandardMaterial, tx = [src.map!, src.metalnessMap!, src.normalMap].filter((t): t is THREE.Texture => !!t);
      if (this.gone) { tx.forEach((t) => t.dispose()); return; }
      tx.forEach((t) => { t.anisotropy = aniso; });
      this.loaded.push(...tx);
      const un: Record<string, THREE.IUniform> = { uDim: { value: new THREE.Vector3(...inf.dim) } }, defs: Record<string, string | number> = { RIMK: '1.', TRIM: cfg.trim ?? 0 };
      if (anim) {
        const t = new THREE.DataTexture(anim, inf.bones! * 3, inf.frames!, THREE.RGBAFormat, THREE.HalfFloatType);
        t.needsUpdate = true; this.loaded.push(t); un.boneT = { value: t };
      }
      if (cfg.pivot) { defs.PART = ''; un.pivot = { value: new THREE.Vector2(...cfg.pivot) }; }
      if (cfg.biped) defs.BIPED = '';
      const pos = meshes[0].geometry.getAttribute('position'), P = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) { P[i * 3] = pos.getX(i) * inf.q; P[i * 3 + 1] = pos.getY(i) * inf.q; P[i * 3 + 2] = pos.getZ(i) * inf.q; }
      const attr = new THREE.BufferAttribute(P, 3), hold = new THREE.Group();
      const lods = meshes.map((me, l) => {
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', attr);
        for (const [n, a] of Object.entries(me.geometry.attributes)) if (n !== 'position') geo.setAttribute(n, a as THREE.BufferAttribute);
        geo.setIndex(me.geometry.index);
        const dl = anim ? { ...defs, BONES: 3 - l, BSCALE: '1.' } : defs, { m, d } = material(src.map!, src.metalnessMap!, src.normalMap, dl, un, cfg.glow ?? 0);
        return new Pool(hold, geo, m, d, true);
      });
      const next = this.model(k, inf.dim, inf.tops, lods, true);
      // compile and upload before it is shown, so that the picture never freezes
      const I = new THREE.Matrix4();
      for (const p of lods) { p.add(I, [1, 1, 1], 0, 0, 0, 1, 0); p.commit(); }
      await ready(hold);
      if (this.gone) { lods.forEach((p) => p.dispose()); return; }
      for (const p of lods) { p.commit(); this.scene.add(p.mesh); (p as unknown as { scene: THREE.Object3D }).scene = this.scene; }
      const old = this.models[k]; this.models[k] = next; old.lods.forEach((p) => p.dispose());
      onModel(k, ++done, ORDER.length);
    };
    const worker = async (): Promise<void> => { for (let k = queue.shift(); k && !this.gone; k = queue.shift()) try { await one(k); } catch (e) { console.warn(`Model ${k} not loaded, keeping the stand-in:`, e); } };
    await Promise.all([worker(), worker(), worker()]);
  }
  commit(): void {
    for (const m of Object.values(this.models)) for (const p of m.lods) p.commit();
    for (const p of Object.values(this.props)) p.commit();
  }
  dispose(): void {
    this.gone = true;
    for (const m of Object.values(this.models)) m.lods.forEach((p) => p.dispose());
    for (const p of Object.values(this.props)) p.dispose();
    for (const t of this.loaded) t.dispose();
    this.pal.map.dispose(); this.pal.orm.dispose();
  }
}

async function retry<R>(f: () => Promise<R>): Promise<R> {
  for (let i = 0; ; i++) try { return await f(); } catch (e) { if (i >= 3) throw e; await new Promise((r) => setTimeout(r, 500 * 2 ** i)); }
}
