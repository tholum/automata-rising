// Procedural 3D Steampunk Renderer built with Three.js.
// Zero downloaded assets; instanced rendering for up to 480 units + 8 players at 60 fps.

import * as THREE from 'three';
import { seatPalette } from '../palette';
import type { BuildingKind, BuildingView, Fx, MapInfo, RenderState, RenderUnit, UnitKind } from '../types';
import type { CameraSnapshot } from './camera';
import type { ArenaRenderer } from './renderer2d';

const MAX_UNITS_PER_KIND = 220;
const MAX_STEAM_PUFFS = 120;
const MAX_TRACERS = 160;
const MAX_BOOMS = 90;
const MAX_SHELLS = 96;

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

// Merge multiple non-indexed BufferGeometries (position + normal) into one lightweight BufferGeometry.
function mergeParts(parts: Array<{ geo: THREE.BufferGeometry; x?: number; y?: number; z?: number; rx?: number; ry?: number; rz?: number; sx?: number; sy?: number; sz?: number }>): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (const p of parts) {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo.clone();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(p.rx ?? 0, p.ry ?? 0, p.rz ?? 0));
    m.compose(
      new THREE.Vector3(p.x ?? 0, p.y ?? 0, p.z ?? 0),
      q,
      new THREE.Vector3(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1)
    );
    g.applyMatrix4(m);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    totalVerts += g.getAttribute('position').count;
    prepared.push(g);
    p.geo.dispose();
  }

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of prepared) {
    const pAttr = g.getAttribute('position');
    const nAttr = g.getAttribute('normal');
    pos.set(pAttr.array as Float32Array, offset * 3);
    norm.set(nAttr.array as Float32Array, offset * 3);
    offset += pAttr.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  return merged;
}

