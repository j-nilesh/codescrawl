import { compileProgram } from "../engine/gl.js";
import { hashSeed, hexRgb, kindSignature, paletteShade, unitRand } from "../engine/signals.js";

const MAX = 700;
const STRIDE = 7;

const VS = `#version 300 es
in vec2 a_pos;
in float a_size;
in vec4 a_color;
out vec4 v_color;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  gl_PointSize = a_size;
  v_color = a_color;
}`;

const FS = `#version 300 es
precision mediump float;
in vec4 v_color;
out vec4 outColor;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d = dot(c, c);
  if (d > 1.0) discard;
  float a = smoothstep(1.0, 0.15, d) * v_color.a;
  outColor = vec4(v_color.rgb, a);
}`;

function profile(kind) {
  const sig = kindSignature(kind);
  if (kind === "tool") return { speed: 3.4, life: 0.85, size: 30, count: 180, amp: 0.02 };
  if (kind === "edit") return { speed: 0.42, life: 1.7, size: 34, count: 90, amp: 0.09 };
  if (kind === "thinking") return { speed: 0.14, life: 2.6, size: 18, count: 48, amp: 0.14 };
  if (kind === "token") return { speed: 0.32, life: 1.15, size: 3.1, count: 4, amp: 0.05 };
  return { speed: 0.05, life: 3.4, size: 2.4, count: 1, amp: 0.04 * sig.swell };
}

