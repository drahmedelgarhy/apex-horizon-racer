/**
 * APEX HORIZON v7 — Live Vehicle Dynamics Debug Telemetry & Oscilloscope Overlay.
 *
 * Displays real-time physical telemetry directly from the 120Hz Simcade physics solver:
 * - Speed, RPM, Gear, Feel Profile (Comfort / Sport / Pro), Drivetrain (RWD / FWD / AWD)
 * - Steer Input (-1..+1) vs Actual Front Wheel Angle (deg) vs Speed-Sensitive Max Lock
 * - Yaw Rate (deg/s), Sideslip Angle β (deg), Longitudinal G, Lateral G
 * - Throttle, Brake, Handbrake, Active Stability State (GRIP / SLIP / DRIFT / ESC / TCS / ABS)
 * - 4-Wheel Tire Friction Circle Utilization %, Slip Ratio, Normal Load (N), Suspension Travel (mm)
 * - 160-frame rolling 2D Canvas Oscilloscope plotting Steer Input, Actual Wheel Angle, Yaw Rate & Slip β
 */

import type { VehicleStepOutput } from './vehiclePhysics';

const HISTORY_LEN = 160;

export class DebugTelemetryOverlay {
  private readonly root: HTMLDivElement;
  private readonly statsEl: HTMLDivElement;
  private readonly wheelsEl: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private visible = false;

  private readonly histSteerIn = new Float32Array(HISTORY_LEN);
  private readonly histWheelDeg = new Float32Array(HISTORY_LEN);
  private readonly histYawRate = new Float32Array(HISTORY_LEN);
  private readonly histSlipDeg = new Float32Array(HISTORY_LEN);
  private head = 0;
  private count = 0;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'apex-debug-telemetry';
    this.root.style.cssText = [
      'position:fixed',
      'top:58px',
      'left:14px',
      'z-index:28',
      'width:316px',
      'padding:9px 11px',
      'border-radius:13px',
      'background:rgba(7, 11, 20, 0.86)',
      'border:1px solid rgba(232, 198, 134, 0.38)',
      'backdrop-filter:blur(10px)',
      'color:#e2e8f0',
      'font-family:"Chakra Petch", monospace',
      'font-size:10.5px',
      'line-height:1.35',
      'direction:ltr',
      'text-align:left',
      'pointer-events:none',
      'display:none',
      'box-shadow:0 12px 28px rgba(0,0,0,0.45)'
    ].join(';');

    const title = document.createElement('div');
    title.style.cssText =
      'display:flex;justify-content:space-between;align-items:center;font-weight:700;color:#e8c686;margin-bottom:5px;border-bottom:1px solid rgba(255,255,255,0.12);padding-bottom:3px;';
    title.innerHTML = '<span>APEX SIMCADE TELEMETRY v7</span><span style="color:#94a3b8;font-size:9.5px;">[T] TOGGLE</span>';
    this.root.appendChild(title);

    this.statsEl = document.createElement('div');
    this.root.appendChild(this.statsEl);

    this.wheelsEl = document.createElement('div');
    this.wheelsEl.style.cssText =
      'display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:6px;padding-top:5px;border-top:1px solid rgba(255,255,255,0.1);';
    this.root.appendChild(this.wheelsEl);

    this.canvas = document.createElement('canvas');
    this.canvas.width = 292;
    this.canvas.height = 76;
    this.canvas.style.cssText =
      'width:100%;height:76px;margin-top:6px;border-radius:7px;background:rgba(2,6,14,0.85);border:1px solid rgba(255,255,255,0.12);display:block;';
    this.root.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    const legend = document.createElement('div');
    legend.style.cssText =
      'display:flex;justify-content:space-between;font-size:9px;margin-top:3px;color:#94a3b8;';
    legend.innerHTML =
      '<span style="color:#38bdf8;">■ SteerIn</span>' +
      '<span style="color:#facc15;">■ Wheel°</span>' +
      '<span style="color:#4ade80;">■ Yaw°/s</span>' +
      '<span style="color:#fb7185;">■ Slip β°</span>';
    this.root.appendChild(legend);

