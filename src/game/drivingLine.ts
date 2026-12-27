/**
 * APEX HORIZON v7 — Dynamic Physics-Based 3D Driving & Braking Line (1 Draw Call).
 *
 * Computes real cornering speed limits v_limit = sqrt(mu * g / |curvature|) and kinematic
 * braking zones d_brake = (v^2 - v_limit^2) / (2 * a_brake) along the optimal racing apex line:
 * - Green: Full throttle safe
 * - Amber: Caution / partial throttle modulation
 * - Red: Active braking required before corner apex
 */

import * as THREE from 'three';
import type { BuiltTrack } from './trackBuilder';

const SEGMENTS = 72;
const SPACING_M = 2.6;
const CHEVRON_LEN = 1.45;
const CHEVRON_HALF_W = 0.42;
const LIFT_Y = 0.065;

export class DynamicDrivingLine {
  private readonly mesh: THREE.Mesh;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly material: THREE.MeshBasicMaterial;
  private enabled = false;

  private readonly _pCenter = new THREE.Vector3();
  private readonly _pTip = new THREE.Vector3();
  private readonly _pLeft = new THREE.Vector3();
  private readonly _pRight = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    // Each chevron = 2 triangles (6 vertices) forming a sleek forward arrow
    const vertCount = SEGMENTS * 6;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(colors, 3);
    this.colAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', this.colAttr);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 50000);

    this.material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 4;
    scene.add(this.mesh);
  }

  public setEnabled(on: boolean): void {
    this.enabled = on;
    this.mesh.visible = on;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.material.dispose();
  }

  public update(
    track: BuiltTrack,
    playerS: number,
    speedMs: number,
    tireMu = 1.25
  ): void {
    if (!this.enabled) {
      if (this.mesh.visible) this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;

    const posArr = this.posAttr.array as Float32Array;
    const colArr = this.colAttr.array as Float32Array;
    const decelCap = Math.max(8.5, tireMu * 9.2); // realistic dry/wet braking decel m/s^2

    for (let i = 0; i < SEGMENTS; i++) {
      const distAhead = 4.5 + i * SPACING_M;
      const rawS = playerS + distAhead;
      const s = track.isClosedLoop
        ? ((rawS % track.totalLength) + track.totalLength) % track.totalLength
        : Math.min(track.totalLength - 6, rawS);

      const q = track.queryTrack(s, 0);
      const qAhead = track.queryTrack(
        track.isClosedLoop ? (s + 26) % track.totalLength : Math.min(track.totalLength - 4, s + 26),
        0
      );

      // Optimal out-in-out racing line offset (clipped safely inside asphalt lane!)
      const maxApexD = Math.max(1.2, q.width * 0.34);
      const apexD = THREE.MathUtils.clamp(q.curvature * 480, -maxApexD, maxApexD);

      const surfMu = q.surface === 'wet_asphalt' ? tireMu * 0.74 : tireMu;
      const effCurv = Math.max(Math.abs(q.curvature), Math.abs(qAhead.curvature) * 0.92);
      const cornerSpeedLim =
        effCurv > 0.0012 ? Math.sqrt((surfMu * 9.81 * 1.12) / effCurv) : 140;

      // Kinematic braking distance required from player's current speed down to cornerSpeedLim
      const speedAtPointEst = Math.max(cornerSpeedLim * 0.7, speedMs - distAhead * 0.06);
      const reqBrakeDist =
        speedMs > cornerSpeedLim
          ? (speedMs * speedMs - cornerSpeedLim * cornerSpeedLim) / (2 * decelCap)
          : 0;

      let r = 0.14;
      let g = 0.86;
      let b = 0.42; // Green accelerate
      if (reqBrakeDist >= distAhead * 0.82 && speedMs > cornerSpeedLim + 2.5) {
        // Red braking zone
        r = 0.96;
        g = 0.22;
        b = 0.24;
      } else if (reqBrakeDist >= distAhead * 0.48 || speedAtPointEst > cornerSpeedLim * 0.90) {
        // Amber caution / lift zone
        r = 0.98;
        g = 0.76;
        b = 0.14;
      }

      this._pCenter
        .copy(q.pos)
        .addScaledVector(q.right, apexD)
        .addScaledVector(q.up, LIFT_Y);

      this._pTip.copy(this._pCenter).addScaledVector(q.tangent, CHEVRON_LEN * 0.65);
      this._pLeft
        .copy(this._pCenter)
        .addScaledVector(q.tangent, -CHEVRON_LEN * 0.45)
        .addScaledVector(q.right, -CHEVRON_HALF_W);
      this._pRight
        .copy(this._pCenter)
        .addScaledVector(q.tangent, -CHEVRON_LEN * 0.45)
        .addScaledVector(q.right, CHEVRON_HALF_W);
      const tailMidX = this._pCenter.x - q.tangent.x * (CHEVRON_LEN * 0.14);
      const tailMidY = this._pCenter.y - q.tangent.y * (CHEVRON_LEN * 0.14);
      const tailMidZ = this._pCenter.z - q.tangent.z * (CHEVRON_LEN * 0.14);

      const base = i * 18;
      // Left chevron wing triangle (Tip, Left, TailMid)
      posArr[base + 0] = this._pTip.x;
      posArr[base + 1] = this._pTip.y;
      posArr[base + 2] = this._pTip.z;
      posArr[base + 3] = this._pLeft.x;
      posArr[base + 4] = this._pLeft.y;
      posArr[base + 5] = this._pLeft.z;
      posArr[base + 6] = tailMidX;
      posArr[base + 7] = tailMidY;
      posArr[base + 8] = tailMidZ;

      // Right chevron wing triangle (Tip, TailMid, Right)
      posArr[base + 9] = this._pTip.x;
      posArr[base + 10] = this._pTip.y;
      posArr[base + 11] = this._pTip.z;
      posArr[base + 12] = tailMidX;
      posArr[base + 13] = tailMidY;
      posArr[base + 14] = tailMidZ;
      posArr[base + 15] = this._pRight.x;
      posArr[base + 16] = this._pRight.y;
      posArr[base + 17] = this._pRight.z;

      // Fade far markers softly into distance
      const fade = 1.0 - (i / SEGMENTS) * 0.55;
      for (let v = 0; v < 6; v++) {
        colArr[base + v * 3 + 0] = r * fade;
        colArr[base + v * 3 + 1] = g * fade;
        colArr[base + v * 3 + 2] = b * fade;
      }
    }

    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }
}