export default {
  id: "particles",
  name: "Particles",
  kind: "webgl",
  supported() {
    try {
      return Boolean(document.createElement("canvas").getContext("webgl2"));
    } catch {
      return false;
    }
  },
  init({ canvas, theme }) {
    this.canvas = canvas;
    this.theme = theme;
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: true });
    this.gl = gl;
    if (!gl) return;
    this.prog = compileProgram(gl, VS, FS);
    this.buffer = gl.createBuffer();
    this.data = new Float32Array(MAX * STRIDE);
    this.slots = Array.from({ length: MAX }, () => ({ alive: false }));
    this.seen = new Set();
    this.budget = new Map();
    this.lastTime = null;
    this.activeList = [];
    const stride = STRIDE * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW);
    gl.useProgram(this.prog);
    const bind = (name, size, offset) => {
      const loc = gl.getAttribLocation(this.prog, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
    };
    bind("a_pos", 2, 0);
    bind("a_size", 1, 8);
    bind("a_color", 4, 12);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  },
  update(signals) {
    this.signals = signals;
    if (!this.gl) return;
    if (this.lastTime != null && signals.time + 0.02 < this.lastTime) {
      this.seen.clear();
      this.budget.clear();
      for (const slot of this.slots) slot.alive = false;
      this.lastTime = null;
    }
    const previous = this.lastTime;
    const dt = previous == null ? 0.016 : Math.min(0.1, Math.max(0.001, signals.time - previous));
    this.lastTime = signals.time;
    const idle = signals.activity < 0.05 && signals.sinceEvent > 6;
    const cap = idle ? 60 : MAX;
    this.activeList.length = 0;
    for (const session of signals.sessions) {
      if (session.active || session.lastOnsetAge < 2 || session.beat > 0.04) this.activeList.push(session);
    }
    let alive = 0;
    for (const slot of this.slots) {
      if (!slot.alive) continue;
      const age = signals.time - slot.birth;
      if (age > slot.life || age < 0) {
        slot.alive = false;
        continue;
      }
      const speed = signals.reducedMotion ? slot.speed * 0.05 : slot.speed;
      if (-0.92 + age * speed > 1.25) {
        slot.alive = false;
        continue;
      }
      alive += 1;
    }
    if (alive > cap) {
      const ranked = this.slots.filter((slot) => slot.alive);
      ranked.sort((a, b) => a.birth - b.birth);
      for (let i = 0; i < ranked.length - cap; i += 1) ranked[i].alive = false;
    }
    if (this.seen.size > 240) {
      this.seen.clear();
      for (const onset of signals.onsets) if (onset.seq != null) this.seen.add(onset.seq);
    }
    for (const onset of signals.onsets) {
      if (onset.seq == null || this.seen.has(onset.seq)) continue;
      this.seen.add(onset.seq);
      const spec = profile(onset.kind);
      const count = idle ? 1 : spec.count;
      this.spawn(signals, onset.session, onset.lane, onset.kind, count, onset.seq);
    }
    const streams = this.activeList.length ? this.activeList : signals.sessions.slice(0, 1);
    for (const session of streams) {
      const perSec = idle ? 1.5 : 5 + session.rate * 34 + session.eventRate * 16;
      const next = (this.budget.get(session.id) || 0) + perSec * dt;
      const whole = Math.floor(next);
      this.budget.set(session.id, next - whole);
      if (whole > 0) this.spawn(signals, session.id, session.lane, session.mode === "editing" ? "edit" : session.mode, Math.min(whole, 8), hashSeed(`${session.id}:${signals.time.toFixed(2)}`));
    }
  },
  spawn(signals, sessionId, lane, kind, count, salt) {
    const spec = profile(kind || "idle");
    const streams = Math.max(1, this.activeList.length || signals.sessions.length || 1);
    const order = Math.max(0, this.activeList.findIndex((session) => session.id === sessionId));
    const y = ((order < 0 ? lane : order) + 0.5) / streams * 1.55 - 0.78;
    const color = hexRgb(paletteShade(this.theme.palette, lane));
    const hot = kind === "edit" ? hexRgb(this.theme.palette[3]) : color;
    let left = count;
    for (let i = 0; i < this.slots.length && left > 0; i += 1) {
      const slot = this.slots[i];
      if (slot.alive) continue;
      const seed = hashSeed(`${sessionId}:${salt}:${i}`);
      const jitter = unitRand(seed) - 0.5;
      slot.alive = true;
      slot.birth = signals.time;
      slot.life = spec.life * (0.75 + unitRand(seed ^ 17) * 0.5);
      slot.speed = spec.speed * (0.82 + unitRand(seed ^ 29) * 0.36);
      slot.amp = spec.amp;
      const spread = kind === "tool" ? 0.8 : kind === "edit" ? 0.36 : 0.14;
      const lift = kind === "thinking" ? 0.1 : kind === "tool" ? 0.5 : 0.38;
      slot.phase = (unitRand(seed ^ 3) - 0.5) * spread;
      slot.y = y + (unitRand(seed ^ 9) - 0.5) * lift + jitter * 0.04;
      slot.seed = seed;
      slot.size = spec.size * (kind === "edit" ? 1.15 : 1);
      const dim = kind === "thinking" ? 0.42 : 1;
      slot.r = hot[0] * dim;
      slot.g = hot[1] * dim;
      slot.b = hot[2] * dim;
      left -= 1;
    }
  },
  render() {
    const { gl, signals, theme, canvas } = this;
    if (!gl || !signals || !theme) return;
    const idle = signals.activity < 0.05 && signals.sinceEvent > 6;
    let count = 0;
    const heightScale = canvas.height / 700;
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (!slot.alive) continue;
      if (idle && count >= 60) {
        slot.alive = false;
        continue;
      }
      const age = Math.max(0, signals.time - slot.birth);
      const speed = signals.reducedMotion ? slot.speed * 0.05 : slot.speed;
      const x = -0.88 + age * speed + (slot.phase || 0);
      const y = slot.y + Math.sin((slot.seed % 628) / 100 + age * (signals.reducedMotion ? 0.2 : 1.35)) * slot.amp;
      const fade = Math.max(0, 1 - age / slot.life);
      const base = count * STRIDE;
      this.data[base] = x;
      this.data[base + 1] = y;
      this.data[base + 2] = slot.size * (0.65 + fade) * heightScale;
      this.data[base + 3] = slot.r;
      this.data[base + 4] = slot.g;
      this.data[base + 5] = slot.b;
      this.data[base + 6] = fade;
      count += 1;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!count) return;
    gl.useProgram(this.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data.subarray(0, count * STRIDE));
    const stride = STRIDE * 4;
    const bind = (name, size, offset) => {
      const loc = gl.getAttribLocation(this.prog, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
    };
    bind("a_pos", 2, 0);
    bind("a_size", 1, 8);
    bind("a_color", 4, 12);
    gl.drawArrays(gl.POINTS, 0, count);
  },
  resize() {},
  setTheme(theme) {
    this.theme = theme;
  },
  dispose() {
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.gl = null;
  },
};
