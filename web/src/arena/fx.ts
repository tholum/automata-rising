// Particles, tracers, flames, explosions, debris, scorch marks, ground rings and health bars. Everything is instanced.

import * as THREE from 'three';

/** 4x2 sprites: smoke a-d, glow, spark, shock ring, flame */
function atlas(): THREE.CanvasTexture {
  const S = 128, c = document.createElement('canvas'); c.width = S * 4; c.height = S * 2;
  const g = c.getContext('2d')!, im = g.createImageData(S * 4, S * 2); let sd = 5; const R = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 8; k++) {
    const blobs = Array.from({ length: k === 7 ? 14 : 26 }, () => { const a = R() * 6.28, r = Math.sqrt(R()) * 0.52; return [Math.cos(a) * r, Math.sin(a) * r, 0.16 + R() * 0.26, 0.5 + R() * 0.6]; });
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const u = ((x + 0.5) / S) * 2 - 1, v = ((y + 0.5) / S) * 2 - 1, r = Math.hypot(u, v); let a = 0, l = 1;
      if (k < 4 || k === 7) { for (const b of blobs) { const d = Math.hypot(u - b[0], v - b[1]) / b[2]; if (d < 1) { const w = (1 - d * d) ** 2; a += w * b[3] * 0.5; l += w * (-(v - b[1]) - (u - b[0]) * 0.5) * 1.6 * b[3]; } } a = Math.min(1, a) * Math.max(0, 1 - r ** 4); l = Math.max(0.35, Math.min(1.35, l * 0.85)) / 1.35; }
      else if (k === 4) a = Math.max(0, 1 - r) ** 2.4;
      else if (k === 5) a = Math.max(0, 1 - Math.abs(v) * 3.2) ** 2 * Math.max(0, 1 - Math.abs(u)) ** 0.6;
      else a = Math.max(0, 1 - Math.abs(r - 0.8) * 7) ** 1.5;
      const i = (((k >> 2) * S + y) * S * 4 + (k & 3) * S + x) * 4; im.data[i] = im.data[i + 1] = im.data[i + 2] = 255 * l; im.data[i + 3] = 255 * a;
    }
  }
  g.putImageData(im, 0, 0); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.premultiplyAlpha = false; t.flipY = false; return t;
}

interface P { x: number; y: number; z: number; vx: number; vy: number; vz: number; s0: number; s1: number; life: number; t: number; r: number; g: number; b: number; r1: number; g1: number; b1: number; a: number; k: number; rot: number; vr: number; drag: number; grav: number; len: number; dx: number; dy: number; dz: number }

