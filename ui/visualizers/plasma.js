import { compileProgram, drawScaled } from "../engine/gl.js";
import { hexRgb, lanePoint } from "../engine/signals.js";

const VS = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision mediump float;
uniform float u_time;
uniform float u_activity;
uniform float u_flow;
uniform float u_gain;
uniform float u_kind;
uniform vec3 u_lo;
uniform vec3 u_mid;
uniform vec3 u_hi;
uniform vec2 u_res;
uniform vec4 u_rip[8];
out vec4 outColor;

float ripple(vec2 p, vec4 r) {
  if (r.z < 0.0 || r.w < 0.01) return 0.0;
  float age = r.z;
  float d = length(p - r.xy);
  float sharp = r.w > 1.5 ? 26.0 : (r.w > 0.55 ? 20.0 : 6.5);
  float speed = r.w > 0.55 ? 0.72 : 0.34;
  float rad = age * speed;
  float ring = exp(-abs(d - rad) * sharp) * exp(-age * 0.85);
  if (r.w > 1.5) ring += exp(-abs(d - rad * 0.62) * sharp) * exp(-age * 0.85);
  return ring;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = uv * 2.0 - 1.0;
  p.x *= u_res.x / max(u_res.y, 1.0);
  if (u_activity < 0.05) {
    float v = sin(p.x * 2.2) + sin(p.y * 1.7);
    float line = 1.0 - smoothstep(0.0, 0.08, abs(fract(v * 1.4) - 0.5));
    vec3 col = mix(u_lo, u_mid, 0.35) * (0.22 + line * 0.15);
    outColor = vec4(col, 1.0);
    return;
  }
  float flow = u_time * u_flow;
  vec2 q = p;
  q.x += sin(p.y * 3.0 + flow) * (0.03 + u_activity * 0.12);
  q.y += cos(p.x * 2.4 - flow * 0.8) * (0.03 + u_activity * 0.1);
  float freq = u_kind > 1.5 ? 6.2 : (u_kind > 0.55 ? 4.4 : 2.1 + u_activity);
  float v = sin(q.x * freq) + sin(q.y * (freq * 0.82)) ;
  v += sin((q.x - q.y) * (freq * 0.45));
  float burst = 0.0;
  for (int i = 0; i < 4; i++) {
    burst += ripple(p, u_rip[i]);
  }
  v += burst * 1.6;
  float density = 1.6 + u_activity * 5.5;
  float bands = v * density;
  float fw = max(fwidth(bands), 0.02);
  float iso = abs(fract(bands) - 0.5);
  float line = 1.0 - smoothstep(0.0, fw * 1.35, iso);
  float shade = 0.5 + 0.5 * sin(v * 0.65);
  vec3 base = mix(u_lo, u_mid, shade);
  vec3 col = mix(base, u_hi, line * (0.35 + u_activity * 0.65));
  col += u_hi * burst * 0.85;
  col *= u_gain + u_activity * 0.75 + line * 0.35;
  outColor = vec4(col, 1.0);
}`;

function kindCode(kind) {
  if (kind === "edit") return 2;
  if (kind === "tool") return 1;
  if (kind === "token") return 0.7;
  if (kind === "thinking") return 0.2;
  return 0.12;
}

export default {
  id: "plasma",
  name: "Plasma",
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
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
    this.gl = gl;
    if (!gl) return;
    this.prog = compileProgram(gl, VS, FS);
    this.rip = new Float32Array(32);
    this.target = {};
    this.loc = {
      time: gl.getUniformLocation(this.prog, "u_time"),
      activity: gl.getUniformLocation(this.prog, "u_activity"),
      flow: gl.getUniformLocation(this.prog, "u_flow"),
      gain: gl.getUniformLocation(this.prog, "u_gain"),
      kind: gl.getUniformLocation(this.prog, "u_kind"),
      lo: gl.getUniformLocation(this.prog, "u_lo"),
      mid: gl.getUniformLocation(this.prog, "u_mid"),
      hi: gl.getUniformLocation(this.prog, "u_hi"),
      res: gl.getUniformLocation(this.prog, "u_res"),
      rip: gl.getUniformLocation(this.prog, "u_rip"),
    };
  },
  update(signals) {
    this.signals = signals;
  },
  render() {
    const { gl, signals, theme, canvas } = this;
    if (!gl || !signals || !theme) return;
    const idle = signals.activity < 0.05 && signals.sinceEvent > 6;
    this.rip.fill(-1);
    const onsets = signals.onsets;
    const limit = Math.min(8, onsets.length);
    for (let i = 0; i < limit; i += 1) {
      const onset = onsets[onsets.length - 1 - i];
      const point = lanePoint(onset.lane);
      const base = i * 4;
      this.rip[base] = point[0];
      this.rip[base + 1] = point[1];
      this.rip[base + 2] = onset.age;
      this.rip[base + 3] = kindCode(onset.kind);
    }
    const synth = theme.id === "synthwave";
    const lo = hexRgb(theme.palette[0]);
    const mid = hexRgb(synth ? theme.palette[2] : theme.palette[1]);
    const hi = hexRgb(synth ? theme.palette[3] : theme.palette[2]);
    let dominant = 0;
    for (const onset of signals.onsets) {
      if (onset.age < 1.4) dominant = Math.max(dominant, kindCode(onset.kind));
    }
    const flow = signals.reducedMotion || idle ? 0 : 0.05 + signals.rate * 0.75;
    const gain = idle ? 0.22 : synth ? 0.5 : 0.34;
    drawScaled(gl, this.target, canvas.width, canvas.height, idle ? 0.75 : 1, (width, height) => {
      gl.useProgram(this.prog);
      gl.uniform1f(this.loc.time, signals.time);
      gl.uniform1f(this.loc.activity, idle ? signals.activity : Math.max(signals.activity, signals.beat * 0.8));
      gl.uniform1f(this.loc.flow, flow);
      gl.uniform1f(this.loc.gain, gain);
      gl.uniform1f(this.loc.kind, dominant);
      gl.uniform2f(this.loc.res, width, height);
      gl.uniform3f(this.loc.lo, lo[0], lo[1], lo[2]);
      gl.uniform3f(this.loc.mid, mid[0], mid[1], mid[2]);
      gl.uniform3f(this.loc.hi, hi[0], hi[1], hi[2]);
      gl.uniform4fv(this.loc.rip, this.rip);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
  },
  resize() {
    this.target.w = 0;
  },
  setTheme(theme) {
    this.theme = theme;
  },
  dispose() {
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.gl = null;
  },
};
