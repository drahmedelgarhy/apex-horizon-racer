import * as THREE from 'three';

/**
 * Shared live uniforms injected into the PBR road/asphalt shader so wet asphalt
 * and rain puddles reflect real 3D buildings, streetlamps, headlights, taillights,
 * and traffic vehicles via a mirrored virtual camera + oblique clip plane.
 */
export interface PlanarRoadReflectionUniforms {
  uPlanarReflTex: { value: THREE.Texture };
  uPlanarReflMatrix: { value: THREE.Matrix4 };
  uPlanarReflStrength: { value: number };
  uRoadWetness: { value: number };
  uRainIntensity: { value: number };
  uRoadTime: { value: number };
}

function createFallbackReflectionTexture(): THREE.DataTexture {
  const data = new Uint8Array([14, 20, 32, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Real-time Planar Reflection system for wet asphalt & urban water puddles.
 *
 * Mirrors the active PerspectiveCamera across the local road plane (point + normal),
 * applies an oblique near-plane clip matrix so geometry below the road deck never
 * leaks into reflections, and renders into a resolution-scaled HalfFloat render target.
 */
export class PlanarRoadReflector {
  public readonly uniforms: PlanarRoadReflectionUniforms;
  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private readonly fallbackTex: THREE.DataTexture;
  private readonly virtualCamera = new THREE.PerspectiveCamera();
  private readonly reflectorPlane = new THREE.Plane();
  private readonly normal = new THREE.Vector3(0, 1, 0);
  private readonly reflectorWorldPos = new THREE.Vector3();
  private readonly cameraWorldPos = new THREE.Vector3();
  private readonly rotationMatrix = new THREE.Matrix4();
  private readonly lookAtPosition = new THREE.Vector3(0, 0, -1);
  private readonly clipPlane = new THREE.Vector4();
  private readonly view = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly q = new THREE.Vector4();
  private readonly textureMatrix = new THREE.Matrix4();

  private viewWidth = 1280;
  private viewHeight = 720;
  private resolutionScale = 0.5;

  constructor(initialScale = 0.5) {
    this.fallbackTex = createFallbackReflectionTexture();
    this.resolutionScale = Math.max(0, Math.min(1, initialScale));
    this.uniforms = {
      uPlanarReflTex: { value: this.fallbackTex },
      uPlanarReflMatrix: { value: this.textureMatrix },
      uPlanarReflStrength: { value: 0.0 },
      uRoadWetness: { value: 0.0 },
      uRainIntensity: { value: 0.0 },
      uRoadTime: { value: 0.0 }
    };
    this.rebuildTarget();
  }

  private rebuildTarget(): void {
    if (this.renderTarget) {
      this.renderTarget.dispose();
      this.renderTarget = null;
    }
    if (this.resolutionScale <= 0.05) {
      this.uniforms.uPlanarReflTex.value = this.fallbackTex;
      return;
    }
    const w = Math.max(64, Math.min(1440, Math.floor(this.viewWidth * this.resolutionScale)));
    const h = Math.max(64, Math.min(900, Math.floor(this.viewHeight * this.resolutionScale)));
    this.renderTarget = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.UnsignedByteType,
      depthBuffer: true
    });
    this.uniforms.uPlanarReflTex.value = this.renderTarget.texture;
  }

  public setSize(width: number, height: number): void {
    this.viewWidth = Math.max(64, Math.floor(width));
    this.viewHeight = Math.max(64, Math.floor(height));
    this.rebuildTarget();
  }

  public setResolutionScale(scale: number): void {
    const clamped = Math.max(0, Math.min(1, scale));
    if (Math.abs(clamped - this.resolutionScale) < 0.01) return;
    this.resolutionScale = clamped;
    this.rebuildTarget();
  }

  public setScale(scale: number): void {
    this.setResolutionScale(scale);
  }

  public updateEnvironmentState(wetness: number, rainIntensity: number, timeSec: number): void {
    this.uniforms.uRoadWetness.value = THREE.MathUtils.clamp(wetness, 0, 1);
    this.uniforms.uRainIntensity.value = THREE.MathUtils.clamp(rainIntensity, 0, 1);
    this.uniforms.uRoadTime.value = timeSec;
    if (this.resolutionScale <= 0.05 || wetness <= 0.02) {
      this.uniforms.uPlanarReflStrength.value = 0.0;
    }
  }

  /**
   * Renders the mirrored 3D scene from the road plane beneath the camera/vehicle.
   * `hideDuringPass` temporarily hides road ribbons & micro-foliage so the road
   * never self-occludes its own reflection and frame times stay fast.
   */
  public render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    planePoint: THREE.Vector3,
    planeNormal: THREE.Vector3,
    hideDuringPass: THREE.Object3D[] = []
  ): void {
    const wetness = this.uniforms.uRoadWetness.value;
    if (!this.renderTarget || this.resolutionScale <= 0.05 || wetness <= 0.02) {
      this.uniforms.uPlanarReflStrength.value = 0.0;
      return;
    }

    this.reflectorWorldPos.copy(planePoint);
    this.normal.copy(planeNormal).normalize();
    if (this.normal.y < 0.25) {
      this.normal.set(0, 1, 0);
    }

    camera.updateMatrixWorld();
    this.cameraWorldPos.setFromMatrixPosition(camera.matrixWorld);

    // Camera must be above the road reflection plane
    this.view.subVectors(this.reflectorWorldPos, this.cameraWorldPos);
    if (this.view.dot(this.normal) > 0) {
      this.uniforms.uPlanarReflStrength.value = 0.0;
      return;
    }

    this.view.reflect(this.normal).negate();
    this.view.add(this.reflectorWorldPos);

    this.rotationMatrix.extractRotation(camera.matrixWorld);
    this.lookAtPosition.set(0, 0, -1).applyMatrix4(this.rotationMatrix).add(this.cameraWorldPos);

    this.target.subVectors(this.reflectorWorldPos, this.lookAtPosition);
    this.target.reflect(this.normal).negate();
    this.target.add(this.reflectorWorldPos);

    this.virtualCamera.position.copy(this.view);
    this.virtualCamera.up.set(0, 1, 0).applyMatrix4(this.rotationMatrix).reflect(this.normal);
    this.virtualCamera.lookAt(this.target);
    this.virtualCamera.near = camera.near;
    this.virtualCamera.far = Math.min(camera.far, 1450);
    this.virtualCamera.fov = camera.fov;
    this.virtualCamera.aspect = camera.aspect;
    this.virtualCamera.updateMatrixWorld();
    this.virtualCamera.projectionMatrix.copy(camera.projectionMatrix);

    // Projective UV bias matrix mapping world space -> mirrored virtual camera NDC [0..1]
    this.textureMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0
    );
    this.textureMatrix.multiply(this.virtualCamera.projectionMatrix);
    this.textureMatrix.multiply(this.virtualCamera.matrixWorldInverse);

    // Lengyel oblique near-plane clipping so geometry underneath the road deck is clipped
    this.reflectorPlane.setFromNormalAndCoplanarPoint(this.normal, this.reflectorWorldPos);
    this.reflectorPlane.applyMatrix4(this.virtualCamera.matrixWorldInverse);

    this.clipPlane.set(
      this.reflectorPlane.normal.x,
      this.reflectorPlane.normal.y,
      this.reflectorPlane.normal.z,
      this.reflectorPlane.constant
    );

    const projectionMatrix = this.virtualCamera.projectionMatrix;
    const elems = projectionMatrix.elements;
    this.q.x = (Math.sign(this.clipPlane.x) + elems[8]) / elems[0];
    this.q.y = (Math.sign(this.clipPlane.y) + elems[9]) / elems[5];
    this.q.z = -1.0;
    this.q.w = (1.0 + elems[10]) / elems[14];

    this.clipPlane.multiplyScalar(2.0 / this.clipPlane.dot(this.q));
    elems[2] = this.clipPlane.x;
    elems[6] = this.clipPlane.y;
    elems[10] = this.clipPlane.z + 1.0 - 0.035;
    elems[14] = this.clipPlane.w;

    const savedVis: boolean[] = [];
    for (let i = 0; i < hideDuringPass.length; i++) {
      savedVis.push(hideDuringPass[i].visible);
      hideDuringPass[i].visible = false;
    }

    const prevRenderTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;

    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.renderTarget);
    renderer.state.buffers.depth.setMask(true);
    if (!renderer.autoClear) renderer.clear();
    renderer.render(scene, this.virtualCamera);

    renderer.xr.enabled = prevXr;
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.setRenderTarget(prevRenderTarget);

    for (let i = 0; i < hideDuringPass.length; i++) {
      hideDuringPass[i].visible = savedVis[i];
    }

    this.uniforms.uPlanarReflStrength.value = THREE.MathUtils.clamp(wetness * 0.95, 0, 0.95);
  }

  public dispose(): void {
    if (this.renderTarget) {
      this.renderTarget.dispose();
      this.renderTarget = null;
    }
    this.fallbackTex.dispose();
  }
}

