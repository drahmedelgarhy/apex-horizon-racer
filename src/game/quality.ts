import type * as THREE from 'three';

export type QualityPreset = 'performance' | 'balanced' | 'quality';

export interface QualityConfig {
  preset: QualityPreset;
  labelAr: string;
  labelEn: string;
  pixelRatioCap: number;
  antialias: boolean;
  shadowEnabled: boolean;
  shadowMapSize: number;
  shadowSoft: boolean;
  bloomEnabled: boolean;
  bloomStrength: number;
  bloomThreshold: number;
  bloomRadius: number;
  envMapSize: number;
  maxTireMarkSegments: number;
  maxParticles: number;
  volumetricFog: boolean;
  waterCaustics: boolean;
  foliageSSS: boolean;
  fresnelRim: boolean;
  contactAO: boolean;
  drawDistance: number;
  roadsideDensity: number;
  exposure: number;
}

export const QUALITY_PRESETS: Record<QualityPreset, QualityConfig> = {
  performance: {
    preset: 'performance',
    labelAr: 'أداء عالي',
    labelEn: 'Performance',
    pixelRatioCap: 1.0,
    antialias: false,
    shadowEnabled: true,
    shadowMapSize: 512,
    shadowSoft: false,
    bloomEnabled: false,
    bloomStrength: 0,
    bloomThreshold: 0.96,
    bloomRadius: 0.25,
    envMapSize: 64,
    maxTireMarkSegments: 180,
    maxParticles: 90,
    volumetricFog: false,
    waterCaustics: false,
    foliageSSS: false,
    fresnelRim: true,
    contactAO: true,
    drawDistance: 950,
    roadsideDensity: 0.55,
    exposure: 1.05
  },
  balanced: {
    preset: 'balanced',
    labelAr: 'متوازن',
    labelEn: 'Balanced',
    pixelRatioCap: 1.5,
    antialias: true,
    shadowEnabled: true,
    shadowMapSize: 1024,
    shadowSoft: true,
    bloomEnabled: true,
    bloomStrength: 0.22,
    bloomThreshold: 0.94,
    bloomRadius: 0.34,
    envMapSize: 128,
    maxTireMarkSegments: 360,
    maxParticles: 180,
    volumetricFog: true,
    waterCaustics: true,
    foliageSSS: true,
    fresnelRim: true,
    contactAO: true,
    drawDistance: 1450,
    roadsideDensity: 0.85,
    exposure: 1.06
  },
  quality: {
    preset: 'quality',
    labelAr: 'جودة قصوى',
    labelEn: 'Quality',
    pixelRatioCap: 2.0,
    antialias: true,
    shadowEnabled: true,
    shadowMapSize: 2048,
    shadowSoft: true,
    bloomEnabled: true,
    bloomStrength: 0.28,
    bloomThreshold: 0.92,
    bloomRadius: 0.38,
    envMapSize: 256,
    maxTireMarkSegments: 640,
    maxParticles: 320,
    volumetricFog: true,
    waterCaustics: true,
    foliageSSS: true,
    fresnelRim: true,
    contactAO: true,
    drawDistance: 2100,
    roadsideDensity: 1.0,
    exposure: 1.07
  }
};

const STORAGE_KEY = 'apex_horizon_quality_v2';

export function detectDefaultQuality(): QualityPreset {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as QualityPreset | null;
    if (saved && saved in QUALITY_PRESETS) return saved;
  } catch {
    // ignore storage restrictions
  }
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  if (coarse && cores <= 4) return 'performance';
  return 'balanced';
}

export function saveQualityPreset(preset: QualityPreset): void {
  try {
    localStorage.setItem(STORAGE_KEY, preset);
  } catch {
    // ignore
  }
}

export function getQualityConfig(preset: QualityPreset): QualityConfig {
  return QUALITY_PRESETS[preset] || QUALITY_PRESETS.balanced;
}

export interface PerformanceSnapshot {
  fps: number;
  avgFrameMs: number;
  p95FrameMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  heapMB: number | null;
  preset: QualityPreset;
}

export class PerformanceMonitor {
  private samples: number[] = [];
  private readonly maxSamples = 90;
  private lastSnap: PerformanceSnapshot;

  constructor(private preset: QualityPreset) {
    this.lastSnap = {
      fps: 60,
      avgFrameMs: 16.6,
      p95FrameMs: 16.6,
      drawCalls: 0,
      triangles: 0,
      geometries: 0,
      textures: 0,
      heapMB: null,
      preset
    };
  }

  public setPreset(preset: QualityPreset): void {
    this.preset = preset;
    this.lastSnap.preset = preset;
  }

  public recordFrame(dtMs: number, renderer: THREE.WebGLRenderer): PerformanceSnapshot {
    if (Number.isFinite(dtMs) && dtMs > 0.5 && dtMs < 10000) {
      this.samples.push(dtMs);
      if (this.samples.length > this.maxSamples) this.samples.shift();
    }
    const len = this.samples.length;
    let avg = dtMs > 0.5 ? dtMs : 16.6;
    let p95 = avg;
    if (len > 0) {
      let sum = 0;
      for (let i = 0; i < len; i++) sum += this.samples[i];
      avg = sum / len;
      const sorted = [...this.samples].sort((a, b) => a - b);
      p95 = sorted[Math.min(len - 1, Math.floor(len * 0.95))];
    }
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    this.lastSnap = {
      fps: Math.max(1, Math.round(1000 / Math.max(1, avg))),
      avgFrameMs: Number(avg.toFixed(2)),
      p95FrameMs: Number(p95.toFixed(2)),
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      heapMB: mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(1)) : null,
      preset: this.preset
    };
    (window as unknown as { __APEX_METRICS__?: PerformanceSnapshot }).__APEX_METRICS__ = this.lastSnap;
    return this.lastSnap;
  }

  public getSnapshot(): PerformanceSnapshot {
    return this.lastSnap;
  }
}
