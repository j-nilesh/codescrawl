import { readKnob } from "../engine/knobs.js";
import { accentLevel } from "../engine/signals.js";

const POINTS = 240;

function waveAt(signals, x, laneShift) {
  const pace = readKnob(signals, "pace", 1);
  const sensitivity = readKnob(signals, "sensitivity", 1);
  const movement = readKnob(signals, "movement", 1);
  const ampGain = readKnob(signals, "amp", 1);
  const freqGain = readKnob(signals, "freq", 1);
  const smoothness = Math.max(0.05, readKnob(signals, "smoothness", 1));
  const speed = ((signals.reducedMotion ? 0.3 : 1) * pace * movement) / smoothness;
  const activity = (signals.activity ?? signals.energy) * sensitivity;
  const t = signals.time * speed;
  const amp = (0.16 + activity * 0.55) * ampGain;
  const freq = (2.1 + activity * 2.4 + laneShift) * freqGain;
  let y =
    Math.sin(x * freq + t * 1.7) * amp +
    Math.sin(x * (freq * 1.7) - t * 1.1) * amp * 0.35 +
    Math.sin(x * 9 + t * 3.2) * activity * 0.06;
  const rhythm = readKnob(signals, "rhythm", 1);
  const tool = accentLevel(signals.onsets, "tool") * rhythm;
  const edit = accentLevel(signals.onsets, "edit") * rhythm;
  const think = accentLevel(signals.onsets, "thinking") * rhythm;
  const center = (t * 0.35) % 1;
  const dist = Math.abs(x - center);
  y += tool * Math.exp(-dist * dist * 40) * 0.28;
  y += edit * Math.exp(-dist * dist * 36) * 0.22;
  y += edit * Math.exp(-((x - ((center + 0.18) % 1)) ** 2) * 36) * 0.16;
  y += think * Math.sin(t * 1.3) * 0.08;
  return y;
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
    this.points = new Float32Array(POINTS);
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
    const mid = h * 0.55;
    const tracesMax = Math.max(1, Math.round(readKnob(signals, "traces", 4)));
    const sessions = (signals.sessions || []).filter((session) => session.active).slice(0, tracesMax);
    const traces = sessions.length > 1 ? sessions : [null];
    traces.forEach((session, lane) => {
      ctx.beginPath();
      for (let i = 0; i < POINTS; i += 1) {
        const x = i / (POINTS - 1);
        const sample = waveAt(signals, x, lane * 0.35);
        this.points[i] = sample;
        const y = mid - sample * h * 0.34 + (session ? (lane - 1) * h * 0.08 : 0);
        const px = x * w;
        if (i === 0) ctx.moveTo(px, y);
        else ctx.lineTo(px, y);
      }
      ctx.strokeStyle = lane % 2 === 0 ? this.theme.palette[2] : this.theme.palette[3];
      ctx.globalAlpha = session && lane > 0 ? 0.45 : 1;
      ctx.lineWidth = Math.max(2, canvas.height / 280);
      ctx.shadowColor = this.theme.glow;
      ctx.shadowBlur = readKnob(signals, "glow", 12);
      ctx.stroke();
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
