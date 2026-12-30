// Raw Meshy models (Brasstide's art/raw, read only) -> small web models for the Arena.
//
//   npm ci && node build.mjs [name ...]      AR_RAW=/path/to/art/raw to use another source
//
// Per model: weld, centre, scale to height 1, tag turning parts, simplify to 3 detail levels that share one vertex buffer,
// split the blue paint into a team mask, pack textures as WebP, compress geometry with meshopt.
// Humanoids: idle, walk, attack and death are sampled to a bone matrix texture so that every soldier can be an instance.
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, EXTTextureWebP } from '@gltf-transform/extensions';
import { weld } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import * as T from 'three';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RAW = process.env.AR_RAW || '/home/tholum/PersonalProjects/CalebsGame_2/art/raw';
const OUT = path.join(HERE, '../../web/public/models');
const INFO = path.join(HERE, '../../web/src/arena/models.gen.json');

// src: raw file. tris: triangles per detail level. tex/nor/orm: texture sizes (nor 0 = none).
// part: which loose pieces turn (1 = turret or rotor). hue: how eagerly blue becomes team paint.
const M = {
  tinker:   { src: 'u_tinker', rig: true, tris: [4200, 1500, 500], tex: 512, nor: 0, orm: 256, hue: 0.7 },
  rifleman: { src: 'u_rifleman', rig: true, tris: [4200, 1500, 500], tex: 512, nor: 0, orm: 256, hue: 0.7 },
  furnace:  { src: 'u_furnace', rig: true, tris: [4600, 1700, 550], tex: 512, nor: 0, orm: 256, hue: 0.7 },
  tank:     { src: 'u_tank', tris: [6000, 2300, 700], tex: 768, nor: 512, orm: 256, part: c => c.mn[1] > .5 && Math.abs(c.mn[2] + c.mx[2]) < .44 && c.mn[0] + c.mx[0] < .4, hue: .8 },
  walker:   { src: 'u_walker', tris: [6000, 2300, 700], tex: 768, nor: 512, orm: 256, hue: .8 },
  gyro:     { src: 'u_gyro', tris: [4600, 1900, 650], tex: 768, nor: 0, orm: 256, part: c => c.mn[1] > .83, hue: .8 },
  citadel:  { src: 'b_hq', tris: [11000, 4200, 1300], tex: 1024, nor: 1024, orm: 512, glow: 1 },
  boiler:   { src: 'b_boiler', tris: [5200, 2000, 700], tex: 768, nor: 512, orm: 256, glow: 1 },
  pump:     { src: 'b_pump', tris: [5600, 2200, 750], tex: 768, nor: 512, orm: 256, glow: 1 },
  barracks: { src: 'b_barracks', tris: [5600, 2200, 750], tex: 768, nor: 512, orm: 256, glow: 1 },
  works:    { src: 'b_factory', tris: [6500, 2400, 800], tex: 768, nor: 512, orm: 256, glow: 1 },
  skydock:  { src: 'b_skydock', tris: [6000, 2400, 800], tex: 768, nor: 512, orm: 256, glow: 1 },
  tower:    { src: 'b_turret', tris: [4000, 1600, 500], tex: 512, nor: 512, orm: 256 },
  gun:      { src: 'b_gun', tris: [3000, 1200, 400], tex: 512, nor: 0, orm: 256 },
  ore:      { src: 'd_ore', tris: [1800, 700, 300], tex: 512, nor: 512, orm: 256, noTeam: true },
  wreck:    { src: 'd_wreck', tris: [5000, 1800, 700], tex: 512, nor: 0, orm: 256, noTeam: true },
};

await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
fs.mkdirSync(OUT, { recursive: true });
const info = fs.existsSync(INFO) ? JSON.parse(fs.readFileSync(INFO)) : {};
const only = process.argv.slice(2);
const lin = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
const srgb = v => 255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055);
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