class Particles {
  private a: P[] = [];
  private pos: THREE.InstancedBufferAttribute; private col: THREE.InstancedBufferAttribute; private mis: THREE.InstancedBufferAttribute; private dir: THREE.InstancedBufferAttribute;
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  constructor(scene: THREE.Object3D, public max: number, add: boolean, tex: THREE.Texture) {
    const g = new THREE.InstancedBufferGeometry(), A = () => new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('iP', (this.pos = A())); g.setAttribute('iC', (this.col = A())); g.setAttribute('iM', (this.mis = A())); g.setAttribute('iD', (this.dir = A())); g.instanceCount = 0;
    const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending, uniforms: { tx: { value: tex } },
      vertexShader: /* glsl */ `attribute vec4 iP,iC,iM,iD; varying vec2 vU; varying vec4 vC; varying float vF; void main(){ vec4 v = viewMatrix*vec4(iP.xyz,1.); vec2 p = position.xy, o = v.xy;
 if (iD.w > 0.) { vec3 d = (viewMatrix*vec4(iD.xyz,0.)).xyz; vec2 q = normalize(d.xy+vec2(1e-5)); float L = iD.w*max(.15,length(d.xy)); v.xy += q*p.x*L + vec2(-q.y,q.x)*p.y*iP.w; v.z += d.z*p.x*iD.w; } else { float c = cos(iM.y), s = sin(iM.y); v.xy += vec2(c*p.x-s*p.y, s*p.x+c*p.y)*iP.w; }
 // large sprites fade out towards the ground instead of being cut off by it
 float y = iP.y + dot(viewMatrix[1].xy, v.xy-o), big = smoothstep(1.5,4.,iP.w); vF = iP.y < -.5 || iD.w > 0. || big <= 0. ? 1. : mix(1., y/min(iP.w*.4,5.), big);
 v.xyz *= 1.-min(.35/max(1.,-v.z),.2); vU = (vec2(mod(iM.x,4.),floor(iM.x/4.)) + p*.485+.5)/vec2(4.,2.); vC = iC; gl_Position = projectionMatrix*v; }`,
      fragmentShader: 'uniform sampler2D tx; varying vec2 vU; varying vec4 vC; varying float vF; void main(){ vec4 t = texture2D(tx,vU); float a = t.a*vC.a*smoothstep(0.,1.,vF); if (a < .004) discard; gl_FragColor = vec4(vC.rgb*t.rgb, a); }' });
    this.mesh = new THREE.Mesh(g, m); this.mesh.frustumCulled = false; this.mesh.renderOrder = add ? 11 : 10; scene.add(this.mesh);
  }
  get count(): number { return this.a.length; }
  clear(): void { this.a = []; this.mesh.geometry.instanceCount = 0; }
  emit(p: Partial<P>): void {
    if (this.a.length >= this.max) return;
    this.a.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, s0: 0.3, s1: 1, life: 1, t: 0, r: 1, g: 1, b: 1, r1: p.r ?? 1, g1: p.g ?? 1, b1: p.b ?? 1, a: 1, k: 4, rot: Math.random() * 6.28, vr: 0, drag: 0, grav: 0, len: 0, dx: 0, dy: 0, dz: 0, ...p });
  }
  update(dt: number): void {
    const A = this.a, P = this.pos.array, C = this.col.array, M = this.mis.array, D = this.dir.array; let n = 0;
    for (let i = 0; i < A.length; i++) {
      const p = A[i]; p.t += dt; if (p.t >= p.life) continue; A[n] = p; const j = n * 4; n++;
      if (p.t < 0) { P[j + 3] = 0; C[j + 3] = 0; D[j + 3] = 0; continue; }
      const u = p.t / p.life, dr = p.drag ? Math.exp(-p.drag * dt) : 1; p.vx *= dr; p.vy = p.vy * dr - p.grav * dt; p.vz *= dr; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.grav > 0 && p.y < 0.06 && p.y > -0.6) { p.y = 0.06; p.vy *= -0.35; p.vx *= 0.6; p.vz *= 0.6; } p.rot += p.vr * dt;
      const e = 1 - (1 - u) * (1 - u); P[j] = p.x; P[j + 1] = p.y; P[j + 2] = p.z; P[j + 3] = p.s0 + (p.s1 - p.s0) * e;
      C[j] = p.r + (p.r1 - p.r) * u; C[j + 1] = p.g + (p.g1 - p.g) * u; C[j + 2] = p.b + (p.b1 - p.b) * u; C[j + 3] = p.a * Math.min(1, u * 12) * (1 - u) * (1 - u * 0.4); M[j] = p.k; M[j + 1] = p.rot;
      if (p.len > 0) { let x = p.dx, y = p.dy, z = p.dz; if (p.grav > 0) { const L = Math.hypot(p.vx, p.vy, p.vz) || 1; x = p.vx / L; y = p.vy / L; z = p.vz / L; } D[j] = x; D[j + 1] = y; D[j + 2] = z; } D[j + 3] = p.len;
    }
    A.length = n; this.mesh.geometry.instanceCount = n;
    if (n) for (const b of [this.pos, this.col, this.mis, this.dir]) { b.clearUpdateRanges(); b.addUpdateRange(0, n * 4); b.needsUpdate = true; }
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.mesh.removeFromParent(); }
}

