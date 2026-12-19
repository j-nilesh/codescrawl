import { readKnob } from "../engine/knobs.js";
import { accentLevel } from "../engine/signals.js";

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
    const pace = readKnob(signals, "pace", 1);
    const sensitivity = readKnob(signals, "sensitivity", 1);
    const rhythm = readKnob(signals, "rhythm", 1);
    const movement = readKnob(signals, "movement", 1);
    const spin = readKnob(signals, "spin", 1);
    const breatheGain = readKnob(signals, "breathe", 1);
    const orbitGain = readKnob(signals, "orbit", 1);
    const activity = (signals.activity ?? signals.energy) * sensitivity;
    const tool = accentLevel(signals.onsets, "tool") * rhythm;
    const edit = accentLevel(signals.onsets, "edit") * rhythm;
    const think = accentLevel(signals.onsets, "thinking") * rhythm;
    const smoothness = Math.max(0.05, readKnob(signals, "smoothness", 1));
    const speed = ((signals.reducedMotion ? 0.25 : 1) * pace * movement * spin) / smoothness;
    const rings = Math.max(1, Math.round(readKnob(signals, "rings", 5)));
    for (let ring = rings; ring >= 1; ring -= 1) {
      const sides = 3 + (ring % 5);
      const breathe = 1 + Math.sin(signals.time * 0.7 * speed + ring) * (0.03 + think * 0.04) * breatheGain;
      const radius = (56 + ring * 34 + activity * 70) * breathe * (canvas.height / 700);
      ctx.beginPath();
      for (let i = 0; i <= sides; i += 1) {
        const ang = signals.time * (0.25 + ring * 0.05) * speed + (i / sides) * Math.PI * 2 + ring;
        const x = cx + Math.cos(ang) * radius;
        const y = cy + Math.sin(ang) * radius * 0.72;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = ring % 2 === 0 ? this.theme.palette[2] : this.theme.palette[3];
      ctx.globalAlpha = 0.55 + activity * 0.4;
      ctx.lineWidth = 2 + tool * 1.2;
      ctx.shadowColor = ctx.strokeStyle;
      ctx.shadowBlur = 8;
      ctx.stroke();
    }
    const pulseRings = edit > 0.05 ? 2 : tool > 0.05 ? 1 : 0;
    for (let i = 0; i < pulseRings; i += 1) {
      const age = Math.min(1, (tool + edit) * 0.6);
      const radius = (40 + age * 180 + i * 28) * (canvas.height / 700);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.strokeStyle = this.theme.palette[3];
      ctx.globalAlpha = 0.35 + (i === 0 ? tool : edit) * 0.4;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    const sessions = (signals.sessions || []).filter((session) => session.active).slice(0, 4);
    sessions.forEach((session, index) => {
      const ang = signals.time * 0.4 * speed + index * 1.4;
      const orbit = (150 + activity * 30) * orbitGain * (canvas.height / 700);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * orbit, cy + Math.sin(ang) * orbit * 0.72, 4 + activity * 3, 0, Math.PI * 2);
      ctx.fillStyle = index % 2 ? this.theme.palette[3] : this.theme.palette[2];
      ctx.globalAlpha = 0.8;
      ctx.fill();
    });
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