export interface VolumetricLightConeHandle {
  mesh: THREE.Mesh;
  setIntensity: (v: number) => void;
  setOpacity: (v: number) => void;
  setColor: (hex: number) => void;
  dispose: () => void;
}

/**
 * Creates a smooth 3D Volumetric Light Scattering Cone (for vehicle headlights or streetlamps).
 * Uses view-normal grazing attenuation + axial Beer-Lambert falloff + near-camera soft fade
 * so light beams look genuinely atmospheric in night, rain, and fog with zero hard edges.
 */
export function createVolumetricLightCone(
  optsOrColor:
    | {
        color: number;
        length: number;
        startRadius: number;
        endRadius: number;
        opacity: number;
        axis?: 'negZ' | 'negY';
      }
    | number,
  lengthArg = 24,
  endRadiusArg = 3.4
): VolumetricLightConeHandle {
  const opts =
    typeof optsOrColor === 'number'
      ? {
          color: optsOrColor,
          length: lengthArg,
          startRadius: 0.14,
          endRadius: endRadiusArg,
          opacity: 0.32,
          axis: 'negZ' as const
        }
      : optsOrColor;

  const geo = new THREE.CylinderGeometry(opts.startRadius, opts.endRadius, opts.length, 24, 1, true);
  // Shift cylinder so apex sits at origin (0,0,0) and extends along -Z (headlights) or -Y (streetlamps)
  if ((opts.axis ?? 'negZ') === 'negZ') {
    geo.translate(0, -opts.length * 0.5, 0);
    geo.rotateX(Math.PI * 0.5);
  } else {
    geo.translate(0, -opts.length * 0.5, 0);
  }

  const uColor = { value: new THREE.Color(opts.color) };
  const uOpacity = { value: opts.opacity };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor,
      uOpacity
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vNormalView = normalize( normalMatrix * normal );
        vec4 mvPos = modelViewMatrix * vec4( position, 1.0 );
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        if ( uOpacity <= 0.002 ) discard;
        float camDist = length( vViewPos );
        vec3 viewDir = camDist > 1e-4 ? vViewPos / camDist : vec3( 0.0, 0.0, 1.0 );
        // Grazing Fresnel fade: brightest through the core of the cone, zero at silhouette edges
        float ndv = abs( dot( normalize( vNormalView ), viewDir ) );
        float edgeSoft = pow( clamp( ndv, 0.0, 1.0 ), 1.95 );
        // vUv.y = 1.0 at lens source, 0.0 at far end of beam
        float distT = 1.0 - clamp( vUv.y, 0.0, 1.0 );
        float axialFade = smoothstep( 0.0, 0.07, distT ) * exp( -distT * 2.45 ) * ( 1.0 - smoothstep( 0.78, 1.0, distT ) );
        float nearCamFade = smoothstep( 0.65, 2.8, camDist ) * ( 1.0 - smoothstep( 120.0, 230.0, camDist ) );
        float alpha = uOpacity * edgeSoft * axialFade * nearCamFade;
        if ( alpha <= 0.0015 ) discard;
        gl_FragColor = vec4( uColor * alpha, alpha );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 6;
  mesh.frustumCulled = true;

  const setIntensity = (v: number) => {
    uOpacity.value = Math.max(0, v);
    mesh.visible = v > 0.003;
  };

  return {
    mesh,
    setIntensity,
    setOpacity: setIntensity,
    setColor: (hex: number) => {
      uColor.value.setHex(hex);
    },
    dispose: () => {
      geo.dispose();
      mat.dispose();
    }
  };
}

