// The picture after the scene: HDR target, a soft bloom from a mip chain, tone curve, colour grade and vignette in one pass.

import * as THREE from 'three';
import type { Look } from './terrain';

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const DOWN = /* glsl */ `varying vec2 vUv; uniform sampler2D t; uniform vec2 px; uniform float cut;
vec3 s(vec2 o){ vec3 c = texture2D(t, vUv+o*px).rgb; if (!(c.r+c.g+c.b >= 0. && c.r+c.g+c.b < 9e4)) return vec3(0.); return max(vec3(0.), min(c, vec3(9.))); }
// single glittering pixels must not bloom into a blob, so bright samples count for less in the first step
vec4 w(vec2 o){ vec3 c = s(o); float k = 1./(1.+max(c.r,max(c.g,c.b))); return vec4(c*k,k); }
void main(){ vec3 a; if (cut > 0.) { vec4 q = w(vec2(0.))+w(vec2(-1.5))+w(vec2(1.5))+w(vec2(-1.5,1.5))+w(vec2(1.5,-1.5)); a = q.rgb/q.a; } else a = s(vec2(0.))*.5 + (s(vec2(-1.))+s(vec2(1.))+s(vec2(-1.,1.))+s(vec2(1.,-1.)))*.125; if (cut > 0.) { float l = max(a.r,max(a.g,a.b)); a *= max(0.,l-cut)/max(l,.001); a /= 1.+l*.06; } gl_FragColor = vec4(a,1.); }`;
const UP = /* glsl */ `varying vec2 vUv; uniform sampler2D t; uniform sampler2D t2; uniform vec2 px; uniform float k;
void main(){ vec3 c = vec3(0.); for (int y=-1;y<2;y++) for (int x=-1;x<2;x++) { float w = float((2-abs(x))*(2-abs(y)))/16.; c += texture2D(t, vUv+vec2(x,y)*px).rgb*w; } gl_FragColor = vec4(texture2D(t2,vUv).rgb + c*k, 1.); }`;
const OUT = /* glsl */ `varying vec2 vUv; uniform sampler2D t; uniform sampler2D tB; uniform float bloom, exposure, sat, vig, fade, time; uniform vec3 lift, gain; uniform vec2 px; uniform float fxaa;
vec3 aces(vec3 x){ x *= .72; return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
bool ok(vec3 c){ float s = c.r+c.g+c.b; return s >= 0. && s < 9e4; }
vec3 tex(vec2 u){ vec3 c = texture2D(t,u).rgb; if (!ok(c)) { c = texture2D(t,u+vec2(2.,1.)*px).rgb; if (!ok(c)) c = texture2D(t,u-vec2(2.,3.)*px).rgb; if (!ok(c)) c = vec3(.05); } return min(c, vec3(16.)); }
void main(){ vec3 c = tex(vUv);
 if (fxaa > .5) { vec3 L = vec3(.3,.6,.1); vec3 a = tex(vUv+vec2(-.5,-.5)*px), b = tex(vUv+vec2(.5,-.5)*px), d = tex(vUv+vec2(-.5,.5)*px), e = tex(vUv+vec2(.5,.5)*px); float la = dot(a,L)/(1.+dot(a,L)), lb = dot(b,L)/(1.+dot(b,L)), ld = dot(d,L)/(1.+dot(d,L)), le = dot(e,L)/(1.+dot(e,L)); vec2 g = vec2((ld+le)-(la+lb), (la+ld)-(lb+le)); float m = max(max(la,lb),max(ld,le))-min(min(la,lb),min(ld,le)); if (m > .035) { g = normalize(g+1e-5)*px*.75; c = (tex(vUv+g)+tex(vUv-g)+c)/3.; } }
 c += texture2D(tB,vUv).rgb*bloom; c = aces(c*exposure);
 c = pow(c, vec3(1./2.2)); c = c*gain + lift*(1.-c); float l = dot(c,vec3(.299,.587,.114)); c = mix(vec3(l),c,sat); c = mix(c, c*c*(3.-2.*c), .22);
 vec2 q = vUv-.5; c *= 1.-vig*smoothstep(.12,.62,dot(q,q)*1.7); c += (fract(sin(dot(gl_FragCoord.xy+fract(time)*61.,vec2(12.9898,78.233)))*43758.5)-.5)*.012;
 gl_FragColor = vec4(c*fade,1.); }`;

