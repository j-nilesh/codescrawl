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
    this.points = Array.from({ length: 240 }, () => 0);
    this.cursor = 0;
  },
  update(signals) {
    this.signals = signals;
  },
  render(dt) {
    const { ctx, canvas, signals } = this;
    if (!ctx || !signals) return;
    const pulse = signals.pulses.reduce((sum, item) => sum + item.strength * Math.exp(-item.age * 3), 0);
    const sample =
      Math.sin(signals.time * (2 + signals.tokenRate * 0.02)) * (0.22 + signals.energy * 1.25) +
      Math.sin(signals.time * 7.5) * pulse * 0.2;
    const steps = Math.max(1, Math.round(dt * 90));
    for (let i = 0; i < steps; i += 1) {
      this.points[this.cursor] = sample;
      this.cursor = (this.cursor + 1) % this.points.length;
    }
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.beginPath();
    const mid = h * 0.55;
    for (let i = 0; i < this.points.length; i += 1) {
      const index = (this.cursor + i) % this.points.length;
      const x = (i / (this.points.length - 1)) * w;
      const y = mid - this.points[index] * h * 0.38;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = this.theme.palette[2];
    ctx.lineWidth = Math.max(2, canvas.height / 280);
    ctx.shadowColor = this.theme.glow;
    ctx.shadowBlur = 12;
    ctx.stroke();
    ctx.shadowBlur = 0;
  },
  resize() {},
  setTheme(theme) {
    this.theme = theme;
  },
  dispose() {
    this.ctx = null;
  },
};
