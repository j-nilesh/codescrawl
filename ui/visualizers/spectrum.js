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
    this.levels = Array.from({ length: 48 }, () => 0.04);
    this.peaks = Array.from({ length: 48 }, () => 0.04);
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
    const n = this.levels.length;
    const gap = w / n;
    const energy = signals.energy;
    const pulse = signals.pulses.reduce((sum, item) => sum + item.strength * Math.exp(-item.age * 2.2), 0);
    for (let i = 0; i < n; i += 1) {
      const wave = 0.5 + 0.5 * Math.sin(signals.time * 1.4 + i * 0.45);
      const target = 0.05 + energy * (0.25 + 0.75 * wave) + pulse * (0.15 + (i % 5) * 0.03);
      this.levels[i] += (target - this.levels[i]) * (1 - Math.exp(-dt / 0.12));
      if (this.levels[i] > this.peaks[i]) this.peaks[i] = this.levels[i];
      this.peaks[i] += (this.levels[i] - this.peaks[i]) * (1 - Math.exp(-dt / 0.7));
      const baseline = h * 0.78;
      const maxBar = Math.max(4, baseline - 8);
      const bh = Math.min(this.levels[i] * h * 0.72, maxBar);
      const x = i * gap + gap * 0.15;
      const bw = gap * 0.7;
      const y = baseline - bh;
      ctx.fillStyle = theme.palette[2];
      ctx.globalAlpha = 0.9;
      ctx.fillRect(x, y, bw, bh);
      ctx.globalAlpha = 0.28;
      ctx.fillRect(x, baseline, bw, Math.min(bh * 0.45, h - baseline));
      ctx.globalAlpha = 1;
      ctx.fillStyle = theme.palette[3];
      const peakY = Math.max(2, baseline - Math.min(this.peaks[i] * h * 0.72, maxBar) - 3);
      ctx.fillRect(x, peakY, bw, 2);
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
