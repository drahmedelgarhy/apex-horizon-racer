/**
 * APEX HORIZON v7 — Unified Cross-Platform Input Abstraction Layer.
 *
 * Unifies Keyboard, Gamepad / Racing Wheel & Pedals, Mobile Touch Buttons,
 * Interactive Virtual Steering Wheel (-135°..+135°), and Mobile Tilt Steering
 * (DeviceOrientationEvent) into a single deterministic, frame-rate-independent
 * input snapshot with zero command accumulation on rapid key presses.
 */

import type { DriverSettings, MobileSteerMode } from './driverProfile';

export type ActiveInputSource = 'keyboard' | 'gamepad' | 'touch_buttons' | 'touch_wheel' | 'tilt';

export interface UnifiedInputFrame {
  throttle: number;      // 0..1
  brake: number;         // 0..1
  steer: number;         // -1..1 (+1 = right, -1 = left)
  handbrake: boolean;
  nitro: boolean;
  shiftUp: boolean;      // single-edge trigger consumed once
  shiftDown: boolean;    // single-edge trigger consumed once
  source: ActiveInputSource;
  virtualWheelDeg: number; // -135..+135 for mobile virtual wheel visual rotation
}

export interface SyntheticGamepadState {
  connected: boolean;
  steerAxis: number;     // -1..1
  throttle: number;      // 0..1
  brake: number;         // 0..1
  handbrake?: boolean;
  nitro?: boolean;
  shiftUp?: boolean;
  shiftDown?: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function applyDeadzoneAndCurve(raw: number, deadzone: number, sensitivity: number): number {
  const abs = Math.abs(raw);
  if (abs <= deadzone) return 0;
  const norm = clamp((abs - deadzone) / Math.max(1e-4, 1 - deadzone), 0, 1);
  // Sensitivity 1.0 = linear; <1.0 = finer center precision; >1.0 = quicker initial authority
  const exp = clamp(1.0 / Math.max(0.4, sensitivity), 0.55, 1.85);
  return Math.sign(raw) * Math.pow(norm, exp);
}

function applyPedalCurve(raw: number, sensitivity: number): number {
  const x = clamp(raw, 0, 1);
  if (x <= 0.01) return 0;
  const exp = clamp(1.0 / Math.max(0.4, sensitivity), 0.55, 1.75);
  return clamp(Math.pow(x, exp), 0, 1);
}

export class UnifiedInputManager {
  private readonly keys = new Set<string>();
  private touchButtons = {
    left: false,
    right: false,
    gas: false,
    brake: false,
    nitro: false,
    drift: false
  };

  private virtualWheelSteer = 0; // -1..1
  private virtualWheelActive = false;
  private tiltRawDeg = 0;
  private tiltFilteredSteer = 0;
  private tiltAvailable = false;

  private pendingShiftUp = false;
  private pendingShiftDown = false;
  private prevPadShiftUp = false;
  private prevPadShiftDown = false;

  private lastSource: ActiveInputSource = 'keyboard';
  private syntheticPad: SyntheticGamepadState | null = null;

  // Calibration settings
  private steerSensitivity = 1.0;
  private steerDeadzone = 0.03;
  private throttleSensitivity = 1.0;
  private brakeSensitivity = 1.0;
  private controllerDeadzone = 0.07;
  private mobileSteerMode: MobileSteerMode = 'buttons';

  constructor() {
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('deviceorientation', this.onDeviceOrientation, { passive: true });
  }

  public dispose(): void {
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('deviceorientation', this.onDeviceOrientation);
    this.keys.clear();
  }

  public applySettings(s: DriverSettings): void {
    this.steerSensitivity = clamp(s.steerSensitivity, 0.6, 1.5);
    this.steerDeadzone = clamp(s.steerDeadzone, 0.0, 0.20);
    this.throttleSensitivity = clamp(s.throttleSensitivity, 0.6, 1.5);
    this.brakeSensitivity = clamp(s.brakeSensitivity, 0.6, 1.5);
    this.controllerDeadzone = clamp(s.controllerDeadzone, 0.02, 0.25);
    this.mobileSteerMode = s.mobileSteerMode;
  }

  public handleKeyDown(code: string, repeat = false): void {
    this.keys.add(code);
    this.lastSource = 'keyboard';
    if (!repeat) {
      if (code === 'KeyE' || code === 'Period') {
        this.pendingShiftUp = true;
      } else if (code === 'KeyQ' || code === 'Comma') {
        this.pendingShiftDown = true;
      }
    }
  }

