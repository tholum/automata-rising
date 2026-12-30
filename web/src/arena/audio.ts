// Procedural WebAudio steampunk sound synthesizer — strictly OFF until clicked.

import type { Fx } from '../types';

export class ArenaAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private enabled = false;
  private lastShotMs = 0;
  private lastFlameMs = 0;
  private lastBoomMs = 0;
  private noiseBuf: AudioBuffer | null = null;

  isEnabled(): boolean {
    return this.enabled;
  }

  toggle(): boolean {
    if (!this.enabled) {
      this.enable();
    } else {
      this.disable();
    }
    return this.enabled;
  }

  enable(): void {
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.ctx = new AudioCtx();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.28;
        this.master.connect(this.ctx.destination);
        this.noiseBuf = this.makeNoiseBuffer(this.ctx);
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.enabled = true;
      this.playSteamHiss(0.08);
    } catch {
      this.enabled = false;
    }
  }

  disable(): void {
    this.enabled = false;
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend();
    }
  }

  private makeNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const len = ctx.sampleRate * 1.2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  playFxList(fxList: Fx[]): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const now = performance.now();

    let sawShot = false;
    let sawTank = false;
    let sawFlame = false;
    let sawBoom = false;
    let sawKnockout = false;

    for (const fx of fxList) {
      if (fx.type === 'knockout') sawKnockout = true;
      else if (fx.type === 'boom') sawBoom = true;
      else if (fx.type === 'flame') sawFlame = true;
      else if (fx.type === 'shot') {
        if (fx.kind === 'tank') sawTank = true;
        else sawShot = true;
      }
    }

    if (sawKnockout) {
      this.playKnockoutGong();
    } else if (sawBoom && now - this.lastBoomMs > 110) {
      this.lastBoomMs = now;
      this.playBoom();
    }

    if (sawTank && now - this.lastShotMs > 90) {
      this.lastShotMs = now;
      this.playCannon();
    } else if (sawShot && now - this.lastShotMs > 75) {
      this.lastShotMs = now;
      this.playRiflePop();
    }

    if (sawFlame && now - this.lastFlameMs > 160) {
      this.lastFlameMs = now;
      this.playSteamHiss(0.14);
    }
  }

  playRelayChime(): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const freqs = [440, 659.25];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.master) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t + idx * 0.08);
      g.gain.setValueAtTime(0.001, t + idx * 0.08);
      g.gain.exponentialRampToValueAtTime(0.18, t + idx * 0.08 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + idx * 0.08 + 0.35);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t + idx * 0.08);
      osc.stop(t + idx * 0.08 + 0.38);
    });
  }

  private playRiflePop(): void {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(340 + Math.random() * 110, t);
    osc.frequency.exponentialRampToValueAtTime(95, t + 0.055);
    g.gain.setValueAtTime(0.08, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.065);
  }

  private playCannon(): void {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(36, t + 0.19);
    g.gain.setValueAtTime(0.32, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.21);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  private playSteamHiss(vol = 0.12): void {
    if (!this.ctx || !this.master || !this.noiseBuf) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, t);
    filter.Q.setValueAtTime(1.4, t);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t, Math.random() * 0.4, 0.22);
  }

  private playBoom(): void {
    if (!this.ctx || !this.master || !this.noiseBuf) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, t);
    filter.frequency.exponentialRampToValueAtTime(70, t + 0.35);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.32, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t, 0, 0.4);
  }

  private playKnockoutGong(): void {
    if (!this.ctx || !this.master) return;
    this.playBoom();
    const t = this.ctx.currentTime;
    const partials = [110, 164.8, 226, 338];
    partials.forEach((f, idx) => {
      if (!this.ctx || !this.master) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * 0.96, t + 1.4);
      g.gain.setValueAtTime(0.16 / (idx + 1), t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 1.45);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t);
      osc.stop(t + 1.5);
    });
  }

  dispose(): void {
    this.disable();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
