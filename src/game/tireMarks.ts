import * as THREE from 'three';

export type SurfaceType =
  | 'asphalt'
  | 'wet_asphalt'
  | 'gravel'
  | 'dirt'
  | 'sand'
  | 'orange_ramp'
  | 'skyway'
  | 'gap';

export interface WheelContactSample {
  wheelIndex: number;
  worldPos: THREE.Vector3;
  normal: THREE.Vector3;
  right: THREE.Vector3;
  width: number;
  intensity: number;
  surface: SurfaceType;
  grounded: boolean;
}

interface WheelPrevContact {
  active: boolean;
  pos: THREE.Vector3;
  left: THREE.Vector3;
  right: THREE.Vector3;
  normal: THREE.Vector3;
  intensity: number;
  surface: SurfaceType;
  r: number;
  g: number;
  b: number;
}

const FADE_DURATION = 14.0;
const MIN_EMIT_INTENSITY = 0.12;
const NORMAL_OFFSET = 0.035;
const MIN_STEP_DIST_SQ = 0.15 * 0.15;
const MAX_STEP_DIST_SQ = 4.0 * 4.0;
const WHEEL_SLOTS = 4;

const SURFACE_COLORS: Record<Exclude<SurfaceType, 'gap'>, [number, number, number]> = {
  asphalt: [0.07, 0.08, 0.10],
  skyway: [0.07, 0.08, 0.10],
  orange_ramp: [0.14, 0.09, 0.06],
  gravel: [0.30, 0.28, 0.25],
  dirt: [0.34, 0.25, 0.16],
  sand: [0.46, 0.38, 0.24],
  wet_asphalt: [0.10, 0.16, 0.22]
};

