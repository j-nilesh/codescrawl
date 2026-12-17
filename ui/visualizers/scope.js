import { onsetMark, paletteShade } from "../engine/signals.js";

const LANES = 4;
const N = 240;

function groupsOf(signals) {
  const active = [];
  for (const session of signals.sessions) {
    if (session.active || session.lastOnsetAge < 2.4) active.push(session);
  }
  if (active.length === 0 && signals.sessions.length) active.push(signals.sessions[0]);
  const groups = [[], [], [], []];
  if (active.length <= LANES) {
    for (let i = 0; i < active.length; i += 1) groups[i].push(active[i]);
    return { groups, count: Math.max(1, active.length) };
  }
  for (let i = 0; i < LANES - 1; i += 1) groups[i].push(active[i]);
  for (let i = LANES - 1; i < active.length; i += 1) groups[LANES - 1].push(active[i]);
  return { groups, count: LANES };
}

function sampleGroup(group, signals) {
  if (!group.length) return 0;
  let value = 0;
  for (const session of group) {
    value = Math.max(value, session.level * 0.22 + session.rate * 0.7 + session.activity * 0.35);
    value += onsetMark(session.lastKind, session.lastOnsetAge);
    if (!signals.reducedMotion && session.rate > 0.02) {
      value += Math.sin(signals.time * (14 + session.rate * 46) + session.lane) * session.rate * 0.1;
    }
  }
  return value;
}

export default {
  id: "scope",
  name: "Scope",
  kind: "2d",
  supported() {
    return true;
  },
  init({ canvas }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.traces = Array.from({ length: LANES }, () => new Float32Array(N));
    this.cursors = new Int32Array(LANES);
  },
  update(signals) {
    this.signals = signals;
  },
  render(dt) {
    const { ctx, canvas, signals } = this;
    if (!ctx || !signals) return;
    const { groups, count } = groupsOf(signals);
    const idle = signals.activity < 0.05 && signals.sinceEvent > 6;
    const steps = Math.max(1, Math.min(8, Math.round((dt || 0.016) * 70)));
    const phase = signals.time % 5;
    const blip = !signals.reducedMotion && idle && phase > 2.4 && phase < 2.55 ? 0.05 : 0;
    for (let lane = 0; lane < count; lane += 1) {
      const sample = idle ? blip : sampleGroup(groups[lane], signals);
      for (let i = 0; i < steps; i += 1) {
        this.traces[lane][this.cursors[lane]] = sample;
        this.cursors[lane] = (this.cursors[lane] + 1) % N;
      }
    }
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = this.theme.palette[1];
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let g = 1; g < 4; g += 1) {
      const y = (g / 4) * h;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    for (let g = 1; g < 8; g += 1) {
      const x = (g / 8) * w;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    const band = h / (count + 0.4);
    for (let lane = 0; lane < count; lane += 1) {
      const mid = band * (lane + 0.7);
      const amp = band * 0.42;
      const session = groups[lane][0];
      const wash = idle ? 0.04 : 0.12 + (session ? session.activity : signals.activity) * 0.34;
      const kind = session ? session.lastKind : "idle";
      const washLane = kind === "edit" ? 2 : kind === "tool" ? 1 : session ? session.lane : lane;
      ctx.fillStyle = paletteShade(this.theme.palette, washLane);
      ctx.globalAlpha = wash;
      ctx.fillRect(0, mid - band * 0.48, w, band * 0.96);
      ctx.beginPath();
      ctx.moveTo(0, mid);
      for (let i = 0; i < N; i += 1) {
        const index = (this.cursors[lane] + i) % N;
        const x = (i / (N - 1)) * w;
        ctx.lineTo(x, mid - this.traces[lane][index] * amp);
      }
      ctx.lineTo(w, mid);
      ctx.closePath();
      ctx.globalAlpha = idle ? 0.05 : 0.28;
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < N; i += 1) {
        const index = (this.cursors[lane] + i) % N;
        const x = (i / (N - 1)) * w;
        const y = mid - this.traces[lane][index] * amp;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = paletteShade(this.theme.palette, groups[lane][0] ? groups[lane][0].lane : lane);
      ctx.globalAlpha = idle ? 0.4 : 0.95;
      ctx.lineWidth = Math.max(1.5, h / 320);
      ctx.stroke();
      const tip = this.traces[lane][(this.cursors[lane] + N - 1) % N];
      ctx.fillStyle = this.theme.palette[3];
      ctx.globalAlpha = idle ? 0.25 : 0.9;
      ctx.fillRect(w - 8, mid - tip * amp - 3, 6, 6);
    }
    ctx.globalAlpha = 1;
  },
  resize() {},
  setTheme(theme) {
    this.theme = theme;
  },
  dispose() {
    this.ctx = null;
  },
};
