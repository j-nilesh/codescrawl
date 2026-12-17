import { compileProgram, drawScaled } from "../engine/gl.js";
import { hexRgb, paletteShade } from "../engine/signals.js";

const VS = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision mediump float;
uniform float u_activity;
uniform vec2 u_res;
uniform vec3 u_dim;
uniform vec3 u_c0;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;
uniform vec4 u_hot;
uniform vec4 u_gates[12];
out vec4 outColor;

vec3 shadeFor(float lane) {
  float band = mod(lane, 4.0);
  if (band > 2.5) return u_c3;
  if (band > 1.5) return u_c2;
  if (band > 0.5) return u_c1;
  return u_c0;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float dist = length(uv);
  float ang = atan(uv.y, uv.x);
  float lanes = 4.0;
  float sector = fract((ang + 3.14159) / 6.28318 * lanes);
  float stripe = smoothstep(0.18, 0.0, abs(sector - 0.5));
  float lane = floor((ang + 3.14159) / 6.28318 * lanes);
  float hot = lane < 0.5 ? u_hot.x : (lane < 1.5 ? u_hot.y : (lane < 2.5 ? u_hot.z : u_hot.w));
  vec3 col = u_dim * (0.08 + stripe * (0.12 + hot * 0.9)) * (1.0 - smoothstep(0.2, 1.15, dist));
  if (u_activity < 0.05) {
    col += u_c0 * exp(-abs(dist - 0.34) * 28.0) * 0.18;
  }
  for (int i = 0; i < 12; i++) {
    vec4 g = u_gates[i];
    if (g.w < 0.02) continue;
    float rad = mix(0.28, 0.92, clamp(g.x, 0.0, 1.0));
    vec3 shade = shadeFor(g.z);
    float markerAng = g.z * 1.17 + 0.4;
    vec2 marker = vec2(cos(markerAng), sin(markerAng)) * rad;
    float dotp = (1.0 - smoothstep(0.0, 0.02, length(uv - marker))) * g.w;
    if (g.y < 0.4) {
      float blob = exp(-dot(uv, uv) * 2.4) * g.w;
      col += shade * blob * 1.15 + shade * dotp;
    } else if (g.y > 1.5) {
      float y = abs(uv.y);
      float bar = (1.0 - smoothstep(0.012, 0.04, abs(y - 0.1))) + (1.0 - smoothstep(0.012, 0.04, abs(y - 0.2)));
      bar *= 1.0 - smoothstep(0.2, 0.9, abs(uv.x));
      col += vec3(0.95, 1.0, 0.75) * bar * g.w;
      float ring = (1.0 - smoothstep(0.0, 0.016, abs(dist - rad))) * g.w;
      float ring2 = (1.0 - smoothstep(0.0, 0.012, abs(dist - max(0.1, rad * 0.62)))) * g.w;
      col += shade * (ring + ring2);
    } else {
      float ring = (1.0 - smoothstep(0.0, 0.05, abs(dist - rad))) * g.w;
      col += shade * ring * 1.55 + shade * dotp;
    }
  }
  outColor = vec4(col, 1.0);
}`;

function kindCode(kind) {
  if (kind === "edit") return 2;
  if (kind === "tool") return 1;
  if (kind === "token") return 0.65;
  if (kind === "thinking") return 0.2;
  return 0.12;
}

export default {
  id: "tunnel",
  name: "Tunnel",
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
    this.gates = new Float32Array(48);
    this.order = [];
    this.target = {};
    this.loc = {
      activity: gl.getUniformLocation(this.prog, "u_activity"),
      res: gl.getUniformLocation(this.prog, "u_res"),
      dim: gl.getUniformLocation(this.prog, "u_dim"),
      c0: gl.getUniformLocation(this.prog, "u_c0"),
      c1: gl.getUniformLocation(this.prog, "u_c1"),
      c2: gl.getUniformLocation(this.prog, "u_c2"),
      c3: gl.getUniformLocation(this.prog, "u_c3"),
      hot: gl.getUniformLocation(this.prog, "u_hot"),
      gates: gl.getUniformLocation(this.prog, "u_gates"),
    };
  },
  update(signals) {
    this.signals = signals;
  },
  render() {
    const { gl, signals, theme, canvas } = this;
    if (!gl || !signals || !theme) return;
    const idle = signals.activity < 0.05 && signals.sinceEvent > 6;
    const speed = signals.reducedMotion ? 0 : idle ? 0.02 : 0.1 + signals.activity * 0.22 + signals.rate * 0.12;
    this.order.length = 0;
    for (const onset of signals.onsets) this.order.push(onset);
    this.order.sort((a, b) => a.age - b.age);
    this.gates.fill(0);
    const count = Math.min(12, this.order.length);
    for (let i = 0; i < count; i += 1) {
      const onset = this.order[i];
      const depth = signals.reducedMotion ? 0.22 + (i % 5) * 0.12 : Math.min(0.92, onset.age * speed * 1.15);
      const alpha = Math.exp(-onset.age * (onset.kind === "thinking" ? 0.55 : 1.05)) * (idle ? 0.35 : 1);
      const base = i * 4;
      this.gates[base] = depth;
      this.gates[base + 1] = kindCode(onset.kind);
      this.gates[base + 2] = onset.lane;
      this.gates[base + 3] = alpha;
    }
    const hot = [0, 0, 0, 0];
    for (const session of signals.sessions) {
      const slot = session.lane % 4;
      hot[slot] = Math.max(hot[slot], idle ? 0.08 : session.beat);
    }
    const colors = [0, 1, 2, 3].map((lane) => hexRgb(paletteShade(theme.palette, lane)));
    const dim = hexRgb(theme.palette[1]);
    drawScaled(gl, this.target, canvas.width, canvas.height, idle ? 0.75 : 1, (width, height) => {
      gl.useProgram(this.prog);
      gl.uniform1f(this.loc.activity, signals.activity);
      gl.uniform2f(this.loc.res, width, height);
      gl.uniform3f(this.loc.dim, dim[0], dim[1], dim[2]);
      gl.uniform3f(this.loc.c0, colors[0][0], colors[0][1], colors[0][2]);
      gl.uniform3f(this.loc.c1, colors[1][0], colors[1][1], colors[1][2]);
      gl.uniform3f(this.loc.c2, colors[2][0], colors[2][1], colors[2][2]);
      gl.uniform3f(this.loc.c3, colors[3][0], colors[3][1], colors[3][2]);
      gl.uniform4f(this.loc.hot, hot[0], hot[1], hot[2], hot[3]);
      gl.uniform4fv(this.loc.gates, this.gates);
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