/** flat quads on the ground: team rings, target rings, capture rings, contact shadows */
class Marks {
  private a: THREE.InstancedBufferAttribute; private c: THREE.InstancedBufferAttribute; private s: THREE.InstancedBufferAttribute; n = 0;
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  constructor(scene: THREE.Object3D, private max: number, private time: THREE.IUniform) {
    const g = new THREE.InstancedBufferGeometry(), A = () => new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], 3)); g.setIndex([0, 2, 1, 0, 3, 2]); g.setAttribute('iA', (this.a = A())); g.setAttribute('iC', (this.c = A())); g.setAttribute('iS', (this.s = A())); g.instanceCount = 0;
    // iA: x, z, radius, height   iS: style (0 ring, 1 shadow, 2 dashed turning ring, 3 progress ring, 4 target), width, value, turn
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8, uniforms: { uTime: this.time },
      vertexShader: 'attribute vec4 iA,iC,iS; varying vec2 vU; varying vec4 vC,vS; varying float vR; void main(){ float R = iA.z*1.12; vU = position.xz*R; vR = iA.z; vC = iC; vS = iS; gl_Position = projectionMatrix*viewMatrix*vec4(iA.x+vU.x, iA.w, iA.y+vU.y, 1.); }',
      fragmentShader: /* glsl */ `varying vec2 vU; varying vec4 vC,vS; varying float vR; uniform float uTime; void main(){ float r = length(vU), w = vS.y, aa = fwidth(r)*1.2, a = 0.; float d = abs(r-vR+w), rg = 1.-smoothstep(w-aa,w+aa,d), an = atan(vU.y,vU.x)/6.2832+.5; vec3 c = vC.rgb;
 if (vS.x < .5) { a = rg + (1.-smoothstep(vR*.2,vR,r))*0.05 + smoothstep(vR*.45,vR-w,r)*step(r,vR)*.28; } else if (vS.x < 1.5) { float k = clamp(1.-r/vR,0.,1.); a = k*k*(3.-2.*k); } else if (vS.x < 2.5) { a = rg*step(.35,fract(an*vS.z+uTime*vS.w)); } else if (vS.x < 3.5) { float on = step(an,vS.z); a = rg*mix(.22,1.,on)+step(r,vR)*.045*(1.+on); } else { float pr = vS.z; float in2 = abs(r-vR*(1.-pr)); a = rg*.9 + (1.-smoothstep(w,w+aa,in2))*.9 + step(r,vR)*(.10+.30*pr) + (1.-smoothstep(w*.7,w*.7+aa,min(abs(vU.x),abs(vU.y))))*step(vR*.72,r)*step(r,vR*1.1)*.9; c *= 1.+pr*1.2; }
 a = min(a,1.)*vC.a; if (a < .01) discard; gl_FragColor = vec4(c, a); }` })); this.mesh.frustumCulled = false; this.mesh.renderOrder = 4; scene.add(this.mesh);
  }
  add(x: number, z: number, r: number, c: ArrayLike<number>, alpha: number, style: number, w: number, v = 0, turn = 0, h = 0.05): void {
    if (this.n >= this.max) return; const i = this.n++ * 4; this.a.array.set([x, z, r, h], i); this.c.array.set([c[0], c[1], c[2], alpha], i); this.s.array.set([style, w, v, turn], i);
  }
  commit(): void { this.mesh.geometry.instanceCount = this.n; if (this.n) for (const b of [this.a, this.c, this.s]) { b.clearUpdateRanges(); b.addUpdateRange(0, this.n * 4); b.needsUpdate = true; } this.n = 0; }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.mesh.removeFromParent(); }
}

/** health and build bars that face the camera */
class Bars {
  private a: THREE.InstancedBufferAttribute; private c: THREE.InstancedBufferAttribute; n = 0;
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  constructor(scene: THREE.Object3D, private max: number) {
    const g = new THREE.InstancedBufferGeometry(), A = (k: number) => new THREE.InstancedBufferAttribute(new Float32Array(max * k), k).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); g.setAttribute('iA', (this.a = A(4))); g.setAttribute('iC', (this.c = A(4))); g.instanceCount = 0;
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false,
      vertexShader: 'attribute vec4 iA,iC; varying vec2 vU; varying vec4 vC; varying float vW; void main(){ vec4 v = viewMatrix*vec4(iA.xyz,1.); float h = .13; vU = position.xy*vec2(iA.w,h); vW = iA.w; vC = iC; v.xy += vU; gl_Position = projectionMatrix*v; }',
      fragmentShader: 'varying vec2 vU; varying vec4 vC; varying float vW; void main(){ float h = .13, b = .035; vec2 e = vec2(vW,h)-abs(vU); float f = (vU.x+vW-b)/(2.*(vW-b)); vec3 c = vec3(.012,.01,.008); if (min(e.x,e.y) > b) c = f < vC.a ? vC.rgb*(.8+.4*step(0.,vU.y)) : vec3(.05,.04,.035); gl_FragColor = vec4(c,.92); }' })); this.mesh.frustumCulled = false; this.mesh.renderOrder = 20; scene.add(this.mesh);
  }
  add(x: number, y: number, z: number, w: number, frac: number, c: ArrayLike<number>): void { if (this.n >= this.max) return; const i = this.n++ * 4; this.a.array.set([x, y, z, w], i); this.c.array.set([c[0], c[1], c[2], frac], i); }
  commit(): void { this.mesh.geometry.instanceCount = this.n; if (this.n) for (const b of [this.a, this.c]) { b.clearUpdateRanges(); b.addUpdateRange(0, this.n * 4); b.needsUpdate = true; } this.n = 0; }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.mesh.removeFromParent(); }
}

