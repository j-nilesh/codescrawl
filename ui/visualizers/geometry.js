export default {
  id: "geometry",
  name: "Geometry",
  kind: "2d",
  supported() {
    return true;
  },
  init({ canvas }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
  },
  update(signals) {
    this.signals = signals;
  },
  render() {
    const { ctx, canvas, signals } = this;
    if (!ctx || !signals) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const cx = w * 0.5;
    const cy = h * 0.55;
    const pulse = signals.pulses.reduce((sum, item) => sum + item.strength * Math.exp(-item.age * 1.6), 0);
    const rings = 5;
    for (let ring = rings; ring >= 1; ring -= 1) {
      const sides = 3 + ((ring + Math.floor(signals.time * 0.15)) % 5);
      const radius = (48 + ring * 36 + signals.energy * 80 + pulse * 28) * (canvas.height / 700);
      ctx.beginPath();
      for (let i = 0; i <= sides; i += 1) {
        const ang = signals.time * (0.25 + ring * 0.05) + (i / sides) * Math.PI * 2 + ring;
        const x = cx + Math.cos(ang) * radius;
        const y = cy + Math.sin(ang) * radius * 0.72;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = ring % 2 === 0 ? this.theme.palette[2] : this.theme.palette[3];
      ctx.globalAlpha = 0.45 + signals.energy * 0.5;
      ctx.lineWidth = 2;
      ctx.shadowColor = ctx.strokeStyle;
      ctx.shadowBlur = 6;
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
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