export class Post {
  private rt!: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];
  private ups: THREE.WebGLRenderTarget[] = [];
  private quad = new THREE.Mesh(new THREE.BufferGeometry());
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private down: THREE.ShaderMaterial; private up: THREE.ShaderMaterial; private out: THREE.ShaderMaterial;
  private samples = 0;
  constructor(private r: THREE.WebGLRenderer) {
    this.quad.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad.geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    this.quad.frustumCulled = false; this.scene.add(this.quad);
    const mk = (f: string, u: Record<string, unknown>) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: f, depthTest: false, depthWrite: false, toneMapped: false, uniforms: Object.fromEntries(Object.entries(u).map(([k, value]) => [k, { value }])) });
    this.down = mk(DOWN, { t: null, px: new THREE.Vector2(), cut: 0 });
    this.up = mk(UP, { t: null, t2: null, px: new THREE.Vector2(), k: 0.9 });
    this.out = mk(OUT, { t: null, tB: null, bloom: 0.5, exposure: 1, sat: 1, vig: 0.75, fade: 1, time: 0, lift: new THREE.Vector3(), gain: new THREE.Vector3(1, 1, 1), px: new THREE.Vector2(), fxaa: 0 });
    this.resize(4, 4, 0);
  }
  look(l: Look): void { const u = this.out.uniforms; u.bloom.value = l.bloom; u.exposure.value = l.exposure; u.sat.value = l.sat; u.lift.value.set(...l.lift); u.gain.value.set(...l.gain); }
  resize(w: number, h: number, samples: number): void {
    if (this.rt && this.rt.width === w && this.rt.height === h && this.samples === samples) return;
    this.free(); this.samples = samples;
    const o = { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter } as const;
    this.rt = new THREE.WebGLRenderTarget(w, h, { ...o, depthBuffer: true, samples });
    for (let i = 0, W = w, H = h; i < 6; i++) { W = Math.max(2, W >> 1); H = Math.max(2, H >> 1); this.mips.push(new THREE.WebGLRenderTarget(W, H, o)); if (i < 5) this.ups.push(new THREE.WebGLRenderTarget(W, H, o)); }
  }
  private pass(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void { this.quad.material = m; this.r.setRenderTarget(to); this.r.render(this.scene, this.cam); }
  render(scene: THREE.Scene, cam: THREE.Camera, time: number): void {
    const { r } = this;
    r.setRenderTarget(this.rt); r.clear(); r.render(scene, cam);
    const sh = r.shadowMap.autoUpdate; r.shadowMap.autoUpdate = false;
    let src = this.rt.texture, sw = this.rt.width, shh = this.rt.height; const d = this.down.uniforms, u = this.up.uniforms;
    this.mips.forEach((m, i) => { d.t.value = src; d.px.value.set(1 / sw, 1 / shh); d.cut.value = i ? 0 : 1.05; this.pass(this.down, m); src = m.texture; sw = m.width; shh = m.height; });
    for (let i = this.ups.length - 1; i >= 0; i--) { u.t.value = src; u.t2.value = this.mips[i].texture; u.px.value.set(1 / sw, 1 / shh); this.pass(this.up, this.ups[i]); src = this.ups[i].texture; sw = this.ups[i].width; shh = this.ups[i].height; }
    const o = this.out.uniforms; o.t.value = this.rt.texture; o.tB.value = src; o.time.value = time; o.px.value.set(1 / this.rt.width, 1 / this.rt.height); o.fxaa.value = this.samples ? 0 : 1;
    this.pass(this.out, null); r.shadowMap.autoUpdate = sh;
  }
  private free(): void { this.rt?.dispose(); for (const m of [...this.mips, ...this.ups]) m.dispose(); this.mips = []; this.ups = []; }
  dispose(): void { this.free(); this.quad.geometry.dispose(); this.down.dispose(); this.up.dispose(); this.out.dispose(); }
}