/**
 * Instanced Volumetric Streetlamp Light Cones — renders 100+ atmospheric streetlamp cones
 * in a SINGLE WebGL draw call with zero per-frame CPU overhead.
 */
export function createInstancedStreetlampCones(
  transforms: Array<THREE.Matrix4 | THREE.Vector3>,
  colorHex = 0xffe4b8,
  length = 8.4,
  bottomRadius = 3.6,
  topRadius = 0.28
): { mesh: THREE.InstancedMesh; setOpacity: (v: number) => void; dispose: () => void } {
  const geo = new THREE.CylinderGeometry(topRadius, bottomRadius, length, 18, 1, true);
  geo.translate(0, -length * 0.5, 0);

  const uColor = { value: new THREE.Color(colorHex) };
  const uOpacity = { value: 0.0 };

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor,
      uOpacity
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vUv = uv;
        vec3 instNorm = mat3( instanceMatrix ) * normal;
        vNormalView = normalize( normalMatrix * instNorm );
        vec4 mvPos = modelViewMatrix * instanceMatrix * vec4( position, 1.0 );
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        if ( uOpacity <= 0.002 ) discard;
        float camDist = length( vViewPos );
        if ( camDist > 210.0 ) discard;
        vec3 viewDir = camDist > 1e-4 ? vViewPos / camDist : vec3( 0.0, 0.0, 1.0 );
        float ndv = abs( dot( normalize( vNormalView ), viewDir ) );
        float edgeSoft = pow( clamp( ndv, 0.0, 1.0 ), 1.85 );
        float distT = 1.0 - clamp( vUv.y, 0.0, 1.0 );
        float axialFade = smoothstep( 0.0, 0.08, distT ) * exp( -distT * 2.1 ) * ( 1.0 - smoothstep( 0.78, 1.0, distT ) );
        float distFade = smoothstep( 1.4, 4.5, camDist ) * ( 1.0 - smoothstep( 115.0, 205.0, camDist ) );
        float alpha = uOpacity * edgeSoft * axialFade * distFade;
        if ( alpha <= 0.0015 ) discard;
        gl_FragColor = vec4( uColor * alpha, alpha );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });

  const count = Math.max(1, transforms.length);
  const inst = new THREE.InstancedMesh(geo, mat, count);
  inst.count = transforms.length;
  const tmpM = new THREE.Matrix4();
  for (let i = 0; i < transforms.length; i++) {
    const item = transforms[i];
    if ((item as THREE.Matrix4).isMatrix4) {
      inst.setMatrixAt(i, item as THREE.Matrix4);
    } else {
      const v = item as THREE.Vector3;
      tmpM.makeTranslation(v.x, v.y, v.z);
      inst.setMatrixAt(i, tmpM);
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  inst.frustumCulled = false;
  inst.renderOrder = 5;
  inst.visible = false;

  return {
    mesh: inst,
    setOpacity: (v: number) => {
      uOpacity.value = Math.max(0, v);
      inst.visible = transforms.length > 0 && v > 0.003;
    },
    dispose: () => {
      geo.dispose();
      mat.dispose();
    }
  };
}

/**
 * GPU-Wrapped 3D Rain Streak Particle Field — renders up to 2,600 physical rain streaks
 * in a single draw call wrapped seamlessly around the active camera & slanted by vehicle
 * speed and crosswind, catching headlight & streetlight illumination.
 */
export class AtmosphericRainSystem {
  public readonly mesh: THREE.Mesh;
  public get points(): THREE.Mesh {
    return this.mesh;
  }
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly uTime = { value: 0 };
  private readonly uIntensity = { value: 0 };
  private readonly uCamPos = { value: new THREE.Vector3() };
  private readonly uWindOffset = { value: new THREE.Vector3(1.6, -24.0, 2.2) };
  private readonly uTint = { value: new THREE.Color(0xcbdcf2) };
  private readonly maxCount: number;
  private accumTime = 0;

  constructor(maxDrops = 2200) {
    this.maxCount = Math.max(200, Math.floor(maxDrops));
    const baseQuad = new THREE.PlaneGeometry(0.022, 0.82);

    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = baseQuad.index;
    this.geo.attributes.position = baseQuad.attributes.position;
    this.geo.attributes.uv = baseQuad.attributes.uv;

    const seeds = new Float32Array(this.maxCount * 4);
    for (let i = 0; i < this.maxCount; i++) {
      // Deterministic Halton/hash distribution across a 54m x 26m x 54m volume around camera
      const h1 = ((Math.sin(i * 12.9898 + 1.23) * 43758.5453) % 1 + 1) % 1;
      const h2 = ((Math.sin(i * 78.233 + 4.56) * 29432.1357) % 1 + 1) % 1;
      const h3 = ((Math.sin(i * 39.425 + 7.89) * 19583.7531) % 1 + 1) % 1;
      const h4 = ((Math.sin(i * 93.173 + 2.41) * 61423.9137) % 1 + 1) % 1;
      seeds[i * 4] = h1;
      seeds[i * 4 + 1] = h2;
      seeds[i * 4 + 2] = h3;
      seeds[i * 4 + 3] = 0.72 + h4 * 0.56; // speed & length variance
    }
    this.geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    this.geo.instanceCount = this.maxCount;
    baseQuad.dispose();

    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: this.uTime,
        uIntensity: this.uIntensity,
        uCamPos: this.uCamPos,
        uWindOffset: this.uWindOffset,
        uTint: this.uTint
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime;
        uniform float uIntensity;
        uniform vec3 uCamPos;
        uniform vec3 uWindOffset;
        varying vec2 vUv;
        varying float vAlpha;

        void main() {
          vUv = uv;
          float boxW = 48.0;
          float boxH = 24.0;
          float fallSpeed = 23.0 * aSeed.w;
          vec3 rel;
          rel.x = fract( aSeed.x + ( uTime * uWindOffset.x ) / boxW - uCamPos.x / boxW ) * boxW - boxW * 0.5;
          rel.y = fract( aSeed.y - ( uTime * fallSpeed ) / boxH - uCamPos.y / boxH ) * boxH - 4.0;
          rel.z = fract( aSeed.z + ( uTime * uWindOffset.z ) / boxW - uCamPos.z / boxW ) * boxW - boxW * 0.5;

          vec3 worldCenter = uCamPos + rel;
          vec3 toCam = uCamPos - worldCenter;
          float dist = length( toCam );

          // Velocity-aligned billboarded rain streak
          vec3 velDir = normalize( vec3( uWindOffset.x, -fallSpeed, uWindOffset.z ) );
          vec3 rightDir = normalize( cross( toCam, velDir ) + vec3( 1e-4, 0.0, 0.0 ) );
          float streakLen = ( 0.68 + min( 1.25, length( uWindOffset.xz ) * 0.035 ) ) * aSeed.w;

          vec3 worldPos = worldCenter + rightDir * ( position.x * 1.1 ) + velDir * ( position.y * streakLen );
          float nearFade = smoothstep( 1.3, 3.8, dist );
          float farFade = 1.0 - smoothstep( 16.0, 27.0, dist );
          // Brighter forward scatter right inside the player's headlight cone ahead of camera
          float hlBoost = 1.0 + 1.15 * ( 1.0 - smoothstep( 2.0, 15.0, dist ) );
          vAlpha = uIntensity * nearFade * farFade * hlBoost * 0.24;

          gl_Position = projectionMatrix * viewMatrix * vec4( worldPos, 1.0 );
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTint;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          if ( vAlpha <= 0.002 ) discard;
          float edgeX = 1.0 - abs( vUv.x * 2.0 - 1.0 );
          float edgeY = sin( clamp( vUv.y, 0.0, 1.0 ) * 3.14159265 );
          float a = vAlpha * edgeX * pow( max( edgeY, 0.0001 ), 0.85 );
          if ( a <= 0.002 ) discard;
          gl_FragColor = vec4( uTint * a, a );
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `
    });

    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
    this.mesh.visible = false;
  }

  public setDensityScale(scale: number): void {
    const count = Math.max(0, Math.min(this.maxCount, Math.round(this.maxCount * scale)));
    this.geo.instanceCount = count;
  }

  public update(
    dtOrTimeSec: number,
    camPosOrIntensity: THREE.Vector3 | number,
    carVelOrCamPos: THREE.Vector3,
    intensityOrVelX: number,
    carFwdVelZ = 0,
    isNight = true
  ): void {
    if (typeof camPosOrIntensity !== 'number') {
      // 4-arg convenience form: update(dtSec, cameraPos, carVelVec3, intensity)
      const dt = Math.max(0, Math.min(0.1, dtOrTimeSec));
      this.accumTime += dt;
      const clamped = THREE.MathUtils.clamp(intensityOrVelX, 0, 1);
      this.uIntensity.value = clamped;
      this.mesh.visible = clamped > 0.01 && this.geo.instanceCount > 0;
      if (!this.mesh.visible) return;

      this.uTime.value = this.accumTime;
      this.uCamPos.value.copy(camPosOrIntensity);
      this.uWindOffset.value.set(
        1.5 - carVelOrCamPos.x * 0.24,
        -24.0,
        2.0 - carVelOrCamPos.z * 0.24
      );
      this.uTint.value.setHex(0xd4e8ff);
      return;
    }

    const clamped = THREE.MathUtils.clamp(camPosOrIntensity, 0, 1);
    this.uIntensity.value = clamped;
    this.mesh.visible = clamped > 0.01 && this.geo.instanceCount > 0;
    if (!this.mesh.visible) return;

    this.uTime.value = dtOrTimeSec;
    this.uCamPos.value.copy(carVelOrCamPos);
    this.uWindOffset.value.set(
      1.5 - intensityOrVelX * 0.24,
      -24.0,
      2.0 - carFwdVelZ * 0.24
    );
    this.uTint.value.setHex(isNight ? 0xd8ecff : 0xc2d4e8);
  }

  public dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