for (const [name, m] of Object.entries(M)) {
  if (only.length && !only.includes(name)) continue;
  const doc = await io.read(`${RAW}/${m.src}${m.rig ? '_anim' : ''}.glb`);
  if (!m.rig) await doc.transform(weld());
  const prim = doc.getRoot().listMeshes()[0].listPrimitives()[0];
  let pos = Float32Array.from(floats(prim.getAttribute('POSITION')));
  const nor = floats(prim.getAttribute('NORMAL')), uv = floats(prim.getAttribute('TEXCOORD_0'));
  const out = { file: '', dim: [1, 1, 1], tops: [], tris: [] };
  let joints, weights;
  if (m.rig) {
    const b = await bake(doc, m, prim, pos);
    joints = Uint8Array.from(prim.getAttribute('JOINTS_0').getArray()); weights = floats(prim.getAttribute('WEIGHTS_0'));
    for (let i = 0; i < joints.length; i += 4) { const o = [0, 1, 2, 3].map(k => [weights[i + k], joints[i + k]]).sort((a, b) => b[0] - a[0]); o.forEach(([w, j], k) => { weights[i + k] = w; joints[i + k] = j; }); } // strongest bone first: far away only that one is used
    const file = `${name}.anim.bin`; fs.writeFileSync(`${OUT}/${file}`, Buffer.from(b.data.buffer));
    Object.assign(out, { dim: b.dim, bones: b.bones, frames: b.frames, clips: b.clips, anim: file + '?' + hash(Buffer.from(b.data.buffer)) });
    pos = b.pos;
  } else {
    const [mn, mx] = bounds(pos), S = 1 / (mx[1] - mn[1]);
    for (let i = 0; i < pos.length; i += 3) { pos[i] = (pos[i] - (mn[0] + mx[0]) / 2) * S; pos[i + 1] = (pos[i + 1] - mn[1]) * S; pos[i + 2] = (pos[i + 2] - (mn[2] + mx[2]) / 2) * S; }
    out.dim = [0, 1, 2].map(a => +((mx[a] - mn[a]) * S).toFixed(3));
    out.tops = chimneys(pos);
  }
  let idx = Uint32Array.from(prim.getIndices().getArray());
  const part = m.part ? looseParts(pos, idx, m.part) : null;

  // detail levels: each is simplified from the one before, all point into one vertex buffer
  const at = new Float32Array(pos.length / 3 * 5); for (let i = 0; i < pos.length / 3; i++) { at.set(nor.subarray(i * 3, i * 3 + 3), i * 5); at.set(uv.subarray(i * 2, i * 2 + 2), i * 5 + 3); }
  const lods = []; let cur = idx;
  for (const [l, t] of m.tris.entries()) {
    let [r, err] = MeshoptSimplifier.simplifyWithAttributes(cur, pos, 3, at, 5, [.4, .4, .4, .6, .6], null, t * 3, .08, l ? ['Permissive'] : []);
    if (r.length > t * 3 * 1.35) { const [s] = MeshoptSimplifier.simplifySloppy(cur, pos, 3, null, t * 3, .06); if (s.length > t * 2) r = s; }
    cur = r; lods.push(r); out.tris.push(r.length / 3);
  }
  // drop unused vertices, keep the rest in the order they are drawn
  const order = Uint32Array.from(lods.flatMap(l => [...l])), map = new Map(), src = [];
  for (const i of order) if (!map.has(i)) { map.set(i, src.length); src.push(i); }
  const N = src.length, take = (a, k, C = Float32Array) => { const o = new C(N * k); src.forEach((s, i) => { for (let j = 0; j < k; j++) o[i * k + j] = a[s * k + j]; }); return o; };

  const d = new Document(); d.createBuffer(); const buf = d.getRoot().listBuffers()[0];
  const P = take(pos, 3), [mn, mx] = bounds(P), ext = Math.max(...mx.map(Math.abs), ...mn.map(Math.abs));
  out.q = +ext.toFixed(5);
  const acc = (type, arr, norm = false) => d.createAccessor().setType(type).setArray(arr).setNormalized(norm).setBuffer(buf);
  const i16 = a => Int16Array.from(a, v => Math.round(Math.max(-1, Math.min(1, v)) * 32767));
  const uvs = take(uv, 2); const attrs = {
    POSITION: acc('VEC3', i16(P.map(v => v / ext)), true),
    NORMAL: acc('VEC3', Int8Array.from(take(nor, 3), v => Math.round(Math.max(-1, Math.min(1, v)) * 127)), true),
    TEXCOORD_0: acc('VEC2', Uint16Array.from(uvs, v => Math.round(Math.max(0, Math.min(1, v)) * 65535)), true),
  };
  if (joints) { attrs._JOINTS = acc('VEC4', take(joints, 4, Uint8Array)); attrs._WEIGHTS = acc('VEC4', Uint8Array.from(take(weights, 4), v => Math.round(v * 255)), true); }
  if (part) attrs._PART = acc('SCALAR', Uint8Array.from(take(part, 1), v => v * 255), true);

  const mat = d.createMaterial(name).setRoughnessFactor(1).setMetallicFactor(1);
  await textures(d, mat, await sourceMaterial(m), m, out);
  const mesh = d.createMesh(name);
  for (const l of lods) { const p = d.createPrimitive().setMaterial(mat).setIndices(acc('SCALAR', N < 65536 ? Uint16Array.from(l, i => map.get(i)) : Uint32Array.from(l, i => map.get(i)))); for (const [k, a] of Object.entries(attrs)) p.setAttribute(k, a); mesh.addPrimitive(p); }
  d.getRoot().setDefaultScene(d.createScene().addChild(d.createNode(name).setMesh(mesh)));
  d.createExtension(EXTTextureWebP).setRequired(true);
  d.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const glb = await io.writeBinary(d); fs.writeFileSync(`${OUT}/${name}.glb`, glb);
  out.file = `${name}.glb?${hash(glb)}`; info[name] = out;
  console.log(name.padEnd(9), `${N} verts`, out.tris.join('/'), 'tris', (glb.length / 1024 | 0) + ' KB', out.team !== undefined ? `team ${(out.team * 100).toFixed(0)}%` : '');
}
fs.writeFileSync(INFO, JSON.stringify(Object.fromEntries(Object.keys(M).filter(k => info[k]).map(k => [k, info[k]])), null, 1) + '\n');
console.log('total', (fs.readdirSync(OUT).reduce((s, f) => s + fs.statSync(`${OUT}/${f}`).size, 0) / 1048576).toFixed(2), 'MB');

