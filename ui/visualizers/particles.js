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
uniform float u_time;
uniform float u_energy;
uniform float u_burst;
uniform vec2 u_res;
in float a_id;
void main() {
  float id = a_id;
  float ang = id * 2.399963;
  float rad = mod(id * 13.7, 1.0);
  float breathe = 0.25 + u_energy * 0.85 + u_burst * 0.35;
  vec2 p = vec2(cos(ang + u_time * 0.25), sin(ang * 0.9 + u_time * 0.18)) * rad * breathe;
  p += vec2(sin(u_time * 0.7 + id), cos(u_time * 0.5 + id * 0.2)) * 0.04 * u_energy;
  gl_Position = vec4(p, 0.0, 1.0);
  gl_PointSize = (2.6 + u_energy * 7.0 + u_burst * 5.0) * (u_res.y / 700.0);
}`;

const FS = `#version 300 es
precision mediump float;
uniform vec3 u_color;
out vec4 outColor;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d = dot(c, c);
  if (d > 1.0) discard;
  float a = smoothstep(1.0, 0.2, d);
  outColor = vec4(u_color, a);
}`;

export default {
  id: "particles",
  name: "Particles",
  kind: "webgl",
  supported() {
    try {
      const canvas = document.createElement("canvas");
      return Boolean(canvas.getContext("webgl2"));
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
    this.prog = program(gl, VS, FS);
    const count = 700;
    const ids = new Float32Array(count);
    for (let i = 0; i < count; i += 1) ids[i] = i + 1;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, ids, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(this.prog, "a_id");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(loc, 1);
    this.count = count;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
  },
  update(signals) {
    this.signals = signals;
  },
  render() {
    const { gl, signals, theme } = this;
    if (!gl || !signals) return;
    const burst = signals.pulses.reduce((sum, item) => sum + item.strength * Math.exp(-item.age * 2.4), 0);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_time"), signals.time);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_energy"), signals.energy);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_burst"), Math.min(burst, 2));
    gl.uniform2f(gl.getUniformLocation(this.prog, "u_res"), this.canvas.width, this.canvas.height);
    const rgb = hexRgb(theme.palette[2]);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_color"), rgb[0], rgb[1], rgb[2]);
    gl.drawArraysInstanced(gl.POINTS, 0, 1, this.count);
  },
  resize() {},
  setTheme(theme) {
    this.theme = theme;
  },
  dispose() {
    if (this.gl) this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.gl = null;
  },
};