function makeFloorTexture(mapKind: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;

  const grad = ctx.createRadialGradient(256, 256, 18, 256, 256, 256);
  if (mapKind === 'causeway') {
    grad.addColorStop(0, '#504538');
    grad.addColorStop(0.65, '#3b3228');
    grad.addColorStop(1, '#27201a');
  } else if (mapKind === 'gearworks') {
    grad.addColorStop(0, '#52473a');
    grad.addColorStop(0.65, '#3d342a');
    grad.addColorStop(1, '#29221b');
  } else {
    grad.addColorStop(0, '#56493a');
    grad.addColorStop(0.65, '#40352a');
    grad.addColorStop(1, '#2a221b');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Subtle industrial plates & brass survey rings
  ctx.strokeStyle = 'rgba(232, 186, 102, 0.24)';
  ctx.lineWidth = 2;
  for (const r of [64, 128, 192, 236]) {
    ctx.beginPath();
    ctx.arc(256, 256, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255, 224, 160, 0.1)';
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI * 2) / 16;
    ctx.beginPath();
    ctx.moveTo(256 + Math.cos(a) * 32, 256 + Math.sin(a) * 32);
    ctx.lineTo(256 + Math.cos(a) * 246, 256 + Math.sin(a) * 246);
    ctx.stroke();
  }
  // Faint plate grit
  for (let i = 0; i < 1200; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,232,186,0.05)' : 'rgba(0,0,0,0.07)';
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeNameBannerSprite(text: string, hexColor: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 80;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(14, 11, 8, 0.92)';
  ctx.strokeStyle = hexColor;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(6, 10, 308, 60, 12);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = hexColor;
  ctx.fillRect(18, 22, 10, 36);

  ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#fff5e4';
  ctx.textBaseline = 'middle';
  const clipped = text.length > 15 ? `${text.slice(0, 14)}…` : text;
  ctx.fillText(clipped, 40, 41);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(9.4, 2.35, 1);
  sprite.position.set(0, 7.1, 0);
  return sprite;
}

interface UnitMeshPair {
  body: THREE.InstancedMesh;
  team: THREE.InstancedMesh;
  extra?: THREE.InstancedMesh; // rotor for gyro, cargo nugget for tinker, firebox for furnace
}

interface RelayVisual {
  group: THREE.Group;
  ring: THREE.Mesh;
  beam: THREE.Mesh;
  capRing: THREE.Mesh;
  worth: number;
}

interface BuildingVisual {
  group: THREE.Group;
  kind: BuildingKind;
  gearRing?: THREE.Mesh;
  hpBarBg: THREE.Mesh;
  hpBarFill: THREE.Mesh;
}

interface ActiveTracer {
  x1: number; z1: number;
  x2: number; z2: number;
  y: number;
  color: THREE.Color;
  thick: number;
  age: number;
  ttl: number;
}

interface ActiveBoom {
  x: number; z: number;
  size: number;
  color: THREE.Color;
  age: number;
  ttl: number;
  knockout?: boolean;
}

interface SteamPuff {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number;
  ttl: number;
  isAether: boolean;
}

export class Renderer3D implements ArenaRenderer {
  readonly kind = '3d' as const;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private mapGroup = new THREE.Group();
  private buildingGroup = new THREE.Group();
  private fxGroup = new THREE.Group();

  private unitMeshes!: Record<UnitKind, UnitMeshPair>;
  private unitBaseRingMesh!: THREE.InstancedMesh;
  private hpBgMesh!: THREE.InstancedMesh;
  private hpFillMesh!: THREE.InstancedMesh;
  private shellMesh!: THREE.InstancedMesh;
  private shellRingMesh!: THREE.InstancedMesh;
  private tracerMesh!: THREE.InstancedMesh;
  private boomMesh!: THREE.InstancedMesh;
  private steamMesh!: THREE.InstancedMesh;

  private oreMeshes = new Map<number, THREE.Mesh>();
  private relayVisuals: RelayVisual[] = [];
  private buildingVisuals = new Map<number, BuildingVisual>();

  private names: string[] = [];
  private prevState: RenderState | null = null;
  private currState: RenderState | null = null;
  private prevUnits = new Map<number, RenderUnit>();

  private tracers: ActiveTracer[] = [];
  private booms: ActiveBoom[] = [];
  private steamPuffs: SteamPuff[] = [];

  private time = 0;
  private steamTimer = 0;
  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private tmpVecA = new THREE.Vector3();
  private tmpVecB = new THREE.Vector3();
  private upVec = new THREE.Vector3(0, 1, 0);

  // Shared materials
  private brassMat = new THREE.MeshStandardMaterial({ color: 0xe0ad54, metalness: 0.65, roughness: 0.3 });
  private darkIronMat = new THREE.MeshStandardMaterial({ color: 0x564b42, metalness: 0.55, roughness: 0.45 });
  private teamBaseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.25, roughness: 0.38 });
  private emberMat = new THREE.MeshStandardMaterial({ color: 0xff8a36, emissive: 0xff6218, emissiveIntensity: 1.8, roughness: 0.28 });
  private aetherMat = new THREE.MeshStandardMaterial({ color: 0x5cf7e6, emissive: 0x24d6c2, emissiveIntensity: 1.4, roughness: 0.22 });

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.28;
    this.renderer.domElement.className = 'arena-canvas';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x14100c);
    this.scene.fog = new THREE.FogExp2(0x14100c, 0.0024);

    this.camera = new THREE.PerspectiveCamera(40, 16 / 9, 1, 400);

    // Brighter steampunk lighting + strong rim light for crisp unit readability
    const hemi = new THREE.HemisphereLight(0xfff2dc, 0x4b3f33, 1.45);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffe6ba, 1.95);
    key.position.set(42, 72, 36);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x7ad7e8, 0.95);
    rim.position.set(-50, 34, -44);
    this.scene.add(rim);

    const warmBack = new THREE.DirectionalLight(0xffb066, 0.55);
    warmBack.position.set(24, 22, -55);
    this.scene.add(warmBack);

    this.scene.add(this.mapGroup);
    this.scene.add(this.buildingGroup);
    this.scene.add(this.fxGroup);

    this.initInstancedUnits();
    this.initInstancedFx();
  }

  private initInstancedUnits(): void {
    const makePair = (
      bodyGeo: THREE.BufferGeometry,
      teamGeo: THREE.BufferGeometry,
      extra?: { geo: THREE.BufferGeometry; mat: THREE.Material }
    ): UnitMeshPair => {
      const body = new THREE.InstancedMesh(bodyGeo, this.darkIronMat, MAX_UNITS_PER_KIND);
      const team = new THREE.InstancedMesh(teamGeo, this.teamBaseMat, MAX_UNITS_PER_KIND);
      body.count = 0;
      team.count = 0;
      body.frustumCulled = false;
      team.frustumCulled = false;
      this.scene.add(body, team);
      let extraMesh: THREE.InstancedMesh | undefined;
      if (extra) {
        extraMesh = new THREE.InstancedMesh(extra.geo, extra.mat, MAX_UNITS_PER_KIND);
        extraMesh.count = 0;
        extraMesh.frustumCulled = false;
        this.scene.add(extraMesh);
      }
      return { body, team, extra: extraMesh };
    };

    // 1. Tinker: compact wheeled cart + smokestack + team hood + gold cargo nugget
    const tinkerBody = mergeParts([
      { geo: new THREE.BoxGeometry(0.8, 0.38, 0.65), y: 0.28 },
      { geo: new THREE.CylinderGeometry(0.1, 0.12, 0.55, 6), x: -0.25, y: 0.65 },
    ]);
    const tinkerTeam = mergeParts([
      { geo: new THREE.BoxGeometry(0.55, 0.28, 0.55), x: 0.12, y: 0.55 },
    ]);
    const tinkerCargo = new THREE.DodecahedronGeometry(0.28, 0);

    // 2. Rifleman: clockwork automaton + rifle barrel + team pauldron/helmet
    const rifleBody = mergeParts([
      { geo: new THREE.CylinderGeometry(0.22, 0.28, 0.72, 6), y: 0.38 },
      { geo: new THREE.BoxGeometry(0.95, 0.12, 0.12), x: 0.42, y: 0.64, z: 0.16 },
    ]);
    const rifleTeam = mergeParts([
      { geo: new THREE.SphereGeometry(0.26, 7, 5), y: 0.85 },
      { geo: new THREE.BoxGeometry(0.32, 0.24, 0.58), y: 0.62 },
    ]);

    // 3. Furnace: stout boiler walker + twin flamethrower nozzles + glowing ember belly
    const furnaceBody = mergeParts([
      { geo: new THREE.CylinderGeometry(0.52, 0.58, 0.95, 8), y: 0.52 },
      { geo: new THREE.CylinderGeometry(0.11, 0.11, 0.65, 6), x: 0.48, y: 0.58, z: 0.32, rz: Math.PI / 2 },
      { geo: new THREE.CylinderGeometry(0.11, 0.11, 0.65, 6), x: 0.48, y: 0.58, z: -0.32, rz: Math.PI / 2 },
    ]);
    const furnaceTeam = mergeParts([
      { geo: new THREE.ConeGeometry(0.5, 0.42, 8), y: 1.18 },
    ]);
    const furnaceCore = new THREE.SphereGeometry(0.38, 7, 6);

    // 4. Tank: iron dreadnought tracks + sloped hull + long brass cannon
    const tankBody = mergeParts([
      { geo: new THREE.BoxGeometry(1.75, 0.45, 1.32), y: 0.28 },
      { geo: new THREE.CylinderGeometry(0.12, 0.15, 1.55, 7), x: 0.95, y: 0.78, rz: Math.PI / 2 },
    ]);
    const tankTeam = mergeParts([
      { geo: new THREE.BoxGeometry(1.05, 0.42, 0.95), x: -0.1, y: 0.72 },
    ]);

    // 5. Walker: tall mechanical strider + twin rotary gatlings
    const walkerBody = mergeParts([
      { geo: new THREE.BoxGeometry(0.26, 0.92, 0.26), y: 0.46, z: 0.38 },
      { geo: new THREE.BoxGeometry(0.26, 0.92, 0.26), y: 0.46, z: -0.38 },
      { geo: new THREE.CylinderGeometry(0.11, 0.11, 0.95, 6), x: 0.56, y: 1.05, z: 0.54, rz: Math.PI / 2 },
      { geo: new THREE.CylinderGeometry(0.11, 0.11, 0.95, 6), x: 0.56, y: 1.05, z: -0.54, rz: Math.PI / 2 },
    ]);
    const walkerTeam = mergeParts([
      { geo: new THREE.BoxGeometry(0.95, 0.68, 0.9), y: 1.12 },
    ]);

    // 6. Gyro: hovering brass airship/ornithopter + spinning rotor
    const gyroBody = mergeParts([
      { geo: new THREE.ConeGeometry(0.45, 1.6, 6), y: 0, rz: -Math.PI / 2 },
      { geo: new THREE.BoxGeometry(0.38, 0.08, 1.35), x: -0.45, y: 0.06 },
    ]);
    const gyroTeam = mergeParts([
      { geo: new THREE.BoxGeometry(0.75, 0.36, 0.64), x: 0.1, y: 0.12 },
    ]);
    const gyroRotor = mergeParts([
      { geo: new THREE.BoxGeometry(1.9, 0.05, 0.14), y: 0.55 },
      { geo: new THREE.BoxGeometry(0.14, 0.05, 1.9), y: 0.55 },
    ]);

    this.unitMeshes = {
      tinker: makePair(tinkerBody, tinkerTeam, { geo: tinkerCargo, mat: this.brassMat }),
      rifleman: makePair(rifleBody, rifleTeam),
      furnace: makePair(furnaceBody, furnaceTeam, { geo: furnaceCore, mat: this.emberMat }),
      tank: makePair(tankBody, tankTeam),
      walker: makePair(walkerBody, walkerTeam),
      gyro: makePair(gyroBody, gyroTeam, { geo: gyroRotor, mat: this.brassMat }),
    };

    // High-contrast ground base ring under every unit so silhouettes read sharply from afar
    const unitRingGeo = new THREE.RingGeometry(0.68, 0.95, 16);
    unitRingGeo.rotateX(-Math.PI / 2);
    this.unitBaseRingMesh = new THREE.InstancedMesh(
      unitRingGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.78, side: THREE.DoubleSide }),
      480
    );
    this.unitBaseRingMesh.count = 0;
    this.unitBaseRingMesh.frustumCulled = false;
    this.scene.add(this.unitBaseRingMesh);

    // Instanced floating unit health bars (only rendered when hp < max_hp)
    const barGeo = new THREE.PlaneGeometry(1.45, 0.22);
    this.hpBgMesh = new THREE.InstancedMesh(
      barGeo,
      new THREE.MeshBasicMaterial({ color: 0x0c0907, side: THREE.DoubleSide }),
      480
    );
    this.hpFillMesh = new THREE.InstancedMesh(
      barGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
      480
    );
    this.hpBgMesh.count = 0;
    this.hpFillMesh.count = 0;
    this.hpBgMesh.frustumCulled = false;
    this.hpFillMesh.frustumCulled = false;
    this.scene.add(this.hpBgMesh, this.hpFillMesh);
  }

  private initInstancedFx(): void {
    this.shellMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.32, 7, 6),
      new THREE.MeshBasicMaterial({ color: 0xffe08a }),
      MAX_SHELLS
    );
    this.shellMesh.count = 0;
    this.shellMesh.frustumCulled = false;

    const ringGeo = new THREE.RingGeometry(0.85, 1.15, 16);
    ringGeo.rotateX(-Math.PI / 2);
    this.shellRingMesh = new THREE.InstancedMesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ color: 0xff7b36, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
      MAX_SHELLS
    );
    this.shellRingMesh.count = 0;
    this.shellRingMesh.frustumCulled = false;

    // Tracers & flames (stretched cylinders)
    const tracerGeo = new THREE.CylinderGeometry(0.11, 0.11, 1, 5);
    this.tracerMesh = new THREE.InstancedMesh(
      tracerGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92 }),
      MAX_TRACERS
    );
    this.tracerMesh.count = 0;
    this.tracerMesh.frustumCulled = false;

    // Explosions / shockwaves
    this.boomMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.52, wireframe: false }),
      MAX_BOOMS
    );
    this.boomMesh.count = 0;
    this.boomMesh.frustumCulled = false;

    // Delicate wispy steam particles tightly above smokestacks (never stray blobs)
    this.steamMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.28, 7, 6),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false }),
      MAX_STEAM_PUFFS
    );
    this.steamMesh.count = 0;
    this.steamMesh.frustumCulled = false;

    this.fxGroup.add(this.shellMesh, this.shellRingMesh, this.tracerMesh, this.boomMesh, this.steamMesh);
  }

  setMap(map: MapInfo, names: string[]): void {
    this.names = names;
    this.prevState = null;
    this.currState = null;
    this.prevUnits.clear();
    this.tracers = [];
    this.booms = [];
    this.steamPuffs = [];

    // Clear previous map meshes
    while (this.mapGroup.children.length > 0) {
      const ch = this.mapGroup.children.pop()!;
      this.mapGroup.remove(ch);
    }
    while (this.buildingGroup.children.length > 0) {
      const ch = this.buildingGroup.children.pop()!;
      this.buildingGroup.remove(ch);
    }
    this.oreMeshes.clear();
    this.relayVisuals = [];
    this.buildingVisuals.clear();

    const wr = map.world_radius;

    // Arena disc floor
    const floorTex = makeFloorTexture(map.map);
    const floorGeo = new THREE.CylinderGeometry(wr, wr + 1.5, 1.4, 64);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.88,
      metalness: 0.18,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.y = -0.7;
    this.mapGroup.add(floor);

    // Outer riveted brass ring
    const rimGeo = new THREE.TorusGeometry(wr + 0.3, 0.85, 10, 72);
    rimGeo.rotateX(Math.PI / 2);
    const rim = new THREE.Mesh(rimGeo, this.brassMat);
    rim.position.y = 0.25;
    this.mapGroup.add(rim);

    // Walls & chasms (Note: world (x, y) maps to 3D (x, height, -y) so +y is north)
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x4b4036, metalness: 0.45, roughness: 0.65 });
    const chasmMat = new THREE.MeshBasicMaterial({ color: 0x050303 });
    const emberCrackMat = new THREE.MeshBasicMaterial({ color: 0xd94b20 });

    for (const w of map.walls) {
      const dx = w.x2 - w.x1;
      const dy = w.y2 - w.y1;
      const len = Math.hypot(dx, dy);
      const cx = (w.x1 + w.x2) * 0.5;
      const cy = (w.y1 + w.y2) * 0.5;
      const angle = Math.atan2(dy, dx);

      const g = new THREE.Group();
      g.position.set(cx, 0, -cy);
      g.rotation.y = angle;

      if (w.chasm) {
        const rift = new THREE.Mesh(new THREE.BoxGeometry(len + w.r * 1.4, 0.16, w.r * 2.1), chasmMat);
        rift.position.y = 0.04;
        const glow = new THREE.Mesh(new THREE.BoxGeometry(len + w.r * 0.6, 0.18, w.r * 0.42), emberCrackMat);
        glow.position.y = 0.05;
        g.add(rift, glow);
      } else {
        const bastion = new THREE.Mesh(new THREE.BoxGeometry(len + w.r * 1.2, 2.3, w.r * 1.85), wallMat);
        bastion.position.y = 1.15;
        const cap = new THREE.Mesh(new THREE.BoxGeometry(len + w.r * 1.35, 0.28, w.r * 1.98), this.brassMat);
        cap.position.y = 2.38;
        g.add(bastion, cap);
      }
      this.mapGroup.add(g);
    }

    // Aether vents
    for (const v of map.vents) {
      const g = new THREE.Group();
      g.position.set(v.x, 0.05, -v.y);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.24, 6, 16), this.darkIronMat);
      ring.rotation.x = Math.PI / 2;
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.05, 0.22, 12), this.aetherMat);
      g.add(ring, core);
      this.mapGroup.add(g);
    }

    // Ore piles
    const oreGeo = mergeParts([
      { geo: new THREE.DodecahedronGeometry(0.95, 0), y: 0.55 },
      { geo: new THREE.DodecahedronGeometry(0.65, 0), x: 0.72, y: 0.4, z: 0.35 },
      { geo: new THREE.DodecahedronGeometry(0.58, 0), x: -0.65, y: 0.38, z: -0.4 },
    ]);
    const oreMat = new THREE.MeshStandardMaterial({
      color: 0xe3b149,
      emissive: 0x5c3e08,
      emissiveIntensity: 0.45,
      metalness: 0.78,
      roughness: 0.28,
    });
    for (const o of map.ores) {
      const mesh = new THREE.Mesh(oreGeo, oreMat);
      mesh.position.set(o.x, 0, -o.y);
      this.mapGroup.add(mesh);
      this.oreMeshes.set(o.id, mesh);
    }

    // Relays
    map.relays.forEach((pt, idx) => {
      const isCentre = idx === 0;
      const g = new THREE.Group();
      g.position.set(pt.x, 0, -pt.y);

      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(isCentre ? 1.85 : 1.35, isCentre ? 2.2 : 1.65, 0.55, 8),
        this.darkIronMat
      );
      base.position.y = 0.28;

      const spire = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22, 0.52, isCentre ? 5.2 : 3.8, 8),
        this.brassMat
      );
      spire.position.y = isCentre ? 2.7 : 2.0;

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(isCentre ? 1.45 : 1.05, 0.14, 7, 18),
        this.brassMat
      );
      ring.position.y = isCentre ? 4.2 : 3.1;

      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(isCentre ? 0.55 : 0.35, isCentre ? 0.8 : 0.5, 22, 10, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xd4a24c,
          transparent: true,
          opacity: 0.18,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      beam.position.y = 11.5;

      const capRingGeo = new THREE.RingGeometry(isCentre ? 4.8 : 4.2, isCentre ? 5.2 : 4.55, 28);
      capRingGeo.rotateX(-Math.PI / 2);
      const capRing = new THREE.Mesh(
        capRingGeo,
        new THREE.MeshBasicMaterial({
          color: 0xd4a24c,
          transparent: true,
          opacity: 0.35,
          side: THREE.DoubleSide,
        })
      );
      capRing.position.y = 0.08;

      g.add(base, spire, ring, beam, capRing);
      this.mapGroup.add(g);
      this.relayVisuals.push({ group: g, ring, beam, capRing, worth: isCentre ? 2 : 1 });
    });
  }

  pushState(state: RenderState): void {
    this.prevState = this.currState;
    this.prevUnits.clear();
    if (this.prevState) {
      for (const u of this.prevState.units) this.prevUnits.set(u.id, u);
    }
    this.currState = state;

    for (const fx of state.fx) {
      this.ingestFx(fx);
    }

    // Update ores scale
    for (const o of state.ores) {
      const mesh = this.oreMeshes.get(o.id);
      if (!mesh) continue;
      if (o.amount <= 0) {
        mesh.visible = false;
      } else {
        mesh.visible = true;
        const s = 0.45 + Math.min(1, o.amount / 2200) * 0.72;
        mesh.scale.set(s, s, s);
      }
    }

    // Update relay owner colours & beams
    state.relays.forEach((r, idx) => {
      const vis = this.relayVisuals[idx];
      if (!vis) return;
      const beamMat = vis.beam.material as THREE.MeshBasicMaterial;
      const capMat = vis.capRing.material as THREE.MeshBasicMaterial;
      if (r.owner !== null) {
        const pal = seatPalette(r.owner);
        beamMat.color.setHex(pal.hexNum);
        beamMat.opacity = vis.worth > 1 ? 0.46 : 0.34;
        capMat.color.setHex(pal.hexNum);
        capMat.opacity = 0.72;
      } else if (r.capturing !== null) {
        const pal = seatPalette(r.capturing);
        beamMat.color.setHex(pal.hexNum);
        beamMat.opacity = 0.14 + r.progress * 0.22;
        capMat.color.setHex(pal.hexNum);
        capMat.opacity = 0.35 + r.progress * 0.4;
      } else {
        beamMat.color.setHex(0xd4a24c);
        beamMat.opacity = 0.12;
        capMat.color.setHex(0xd4a24c);
        capMat.opacity = 0.25;
      }
    });

    this.syncBuildings(state.buildings);
  }

  private ingestFx(fx: Fx): void {
    if (fx.type === 'shot') {
      const pal = seatPalette(fx.owner);
      this.tracers.push({
        x1: fx.from.x, z1: -fx.from.y,
        x2: fx.to.x, z2: -fx.to.y,
        y: fx.kind === 'gyro' ? 3.0 : fx.kind === 'tower' || fx.kind === 'citadel' ? 2.4 : 0.9,
        color: new THREE.Color(fx.kind === 'tank' ? 0xffe08a : pal.glowHex),
        thick: fx.kind === 'tank' ? 0.3 : 0.12,
        age: 0,
        ttl: 0.16,
      });
    } else if (fx.type === 'flame') {
      this.tracers.push({
        x1: fx.from.x, z1: -fx.from.y,
        x2: fx.to.x, z2: -fx.to.y,
        y: 0.75,
        color: new THREE.Color(0xff771f),
        thick: 0.55,
        age: 0,
        ttl: 0.22,
      });
    } else if (fx.type === 'boom') {
      this.booms.push({
        x: fx.at.x, z: -fx.at.y,
        size: fx.size,
        color: new THREE.Color(0xff9b38),
        age: 0,
        ttl: 0.52,
      });
    } else if (fx.type === 'death') {
      const pal = seatPalette(fx.owner);
      this.booms.push({
        x: fx.at.x, z: -fx.at.y,
        size: 1.35,
        color: new THREE.Color(pal.glowHex),
        age: 0,
        ttl: 0.35,
      });
    } else if (fx.type === 'knockout') {
      this.booms.push({
        x: fx.at.x, z: -fx.at.y,
        size: 16,
        color: new THREE.Color(0xffb44c),
        age: 0,
        ttl: 1.6,
        knockout: true,
      });
    }
    if (this.tracers.length > MAX_TRACERS) this.tracers.splice(0, this.tracers.length - MAX_TRACERS);
    if (this.booms.length > MAX_BOOMS) this.booms.splice(0, this.booms.length - MAX_BOOMS);
  }

  private syncBuildings(buildings: BuildingView[]): void {
    const aliveIds = new Set<number>();
    for (const b of buildings) {
      aliveIds.add(b.id);
      let vis = this.buildingVisuals.get(b.id);
      if (!vis) {
        vis = this.createBuildingVisual(b);
        this.buildingGroup.add(vis.group);
        this.buildingVisuals.set(b.id, vis);
      }
      vis.group.position.set(b.x, 0, -b.y);
      const scaleY = 0.28 + b.built * 0.72;
      vis.group.scale.set(1, scaleY, 1);

      const damaged = b.hp < b.max_hp;
      vis.hpBarBg.visible = damaged;
      vis.hpBarFill.visible = damaged;
      if (damaged) {
        const frac = Math.max(0.02, b.hp / b.max_hp);
        vis.hpBarFill.scale.x = frac;
        vis.hpBarFill.position.x = -(1 - frac) * 1.4;
      }
    }

    for (const [id, vis] of this.buildingVisuals.entries()) {
      if (!aliveIds.has(id)) {
        this.buildingGroup.remove(vis.group);
        this.buildingVisuals.delete(id);
      }
    }
  }

  private createBuildingVisual(b: BuildingView): BuildingVisual {
    const pal = seatPalette(b.owner);
    const teamMat = new THREE.MeshStandardMaterial({ color: pal.hexNum, metalness: 0.35, roughness: 0.42 });
    const g = new THREE.Group();
    let gearRing: THREE.Mesh | undefined;

    switch (b.kind) {
      case 'citadel': {
        const base = new THREE.Mesh(new THREE.CylinderGeometry(2.55, 2.95, 1.9, 8), this.darkIronMat);
        base.position.y = 0.95;
        const crown = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 2.1, 1.2, 8), teamMat);
        crown.position.y = 2.4;
        const furnace = new THREE.Mesh(new THREE.SphereGeometry(1.15, 10, 8), this.emberMat);
        furnace.position.y = 3.1;
        gearRing = new THREE.Mesh(new THREE.TorusGeometry(2.35, 0.22, 6, 16), this.brassMat);
        gearRing.rotation.x = Math.PI / 2;
        gearRing.position.y = 2.05;
        // Banner pole + flag
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 4.4, 6), this.brassMat);
        pole.position.set(1.85, 3.2, 0);
        const flag = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.95, 0.08), teamMat);
        flag.position.set(2.55, 4.85, 0);
        const label = makeNameBannerSprite(this.names[b.owner] ?? `Bot ${b.owner + 1}`, pal.hex);
        g.add(base, crown, furnace, gearRing, pole, flag, label);
        break;
      }
      case 'boiler': {
        const tank1 = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 1.8, 10), this.brassMat);
        tank1.position.set(-0.55, 0.9, 0);
        const tank2 = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 1.8, 10), this.brassMat);
        tank2.position.set(0.55, 0.9, 0);
        const band = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.38, 1.35), teamMat);
        band.position.y = 1.05;
        const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 1.4, 7), this.darkIronMat);
        stack.position.set(0, 2.1, 0);
        g.add(tank1, tank2, band, stack);
        break;
      }
      case 'pump': {
        const derrick = new THREE.Mesh(new THREE.ConeGeometry(1.25, 2.8, 4), this.darkIronMat);
        derrick.position.y = 1.4;
        const core = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.2, 8), this.aetherMat);
        core.position.y = 1.1;
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 0.32, 8), teamMat);
        cap.position.y = 2.65;
        g.add(derrick, core, cap);
        break;
      }
      case 'barracks': {
        const hall = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.4, 2.3), this.darkIronMat);
        hall.position.y = 0.7;
        const roof = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 3.25, 8, 1, false, 0, Math.PI), teamMat);
        roof.rotation.z = Math.PI / 2;
        roof.position.y = 1.35;
        const glow = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.65, 2.36), this.emberMat);
        glow.position.y = 0.65;
        g.add(hall, roof, glow);
        break;
      }
      case 'works': {
        const main = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.75, 2.8), this.darkIronMat);
        main.position.y = 0.88;
        const trim = new THREE.Mesh(new THREE.BoxGeometry(3.55, 0.42, 2.95), teamMat);
        trim.position.y = 1.82;
        const stack1 = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.32, 2.2, 7), this.brassMat);
        stack1.position.set(-1.1, 2.7, -0.8);
        const stack2 = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.32, 2.0, 7), this.brassMat);
        stack2.position.set(-0.3, 2.6, -0.8);
        g.add(main, trim, stack1, stack2);
        break;
      }
      case 'skydock': {
        const deck = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 2.1, 0.65, 12), this.darkIronMat);
        deck.position.y = 0.35;
        const pad = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.16, 6, 18), teamMat);
        pad.rotation.x = Math.PI / 2;
        pad.position.y = 0.72;
        const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 7, 6), this.emberMat);
        beacon.position.set(1.5, 1.15, 0);
        g.add(deck, pad, beacon);
        break;
      }
      case 'tower': {
        const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.92, 2.8, 8), this.darkIronMat);
        shaft.position.y = 1.4;
        const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.72, 0.72, 8), teamMat);
        turret.position.y = 3.0;
        const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 1.45, 6), this.brassMat);
        gun.rotation.z = Math.PI / 2;
        gun.position.set(0.65, 3.05, 0);
        g.add(shaft, turret, gun);
        break;
      }
    }

    const barY = b.kind === 'citadel' ? 4.9 : 3.4;
    const hpBarBg = new THREE.Mesh(
      new THREE.PlaneGeometry(2.8, 0.32),
      new THREE.MeshBasicMaterial({ color: 0x0c0907, side: THREE.DoubleSide })
    );
    hpBarBg.position.set(0, barY, 0);
    hpBarBg.visible = false;

    const hpBarFill = new THREE.Mesh(
      new THREE.PlaneGeometry(2.8, 0.32),
      new THREE.MeshBasicMaterial({ color: pal.hexNum, side: THREE.DoubleSide })
    );
    hpBarFill.position.set(0, barY, 0.02);
    hpBarFill.visible = false;
    g.add(hpBarBg, hpBarFill);

    return { group: g, kind: b.kind, gearRing, hpBarBg, hpBarFill };
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  render(alpha: number, dtSec: number, cam: CameraSnapshot): void {
    this.time += dtSec;

    // Position perspective camera orbiting focus point (cam.x, 0, -cam.y)
    const dist = cam.zoom * 1.18;
    const horiz = Math.cos(cam.pitch) * dist;
    const vert = Math.sin(cam.pitch) * dist;
    const fx = cam.x + cam.shakeX;
    const fz = -(cam.y + cam.shakeY);
    this.camera.position.set(
      fx + Math.sin(cam.yaw) * horiz,
      vert,
      fz + Math.cos(cam.yaw) * horiz
    );
    this.camera.lookAt(fx, 0, fz);

    // Animate relays & citadel gear rings
    for (const rv of this.relayVisuals) {
      rv.ring.rotation.y = this.time * 1.1;
      rv.ring.rotation.x = Math.sin(this.time * 0.8) * 0.45;
    }
    for (const bv of this.buildingVisuals.values()) {
      if (bv.gearRing) bv.gearRing.rotation.z = this.time * 0.7;
      if (bv.hpBarBg.visible) {
        bv.hpBarBg.quaternion.copy(this.camera.quaternion);
        bv.hpBarFill.quaternion.copy(this.camera.quaternion);
      }
    }

    const state = this.currState;
    if (state) {
      this.updateUnitsInstanced(state, alpha);
      this.updateShellsInstanced(state, alpha);
      this.updateSteam(state, dtSec);
    }
    this.updateTracersAndBooms(dtSec);

    this.renderer.render(this.scene, this.camera);
  }

  private updateUnitsInstanced(state: RenderState, alpha: number): void {
    const counts: Record<UnitKind, number> = {
      tinker: 0, rifleman: 0, furnace: 0, tank: 0, walker: 0, gyro: 0,
    };
    const extraCounts: Record<UnitKind, number> = {
      tinker: 0, rifleman: 0, furnace: 0, tank: 0, walker: 0, gyro: 0,
    };
    let hpCount = 0;
    let ringCount = 0;
    const UNIT_SCALE = 1.5;

    for (const u of state.units) {
      const idx = counts[u.kind];
      if (idx >= MAX_UNITS_PER_KIND) continue;
      counts[u.kind] = idx + 1;

      const prev = this.prevUnits.get(u.id);
      const x = prev ? prev.x + (u.x - prev.x) * alpha : u.x;
      const y = prev ? prev.y + (u.y - prev.y) * alpha : u.y;
      const dir = prev ? lerpAngle(prev.dir, u.dir, alpha) : u.dir;

      const alt = u.kind === 'gyro' ? 3.4 + Math.sin(this.time * 5 + u.id) * 0.2 : 0;
      const pair = this.unitMeshes[u.kind];
      const pal = seatPalette(u.owner);

      this.dummy.position.set(x, alt, -y);
      this.dummy.rotation.set(0, dir, 0);
      this.dummy.scale.set(UNIT_SCALE, UNIT_SCALE, UNIT_SCALE);
      this.dummy.updateMatrix();
      pair.body.setMatrixAt(idx, this.dummy.matrix);
      pair.team.setMatrixAt(idx, this.dummy.matrix);
      this.tmpColor.setHex(pal.hexNum);
      pair.team.setColorAt(idx, this.tmpColor);

      // Crisp team-coloured ground outline ring under every unit
      if (ringCount < 480) {
        const ringScale = u.kind === 'tank' || u.kind === 'walker' ? 1.55 : u.kind === 'furnace' ? 1.3 : 1.05;
        this.dummy.position.set(x, 0.08, -y);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(ringScale, 1, ringScale);
        this.dummy.updateMatrix();
        this.unitBaseRingMesh.setMatrixAt(ringCount, this.dummy.matrix);
        this.unitBaseRingMesh.setColorAt(ringCount, this.tmpColor);
        ringCount++;
      }

      if (u.kind === 'gyro' && pair.extra) {
        const eIdx = extraCounts.gyro++;
        this.dummy.position.set(x, alt, -y);
        this.dummy.rotation.set(0, this.time * 18 + u.id, 0);
        this.dummy.scale.set(UNIT_SCALE, UNIT_SCALE, UNIT_SCALE);
        this.dummy.updateMatrix();
        pair.extra.setMatrixAt(eIdx, this.dummy.matrix);
      } else if (u.kind === 'furnace' && pair.extra) {
        const eIdx = extraCounts.furnace++;
        const pulse = (0.92 + 0.14 * Math.sin(this.time * 8 + u.id)) * UNIT_SCALE;
        this.dummy.position.set(x + Math.cos(dir) * 0.42, 0.84, -(y + Math.sin(dir) * 0.42));
        this.dummy.scale.set(pulse, pulse, pulse);
        this.dummy.updateMatrix();
        pair.extra.setMatrixAt(eIdx, this.dummy.matrix);
      } else if (u.kind === 'tinker' && u.carrying && pair.extra) {
        const eIdx = extraCounts.tinker++;
        this.dummy.position.set(x + Math.cos(dir) * 0.5, 1.05, -(y + Math.sin(dir) * 0.5));
        this.dummy.scale.set(UNIT_SCALE, UNIT_SCALE, UNIT_SCALE);
        this.dummy.updateMatrix();
        pair.extra.setMatrixAt(eIdx, this.dummy.matrix);
      }

      if (u.hp < u.max_hp && hpCount < 480) {
        const frac = Math.max(0.04, u.hp / u.max_hp);
        const hy = u.kind === 'gyro' ? alt + 1.4 : 2.55;
        this.dummy.position.set(x, hy, -y);
        this.dummy.quaternion.copy(this.camera.quaternion);
        this.dummy.scale.set(1.2, 1.2, 1);
        this.dummy.updateMatrix();
        this.hpBgMesh.setMatrixAt(hpCount, this.dummy.matrix);

        this.dummy.scale.set(1.2 * frac, 1.2, 1);
        this.dummy.updateMatrix();
        this.hpFillMesh.setMatrixAt(hpCount, this.dummy.matrix);
        this.tmpColor.setHex(frac > 0.35 ? pal.hexNum : 0xe6553b);
        this.hpFillMesh.setColorAt(hpCount, this.tmpColor);
        hpCount++;
      }
    }

    for (const k of Object.keys(this.unitMeshes) as UnitKind[]) {
      const pair = this.unitMeshes[k];
      pair.body.count = counts[k];
      pair.team.count = counts[k];
      pair.body.instanceMatrix.needsUpdate = true;
      pair.team.instanceMatrix.needsUpdate = true;
      if (pair.team.instanceColor) pair.team.instanceColor.needsUpdate = true;
      if (pair.extra) {
        pair.extra.count = extraCounts[k];
        pair.extra.instanceMatrix.needsUpdate = true;
      }
    }

    this.unitBaseRingMesh.count = ringCount;
    this.unitBaseRingMesh.instanceMatrix.needsUpdate = true;
    if (this.unitBaseRingMesh.instanceColor) this.unitBaseRingMesh.instanceColor.needsUpdate = true;

    this.hpBgMesh.count = hpCount;
    this.hpFillMesh.count = hpCount;
    this.hpBgMesh.instanceMatrix.needsUpdate = true;
    this.hpFillMesh.instanceMatrix.needsUpdate = true;
    if (this.hpFillMesh.instanceColor) this.hpFillMesh.instanceColor.needsUpdate = true;
  }

  private updateShellsInstanced(state: RenderState, alpha: number): void {
    const fracTick = state.tick - 1 + alpha;
    let count = 0;
    for (const s of state.shells) {
      if (count >= MAX_SHELLS) break;
      const dur = Math.max(1, s.land_tick - s.start_tick);
      const p = Math.max(0, Math.min(1, (fracTick - s.start_tick) / dur));
      const x = s.from.x + (s.to.x - s.from.x) * p;
      const y = s.from.y + (s.to.y - s.from.y) * p;
      const arcH = 0.8 + Math.sin(p * Math.PI) * 5.2;

      this.dummy.position.set(x, arcH, -y);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.shellMesh.setMatrixAt(count, this.dummy.matrix);

      const ringS = 1.4 - p * 0.55;
      this.dummy.position.set(s.to.x, 0.12, -s.to.y);
      this.dummy.scale.set(ringS, 1, ringS);
      this.dummy.updateMatrix();
      this.shellRingMesh.setMatrixAt(count, this.dummy.matrix);
      count++;
    }
    this.shellMesh.count = count;
    this.shellRingMesh.count = count;
    this.shellMesh.instanceMatrix.needsUpdate = true;
    this.shellRingMesh.instanceMatrix.needsUpdate = true;
  }

  private updateTracersAndBooms(dtSec: number): void {
    // Tracers & flames
    const aliveTracers: ActiveTracer[] = [];
    let tIdx = 0;
    for (const tr of this.tracers) {
      tr.age += dtSec;
      if (tr.age >= tr.ttl) continue;
      aliveTracers.push(tr);
      if (tIdx >= MAX_TRACERS) continue;

      this.tmpVecA.set(tr.x1, tr.y, tr.z1);
      this.tmpVecB.set(tr.x2, tr.y, tr.z2);
      const len = this.tmpVecA.distanceTo(this.tmpVecB);
      if (len < 0.05) continue;

      const midX = (tr.x1 + tr.x2) * 0.5;
      const midZ = (tr.z1 + tr.z2) * 0.5;
      this.dummy.position.set(midX, tr.y, midZ);
      this.tmpVecB.sub(this.tmpVecA).normalize();
      this.dummy.quaternion.setFromUnitVectors(this.upVec, this.tmpVecB);
      const fade = 1 - tr.age / tr.ttl;
      this.dummy.scale.set(tr.thick * fade, len, tr.thick * fade);
      this.dummy.updateMatrix();
      this.tracerMesh.setMatrixAt(tIdx, this.dummy.matrix);
      this.tracerMesh.setColorAt(tIdx, tr.color);
      tIdx++;
    }
    this.tracers = aliveTracers;
    this.tracerMesh.count = tIdx;
    this.tracerMesh.instanceMatrix.needsUpdate = true;
    if (this.tracerMesh.instanceColor) this.tracerMesh.instanceColor.needsUpdate = true;

    // Booms & knockout shockwaves
    const aliveBooms: ActiveBoom[] = [];
    let bIdx = 0;
    for (const b of this.booms) {
      b.age += dtSec;
      if (b.age >= b.ttl) continue;
      aliveBooms.push(b);
      if (bIdx >= MAX_BOOMS) continue;

      const t = b.age / b.ttl;
      const r = b.size * (0.25 + Math.pow(t, 0.55) * 0.85);
      const sy = b.knockout ? r * 0.35 : r * 0.7;
      this.dummy.position.set(b.x, sy * 0.45, b.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(r, sy, r);
      this.dummy.updateMatrix();
      this.boomMesh.setMatrixAt(bIdx, this.dummy.matrix);
      this.tmpColor.copy(b.color).multiplyScalar(1.2 - t * 0.65);
      this.boomMesh.setColorAt(bIdx, this.tmpColor);
      bIdx++;
    }
    this.booms = aliveBooms;
    this.boomMesh.count = bIdx;
    this.boomMesh.instanceMatrix.needsUpdate = true;
    if (this.boomMesh.instanceColor) this.boomMesh.instanceColor.needsUpdate = true;
  }

  private updateSteam(state: RenderState, dtSec: number): void {
    this.steamTimer += dtSec;
    if (this.steamTimer > 0.22 && this.steamPuffs.length < 40) {
      this.steamTimer = 0;
      const emitters = state.buildings.filter(
        (b) => b.built >= 1 && (b.kind === 'boiler' || b.kind === 'works' || b.kind === 'pump')
      );
      if (emitters.length > 0) {
        const pick = emitters[Math.floor(Math.random() * emitters.length)];
        this.steamPuffs.push({
          x: pick.x + (Math.random() - 0.5) * 0.25,
          y: pick.kind === 'works' ? 3.5 : 2.7,
          z: -pick.y + (Math.random() - 0.5) * 0.25,
          vx: (Math.random() - 0.5) * 0.12,
          vy: 1.0 + Math.random() * 0.4,
          vz: (Math.random() - 0.5) * 0.12,
          age: 0,
          ttl: 0.95,
          isAether: pick.kind === 'pump',
        });
      }
    }

    const alive: SteamPuff[] = [];
    let sIdx = 0;
    for (const p of this.steamPuffs) {
      p.age += dtSec;
      if (p.age >= p.ttl) continue;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.z += p.vz * dtSec;
      alive.push(p);
      if (sIdx >= MAX_STEAM_PUFFS) continue;
      const t = p.age / p.ttl;
      // Smooth rise and vanish (scale tapers cleanly to 0 so no stray floating blobs)
      const sc = Math.sin(t * Math.PI) * 0.95;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(sc, sc * 0.75, sc);
      this.dummy.updateMatrix();
      this.steamMesh.setMatrixAt(sIdx, this.dummy.matrix);
      this.tmpColor.setHex(p.isAether ? 0x62f7e6 : 0xe8dfd1);
      this.steamMesh.setColorAt(sIdx, this.tmpColor);
      sIdx++;
    }
    this.steamPuffs = alive;
    this.steamMesh.count = sIdx;
    this.steamMesh.instanceMatrix.needsUpdate = true;
    if (this.steamMesh.instanceColor) this.steamMesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

export function isWebGLAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return Boolean(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}
