import { hexRgb } from "../engine/signals.js";

function program(gl, vs, fs) {
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  return prog;
}

const VS = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision mediump float;
uniform float u_time;
uniform float u_energy;
uniform float u_burst;
uniform vec3 u_a;
uniform vec3 u_b;
uniform vec2 u_res;
uniform float u_gain;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = uv * 2.0 - 1.0;
  p.x *= u_res.x / u_res.y;
  float v = sin(p.x * 6.0 + u_time) + sin(p.y * 5.0 - u_time * 0.8);
  v += sin((p.x + p.y) * 4.0 + u_time * 1.4 + u_burst);
  v += sin(length(p) * 10.0 - u_time * 2.0) * (0.4 + u_energy);
  float t = 0.5 + 0.5 * sin(v + u_energy * 2.0);
  vec3 col = mix(u_a, u_b, t);
  col *= u_gain + u_energy * 0.9 + u_burst * 0.25;
  outColor = vec4(col, 1.0);
}`;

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
    this.prog = program(gl, VS, FS);
  },
  update(signals) {
    this.signals = signals;
  },
  render() {
    const { gl, signals, theme } = this;
    if (!gl || !signals) return;
    const burst = signals.pulses.reduce((sum, item) => sum + item.strength * Math.exp(-item.age * 2), 0);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.prog);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_time"), signals.time);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_energy"), signals.energy);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_burst"), Math.min(burst, 2));
    gl.uniform2f(gl.getUniformLocation(this.prog, "u_res"), this.canvas.width, this.canvas.height);
    // Synthwave's mid purple and pink are one hue, so pair the pink with the cyan.
    const synth = theme.id === "synthwave";
    const a = hexRgb(synth ? theme.palette[2] : theme.palette[1]);
    const b = hexRgb(synth ? theme.palette[3] : theme.palette[2]);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_gain"), synth ? 0.55 : 0.35);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_a"), a[0], a[1], a[2]);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_b"), b[0], b[1], b[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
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
