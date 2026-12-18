import { accentLevel } from "../engine/signals.js";

const BARS = 48;

export default {
  id: "spectrum",
  name: "Spectrum",
  kind: "2d",
  supported() {
    return true;
  },
  init({ canvas }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.levels = new Float32Array(BARS);
    this.peaks = new Float32Array(BARS);
    for (let i = 0; i < BARS; i += 1) {
      const warm = 0.22 + 0.12 * Math.sin(i * 0.45);
      this.levels[i] = warm;
      this.peaks[i] = warm + 0.04;
    }
  },
  update(signals) {
    this.signals = signals;
  },
  render(dt) {
    const { ctx, canvas, signals } = this;
    if (!ctx || !signals) return;
    const w = canvas.width;
    const h = canvas.height;
    const theme = this.theme;
    ctx.clearRect(0, 0, w, h);
    const gap = w / BARS;
    const activity = signals.activity ?? signals.energy;
    const tool = accentLevel(signals.onsets, "tool");
    const edit = accentLevel(signals.onsets, "edit");
    const think = accentLevel(signals.onsets, "thinking");
    const speed = signals.reducedMotion ? 0.35 : 1;
    const follow = 1 - Math.exp(-dt / 0.12);
    const sessions = signals.sessions || [];
    for (let i = 0; i < BARS; i += 1) {
      const wave =
        0.5 +
        0.28 * Math.sin(signals.time * 1.4 * speed + i * 0.45) +
        0.16 * Math.sin(signals.time * 0.7 * speed + i * 0.19) +
        0.08 * Math.sin(signals.time * 2.3 * speed - i * 0.31);
      const travel = tool * Math.exp(-(((i / BARS) - ((signals.time * 0.55 * speed) % 1)) ** 2) * 18);
      const target =
        0.16 +
        activity * (0.22 + 0.5 * wave) +
        think * 0.08 +
        travel * 0.28 +
        edit * (0.1 + 0.08 * Math.sin(signals.time * 8));
      this.levels[i] += (target - this.levels[i]) * follow;
      if (this.levels[i] > this.peaks[i]) this.peaks[i] = this.levels[i];
      this.peaks[i] += (this.levels[i] - this.peaks[i]) * (1 - Math.exp(-dt / 0.7));
      const baseline = h * 0.78;
      const maxBar = Math.max(4, baseline - 8);
      const bh = Math.min(this.levels[i] * h * 0.72, maxBar);
      const x = i * gap + gap * 0.15;
      const bw = gap * 0.7;
      const y = baseline - bh;
      const lane = sessions.length ? sessions[i % Math.min(sessions.length, 4)] : null;
      ctx.fillStyle = lane && sessions.length > 1 ? theme.palette[2 + (lane.lane % 2)] : theme.palette[2];
      ctx.globalAlpha = 0.92;
      ctx.fillRect(x, y, bw, bh);
      ctx.globalAlpha = 0.28;
      ctx.fillRect(x, baseline, bw, Math.min(bh * 0.45, h - baseline));
      ctx.globalAlpha = 1;
      ctx.fillStyle = theme.palette[3];
      const peakLift = edit * 6;
      const peakY = Math.max(2, baseline - Math.min(this.peaks[i] * h * 0.72, maxBar) - 3 - peakLift);
      ctx.fillRect(x, peakY, bw, 2 + edit * 1.5);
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
