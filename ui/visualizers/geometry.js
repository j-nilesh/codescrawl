import { kindSignature, paletteShade } from "../engine/signals.js";

const MAX = 6;

function visibleSessions(signals) {
  const list = [];
  for (const session of signals.sessions) {
    if (session.active || session.lastOnsetAge < 2.6) list.push(session);
    if (list.length === MAX) break;
  }
  return list;
}

function polygon(ctx, cx, cy, radius, sides, rotation, fraction) {
  const count = Math.max(3, sides);
  const shown = Math.max(1, Math.round(count * fraction));
  ctx.beginPath();
  for (let i = 0; i <= shown; i += 1) {
    const ang = rotation + (i / count) * Math.PI * 2;
    const x = cx + Math.cos(ang) * radius;
    const y = cy + Math.sin(ang) * radius * 0.86;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (fraction >= 0.98) ctx.closePath();
  return { x: cx + Math.cos(rotation + (shown / count) * Math.PI * 2) * radius, y: cy + Math.sin(rotation + (shown / count) * Math.PI * 2) * radius * 0.86 };
}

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
    this.list = [];
  },
  update(signals) {
    this.signals = signals;
    this.list.length = 0;
    const found = visibleSessions(signals);
    for (const session of found) this.list.push(session);
  },
  render() {
    const { ctx, canvas, signals } = this;
    if (!ctx || !signals) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const idle = signals.activity < 0.05 && signals.sinceEvent > 6;
    const list = this.list.length ? this.list : [null];
    const gap = w / (list.length + 1);
    const cy = h * 0.56;
    ctx.lineJoin = "round";
    if (list.length > 1 && list[0]) {
      ctx.beginPath();
      list.forEach((session, index) => {
        const x = gap * (index + 1);
        if (index === 0) ctx.moveTo(x, cy);
        else ctx.lineTo(x, cy);
      });
      ctx.strokeStyle = this.theme.palette[1];
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    list.forEach((session, index) => {
      const mode = session ? session.mode : "idle";
      const rate = session ? session.rate : 0;
      const level = session ? session.level : 0.08;
      const lane = session ? session.lane : 0;
      const cx = gap * (index + 1);
      const scale = h / 700;
      const radius = (idle ? 34 : Math.min(w / (list.length + 1) / scale * 0.42, 78 + rate * 70 + level * 36)) * scale;
      const color = paletteShade(this.theme.palette, lane);
      const spin = signals.reducedMotion || idle ? lane * 0.4 : signals.time * (0.35 + lane * 0.05);
      ctx.lineWidth = idle ? 1.25 : 2 + rate * 4;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = idle ? 0.35 : 0.72;
      if (mode === "thinking") {
        const breathe = signals.reducedMotion ? 1 : 1 + Math.sin(signals.time * 0.8 + lane) * 0.04;
        ctx.beginPath();
        ctx.ellipse(cx, cy, radius * 1.45 * breathe, radius * 1.2 * breathe, 0, 0, Math.PI * 2);
        ctx.globalAlpha = idle ? 0.12 : 0.78;
        ctx.fill();
        ctx.globalAlpha = idle ? 0.4 : 0.95;
        ctx.stroke();
      } else if (mode === "editing") {
        const age = session ? Math.min(1.4, session.lastOnsetAge) : 1;
        const fraction = 0.35 + 0.65 * (1 - Math.exp(-age * 3));
        ctx.fillStyle = this.theme.palette[3];
        const tip = polygon(ctx, cx, cy, radius * 1.15, 4, spin + 0.4, fraction);
        ctx.globalAlpha = idle ? 0.12 : 0.86;
        ctx.fill();
        ctx.globalAlpha = idle ? 0.4 : 0.95;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, Math.max(6, radius * 0.12), 0, Math.PI * 2);
        ctx.fill();
      } else if (mode === "tool") {
        polygon(ctx, cx, cy, radius * 0.62, 6, 0.4, 1);
        ctx.globalAlpha = idle ? 0.12 : 0.9;
        ctx.fill();
        ctx.globalAlpha = idle ? 0.4 : 0.95;
        ctx.stroke();
        const tick = signals.reducedMotion || idle ? -Math.PI / 2 : signals.time * 1.4 + lane;
        ctx.lineWidth = Math.max(10, radius * 0.28);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(tick) * radius * 1.35, cy + Math.sin(tick) * radius * 1.15);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.ellipse(cx, cy, radius * 0.72, radius * 0.6, 0, 0, Math.PI * 2);
        ctx.globalAlpha = idle ? 0.1 : 0.18;
        ctx.fill();
        ctx.globalAlpha = idle ? 0.4 : 0.85;
        ctx.stroke();
      }
      if (!session) return;
      for (const onset of signals.onsets) {
        if (onset.session !== session.id) continue;
        const sig = kindSignature(onset.kind);
        const grow = signals.reducedMotion ? 12 : 110;
        const ring = radius + onset.age * grow * scale;
        ctx.beginPath();
        ctx.ellipse(cx, cy, ring, ring * 0.86, 0, 0, Math.PI * 2);
        ctx.globalAlpha = Math.max(0, 0.75 * Math.exp(-onset.age * 1.5));
        ctx.lineWidth = Math.max(14, h * (sig.ticks === 2 ? 0.032 : 0.024));
        ctx.strokeStyle = sig.ticks === 2 ? this.theme.palette[3] : color;
        ctx.stroke();
        if (sig.ticks === 2) {
          const inner = radius + Math.max(0, onset.age - 0.09) * grow * scale;
          ctx.beginPath();
          ctx.ellipse(cx, cy, inner, inner * 0.86, 0, 0, Math.PI * 2);
          ctx.globalAlpha = Math.max(0, 0.7 * Math.exp(-Math.abs(onset.age - 0.09) * 2));
          ctx.stroke();
        }
      }
    });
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