  public handleKeyUp(code: string): void {
    this.keys.delete(code);
  }

  public setTouchButton(
    key: 'left' | 'right' | 'gas' | 'brake' | 'nitro' | 'drift',
    down: boolean
  ): void {
    this.touchButtons[key] = down;
    if (down && (key === 'left' || key === 'right')) {
      this.lastSource = 'touch_buttons';
    }
  }

  /** Set normalized virtual steering wheel angle (-1 = -135° left, +1 = +135° right) */
  public setVirtualWheelSteer(normSteer: number, active: boolean): void {
    this.virtualWheelActive = active;
    this.virtualWheelSteer = active ? clamp(normSteer, -1, 1) : 0;
    if (active) {
      this.lastSource = 'touch_wheel';
    }
  }

  /** Set tilt roll angle in degrees (-35°..+35° landscape tilt; also callable from QA tests) */
  public setTiltAngleDeg(deg: number): void {
    this.tiltAvailable = true;
    this.tiltRawDeg = clamp(deg, -45, 45);
    if (this.mobileSteerMode === 'tilt') {
      this.lastSource = 'tilt';
    }
  }

  public requestManualShift(dir: 1 | -1): void {
    if (dir > 0) this.pendingShiftUp = true;
    else this.pendingShiftDown = true;
  }

  /** QA & automated verification hook for deterministic controller/steering-wheel testing */
  public setSyntheticGamepad(state: SyntheticGamepadState | null): void {
    this.syntheticPad = state;
    if (state?.connected) {
      this.lastSource = 'gamepad';
    }
  }

  private onBlur = (): void => {
    this.keys.clear();
    this.touchButtons = {
      left: false,
      right: false,
      gas: false,
      brake: false,
      nitro: false,
      drift: false
    };
    this.virtualWheelActive = false;
    this.virtualWheelSteer = 0;
  };

  private onDeviceOrientation = (e: DeviceOrientationEvent): void => {
    if (this.mobileSteerMode !== 'tilt') return;
    // In landscape orientation beta represents left/right device tilt; in portrait gamma does
    const isLandscape = window.innerWidth >= window.innerHeight;
    const rawTilt = isLandscape ? (e.beta ?? 0) : (e.gamma ?? 0);
    if (Number.isFinite(rawTilt)) {
      this.tiltAvailable = true;
      this.tiltRawDeg = clamp(rawTilt, -45, 45);
    }
  };

