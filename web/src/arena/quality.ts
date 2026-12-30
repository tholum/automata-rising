// Picture quality: picked from the graphics chip, then corrected by what the frames really cost.

export type QualityLevel = 0 | 1 | 2;
export type QualitySetting = 'auto' | QualityLevel;
export const QUALITY_NAMES = ['Low', 'Medium', 'High'] as const;
const KEY = 'ar_quality';

export function savedQuality(): QualitySetting {
  try {
    const q = new URLSearchParams(location.search).get('quality') ?? localStorage.getItem(KEY);
    if (q === '0' || q === '1' || q === '2') return Number(q) as QualityLevel;
  } catch { /* storage may be blocked */ }
  return 'auto';
}
export function saveQuality(q: QualitySetting): void { try { localStorage.setItem(KEY, String(q)); } catch { /* fine */ } }

type GL = WebGL2RenderingContext | WebGLRenderingContext;
const chip = (gl: GL): string => { const ext = gl.getExtension('WEBGL_debug_renderer_info'); return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)).toLowerCase(); };
export const isSoftware = (gl: GL): boolean => /swiftshader|llvmpipe|softpipe|software|basic render/.test(chip(gl));

export function guessQuality(gl: GL): QualityLevel {
  const name = chip(gl);
  if (isSoftware(gl)) return 0;
  if (matchMedia('(pointer: coarse)').matches) return /apple/.test(name) ? 1 : 0;
  if (/nvidia|geforce|rtx|radeon (rx|pro)|arc|apple m/.test(name)) return 2;
  return 1;
}

/** watches frame times; first shrinks the picture a little, then steps the level down. Steps up once if there is lots of room. */
export class Governor {
  scale = 1;
  private sum = 0; private n = 0; private calmFor = 0; private raised = 0; private skip = 40;
  constructor(public level: QualityLevel, private auto: boolean) {}
  setAuto(a: boolean): void { this.auto = a; this.scale = 1; this.rest(); }
  /** ignore the next frames, for example while models are loading */
  rest(frames = 40): void { this.skip = Math.max(this.skip, frames); this.sum = this.n = 0; }
  /** true when level or scale changed */
  frame(ms: number): boolean {
    if (!this.auto || ms > 400) return false;
    if (this.skip > 0) { this.skip--; return false; }
    this.sum += ms; if (++this.n < 45) return false;
    const avg = this.sum / this.n; this.sum = this.n = 0;
    if (avg > 19.5) {
      this.calmFor = 0;
      if (this.scale > 0.8) this.scale = Math.max(0.72, this.scale - (avg > 28 ? 0.28 : 0.14));
      else if (this.level > 0) { this.level = (this.level - 1) as QualityLevel; this.scale = 1; this.raised = 9; }
      else if (this.scale > 0.55) this.scale = Math.max(0.55, this.scale - 0.12);
      else return false;
      this.rest(20); return true;
    }
    if (avg < 17.3 && ++this.calmFor >= 12 && this.raised < 2) {
      this.calmFor = 0; this.raised++;
      if (this.scale < 1) { this.scale = Math.min(1, this.scale + 0.14); this.rest(20); return true; }
    }
    return false;
  }
}
