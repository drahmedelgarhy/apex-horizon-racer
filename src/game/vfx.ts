import * as THREE from 'three';
import type { SurfaceType } from './tireMarks';

export type ParticleKind = 'smoke' | 'dust' | 'gravel' | 'spray' | 'spark';

const KIND_SMOKE = 0;
const KIND_DUST = 1;
const KIND_SPRAY = 2;
const KIND_GRAVEL = 3;
const KIND_SPARK = 4;

const PUFF_VERTEX_SHADER = /* glsl */ `
  attribute float aAlpha;
  attribute float aRoll;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vUv = uv;
    vAlpha = aAlpha;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(1.0);
    #endif

    // Camera-facing view-space billboard using instance scale and roll angle
    vec4 mvCenter = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float sx = length(instanceMatrix[0].xyz);
    float sy = length(instanceMatrix[1].xyz);
    float c = cos(aRoll);
    float s = sin(aRoll);
    vec2 local = vec2(position.x * sx, position.y * sy);
    mvCenter.x += local.x * c - local.y * s;
    mvCenter.y += local.x * s + local.y * c;

    gl_Position = projectionMatrix * mvCenter;
  }
`;

const PUFF_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uMap;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.004) discard;
    float mask = texture2D(uMap, vUv).a;
    float alpha = mask * vAlpha;
    if (alpha <= 0.004) discard;

    gl_FragColor = vec4(vColor, alpha);

    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const SHARD_VERTEX_SHADER = /* glsl */ `
  attribute float aAlpha;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vAlpha = aAlpha;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #else
      vColor = vec3(1.0);
    #endif

    vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const SHARD_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.004) discard;
    gl_FragColor = vec4(vColor, vAlpha);

    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function createSoftPuffTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    const drawBlob = (cx: number, cy: number, r: number, a: number) => {
      const g = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
      g.addColorStop(0.0, `rgba(255,255,255,${a})`);
      g.addColorStop(0.42, `rgba(255,255,255,${a * 0.58})`);
      g.addColorStop(0.75, `rgba(255,255,255,${a * 0.16})`);
      g.addColorStop(1.0, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    };

    // Multi-lobe organic billow silhouette
    drawBlob(64, 64, 52, 0.72);
    drawBlob(46, 54, 34, 0.42);
    drawBlob(82, 58, 32, 0.38);
    drawBlob(58, 80, 34, 0.36);
    drawBlob(72, 42, 28, 0.28);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

interface PuffPoolData {
  cap: number;
  cursor: number;
  activeCount: number;
  pos: Float32Array;
  vel: Float32Array;
  age: Float32Array;
  maxAge: Float32Array;
  startSize: Float32Array;
  endSize: Float32Array;
  roll: Float32Array;
  rollVel: Float32Array;
  baseAlpha: Float32Array;
  colR: Float32Array;
  colG: Float32Array;
  colB: Float32Array;
  kind: Uint8Array;
  alphaArray: Float32Array;
  rollArray: Float32Array;
  alphaAttr: THREE.InstancedBufferAttribute;
  rollAttr: THREE.InstancedBufferAttribute;
  mesh: THREE.InstancedMesh;
}

interface ShardPoolData {
  cap: number;
  cursor: number;
  activeCount: number;
  pos: Float32Array;
  vel: Float32Array;
  age: Float32Array;
  maxAge: Float32Array;
  size: Float32Array;
  rot: Float32Array;
  rotVel: Float32Array;
  colR: Float32Array;
  colG: Float32Array;
  colB: Float32Array;
  kind: Uint8Array;
  alphaArray: Float32Array;
  alphaAttr: THREE.InstancedBufferAttribute;
  mesh: THREE.InstancedMesh;
}

export class DrivingVFX {
  private readonly scene: THREE.Scene;
  private readonly puffTexture: THREE.CanvasTexture;
  private readonly puffGeo: THREE.PlaneGeometry;
  private readonly puffMat: THREE.ShaderMaterial;
  private readonly shardGeo: THREE.OctahedronGeometry;
  private readonly shardMat: THREE.ShaderMaterial;
  private readonly puffs: PuffPoolData;
  private readonly shards: ShardPoolData;

  private puffHadActive = false;
  private shardHadActive = false;

  // Scratch math objects to guarantee zero allocations per frame
  private readonly _pos = new THREE.Vector3();
  private readonly _dir = new THREE.Vector3();
  private readonly _normal = new THREE.Vector3();
  private readonly _tangent = new THREE.Vector3();
  private readonly _bitangent = new THREE.Vector3();
  private readonly _scale = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _euler = new THREE.Euler();
  private readonly _mat = new THREE.Matrix4();
  private readonly _color = new THREE.Color();
  private readonly _upAxis = new THREE.Vector3(0, 1, 0);
  private readonly _altAxis = new THREE.Vector3(1, 0, 0);

  constructor(scene: THREE.Scene, maxParticles: number) {
    this.scene = scene;
    const total = Math.max(0, Math.floor(maxParticles));
    const puffCap = total > 0 ? Math.max(1, Math.round(total * 0.72)) : 0;
    const shardCap = total > 0 ? Math.max(0, total - puffCap) : 0;

    this.puffTexture = createSoftPuffTexture();

    this.puffGeo = new THREE.PlaneGeometry(1, 1);
    this.puffMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.puffTexture }
      },
      vertexShader: PUFF_VERTEX_SHADER,
      fragmentShader: PUFF_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide
    });

    this.shardGeo = new THREE.OctahedronGeometry(0.11, 0);
    this.shardMat = new THREE.ShaderMaterial({
      vertexShader: SHARD_VERTEX_SHADER,
      fragmentShader: SHARD_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: true
    });

    this.puffs = this.initPuffPool(puffCap);
    this.shards = this.initShardPool(shardCap);
  }

  private initPuffPool(cap: number): PuffPoolData {
    const safeCap = Math.max(1, cap);
    const alphaArray = new Float32Array(safeCap);
    const rollArray = new Float32Array(safeCap);
    const alphaAttr = new THREE.InstancedBufferAttribute(alphaArray, 1);
    const rollAttr = new THREE.InstancedBufferAttribute(rollArray, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    rollAttr.setUsage(THREE.DynamicDrawUsage);

    this.puffGeo.setAttribute('aAlpha', alphaAttr);
    this.puffGeo.setAttribute('aRoll', rollAttr);

    const mesh = new THREE.InstancedMesh(this.puffGeo, this.puffMat, safeCap);
    mesh.name = 'ApexVFXPuffs';
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;

    this._mat.makeScale(0, 0, 0);
    this._color.setRGB(1, 1, 1);
    for (let i = 0; i < safeCap; i++) {
      mesh.setMatrixAt(i, this._mat);
      mesh.setColorAt(i, this._color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.count = cap;
    this.scene.add(mesh);

    const age = new Float32Array(safeCap);
    const maxAge = new Float32Array(safeCap);
    age.fill(1);
    maxAge.fill(0);

    return {
      cap,
      cursor: 0,
      activeCount: 0,
      pos: new Float32Array(safeCap * 3),
      vel: new Float32Array(safeCap * 3),
      age,
      maxAge,
      startSize: new Float32Array(safeCap),
      endSize: new Float32Array(safeCap),
      roll: new Float32Array(safeCap),
      rollVel: new Float32Array(safeCap),
      baseAlpha: new Float32Array(safeCap),
      colR: new Float32Array(safeCap),
      colG: new Float32Array(safeCap),
      colB: new Float32Array(safeCap),
      kind: new Uint8Array(safeCap),
      alphaArray,
      rollArray,
      alphaAttr,
      rollAttr,
      mesh
    };
  }

  private initShardPool(cap: number): ShardPoolData {
    const safeCap = Math.max(1, cap);
    const alphaArray = new Float32Array(safeCap);
    const alphaAttr = new THREE.InstancedBufferAttribute(alphaArray, 1);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);

    this.shardGeo.setAttribute('aAlpha', alphaAttr);

    const mesh = new THREE.InstancedMesh(this.shardGeo, this.shardMat, safeCap);
    mesh.name = 'ApexVFXShards';
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;

    this._mat.makeScale(0, 0, 0);
    this._color.setRGB(1, 1, 1);
    for (let i = 0; i < safeCap; i++) {
      mesh.setMatrixAt(i, this._mat);
      mesh.setColorAt(i, this._color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.count = cap;
    this.scene.add(mesh);

    const age = new Float32Array(safeCap);
    const maxAge = new Float32Array(safeCap);
    age.fill(1);
    maxAge.fill(0);

    return {
      cap,
      cursor: 0,
      activeCount: 0,
      pos: new Float32Array(safeCap * 3),
      vel: new Float32Array(safeCap * 3),
      age,
      maxAge,
      size: new Float32Array(safeCap),
      rot: new Float32Array(safeCap * 3),
      rotVel: new Float32Array(safeCap * 3),
      colR: new Float32Array(safeCap),
      colG: new Float32Array(safeCap),
      colB: new Float32Array(safeCap),
      kind: new Uint8Array(safeCap),
      alphaArray,
      alphaAttr,
      mesh
    };
  }

  private spawnCountFromRate(ratePerSec: number, dt: number): number {
    const expected = Math.max(0, ratePerSec * dt);
    const base = Math.floor(expected);
    const extra = Math.random() < expected - base ? 1 : 0;
    return Math.min(2, base + extra);
  }

  private spawnPuff(
    kind: number,
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    startSize: number,
    endSize: number,
    baseAlpha: number,
    r: number,
    g: number,
    b: number
  ): void {
    const p = this.puffs;
    if (p.cap <= 0) return;

    const i = p.cursor;
    const i3 = i * 3;
    p.pos[i3] = px;
    p.pos[i3 + 1] = py;
    p.pos[i3 + 2] = pz;
    p.vel[i3] = vx;
    p.vel[i3 + 1] = vy;
    p.vel[i3 + 2] = vz;
    p.age[i] = 0;
    p.maxAge[i] = maxAge;
    p.startSize[i] = startSize;
    p.endSize[i] = endSize;
    p.roll[i] = Math.random() * Math.PI * 2;
    p.rollVel[i] = (Math.random() - 0.5) * 2.4;
    p.baseAlpha[i] = baseAlpha;
    p.colR[i] = r;
    p.colG[i] = g;
    p.colB[i] = b;
    p.kind[i] = kind;

    p.cursor = (i + 1) % p.cap;
  }

  private spawnShard(
    kind: number,
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    size: number,
    r: number,
    g: number,
    b: number
  ): void {
    const s = this.shards;
    if (s.cap <= 0) return;

    const i = s.cursor;
    const i3 = i * 3;
    s.pos[i3] = px;
    s.pos[i3 + 1] = py;
    s.pos[i3 + 2] = pz;
    s.vel[i3] = vx;
    s.vel[i3 + 1] = vy;
    s.vel[i3 + 2] = vz;
    s.age[i] = 0;
    s.maxAge[i] = maxAge;
    s.size[i] = size;
    s.rot[i3] = Math.random() * Math.PI * 2;
    s.rot[i3 + 1] = Math.random() * Math.PI * 2;
    s.rot[i3 + 2] = Math.random() * Math.PI * 2;
    s.rotVel[i3] = (Math.random() - 0.5) * 18;
    s.rotVel[i3 + 1] = (Math.random() - 0.5) * 18;
    s.rotVel[i3 + 2] = (Math.random() - 0.5) * 18;
    s.colR[i] = r;
    s.colG[i] = g;
    s.colB[i] = b;
    s.kind[i] = kind;

    s.cursor = (i + 1) % s.cap;
  }

  public emitWheelEffect(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    normal: THREE.Vector3,
    surface: SurfaceType,
    slipIntensity: number,
    speedMs: number,
    dt: number
  ): void {
    if (surface === 'gap' || dt <= 0) return;

    this._normal.copy(normal);
    if (this._normal.lengthSq() < 1e-6) {
      this._normal.set(0, 1, 0);
    } else {
      this._normal.normalize();
    }

    const slip = Math.max(0, Math.min(1, slipIntensity));

    if (surface === 'asphalt' || surface === 'skyway' || surface === 'orange_ramp') {
      // Strictly white-grey tire smoke ONLY when slipIntensity > 0.22
      if (slip <= 0.22) return;
      const strength = (slip - 0.22) / 0.78;
      const count = this.spawnCountFromRate(8 + strength * 22, dt);
      for (let k = 0; k < count; k++) {
        const shade = 0.68 + Math.random() * 0.14;
        const spreadX = (Math.random() - 0.5) * 2.2;
        const spreadZ = (Math.random() - 0.5) * 2.2;
        const lift = 1.2 + strength * 1.9 + Math.random() * 0.8;
        this.spawnPuff(
          KIND_SMOKE,
          pos.x + this._normal.x * 0.18 + (Math.random() - 0.5) * 0.22,
          pos.y + this._normal.y * 0.18 + (Math.random() - 0.5) * 0.1,
          pos.z + this._normal.z * 0.18 + (Math.random() - 0.5) * 0.22,
          vel.x * 0.22 + spreadX + this._normal.x * lift,
          vel.y * 0.22 + this._normal.y * lift,
          vel.z * 0.22 + spreadZ + this._normal.z * lift,
          0.62 + strength * 0.42 + Math.random() * 0.22,
          0.38 + strength * 0.24,
          1.55 + strength * 1.25 + Math.random() * 0.35,
          0.24 + strength * 0.24,
          shade,
          shade + 0.02,
          shade + 0.04
        );
      }
      return;
    }

    if (surface === 'dirt' || surface === 'gravel' || surface === 'sand') {
      if (speedMs <= 6 && slip <= 0.22) return;
      const speedFactor = Math.max(0, Math.min(1, (speedMs - 6) / 34));
      const factor = Math.max(speedFactor, slip);

      const dustCount = this.spawnCountFromRate(5 + factor * 18, dt);
      for (let k = 0; k < dustCount; k++) {
        const tint = 0.88 + Math.random() * 0.22;
        const lift = 1.0 + factor * 2.4 + Math.random() * 1.2;
        this.spawnPuff(
          KIND_DUST,
          pos.x + this._normal.x * 0.2 + (Math.random() - 0.5) * 0.32,
          pos.y + this._normal.y * 0.2,
          pos.z + this._normal.z * 0.2 + (Math.random() - 0.5) * 0.32,
          vel.x * 0.28 + (Math.random() - 0.5) * 3.0 + this._normal.x * lift,
          vel.y * 0.25 + this._normal.y * lift,
          vel.z * 0.28 + (Math.random() - 0.5) * 3.0 + this._normal.z * lift,
          0.55 + factor * 0.45 + Math.random() * 0.22,
          0.36 + factor * 0.24,
          1.4 + factor * 1.3 + Math.random() * 0.4,
          0.24 + factor * 0.22,
          0.46 * tint,
          0.31 * tint,
          0.16 * tint
        );
      }

      if (speedMs > 6) {
        const gravelCount = this.spawnCountFromRate(3 + factor * 12, dt);
        for (let k = 0; k < gravelCount; k++) {
          const kickUp = 2.6 + factor * 5.2 + Math.random() * 2.5;
          const tint = 0.72 + Math.random() * 0.5;
          this.spawnShard(
            KIND_GRAVEL,
            pos.x + this._normal.x * 0.14 + (Math.random() - 0.5) * 0.24,
            pos.y + this._normal.y * 0.14,
            pos.z + this._normal.z * 0.14 + (Math.random() - 0.5) * 0.24,
            -vel.x * 0.18 + (Math.random() - 0.5) * 4.5 + this._normal.x * kickUp,
            -vel.y * 0.1 + this._normal.y * kickUp,
            -vel.z * 0.18 + (Math.random() - 0.5) * 4.5 + this._normal.z * kickUp,
            0.34 + Math.random() * 0.26,
            0.55 + Math.random() * 0.55,
            0.22 * tint,
            0.16 * tint,
            0.10 * tint
          );
        }
      }
      return;
    }

    if (surface === 'wet_asphalt') {
      if (speedMs <= 6.5) return;
      const speedFactor = Math.max(0, Math.min(1, (speedMs - 6.5) / 44));
      const factor = Math.max(speedFactor, slip * 0.88);
      // 1) Atomized rearward rooster-tail road spray plume
      const count = this.spawnCountFromRate(10 + factor * 28, dt);
      for (let k = 0; k < count; k++) {
        const lift = 1.35 + factor * 2.75 + Math.random() * 1.15;
        const tint = 0.92 + Math.random() * 0.12;
        this.spawnPuff(
          KIND_SPRAY,
          pos.x + this._normal.x * 0.14 + (Math.random() - 0.5) * 0.28,
          pos.y + this._normal.y * 0.14,
          pos.z + this._normal.z * 0.14 + (Math.random() - 0.5) * 0.28,
          vel.x * 0.24 + (Math.random() - 0.5) * 2.9 + this._normal.x * lift,
          vel.y * 0.22 + this._normal.y * lift,
          vel.z * 0.24 + (Math.random() - 0.5) * 2.9 + this._normal.z * lift,
          0.36 + factor * 0.34 + Math.random() * 0.16,
          0.32 + factor * 0.26,
          1.35 + factor * 1.25 + Math.random() * 0.32,
          0.22 + factor * 0.20,
          0.76 * tint,
          0.83 * tint,
          0.92 * tint
        );
      }
      // 2) Fine ballistic water droplets kicked outward from tire tread grooves
      if (speedMs > 12) {
        const dropCount = this.spawnCountFromRate(4 + factor * 14, dt);
        for (let k = 0; k < dropCount; k++) {
          const kickUp = 2.1 + factor * 4.2 + Math.random() * 1.8;
          this.spawnShard(
            KIND_GRAVEL,
            pos.x + this._normal.x * 0.12 + (Math.random() - 0.5) * 0.22,
            pos.y + this._normal.y * 0.12,
            pos.z + this._normal.z * 0.12 + (Math.random() - 0.5) * 0.22,
            -vel.x * 0.16 + (Math.random() - 0.5) * 4.2 + this._normal.x * kickUp,
            -vel.y * 0.08 + this._normal.y * kickUp,
            -vel.z * 0.16 + (Math.random() - 0.5) * 4.2 + this._normal.z * kickUp,
            0.26 + Math.random() * 0.20,
            0.28 + Math.random() * 0.24,
            0.80,
            0.88,
            0.96
          );
        }
      }
    }
  }

  public emitCollisionSparks(
    worldPos: THREE.Vector3,
    normal: THREE.Vector3,
    intensity: number
  ): void {
    const power = Math.max(0, Math.min(1, intensity));
    if (power <= 0.04 || this.shards.cap <= 0) return;

    this._normal.copy(normal);
    if (this._normal.lengthSq() < 1e-6) {
      this._normal.set(0, 1, 0);
    } else {
      this._normal.normalize();
    }

    // Build orthonormal basis around collision normal for hemisphere burst
    const ref = Math.abs(this._normal.y) < 0.9 ? this._upAxis : this._altAxis;
    this._tangent.crossVectors(this._normal, ref).normalize();
    this._bitangent.crossVectors(this._normal, this._tangent).normalize();

    const count = Math.max(4, Math.min(22, Math.round(4 + power * 18)));
    for (let i = 0; i < count; i++) {
      const spd = 6 + power * 14 + Math.random() * 10;
      const spreadT = (Math.random() - 0.5) * 1.9;
      const spreadB = (Math.random() - 0.5) * 1.9;
      const nBias = 0.55 + Math.random() * 0.85;

      this._dir
        .copy(this._normal)
        .multiplyScalar(nBias)
        .addScaledVector(this._tangent, spreadT)
        .addScaledVector(this._bitangent, spreadB)
        .normalize();

      const hot = Math.random();
      // HDR orange-yellow sparks so ACES + bloom give crisp glowing impact trails
      const r = 2.4 + hot * 0.6;
      const g = 0.65 + hot * 1.35;
      const b = 0.08 + hot * 0.34;

      this.spawnShard(
        KIND_SPARK,
        worldPos.x + this._normal.x * 0.08,
        worldPos.y + this._normal.y * 0.08 + 0.12,
        worldPos.z + this._normal.z * 0.08,
        this._dir.x * spd,
        this._dir.y * spd + 2.2 + Math.random() * 2.5,
        this._dir.z * spd,
        0.22 + power * 0.24 + Math.random() * 0.18,
        0.48 + power * 0.42 + Math.random() * 0.28,
        r,
        g,
        b
      );
    }
  }

  public update(dt: number): void {
    const safeDt = Math.max(0, Math.min(0.05, dt));
    this.updatePuffs(safeDt);
    this.updateShards(safeDt);
  }

  private updatePuffs(dt: number): void {
    const p = this.puffs;
    if (p.cap <= 0) return;

    let active = 0;
    for (let i = 0; i < p.cap; i++) {
      const life = p.maxAge[i];
      if (life <= 0 || p.age[i] >= life) {
        p.alphaArray[i] = 0;
        if (this.puffHadActive) {
          this._mat.makeScale(0, 0, 0);
          p.mesh.setMatrixAt(i, this._mat);
        }
        continue;
      }

      const age = p.age[i] + dt;
      p.age[i] = age;
      if (age >= life) {
        p.alphaArray[i] = 0;
        this._mat.makeScale(0, 0, 0);
        p.mesh.setMatrixAt(i, this._mat);
        continue;
      }

      active++;
      const t = age / life;
      const i3 = i * 3;
      const kind = p.kind[i];

      // Drag and buoyancy / mist settling
      const dragRate = kind === KIND_SPRAY ? 2.6 : 2.1;
      const drag = Math.exp(-dragRate * dt);
      p.vel[i3] *= drag;
      p.vel[i3 + 1] *= drag;
      p.vel[i3 + 2] *= drag;

      if (kind === KIND_SMOKE) {
        p.vel[i3 + 1] += 1.65 * dt;
      } else if (kind === KIND_DUST) {
        p.vel[i3 + 1] += 0.55 * dt;
      } else {
        p.vel[i3 + 1] -= 3.4 * dt;
      }

      const px = p.pos[i3] + p.vel[i3] * dt;
      const py = p.pos[i3 + 1] + p.vel[i3 + 1] * dt;
      const pz = p.pos[i3 + 2] + p.vel[i3 + 2] * dt;
      p.pos[i3] = px;
      p.pos[i3 + 1] = py;
      p.pos[i3 + 2] = pz;

      // Soft expansion curve
      const easeOut = 1 - (1 - t) * (1 - t);
      const size = p.startSize[i] + (p.endSize[i] - p.startSize[i]) * easeOut;

      // Quick fade-in then smooth dissipation
      const fadeIn = Math.min(1, t / 0.14);
      const fadeOut = (1 - t) * (1 - t * 0.35);
      p.alphaArray[i] = p.baseAlpha[i] * fadeIn * fadeOut;

      const roll = p.roll[i] + p.rollVel[i] * dt;
      p.roll[i] = roll;
      p.rollArray[i] = roll;

      this._mat.makeScale(size, size, 1);
      this._mat.setPosition(px, py, pz);
      p.mesh.setMatrixAt(i, this._mat);

      this._color.setRGB(p.colR[i], p.colG[i], p.colB[i]);
      p.mesh.setColorAt(i, this._color);
    }

    p.activeCount = active;
    if (active > 0 || this.puffHadActive) {
      p.mesh.instanceMatrix.needsUpdate = true;
      if (p.mesh.instanceColor) p.mesh.instanceColor.needsUpdate = true;
      p.alphaAttr.needsUpdate = true;
      p.rollAttr.needsUpdate = true;
    }
    this.puffHadActive = active > 0;
  }

  private updateShards(dt: number): void {
    const s = this.shards;
    if (s.cap <= 0) return;

    let active = 0;
    for (let i = 0; i < s.cap; i++) {
      const life = s.maxAge[i];
      if (life <= 0 || s.age[i] >= life) {
        s.alphaArray[i] = 0;
        if (this.shardHadActive) {
          this._mat.makeScale(0, 0, 0);
          s.mesh.setMatrixAt(i, this._mat);
        }
        continue;
      }

      const age = s.age[i] + dt;
      s.age[i] = age;
      if (age >= life) {
        s.alphaArray[i] = 0;
        this._mat.makeScale(0, 0, 0);
        s.mesh.setMatrixAt(i, this._mat);
        continue;
      }

      active++;
      const t = age / life;
      const i3 = i * 3;
      const isSpark = s.kind[i] === KIND_SPARK;

      const drag = Math.exp((isSpark ? -1.4 : -0.6) * dt);
      let vx = s.vel[i3] * drag;
      let vy = s.vel[i3 + 1] * drag - (isSpark ? 18.5 : 19.5) * dt;
      let vz = s.vel[i3 + 2] * drag;
      s.vel[i3] = vx;
      s.vel[i3 + 1] = vy;
      s.vel[i3 + 2] = vz;

      const px = s.pos[i3] + vx * dt;
      const py = s.pos[i3 + 1] + vy * dt;
      const pz = s.pos[i3 + 2] + vz * dt;
      s.pos[i3] = px;
      s.pos[i3 + 1] = py;
      s.pos[i3 + 2] = pz;

      const shrink = 1 - t * (isSpark ? 0.65 : 0.45);
      const baseSize = s.size[i] * shrink;

      this._pos.set(px, py, pz);
      if (isSpark) {
        // Align elongated shard streak along velocity vector
        this._dir.set(vx, vy, vz);
        const speedSq = this._dir.lengthSq();
        if (speedSq > 1e-4) {
          const speed = Math.sqrt(speedSq);
          this._dir.multiplyScalar(1 / speed);
          this._quat.setFromUnitVectors(this._upAxis, this._dir);
          const streak = Math.min(4.6, 1.3 + speed * 0.14);
          this._scale.set(baseSize * 0.24, baseSize * streak, baseSize * 0.24);
        } else {
          this._quat.identity();
          this._scale.set(baseSize * 0.3, baseSize * 0.3, baseSize * 0.3);
        }
        s.alphaArray[i] = Math.max(0, 1 - t * t);
        const cool = 1 - t * 0.45;
        this._color.setRGB(s.colR[i] * cool, s.colG[i] * cool * cool, s.colB[i] * cool);
      } else {
        const rx = s.rot[i3] + s.rotVel[i3] * dt;
        const ry = s.rot[i3 + 1] + s.rotVel[i3 + 1] * dt;
        const rz = s.rot[i3 + 2] + s.rotVel[i3 + 2] * dt;
        s.rot[i3] = rx;
        s.rot[i3 + 1] = ry;
        s.rot[i3 + 2] = rz;
        this._euler.set(rx, ry, rz);
        this._quat.setFromEuler(this._euler);
        this._scale.set(baseSize * 0.85, baseSize * 0.62, baseSize * 1.1);
        s.alphaArray[i] = Math.max(0, 1 - t * t * t);
        this._color.setRGB(s.colR[i], s.colG[i], s.colB[i]);
      }

      this._mat.compose(this._pos, this._quat, this._scale);
      s.mesh.setMatrixAt(i, this._mat);
      s.mesh.setColorAt(i, this._color);
    }

    s.activeCount = active;
    if (active > 0 || this.shardHadActive) {
      s.mesh.instanceMatrix.needsUpdate = true;
      if (s.mesh.instanceColor) s.mesh.instanceColor.needsUpdate = true;
      s.alphaAttr.needsUpdate = true;
    }
    this.shardHadActive = active > 0;
  }

  public getActiveCount(): number {
    return this.puffs.activeCount + this.shards.activeCount;
  }

  public dispose(): void {
    this.scene.remove(this.puffs.mesh);
    this.scene.remove(this.shards.mesh);
    this.puffGeo.dispose();
    this.puffMat.dispose();
    this.puffTexture.dispose();
    this.shardGeo.dispose();
    this.shardMat.dispose();
  }
}