  /**
   * Sample unified input state at dt (frame-rate independent).
   */
  public sample(dt: number, autoTouchThrottle = false): UnifiedInputFrame {
    const safeDt = clamp(dt, 0.001, 0.1);

    // 1. Keyboard baseline
    const kbThrottle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const kbBrake = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const kbLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const kbRight = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    const kbSteer = (kbRight ? 1 : 0) - (kbLeft ? 1 : 0);
    const kbNitro = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const kbHb = this.keys.has('Space');

    let rawThrottle = kbThrottle;
    let rawBrake = kbBrake;
    let rawSteer = kbSteer;
    let nitro = kbNitro;
    let handbrake = kbHb;
    let source: ActiveInputSource = this.lastSource;

    if (kbThrottle > 0 || kbBrake > 0 || kbSteer !== 0 || kbHb || kbNitro) {
      source = 'keyboard';
    }

    // 2. Touch pedals & buttons / Virtual Wheel / Tilt
    if (this.touchButtons.gas) rawThrottle = Math.max(rawThrottle, 1);
    if (this.touchButtons.brake) rawBrake = Math.max(rawBrake, 1);
    if (this.touchButtons.nitro) nitro = true;
    if (this.touchButtons.drift) handbrake = true;

    const isCoarseTouch = window.matchMedia('(pointer: coarse)').matches;
    if (autoTouchThrottle && isCoarseTouch && rawBrake === 0 && !this.touchButtons.gas) {
      // Optional mobile comfort auto-gas only when no dedicated gas pedal is held & brake is off
      // (Dedicated GAS pedal is also provided on HUD so mobile players have full throttle control!)
    }

    if (this.virtualWheelActive || (this.mobileSteerMode === 'wheel' && Math.abs(this.virtualWheelSteer) > 0.005)) {
      if (!this.virtualWheelActive) {
        // Smooth dt-independent self-centering of virtual wheel graphic when finger lifts
        this.virtualWheelSteer *= Math.exp(-12 * safeDt);
        if (Math.abs(this.virtualWheelSteer) < 0.008) this.virtualWheelSteer = 0;
      }
      if (Math.abs(this.virtualWheelSteer) > Math.abs(rawSteer)) {
        rawSteer = applyDeadzoneAndCurve(this.virtualWheelSteer, this.steerDeadzone, this.steerSensitivity);
        source = 'touch_wheel';
      }
    } else if (this.mobileSteerMode === 'tilt' && this.tiltAvailable && rawSteer === 0) {
      const targetTilt = clamp(this.tiltRawDeg / 28, -1, 1);
      const alpha = 1 - Math.exp(-14 * safeDt);
      this.tiltFilteredSteer += (targetTilt - this.tiltFilteredSteer) * alpha;
      rawSteer = applyDeadzoneAndCurve(this.tiltFilteredSteer, Math.max(0.04, this.steerDeadzone), this.steerSensitivity);
      source = 'tilt';
    } else if (this.touchButtons.left || this.touchButtons.right) {
      rawSteer = (this.touchButtons.right ? 1 : 0) - (this.touchButtons.left ? 1 : 0);
      rawSteer = clamp(rawSteer * this.steerSensitivity, -1, 1);
      source = 'touch_buttons';
    } else if (rawSteer !== 0) {
      // Keyboard digital steer respects sensitivity ceiling cleanly without exceeding [-1, 1]
      rawSteer = clamp(rawSteer * clamp(this.steerSensitivity, 0.72, 1.25), -1, 1);
    }

    // 3. Hardware Gamepad / Steering Wheel & Pedals (or Synthetic QA Controller)
    let padShiftUpNow = false;
    let padShiftDownNow = false;

    if (this.syntheticPad && this.syntheticPad.connected) {
      const sp = this.syntheticPad;
      const pSteer = applyDeadzoneAndCurve(sp.steerAxis, this.controllerDeadzone, this.steerSensitivity);
      if (Math.abs(pSteer) > 0.001 || sp.throttle > 0.01 || sp.brake > 0.01) {
        rawSteer = pSteer;
        rawThrottle = Math.max(rawThrottle, sp.throttle);
        rawBrake = Math.max(rawBrake, sp.brake);
        source = 'gamepad';
      }
      if (sp.handbrake) handbrake = true;
      if (sp.nitro) nitro = true;
      padShiftUpNow = Boolean(sp.shiftUp);
      padShiftDownNow = Boolean(sp.shiftDown);
    } else {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const gp = pads.find((p) => p && p.connected);
      if (gp) {
        const ax0 = gp.axes[0] ?? 0;
        const pSteer = applyDeadzoneAndCurve(ax0, this.controllerDeadzone, this.steerSensitivity);
        if (Math.abs(pSteer) > 0.001) {
          rawSteer = pSteer;
          source = 'gamepad';
        }
        const rt = gp.buttons[7]?.value ?? 0;
        const lt = gp.buttons[6]?.value ?? 0;
        if (rt > 0.04) {
          rawThrottle = Math.max(rawThrottle, rt);
          source = 'gamepad';
        }
        if (lt > 0.04) {
          rawBrake = Math.max(rawBrake, lt);
          source = 'gamepad';
        }
        if (gp.buttons[0]?.pressed) nitro = true;
        if (gp.buttons[1]?.pressed) handbrake = true;
        padShiftUpNow = Boolean(gp.buttons[5]?.pressed);   // RB / R1 upshift paddle
        padShiftDownNow = Boolean(gp.buttons[4]?.pressed); // LB / L1 downshift paddle
      }
    }

    if (padShiftUpNow && !this.prevPadShiftUp) this.pendingShiftUp = true;
    if (padShiftDownNow && !this.prevPadShiftDown) this.pendingShiftDown = true;
    this.prevPadShiftUp = padShiftUpNow;
    this.prevPadShiftDown = padShiftDownNow;

    const shiftUp = this.pendingShiftUp;
    const shiftDown = this.pendingShiftDown;
    this.pendingShiftUp = false;
    this.pendingShiftDown = false;

    this.lastSource = source;

    const finalThrottle = applyPedalCurve(rawThrottle, this.throttleSensitivity);
    const finalBrake = applyPedalCurve(rawBrake, this.brakeSensitivity);
    const finalSteer = clamp(rawSteer, -1, 1);

    const virtualWheelDeg =
      source === 'touch_wheel'
        ? this.virtualWheelSteer * 135
        : finalSteer * 115;

    return {
      throttle: finalThrottle,
      brake: finalBrake,
      steer: finalSteer,
      handbrake,
      nitro,
      shiftUp,
      shiftDown,
      source,
      virtualWheelDeg
    };
  }
}
