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
uniform vec3 u_color;
uniform vec2 u_res;
out vec4 outColor;
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float ang = atan(uv.y, uv.x);
  float dist = length(uv) + 0.15;
  float speed = 0.35 + u_energy * 1.4 + u_burst * 0.8;
  float z = 1.0 / dist + u_time * speed;
  float ribs = abs(sin(z * 8.0 + ang * 3.0));
  float stars = smoothstep(0.92, 1.0, fract(sin(floor(z * 6.0) * 12.9 + floor(ang * 8.0) * 78.2) * 43758.5));
  float glow = ribs * (0.35 + u_energy) + stars * (0.4 + u_burst);
  vec3 col = u_color * glow * (0.55 + 0.45 * sin(u_time + dist * 4.0));
  outColor = vec4(col, 1.0);
}`;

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
    const rgb = hexRgb(theme.palette[2]);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_color"), rgb[0], rgb[1], rgb[2]);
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
