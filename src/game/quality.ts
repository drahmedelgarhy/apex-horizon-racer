import type * as THREE from 'three';

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';
export type LegacyQualityPreset = 'performance' | 'balanced' | 'quality';
export type AnyQualityPreset = QualityPreset | LegacyQualityPreset;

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
  /** Resolution multiplier for real-time wet-road Planar Reflections (0 = disabled) */
  planarReflectionScale: number;
  /** Volumetric light beam scope ('none' | 'player' | 'all') */
  volumetricBeams: 'none' | 'player' | 'all';
  /** Controlled high-speed peripheral velocity motion blur */
  motionBlurEnabled: boolean;
  motionBlurStrength: number;
  /** Cinematic filmic color grading & color-temperature adaptation */
  colorGradingEnabled: boolean;
  /** 3D rain streak & wet tire spray particle multiplier */
  rainDensityScale: number;
  /** Architectural urban detail tier (1 = mobile fast, 2 = balanced, 3 = full architectural detail) */
  cityDetailTier: 1 | 2 | 3;
  /** Dynamic resolution floor when frame rate dips under load */
  dynamicResFloor: number;
}

export const QUALITY_PRESET_ORDER: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra'];

export const QUALITY_PRESETS: Record<QualityPreset, QualityConfig> = {
  low: {
    preset: 'low',
    labelAr: 'منخفض',
    labelEn: 'Low',
    pixelRatioCap: 1.0,
    antialias: false,
    shadowEnabled: true,
    shadowMapSize: 512,
    shadowSoft: false,
    bloomEnabled: false,
    bloomStrength: 0,
    bloomThreshold: 0.97,
    bloomRadius: 0.22,
    envMapSize: 96,
    maxTireMarkSegments: 180,
    maxParticles: 110,
    volumetricFog: false,
    waterCaustics: false,
    foliageSSS: false,
    fresnelRim: true,
    contactAO: true,
    drawDistance: 980,
    roadsideDensity: 0.55,
    exposure: 1.04,
    planarReflectionScale: 0,
    volumetricBeams: 'none',
    motionBlurEnabled: false,
    motionBlurStrength: 0,
    colorGradingEnabled: true,
    rainDensityScale: 0.35,
    cityDetailTier: 1,
    dynamicResFloor: 0.72
  },
  medium: {
    preset: 'medium',
    labelAr: 'متوسط',
    labelEn: 'Medium',
    pixelRatioCap: 1.35,
    antialias: true,
    shadowEnabled: true,
    shadowMapSize: 1024,
    shadowSoft: true,
    bloomEnabled: true,
    bloomStrength: 0.16,
    bloomThreshold: 0.96,
    bloomRadius: 0.25,
    envMapSize: 160,
    maxTireMarkSegments: 360,
    maxParticles: 210,
    volumetricFog: true,
    waterCaustics: true,
    foliageSSS: true,
    fresnelRim: true,
    contactAO: true,
    drawDistance: 1500,
    roadsideDensity: 0.80,
    exposure: 1.05,
    planarReflectionScale: 0.28,
    volumetricBeams: 'player',
    motionBlurEnabled: false,
    motionBlurStrength: 0,
    colorGradingEnabled: true,
    rainDensityScale: 0.65,
    cityDetailTier: 2,
    dynamicResFloor: 0.80
  },
  high: {
    preset: 'high',
    labelAr: 'عالي',
    labelEn: 'High',
    pixelRatioCap: 1.65,
    antialias: true,
    shadowEnabled: true,
    shadowMapSize: 2048,
    shadowSoft: true,
    bloomEnabled: true,
    bloomStrength: 0.19,
    bloomThreshold: 0.95,
    bloomRadius: 0.28,
    envMapSize: 256,
    maxTireMarkSegments: 540,
    maxParticles: 320,
    volumetricFog: true,
    waterCaustics: true,
    foliageSSS: true,
    fresnelRim: true,
    contactAO: true,
    drawDistance: 1950,
    roadsideDensity: 0.96,
    exposure: 1.05,
    planarReflectionScale: 0.50,
    volumetricBeams: 'all',
    motionBlurEnabled: true,
    motionBlurStrength: 0.22,
    colorGradingEnabled: true,
    rainDensityScale: 1.0,
    cityDetailTier: 3,
    dynamicResFloor: 0.86
  },
  ultra: {
    preset: 'ultra',
    labelAr: 'فائق Ultra',
    labelEn: 'Ultra',
    pixelRatioCap: 2.0,
    antialias: true,
    shadowEnabled: true,
    shadowMapSize: 2048,
    shadowSoft: true,
    bloomEnabled: true,
    bloomStrength: 0.21,
    bloomThreshold: 0.95,
    bloomRadius: 0.30,
    envMapSize: 320,
    maxTireMarkSegments: 720,
    maxParticles: 420,
    volumetricFog: true,
    waterCaustics: true,
    foliageSSS: true,
    fresnelRim: true,
    contactAO: true,
    drawDistance: 2350,
    roadsideDensity: 1.12,
    exposure: 1.06,
    planarReflectionScale: 0.70,
    volumetricBeams: 'all',
    motionBlurEnabled: true,
    motionBlurStrength: 0.28,
    colorGradingEnabled: true,
    rainDensityScale: 1.35,
    cityDetailTier: 3,
    dynamicResFloor: 0.92
  }
};