const VERTEX_SHADER = /* glsl */ `
  attribute float aAlpha;
  attribute float aBirth;
  attribute vec2 aUv;

  uniform float uTime;
  uniform float uFadeDuration;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vAge;
  varying vec2 vUv;

  void main() {
    vColor = color;
    vUv = aUv;
    float age = uTime - aBirth;
    vAge = age;
    float fade = 1.0 - smoothstep(uFadeDuration * 0.32, uFadeDuration, age);
    vAlpha = aAlpha * fade;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uFadeDuration;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vAge;
  varying vec2 vUv;

  void main() {
    if (vAge >= uFadeDuration || vAlpha <= 0.004) discard;

    // Soft lateral feather so ribbon edges blend naturally into the road surface
    float edgeMask = smoothstep(0.0, 0.16, vUv.x) * (1.0 - smoothstep(0.84, 1.0, vUv.x));
    // Subtle multi-rib tire tread variation across the contact patch width
    float tread = 0.80 + 0.20 * abs(sin(vUv.x * 9.42477796));
    float finalAlpha = vAlpha * edgeMask * tread;
    if (finalAlpha <= 0.004) discard;

    // Convert authored sRGB surface tint into linear space for ACES/SRGB pipeline
    vec3 linearColor = pow(vColor, vec3(2.2));
    gl_FragColor = vec4(linearColor, clamp(finalAlpha, 0.0, 0.92));

    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class TireMarksSystem {
  private readonly scene: THREE.Scene;
  private maxSegments: number;
  private geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;

  private positions: Float32Array = new Float32Array(0);
  private colors: Float32Array = new Float32Array(0);
  private alphas: Float32Array = new Float32Array(0);
  private births: Float32Array = new Float32Array(0);
  private uvs: Float32Array = new Float32Array(0);
  private segBirth: Float32Array = new Float32Array(0);

  private posAttr!: THREE.BufferAttribute;
  private colAttr!: THREE.BufferAttribute;
  private alphaAttr!: THREE.BufferAttribute;
  private birthAttr!: THREE.BufferAttribute;
  private uvAttr!: THREE.BufferAttribute;

  private writeCursor = 0;
  private filledCount = 0;
  private aliveStart = 0;
  private activeCount = 0;
  private elapsed = 0;
  private dirty = false;

  private readonly prevContacts: WheelPrevContact[] = [];

  // Scratch vectors to avoid per-frame allocations
  private readonly _pos = new THREE.Vector3();
  private readonly _normal = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _leftPt = new THREE.Vector3();
  private readonly _rightPt = new THREE.Vector3();
  private readonly _diff = new THREE.Vector3();

  constructor(scene: THREE.Scene, maxSegments: number) {
    this.scene = scene;
    this.maxSegments = Math.max(0, Math.floor(maxSegments));

    for (let i = 0; i < WHEEL_SLOTS; i++) {
      this.prevContacts.push({
        active: false,
        pos: new THREE.Vector3(),
        left: new THREE.Vector3(),
        right: new THREE.Vector3(),
        normal: new THREE.Vector3(0, 1, 0),
        intensity: 0,
        surface: 'asphalt',
        r: 0.07,
        g: 0.08,
        b: 0.10
      });
    }

    this.geometry = this.createBufferGeometry(this.maxSegments);
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uFadeDuration: { value: FADE_DURATION }
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'ApexTireMarks';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.scene.add(this.mesh);
  }

  private createBufferGeometry(maxSegs: number): THREE.BufferGeometry {
    const segCount = Math.max(1, maxSegs);
    const vertCount = segCount * 4;
    const indexCount = segCount * 6;

    this.positions = new Float32Array(vertCount * 3);
    this.colors = new Float32Array(vertCount * 3);
    this.alphas = new Float32Array(vertCount);
    this.births = new Float32Array(vertCount);
    this.uvs = new Float32Array(vertCount * 2);
    this.segBirth = new Float32Array(segCount);

    // Pre-initialize birth timestamps so unread vertices start fully expired
    this.births.fill(-FADE_DURATION - 1);
    this.segBirth.fill(-FADE_DURATION - 1);

    const indices = new Uint32Array(indexCount);
    for (let i = 0; i < segCount; i++) {
      const v = i * 4;
      const idx = i * 6;
      // CCW winding facing +normal for prevL(0), prevR(1), currL(2), currR(3)
      indices[idx] = v;
      indices[idx + 1] = v + 1;
      indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 3;
      indices[idx + 5] = v + 2;
    }

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.colAttr = new THREE.BufferAttribute(this.colors, 3);
    this.alphaAttr = new THREE.BufferAttribute(this.alphas, 1);
    this.birthAttr = new THREE.BufferAttribute(this.births, 1);
    this.uvAttr = new THREE.BufferAttribute(this.uvs, 2);

    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.birthAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', this.colAttr);
    geo.setAttribute('aAlpha', this.alphaAttr);
    geo.setAttribute('aBirth', this.birthAttr);
    geo.setAttribute('aUv', this.uvAttr);
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.setDrawRange(0, 0);
    return geo;
  }

  public pushWheel(sample: WheelContactSample): void {
    const idx = sample.wheelIndex;
    if (idx < 0 || idx >= WHEEL_SLOTS || this.maxSegments <= 0) return;

    const prev = this.prevContacts[idx];
    const shouldEmit =
      sample.grounded &&
      sample.intensity > MIN_EMIT_INTENSITY &&
      sample.surface !== 'gap';

    if (!shouldEmit) {
      prev.active = false;
      return;
    }

    const surfaceKey = sample.surface as Exclude<SurfaceType, 'gap'>;
    const rgb = SURFACE_COLORS[surfaceKey] ?? SURFACE_COLORS.asphalt;

    // Lift contact point along surface normal to eliminate z-fighting
    this._normal.copy(sample.normal);
    if (this._normal.lengthSq() < 1e-6) {
      this._normal.set(0, 1, 0);
    } else {
      this._normal.normalize();
    }

    this._pos.copy(sample.worldPos).addScaledVector(this._normal, NORMAL_OFFSET);

    // Orthogonalize tire right axis against surface normal
    this._right.copy(sample.right);
    const proj = this._right.dot(this._normal);
    this._right.addScaledVector(this._normal, -proj);
    if (this._right.lengthSq() < 1e-6) {
      this._right.set(1, 0, 0);
    } else {
      this._right.normalize();
    }

    const halfWidth = Math.max(0.08, sample.width * 0.5);
    this._leftPt.copy(this._pos).addScaledVector(this._right, -halfWidth);
    this._rightPt.copy(this._pos).addScaledVector(this._right, halfWidth);

    const clampedIntensity = Math.min(1, Math.max(0, sample.intensity));

    if (!prev.active || prev.surface !== sample.surface) {
      prev.active = true;
      prev.pos.copy(this._pos);
      prev.left.copy(this._leftPt);
      prev.right.copy(this._rightPt);
      prev.normal.copy(this._normal);
      prev.intensity = clampedIntensity;
      prev.surface = sample.surface;
      prev.r = rgb[0];
      prev.g = rgb[1];
      prev.b = rgb[2];
      return;
    }

    this._diff.subVectors(this._pos, prev.pos);
    const distSq = this._diff.lengthSq();

    // Break strip cleanly on teleport/respawn/large jumps > 4m
    if (distSq > MAX_STEP_DIST_SQ) {
      prev.pos.copy(this._pos);
      prev.left.copy(this._leftPt);
      prev.right.copy(this._rightPt);
      prev.normal.copy(this._normal);
      prev.intensity = clampedIntensity;
      prev.r = rgb[0];
      prev.g = rgb[1];
      prev.b = rgb[2];
      return;
    }

    // Wait until wheel travels a short distance to keep quads smooth
    if (distSq < MIN_STEP_DIST_SQ) {
      return;
    }

    const seg = this.writeCursor;
    const vBase = seg * 4;
    const pBase = vBase * 3;
    const uvBase = vBase * 2;

    // Vertex 0: previous left
    this.positions[pBase] = prev.left.x;
    this.positions[pBase + 1] = prev.left.y;
    this.positions[pBase + 2] = prev.left.z;

    // Vertex 1: previous right
    this.positions[pBase + 3] = prev.right.x;
    this.positions[pBase + 4] = prev.right.y;
    this.positions[pBase + 5] = prev.right.z;

    // Vertex 2: current left
    this.positions[pBase + 6] = this._leftPt.x;
    this.positions[pBase + 7] = this._leftPt.y;
    this.positions[pBase + 8] = this._leftPt.z;

    // Vertex 3: current right
    this.positions[pBase + 9] = this._rightPt.x;
    this.positions[pBase + 10] = this._rightPt.y;
    this.positions[pBase + 11] = this._rightPt.z;

    // Surface colors
    this.colors[pBase] = prev.r;
    this.colors[pBase + 1] = prev.g;
    this.colors[pBase + 2] = prev.b;

    this.colors[pBase + 3] = prev.r;
    this.colors[pBase + 4] = prev.g;
    this.colors[pBase + 5] = prev.b;

    this.colors[pBase + 6] = rgb[0];
    this.colors[pBase + 7] = rgb[1];
    this.colors[pBase + 8] = rgb[2];

    this.colors[pBase + 9] = rgb[0];
    this.colors[pBase + 10] = rgb[1];
    this.colors[pBase + 11] = rgb[2];

    // Smooth opacity bridge from previous contact intensity to current
    const prevAlpha = this.intensityToAlpha(prev.intensity, prev.surface);
    const currAlpha = this.intensityToAlpha(clampedIntensity, sample.surface);
    this.alphas[vBase] = prevAlpha;
    this.alphas[vBase + 1] = prevAlpha;
    this.alphas[vBase + 2] = currAlpha;
    this.alphas[vBase + 3] = currAlpha;

    // Birth timestamp for GPU fade-out over ~14 seconds
    this.births[vBase] = this.elapsed;
    this.births[vBase + 1] = this.elapsed;
    this.births[vBase + 2] = this.elapsed;
    this.births[vBase + 3] = this.elapsed;
    this.segBirth[seg] = this.elapsed;

    // Ribbon UVs (u across tire width for soft edge & tread pattern)
    this.uvs[uvBase] = 0;
    this.uvs[uvBase + 1] = 0;
    this.uvs[uvBase + 2] = 1;
    this.uvs[uvBase + 3] = 0;
    this.uvs[uvBase + 4] = 0;
    this.uvs[uvBase + 5] = 1;
    this.uvs[uvBase + 6] = 1;
    this.uvs[uvBase + 7] = 1;

    // Advance ring buffer cursor
    if (this.activeCount === this.maxSegments) {
      this.aliveStart = (this.aliveStart + 1) % this.maxSegments;
    } else {
      this.activeCount++;
    }
    this.writeCursor = (this.writeCursor + 1) % this.maxSegments;
    if (this.filledCount < this.maxSegments) {
      this.filledCount++;
    }

    this.dirty = true;

    // Save current contact as previous for continuous strip
    prev.pos.copy(this._pos);
    prev.left.copy(this._leftPt);
    prev.right.copy(this._rightPt);
    prev.normal.copy(this._normal);
    prev.intensity = clampedIntensity;
    prev.r = rgb[0];
    prev.g = rgb[1];
    prev.b = rgb[2];
  }

  private intensityToAlpha(intensity: number, surface: SurfaceType): number {
    const t = Math.max(0, Math.min(1, (intensity - MIN_EMIT_INTENSITY) / (1 - MIN_EMIT_INTENSITY)));
    const base =
      surface === 'dirt' || surface === 'gravel' || surface === 'sand'
        ? 0.52
        : surface === 'wet_asphalt'
        ? 0.42
        : 0.72;
    return base * (0.28 + 0.72 * t);
  }

  public update(dt: number): void {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    this.elapsed += safeDt;
    this.material.uniforms.uTime.value = this.elapsed;

    // Retire segments older than FADE_DURATION in O(1) amortized time
    while (
      this.activeCount > 0 &&
      this.elapsed - this.segBirth[this.aliveStart] >= FADE_DURATION
    ) {
      this.aliveStart = (this.aliveStart + 1) % this.maxSegments;
      this.activeCount--;
    }

    if (this.dirty) {
      this.posAttr.needsUpdate = true;
      this.colAttr.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
      this.birthAttr.needsUpdate = true;
      this.uvAttr.needsUpdate = true;
      this.dirty = false;
    }

    this.geometry.setDrawRange(0, this.activeCount > 0 ? this.filledCount * 6 : 0);
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public setMaxSegments(max: number): void {
    const nextMax = Math.max(0, Math.floor(max));
    if (nextMax === this.maxSegments) return;

    this.maxSegments = nextMax;
    const oldGeo = this.geometry;
    this.geometry = this.createBufferGeometry(this.maxSegments);
    this.mesh.geometry = this.geometry;
    oldGeo.dispose();

    this.writeCursor = 0;
    this.filledCount = 0;
    this.aliveStart = 0;
    this.activeCount = 0;
    this.dirty = false;
    this.resetPrevContacts();
  }

  public clear(): void {
    this.positions.fill(0);
    this.alphas.fill(0);
    this.births.fill(this.elapsed - FADE_DURATION - 1);
    this.segBirth.fill(this.elapsed - FADE_DURATION - 1);

    this.posAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.birthAttr.needsUpdate = true;

    this.writeCursor = 0;
    this.filledCount = 0;
    this.aliveStart = 0;
    this.activeCount = 0;
    this.dirty = false;
    this.geometry.setDrawRange(0, 0);
    this.resetPrevContacts();
  }

  private resetPrevContacts(): void {
    for (let i = 0; i < WHEEL_SLOTS; i++) {
      this.prevContacts[i].active = false;
    }
  }

  public dispose(): void {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