const rnd = (a = 1) => (Math.random() - 0.5) * 2 * a;
const SCORCH = 160, CHUNKS = 260;
export class Effects {
  readonly smoke: Particles; readonly fire: Particles; readonly marks: Marks; readonly bars: Bars;
  /** fewer particles on weak machines */
  scale = 1;
  shake = 0;
  focus = { x: 0, z: 0, r: 40 };
  private uTime = { value: 0 };
  private tex = atlas();
  private chunks: THREE.InstancedMesh; private ch: Array<{ x: number; y: number; z: number; vx: number; vy: number; vz: number; rx: number; ry: number; rz: number; w: number; s: number; t: number; hot: boolean }> = [];
  private dec: THREE.InstancedMesh; private dT = new Float32Array(SCORCH).fill(-1e3); private di = 0;
  private beams: THREE.InstancedMesh; private bn = 0;
  private lights: Array<{ l: THREE.PointLight; t: number; d: number; p: number }> = [];
  private later: Array<{ t: number; f: () => void }> = [];
  private o = new THREE.Object3D(); private hot = new THREE.Color(); private time = 0;

  constructor(scene: THREE.Object3D, lights: number, private calm: boolean) {
    this.smoke = new Particles(scene, 2600, false, this.tex); this.fire = new Particles(scene, 3000, true, this.tex); this.marks = new Marks(scene, 1100, this.uTime); this.bars = new Bars(scene, 640);
    this.chunks = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0, roughness: 0.7 }), CHUNKS); this.chunks.frustumCulled = false; this.chunks.castShadow = true; this.chunks.count = 0; this.chunks.setColorAt(0, this.hot); scene.add(this.chunks);
    const pg = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2); pg.setAttribute('dT', new THREE.InstancedBufferAttribute(this.dT, 1));
    this.dec = new THREE.InstancedMesh(pg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, uniforms: { uTime: this.uTime }, vertexShader: 'attribute float dT; varying vec2 vU,vP; varying float vT; uniform float uTime; void main(){ vU=position.xz; vT=uTime-dT; vec4 w=instanceMatrix*vec4(position,1.); vP=w.xz; gl_Position=projectionMatrix*viewMatrix*w; }', fragmentShader: 'varying vec2 vU,vP; varying float vT; float h(vec2 p){ uvec2 q=uvec2(ivec2(p)+4096)*uvec2(1597334673u,3812015801u); uint n=(q.x^q.y)*1597334673u; n^=n>>15; return float(n>>8)/16777216.; } float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);} void main(){ float r=length(vU)+(n(vU*4.+vP)-.5)*.5; float a=(1.-smoothstep(.15,.95,r))*.85*(1.-smoothstep(40.,60.,vT)); float e=(1.-smoothstep(.05,.5,r))*exp(-vT*.8); if(a<.01) discard; gl_FragColor=vec4(vec3(.012,.01,.009)+vec3(4.,1.1,.15)*e*n(vU*9.),a); }' }), SCORCH);
    this.dec.frustumCulled = false; this.dec.renderOrder = 2; scene.add(this.dec); this.wipe();
    // light shafts over relays; radius and height come from the instance matrix
    const bg = new THREE.CylinderGeometry(1, 0.55, 1, 20, 1, true).translate(0, 0.5, 0);
    this.beams = new THREE.InstancedMesh(bg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uTime: this.uTime }, vertexShader: 'varying vec3 vC,vN,vV; varying vec2 vU; void main(){ vU = uv; vC = instanceColor; vec4 w = instanceMatrix*vec4(position,1.); vec4 v = viewMatrix*w; vV = -v.xyz; vN = normalMatrix*mat3(instanceMatrix)*vec3(normal.x,0.,normal.z); gl_Position = projectionMatrix*v; }', fragmentShader: 'varying vec3 vC,vN,vV; varying vec2 vU; uniform float uTime; void main(){ float f = abs(dot(normalize(vN),normalize(vV))); float s = .72+.28*sin(vU.y*26.-uTime*5.)*sin(vU.x*25.+uTime); float a = pow(f,1.7)*pow(1.-vU.y,1.5)*s; gl_FragColor = vec4(vC, a); }' }), 24);
    this.beams.setColorAt(0, this.hot); this.beams.frustumCulled = false; this.beams.count = 0; this.beams.renderOrder = 9; scene.add(this.beams);
    for (let i = 0; i < lights; i++) { const l = new THREE.PointLight(0xffa040, 0, 16, 1.7); l.position.y = -50; scene.add(l); this.lights.push({ l, t: 1, d: 1, p: 0 }); }
  }
  private wipe(): void { this.o.scale.setScalar(0); this.o.updateMatrix(); for (let i = 0; i < SCORCH; i++) this.dec.setMatrixAt(i, this.o.matrix); this.dec.instanceMatrix.needsUpdate = true; }
  /** forget everything in flight (after a seek or a new match) */
  reset(): void { this.smoke.clear(); this.fire.clear(); this.ch = []; this.later = []; this.shake = 0; this.wipe(); }
  after(t: number, f: () => void): void { this.later.push({ t: this.time + t, f }); }
  private n(k: number): number { const v = k * this.scale; return Math.floor(v) + (Math.random() < v % 1 ? 1 : 0); }
  near(x: number, z: number, pad = 6): boolean { return Math.hypot(x - this.focus.x, z - this.focus.z) < this.focus.r + pad; }

  flash(x: number, y: number, z: number, color: number, power: number, d: number): void {
    if (!this.lights.length) return; let b = this.lights[0]; for (const l of this.lights) if (l.p * (1 - l.t / l.d) < b.p * (1 - b.t / b.d)) b = l;
    b.l.color.setHex(color); b.l.position.set(x, y, z); b.t = 0; b.d = d; b.p = this.calm ? power * 0.4 : power;
  }
  beam(x: number, y: number, z: number, r: number, h: number, c: THREE.Color, k: number): void { if (this.bn >= 24) return; this.o.position.set(x, y, z); this.o.rotation.set(0, 0, 0); this.o.scale.set(r, h, r); this.o.updateMatrix(); this.beams.setMatrixAt(this.bn, this.o.matrix); this.beams.setColorAt(this.bn++, this.hot.copy(c).multiplyScalar(k)); }
  scorch(x: number, z: number, r: number): void { const i = this.di++ % SCORCH; this.o.position.set(x, 0.03, z); this.o.rotation.set(0, Math.random() * 6.3, 0); this.o.scale.set(r, 1, r); this.o.updateMatrix(); this.dec.setMatrixAt(i, this.o.matrix); this.dec.instanceMatrix.needsUpdate = true; this.dT[i] = this.time; this.dec.geometry.attributes.dT.needsUpdate = true; }
  puff(x: number, y: number, z: number, s = 0.3, c = 0.55, life = 2.6, up = 0.9, a = 0.5): void { const w = c * (0.9 + Math.random() * 0.2); this.smoke.emit({ x: x + rnd(0.06), y, z: z + rnd(0.06), vx: 0.35 + rnd(0.15), vy: up, vz: 0.12 + rnd(0.15), s0: s * 0.5, s1: s * 3.2, life: life * (0.8 + Math.random() * 0.4), r: w, g: w * 0.94, b: w * 0.88, a, k: Math.floor(Math.random() * 4), vr: rnd(0.5), drag: 0.25 }); }
  steam(x: number, y: number, z: number, n = 4): void { for (let i = this.n(n); i--;) this.smoke.emit({ x, y, z, vx: rnd(1), vy: 1 + Math.random(), vz: rnd(1), s0: 0.14, s1: 0.8, life: 0.95, r: 0.9, g: 0.88, b: 0.85, a: 0.45, k: i % 4, drag: 1.5 }); }
  sparks(x: number, y: number, z: number, n: number, sp = 5, r = 4, g = 1.8, b = 0.5): void { for (let i = this.n(n); i--;) { const a = Math.random() * 6.28, u = Math.random(), h = Math.sqrt(1 - u * u); this.fire.emit({ x, y, z, vx: Math.cos(a) * h * sp * (0.4 + Math.random()), vy: u * sp, vz: Math.sin(a) * h * sp * (0.4 + Math.random()), s0: 0.05, s1: 0.02, life: 0.35 + Math.random() * 0.5, r, g, b, r1: r * 0.6, g1: g * 0.2, b1: 0, k: 5, grav: 11, len: 0.22, dy: 1 }); } }
  ember(x: number, y: number, z: number): void { this.fire.emit({ x: x + rnd(1.2), y, z: z + rnd(1.2), vx: rnd(0.5) + 0.3, vy: 1.2 + Math.random() * 1.6, vz: rnd(0.5), s0: 0.06, s1: 0.03, life: 2.5 + Math.random() * 2, r: 4, g: 1.3, b: 0.2, r1: 1.4, g1: 0.2, b1: 0, k: 4, vr: 0 }); }
  muzzle(x: number, y: number, z: number, dx: number, dz: number, s: number): void {
    this.fire.emit({ x: x + dx * s * 0.5, y, z: z + dz * s * 0.5, s0: s * 0.55, s1: s * 0.8, life: 0.1, r: 6, g: 3.2, b: 1, k: 4 }); this.fire.emit({ x: x + dx * s * 0.6, y, z: z + dz * s * 0.6, s0: s * 0.26, s1: s * 0.1, life: 0.09, r: 8, g: 4.4, b: 1.6, k: 5, len: s, dx, dz });
    if (s > 0.7) for (let i = this.n(5); i--;) this.smoke.emit({ x: x + dx * s, y, z: z + dz * s, vx: dx * 2.4 + rnd(0.5), vy: 0.4 + rnd(0.3), vz: dz * 2.4 + rnd(0.5), s0: s * 0.3, s1: s * 1.2, life: 0.9, r: 0.6, g: 0.56, b: 0.5, a: 0.45, k: i % 4, drag: 2.5 });
  }
  tracer(x: number, y: number, z: number, tx: number, ty: number, tz: number, big: boolean, c: ArrayLike<number>): void {
    const d = Math.hypot(tx - x, ty - y, tz - z) || 1, sp = 44, L = d / sp, mix = (v: number, i: number) => v * 0.55 + c[i] * 4.5;
    this.fire.emit({ x, y, z, vx: ((tx - x) / d) * sp, vy: ((ty - y) / d) * sp, vz: ((tz - z) / d) * sp, s0: big ? 0.12 : 0.09, s1: big ? 0.09 : 0.06, life: Math.max(0.06, L), r: mix(6, 0), g: mix(3.6, 1), b: mix(1.3, 2), a: 1.6, k: 5, len: big ? 1.0 : 0.8, dx: (tx - x) / d, dy: (ty - y) / d, dz: (tz - z) / d });
    for (let i = this.n(2); i--;) this.fire.emit({ x: tx + rnd(0.2), y: ty, z: tz + rnd(0.2), vy: 1.5, vx: rnd(2), vz: rnd(2), t: -L, s0: 0.05, s1: 0.02, life: 0.3, r: 5, g: 2.6, b: 0.8, k: 5, len: 0.16, grav: 6, dy: 1 });
  }
  flame(x: number, y: number, z: number, tx: number, ty: number, tz: number): void {
    const d = Math.hypot(tx - x, tz - z) || 1, dx = (tx - x) / d, dz = (tz - z) / d;
    for (let i = this.n(12); i--;) { const v = ((d + 0.8) / 0.42) * (0.75 + Math.random() * 0.4); this.fire.emit({ x, y, z, vx: dx * v + rnd(1), vy: (ty - y) / 0.45 + rnd(0.5), vz: dz * v + rnd(1), s0: 0.14, s1: 0.85, life: 0.4 + Math.random() * 0.18, t: -Math.random() * 0.4, r: 3.0, g: 1.05, b: 0.22, r1: 1.3, g1: 0.14, b1: 0.02, a: 0.7, k: 7, vr: rnd(5), drag: 1.4 }); }
    if (Math.random() < 0.6) this.puff(tx, ty + 0.5, tz, 0.35, 0.16, 1.2, 1.4, 0.4);
  }
  explode(x: number, y: number, z: number, s: number, ground = true): void {
    this.fire.emit({ x, y: y + 0.2, z, s0: s * 1.1, s1: s * 2.4, life: 0.24, r: 7, g: 3.6, b: 1.3, k: 4 });
    for (let i = this.n(11 + s * 5); i--;) { const a = Math.random() * 6.28, r = Math.random() * s * 1.6; this.fire.emit({ x: x + Math.cos(a) * r * 0.2, y: y + Math.random() * s * 0.3, z: z + Math.sin(a) * r * 0.2, vx: Math.cos(a) * r * 2.4, vy: 1 + Math.random() * s * 1.9, vz: Math.sin(a) * r * 2.4, s0: s * 0.28, s1: s * 0.85, life: 0.4 + Math.random() * 0.45, r: 3.8, g: 1.4, b: 0.28, r1: 1.3, g1: 0.14, b1: 0.02, k: 7, vr: rnd(3), drag: 3.4 }); }
    for (let i = this.n(8 + s * 5); i--;) { const a = Math.random() * 6.28, r = Math.random() * s, c = 0.1 + Math.random() * 0.12; this.smoke.emit({ x: x + Math.cos(a) * r * 0.5, y: y + 0.2 + Math.random() * s * 0.4, z: z + Math.sin(a) * r * 0.5, vx: Math.cos(a) * r * 1.6, vy: 0.7 + Math.random() * s * 0.9, vz: Math.sin(a) * r * 1.6, t: -Math.random() * 0.16, s0: s * 0.3, s1: s * 1.35, life: 1.4 + Math.random() * 1.6, r: c * 1.5, g: c * 1.25, b: c, a: 0.7, k: i % 4, vr: rnd(0.7), drag: 1.7 }); }
    if (ground) { this.wave(x, z, s * 2.4, 0.4, 2.2); for (let i = this.n(9); i--;) { const a = (i / 9) * 6.28; this.smoke.emit({ x, y: y + 0.1, z, vx: Math.cos(a) * s * 3, vy: 0.3, vz: Math.sin(a) * s * 3, s0: s * 0.2, s1: s * 0.9, life: 0.9, r: 0.4, g: 0.33, b: 0.26, a: 0.4, k: i % 4, drag: 3 }); } this.scorch(x, z, s * 1.25); }
    this.sparks(x, y + 0.3, z, 12 + s * 10, 4 + s * 3); this.flash(x, y + 1.4, z, 0xff9a40, 60 * s, 0.4 + s * 0.1);
    const D = Math.hypot(x - this.focus.x, z - this.focus.z); if (D < 34 && !this.calm) this.shake = Math.min(1, this.shake + s * 0.13 * (1 - D / 40));
  }
  private waves: Array<{ x: number; z: number; r: number; t: number; d: number; k: number; c: number[] }> = [];
  /** a shock ring running over the ground */
  wave(x: number, z: number, r: number, d: number, k: number, c = [1, 0.55, 0.22]): void { this.waves.push({ x, z, r, t: 0, d, k, c }); }
  debris(x: number, y: number, z: number, n: number, s: number, hot = false): void { for (let i = this.n(n); i--;) { if (this.ch.length >= CHUNKS) this.ch.shift(); this.ch.push({ x: x + rnd(0.4 * s), y: y + Math.random() * s, z: z + rnd(0.4 * s), vx: rnd(3.6) * s ** 0.6, vy: 3 + Math.random() * 5 * s ** 0.3, vz: rnd(3.6) * s ** 0.6, rx: 0, ry: rnd(3), rz: 0, w: rnd(12), s: (0.08 + Math.random() * 0.18) * Math.min(2.6, s), t: 0, hot: hot && Math.random() < 0.28 }); } }

  /** the boiler under a Citadel goes: a run of blasts, a white core, a pillar of fire, two shock rings and burning rain */
  citadel(x: number, z: number, c: ArrayLike<number>): void {
    for (let i = 0; i < 7; i++) this.after(i * 0.13, () => this.explode(x + rnd(2.6), 0.6 + Math.random() * 3, z + rnd(2.6), 1.1 + Math.random() * 0.6, false));
    this.after(0.95, () => {
      const f = this.fire, soft = this.calm ? 0.35 : 1;
      f.emit({ x, y: 2.5, z, s0: 6, s1: 15, life: 0.5, r: 9 * soft, g: 6 * soft, b: 3 * soft, k: 4 }); f.emit({ x, y: 1, z, s0: 3, s1: 26, life: 1.1, r: 3 * soft, g: 1.1 * soft, b: 0.3 * soft, k: 4 });
      this.wave(x, z, 17, 1.0, 4); this.wave(x, z, 26, 1.7, 2, [c[0], c[1], c[2]]); this.explode(x, 0.8, z, 4.2); this.flash(x, 6, z, 0xffb060, 1400, 1.2); this.scorch(x, z, 7.5); this.scorch(x + 1, z - 1, 5);
      for (let i = this.n(90); i--;) { const a = Math.random() * 6.28, r = Math.random() * 2.2; f.emit({ x: x + Math.cos(a) * r, y: Math.random() * 2, z: z + Math.sin(a) * r, vx: Math.cos(a) * r * 0.6, vy: 6 + Math.random() * 13, vz: Math.sin(a) * r * 0.6, t: -Math.random() * 0.5, s0: 0.8, s1: 2.6, life: 0.7 + Math.random() * 0.8, r: 4, g: 1.5, b: 0.3, r1: 1.2, g1: 0.12, b1: 0.01, k: 7, vr: rnd(3), drag: 1.6 }); }
      for (let i = this.n(70); i--;) { const a = Math.random() * 6.28, top = Math.random() < 0.45, r = top ? 2 + Math.random() * 3 : Math.random() * 1.6, v = 0.09 + Math.random() * 0.1; this.smoke.emit({ x: x + Math.cos(a) * r, y: top ? 9 + Math.random() * 2 : Math.random() * 7, z: z + Math.sin(a) * r, vx: Math.cos(a) * (top ? 2 : 0.5) + 0.5, vy: 1.4 + Math.random() * 1.4, vz: Math.sin(a) * (top ? 2 : 0.5), t: -0.25 - Math.random() * 0.6, s0: 1.3, s1: 3.6, life: 4 + Math.random() * 3.5, r: v * 1.5, g: v * 1.2, b: v, a: 0.8, k: i % 4, vr: rnd(0.4), drag: 0.7 }); }
      this.debris(x, 2, z, 70, 3.2, true);
      for (let i = this.n(34); i--;) { const a = Math.random() * 6.28, v = 5 + Math.random() * 9; f.emit({ x, y: 3, z, vx: Math.cos(a) * v, vy: 9 + Math.random() * 9, vz: Math.sin(a) * v, s0: 0.24, s1: 0.1, life: 2 + Math.random(), r: 6, g: 2.2, b: 0.4, r1: 2, g1: 0.3, b1: 0, k: 5, len: 0.7, grav: 10, dy: 1 }); }
      if (!this.calm) this.shake = 1.5;
    });
    for (let i = 0; i < 10; i++) this.after(1.4 + i * 0.28, () => { const a = Math.random() * 6.28, r = 2 + Math.random() * 6; this.explode(x + Math.cos(a) * r, 0.1, z + Math.sin(a) * r, 0.7 + Math.random() * 0.5); });
  }

  update(dt: number): void {
    this.time += dt; this.uTime.value = this.time;
    if (this.later.length) { const due = this.later.filter((l) => l.t <= this.time); if (due.length) { this.later = this.later.filter((l) => l.t > this.time); due.forEach((l) => l.f()); } }
    for (const w of this.waves) { w.t += dt; const u = w.t / w.d; if (u < 1) this.marks.add(w.x, w.z, 0.3 + w.r * (1 - (1 - u) ** 2.4), [w.c[0] * w.k, w.c[1] * w.k, w.c[2] * w.k], (1 - u) ** 1.4 * 0.85, 0, 0.08 + w.r * 0.045 * (1 - u * 0.6), 0, 0, 0.09); }
    this.waves = this.waves.filter((w) => w.t < w.d);
    let n = 0;
    for (const c of this.ch) {
      c.t += dt; if (c.t > 6) continue; if (c.t < 5 || c.s > 0) { c.vy -= 14 * dt; c.x += c.vx * dt; c.y += c.vy * dt; c.z += c.vz * dt; if (c.y < c.s * 0.5) { c.y = c.s * 0.5; c.vy *= -0.32; c.vx *= 0.55; c.vz *= 0.55; c.w *= 0.5; } c.rx += c.w * dt; c.rz += c.w * 0.7 * dt; }
      this.o.position.set(c.x, c.y - Math.max(0, c.t - 4.6) * 0.4, c.z); this.o.rotation.set(c.rx, c.ry, c.rz); this.o.scale.set(c.s, c.s * 0.45, c.s * 0.8); this.o.updateMatrix(); this.chunks.setMatrixAt(n, this.o.matrix);
      const h = c.hot ? Math.max(0, 1 - c.t / 3) : 0; this.chunks.setColorAt(n, this.hot.setRGB(0.09 + h * 4.2, 0.075 + h * 0.85, 0.07 + h * 0.08)); n++;
      if (c.hot && c.t < 1.6 && Math.random() < dt * 14 * this.scale) this.puff(c.x, c.y, c.z, 0.2, 0.12, 0.9, 0.5, 0.45);
    }
    this.ch = this.ch.filter((c) => c.t <= 6); this.chunks.count = n; this.chunks.instanceMatrix.needsUpdate = true; this.chunks.instanceColor!.needsUpdate = true;
    this.beams.count = this.bn; this.beams.instanceMatrix.needsUpdate = true; this.beams.instanceColor!.needsUpdate = true; this.bn = 0;
    for (const l of this.lights) { l.t += dt; l.l.intensity = l.t < l.d ? l.p * (1 - l.t / l.d) ** 1.5 : 0; }
    this.shake *= Math.exp(-5 * dt); this.smoke.update(dt); this.fire.update(dt); this.marks.commit(); this.bars.commit();
  }
  dispose(): void { this.smoke.dispose(); this.fire.dispose(); this.marks.dispose(); this.bars.dispose(); this.tex.dispose(); for (const m of [this.chunks, this.dec, this.beams]) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); m.dispose(); m.removeFromParent(); } for (const l of this.lights) l.l.removeFromParent(); }
}