const STORAGE_KEY = 'apex_horizon_quality_v2';

export function normalizeQualityPreset(raw: unknown): QualityPreset {
  if (raw === 'low' || raw === 'performance') return 'low';
  if (raw === 'medium' || raw === 'balanced') return 'medium';
  if (raw === 'high' || raw === 'quality') return 'high';
  if (raw === 'ultra') return 'ultra';
  return 'high';
}

export function detectDefaultQuality(): QualityPreset {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return normalizeQualityPreset(saved);
  } catch {
    // ignore storage restrictions
  }
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  if (coarse && cores <= 4) return 'low';
  if (coarse) return 'medium';
  if (cores >= 8) return 'high';
  return 'medium';
}

export function saveQualityPreset(preset: AnyQualityPreset): void {
  try {
    localStorage.setItem(STORAGE_KEY, normalizeQualityPreset(preset));
  } catch {
    // ignore
  }
}

export function getQualityConfig(preset: AnyQualityPreset): QualityConfig {
  return QUALITY_PRESETS[normalizeQualityPreset(preset)] || QUALITY_PRESETS.medium;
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
  dynamicResScale: number;
}

export class PerformanceMonitor {
  private samples: number[] = [];
  private readonly maxSamples = 90;
  private lastSnap: PerformanceSnapshot;
  private preset: QualityPreset;
  private dynamicResScale = 1.0;

  constructor(preset: AnyQualityPreset) {
    this.preset = normalizeQualityPreset(preset);
    this.lastSnap = {
      fps: 60,
      avgFrameMs: 16.6,
      p95FrameMs: 16.6,
      drawCalls: 0,
      triangles: 0,
      geometries: 0,
      textures: 0,
      heapMB: null,
      preset: this.preset,
      dynamicResScale: 1.0
    };
  }

  public setPreset(preset: AnyQualityPreset): void {
    this.preset = normalizeQualityPreset(preset);
    this.lastSnap.preset = this.preset;
    this.dynamicResScale = 1.0;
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

    const cfg = QUALITY_PRESETS[this.preset];
    const fps = Math.max(1, Math.round(1000 / Math.max(1, avg)));
    if (len >= 30) {
      if (fps < 36 && this.dynamicResScale > cfg.dynamicResFloor) {
        this.dynamicResScale = Math.max(cfg.dynamicResFloor, this.dynamicResScale - 0.02);
      } else if (fps > 55 && this.dynamicResScale < 1.0) {
        this.dynamicResScale = Math.min(1.0, this.dynamicResScale + 0.01);
      }
    }

    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    this.lastSnap = {
      fps,
      avgFrameMs: Number(avg.toFixed(2)),
      p95FrameMs: Number(p95.toFixed(2)),
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      heapMB: mem ? Number((mem.usedJSHeapSize / (1024 * 1024)).toFixed(1)) : null,
      preset: this.preset,
      dynamicResScale: Number(this.dynamicResScale.toFixed(2))
    };
    (window as unknown as { __APEX_METRICS__?: PerformanceSnapshot }).__APEX_METRICS__ = this.lastSnap;
    return this.lastSnap;
  }

  public getSnapshot(): PerformanceSnapshot {
    return this.lastSnap;
  }
}