function hash(b) { return crypto.createHash('sha1').update(b).digest('hex').slice(0, 8); }
function floats(a) { const n = a.getCount(), k = a.getElementSize(), o = new Float32Array(n * k), e = []; for (let i = 0; i < n; i++) { a.getElement(i, e); o.set(e, i * k); } return o; }
function bounds(p) { const a = [1e9, 1e9, 1e9], b = [-1e9, -1e9, -1e9]; for (let i = 0; i < p.length; i++) { const k = i % 3; if (p[i] < a[k]) a[k] = p[i]; if (p[i] > b[k]) b[k] = p[i]; } return [a, b]; }
/** highest separate tips: chimneys that smoke in the game */
function chimneys(P) { const n = P.length / 3, o = [...Array(n).keys()].sort((a, b) => P[b * 3 + 1] - P[a * 3 + 1]), t = []; for (const i of o) { const v = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; if (v[1] < .55 || t.length > 3) break; if (t.every(q => Math.hypot(q[0] - v[0], q[2] - v[2]) > .22)) t.push(v.map(x => +x.toFixed(3))); } return t; }
/** pieces that are joined by position (UV seams don't split them), tagged 1 when `is` says so */
function looseParts(P, I, is) {
  const N = P.length / 3, key = new Map(), par = new Int32Array(N), root = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  for (let i = 0; i < N; i++) { const k = [0, 1, 2].map(a => Math.round(P[i * 3 + a] * 2000)).join(); if (key.has(k)) par[i] = key.get(k); else { key.set(k, i); par[i] = i; } }
  for (let i = 0; i < I.length; i += 3) { const a = root(I[i]); par[root(I[i + 1])] = a; par[root(I[i + 2])] = a; }
  const c = new Map(); for (let i = 0; i < N; i++) { const r = root(i); let b = c.get(r); if (!b) c.set(r, b = { mn: [9, 9, 9], mx: [-9, -9, -9] }); for (let a = 0; a < 3; a++) { b.mn[a] = Math.min(b.mn[a], P[i * 3 + a]); b.mx[a] = Math.max(b.mx[a], P[i * 3 + a]); } }
  return Float32Array.from({ length: N }, (_, i) => is(c.get(root(i))) ? 1 : 0);
}
/** Meshy's rigged export drops the PBR maps: they come from the plain model, which has the same UVs */
async function sourceMaterial(m) { return (await io.read(`${RAW}/${m.src}.glb`)).getRoot().listMaterials()[0]; }
async function textures(d, mat, src, m, out) {
  const raw = async (t, s) => t ? (await sharp(t.getImage()).resize(s, s, { kernel: 'lanczos3' }).removeAlpha().raw().toBuffer()) : null;
  const S = m.tex, c = await raw(src.getBaseColorTexture(), S), mr = await raw(src.getMetallicRoughnessTexture(), S), n = S * S, rgba = Buffer.alloc(n * 4), mask = new Float32Array(n), val = new Float32Array(n), h = m.hue ?? 1;
  for (let i = 0; i < n; i++) { const r = lin[c[i * 3]], g = lin[c[i * 3 + 1]], b = lin[c[i * 3 + 2]]; mask[i] = m.noTeam ? 0 : ss(.12 * h, .42 * h, (b - Math.max(r, g * .93)) / (b + .012)); val[i] = Math.max(r, g, b); }
  // paint is stored grey and stretched so that every model's paint is equally bright; the shader multiplies in the owner's colour
  const v = []; for (let i = 0; i < n; i += 7) if (mask[i] > .6) v.push(val[i]); v.sort((a, b) => a - b); const hi = v.length ? Math.max(.02, v[v.length * .85 | 0]) : 1;
  let area = 0; const orm = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) {
    const k = mask[i], grey = Math.min(1, .16 + .72 * Math.min(1.25, val[i] / hi) ** .75); area += k;
    for (let a = 0; a < 3; a++) { let x = lin[c[i * 3 + a]]; if (m.rig) x = Math.min(1, x * 1.6); rgba[i * 4 + a] = srgb(x * (1 - k) + grey * k); }
    rgba[i * 4 + 3] = 55 + 200 * k; // never 0, or the encoder throws the colour away
    const [r, g, b] = [lin[c[i * 3]], lin[c[i * 3 + 1]], lin[c[i * 3 + 2]]], rough = mr ? mr[i * 3 + 1] : 160, metal = mr ? mr[i * 3 + 2] : 0;
    const warm = ss(.32, .62, r) * ss(.22, .5, r - b) * (1 - ss(.2, .55, metal / 255)), orb = ss(.3, .6, g) * ss(.15, .4, g - r) * ss(-.25, 0, .15 - Math.abs(g - b));
    orm[i * 3] = 255 * (m.glow ? Math.max(warm, orb * (1 - k)) : 0); orm[i * 3 + 1] = Math.max(60, rough); orm[i * 3 + 2] = metal * (1 - k * .75);
  }
  if (!m.noTeam) out.team = +(area / n).toFixed(3);
  const put = async (img, w, ch, s, q, name, alphaQuality = 80) => d.createTexture(name).setMimeType('image/webp').setImage(new Uint8Array(await sharp(img, { raw: { width: w, height: w, channels: ch } }).resize(s, s).webp({ quality: q, alphaQuality, effort: 6, smartSubsample: true }).toBuffer()));
  mat.setBaseColorTexture(await put(rgba, S, 4, S, 80, 'color')); mat.setMetallicRoughnessTexture(await put(orm, S, 3, m.orm, 80, 'orm'));
  if (m.nor) { const t = await raw(src.getNormalTexture(), m.nor); if (t) mat.setNormalTexture(await put(t, m.nor, 3, m.nor, 74, 'normal')); }
}
/** idle, walk, attack, death -> 3 rows of a 4x4 matrix per bone and frame, as half floats; feet on the ground, 1 tall */
async function bake(doc, m, prim, pos) {
  const root = doc.getRoot(), skin = root.listSkins()[0], js = skin.listJoints(), inv = floats(skin.getInverseBindMatrices()), walk = await io.read(`${RAW}/${m.src}_walk.glb`);
  const nodes = new Map(), scene = new T.Object3D();
  const add = (n, p) => { const o = new T.Object3D(); o.position.fromArray(n.getTranslation()); o.quaternion.fromArray(n.getRotation()); o.scale.fromArray(n.getScale()); nodes.set(n.getName(), o); p.add(o); n.listChildren().forEach(c => add(c, o)); };
  root.listScenes()[0].listChildren().forEach(c => add(c, scene));
  const rest = [...nodes.values()].map(o => [o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]);
  const A = root.listAnimations(), list = [['idle', A[0], 10, 24], ['walk', walk.getRoot().listAnimations()[0], 24, 36], ['attack', A[1], 20, 40], ['death', A[2], 15, 36]];
  const bones = js.map(j => nodes.get(j.getName())), B = bones.length, rows = [], clips = {}, X = new T.Matrix4(), H = new T.Vector3(); let N, dim;
  const [mn, mx] = bounds(pos), ext = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]), pre = new T.Matrix4().makeScale(ext, ext, ext), J = prim.getAttribute('JOINTS_0').getArray(), W = floats(prim.getAttribute('WEIGHTS_0'));
  for (const [cn, an, fps0, max] of list) {
    const ch = an.listChannels().map(c => { const s = c.getSampler(), o = nodes.get(c.getTargetNode()?.getName()), t = floats(s.getInput()), v = floats(s.getOutput()); return { o, p: c.getTargetPath(), t, v, step: s.getInterpolation() === 'STEP' }; }).filter(c => c.o);
    const dur = Math.max(...ch.map(c => c.t[c.t.length - 1])), n = Math.max(2, Math.min(max, Math.round(dur * fps0))), fps = n / dur; clips[cn] = { start: rows.length, n, fps: +fps.toFixed(3) };
    const pose = time => {
      for (const [o, p, q, s] of rest) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); }
      for (const c of ch) { let i = 0; while (i < c.t.length - 2 && c.t[i + 1] <= time) i++; const j = Math.min(i + 1, c.t.length - 1), u = c.step || j === i ? 0 : Math.min(1, Math.max(0, (time - c.t[i]) / (c.t[j] - c.t[i]))), k = c.p === 'rotation' ? 4 : 3;
        if (k === 4) c.o.quaternion.fromArray(c.v, i * 4).slerp(new T.Quaternion().fromArray(c.v, j * 4), u); else { const a = new T.Vector3().fromArray(c.v, i * 3).lerp(new T.Vector3().fromArray(c.v, j * 3), u); (c.p === 'scale' ? c.o.scale : c.o.position).copy(a); } }
      scene.updateMatrixWorld(true); return H.setFromMatrixPosition(bones[0].matrixWorld).clone(); };
    const s = pose(0), e = pose(dur), dx = cn === 'walk' ? e.x - s.x : 0, dz = cn === 'walk' ? e.z - s.z : 0;
    for (let f = 0; f < n; f++) {
      const u = cn === 'death' ? f / (n - 1) : f / n; pose(u * dur); const mats = bones.map((b, i) => new T.Matrix4().multiplyMatrices(b.matrixWorld, X.fromArray(inv, i * 16)));
      if (!N) { const box = new T.Box3(), q = new T.Vector3(), t = new T.Vector3(); for (let i = 0; i < pos.length / 3; i++) { q.set(0, 0, 0); for (let k = 0; k < 4; k++) { const w = W[i * 4 + k]; if (w) q.addScaledVector(t.fromArray(pos, i * 3).applyMatrix4(mats[J[i * 4 + k]]), w); } box.expandByPoint(q); } const c = box.getCenter(new T.Vector3()), z = box.getSize(new T.Vector3()), k = 1 / z.y; dim = [z.x * k, 1, z.z * k].map(v => +v.toFixed(3)); N = new T.Matrix4().makeScale(k, k, k).multiply(new T.Matrix4().makeTranslation(-c.x, -box.min.y, -c.z)); }
      const row = []; for (const w of mats) { w.premultiply(new T.Matrix4().makeTranslation(-dx * u, 0, -dz * u)).premultiply(N).multiply(pre); const E = w.elements; for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) row.push(T.DataUtils.toHalfFloat(E[c * 4 + r])); } rows.push(row);
    }
  }
  return { data: Uint16Array.from(rows.flat()), bones: B, frames: rows.length, clips, dim, pos: pos.map(v => v / ext) };
}