    parent.appendChild(this.root);
  }

  public setVisible(v: boolean): void {
    this.visible = v;
    this.root.style.display = v ? 'block' : 'none';
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  public dispose(): void {
    this.root.remove();
  }

  public update(
    out: VehicleStepOutput,
    ctrl: { throttle: number; brake: number; steer: number; handbrake: boolean; source?: string }
  ): void {
    const steerIn = out.steerInputRaw ?? ctrl.steer;
    const wheelDeg = out.frontWheelAngleDeg ?? -(out.steerAngle * 180) / Math.PI;
    const maxLockDeg = out.maxSteerAngleDeg ?? 30;
    const yawDegS = out.yawRateDegS ?? 0;
    const slipDeg = out.driftAngleDeg ?? 0;
    const longG = out.longitudinalG ?? 0;
    const latG = out.lateralG ?? 0;
    const stab = out.stabilityState ?? (out.isDrifting ? 'CONTROLLED_DRIFT' : 'GRIP');
    const profile = (out.feelProfile ?? 'sport').toUpperCase();
    const dtType = out.drivetrain ?? 'AWD';

    // Always record rolling history even when hidden so pressing T shows immediate trace
    this.histSteerIn[this.head] = steerIn;
    this.histWheelDeg[this.head] = wheelDeg;
    this.histYawRate[this.head] = yawDegS;
    this.histSlipDeg[this.head] = slipDeg;
    this.head = (this.head + 1) % HISTORY_LEN;
    if (this.count < HISTORY_LEN) this.count++;

    if (!this.visible) return;

    const stabColor =
      stab === 'ESC_INTERVENING'
        ? '#f59e0b'
        : stab === 'CONTROLLED_DRIFT'
        ? '#fb7185'
        : stab === 'PROGRESSIVE_SLIP'
        ? '#facc15'
        : '#4ade80';

    this.statsEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;">
        <span>PROFILE: <b style="color:#e8c686">${profile}</b> · <b>${dtType}</b></span>
        <span style="color:${stabColor};font-weight:700;">${stab}</span>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:2px 8px;margin-top:3px;">
        <span>SPD: <b>${Math.round(out.speedKmh)}</b> km/h (${out.gearLabel})</span>
        <span>RPM: <b>${Math.round(out.rpm)}</b></span>
        <span>STEER IN: <b>${steerIn >= 0 ? '+' : ''}${steerIn.toFixed(2)}</b> (${ctrl.source ?? 'kb'})</span>
        <span>WHEEL: <b>${wheelDeg >= 0 ? '+' : ''}${wheelDeg.toFixed(1)}°</b> / ${maxLockDeg.toFixed(1)}°</span>
        <span>YAW RATE: <b>${yawDegS >= 0 ? '+' : ''}${yawDegS.toFixed(1)}°/s</b></span>
        <span>SLIP β: <b>${slipDeg >= 0 ? '+' : ''}${slipDeg.toFixed(1)}°</b></span>
        <span>LONG G: <b>${longG >= 0 ? '+' : ''}${longG.toFixed(2)}G</b></span>
        <span>LAT G: <b>${latG >= 0 ? '+' : ''}${latG.toFixed(2)}G</b></span>
        <span>THR/BRK: <b>${Math.round(ctrl.throttle * 100)}%</b> / <b style="color:#f87171">${Math.round(ctrl.brake * 100)}%</b></span>
        <span>HB / ASSISTS: <b>${ctrl.handbrake ? 'ON' : 'OFF'}</b> · <b style="color:${out.absActive ? '#facc15' : '#64748b'}">ABS</b> <b style="color:${out.tcsActive ? '#38bdf8' : '#64748b'}">TCS</b> <b style="color:${out.escActive ? '#f59e0b' : '#64748b'}">ESC</b></span>
      </div>
    `;

    const labels = ['FL', 'FR', 'RL', 'RR'];
    const gripUtil = out.tireGripUtilization ?? [0, 0, 0, 0];
    const loadsN = out.wheelNormalLoadsN ?? [0, 0, 0, 0];
    const suspMm = out.suspensionTravelMm ?? [0, 0, 0, 0];

    let wheelsHtml = '';
    for (let i = 0; i < 4; i++) {
      const w = out.wheels[i];
      const utilPct = Math.min(130, Math.round((gripUtil[i] ?? 0) * 100));
      const barCol = utilPct > 98 ? '#fb7185' : utilPct > 80 ? '#facc15' : '#38bdf8';
      const travelMm = Math.round(suspMm[i] ?? w.compression * 1000);
      const fzKn = ((loadsN[i] ?? 3500) / 1000).toFixed(1);
      wheelsHtml += `
        <div style="background:rgba(255,255,255,0.04);padding:3px 5px;border-radius:6px;">
          <div style="display:flex;justify-content:space-between;font-size:9.5px;">
            <b>${labels[i]}</b>
            <span>${fzKn}kN · ${travelMm >= 0 ? '+' : ''}${travelMm}mm</span>
          </div>
          <div style="height:4px;background:rgba(255,255,255,0.12);border-radius:3px;overflow:hidden;margin:2px 0;">
            <div style="height:100%;width:${Math.min(100, utilPct)}%;background:${barCol};"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:9px;color:#94a3b8;">
            <span>Grip ${utilPct}%</span>
            <span>κ ${w.slipRatio.toFixed(2)}</span>
          </div>
        </div>
      `;
    }
    this.wheelsEl.innerHTML = wheelsHtml;

    this.drawOscilloscope();
  }

  private drawOscilloscope(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const midY = h * 0.5;

    ctx.clearRect(0, 0, w, h);

    // Center zero line & ±50% grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.25);
    ctx.lineTo(w, h * 0.25);
    ctx.moveTo(0, h * 0.75);
    ctx.lineTo(w, h * 0.75);
    ctx.stroke();

    if (this.count < 2) return;

    const plotSeries = (buf: Float32Array, scale: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      const startIdx = (this.head - this.count + HISTORY_LEN) % HISTORY_LEN;
      for (let i = 0; i < this.count; i++) {
        const idx = (startIdx + i) % HISTORY_LEN;
        const x = (i / (HISTORY_LEN - 1)) * w;
        const norm = Math.max(-1, Math.min(1, buf[idx] / scale));
        const y = midY - norm * (midY - 5);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    plotSeries(this.histSteerIn, 1.0, '#38bdf8');
    plotSeries(this.histWheelDeg, 30.0, '#facc15');
    plotSeries(this.histYawRate, 120.0, '#4ade80');
    plotSeries(this.histSlipDeg, 55.0, '#fb7185');
  }
}
