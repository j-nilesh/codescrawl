import { readKnob } from "../engine/knobs.js";
import { accentLevel, hexRgb } from "../engine/signals.js";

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
uniform float u_activity;
uniform float u_burst;
uniform float u_lanes;
uniform float u_drift;
uniform float u_burst_gain;
uniform float u_point;
uniform float u_breathe;
uniform vec2 u_res;
in float a_id;
out float v_lane;
void main() {
  float id = a_id;
  float ang = id * 2.399963;
  float rad = mod(id * 13.7, 1.0);
  float breathe = (0.62 + u_activity * 0.28) * u_breathe;
  float burst = u_burst * 0.22 * u_burst_gain * sin(u_burst * 3.14159);
  vec2 p = vec2(cos(ang + u_time * 0.22), sin(ang * 0.9 + u_time * 0.16)) * rad * (breathe + burst);
  p += vec2(sin(u_time * 0.7 + id), cos(u_time * 0.5 + id * 0.2)) * (0.03 + u_activity * 0.04) * u_drift;
  v_lane = mod(id, max(u_lanes, 1.0));
  gl_Position = vec4(p, 0.0, 1.0);
  gl_PointSize = (5.4 + u_activity * 7.0 + u_burst * 3.0) * u_point * (u_res.y / 700.0);
}`;

const FS = `#version 300 es
precision mediump float;
uniform vec3 u_color;
uniform vec3 u_alt;
in float v_lane;
out vec4 outColor;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float d = dot(c, c);
  if (d > 1.0) discard;
  float a = smoothstep(1.0, 0.15, d);
  vec3 col = mix(u_color, u_alt, step(0.5, mod(v_lane, 2.0)));
  outColor = vec4(col, a);
}`;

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
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, preserveDrawingBuffer: true });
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
    const pace = readKnob(signals, "pace", 1);
    const sensitivity = readKnob(signals, "sensitivity", 1);
    const rhythm = readKnob(signals, "rhythm", 1);
    const movement = readKnob(signals, "movement", 1);
    const burst = Math.max(accentLevel(signals.onsets, "tool"), accentLevel(signals.onsets, "edit")) * rhythm;
    const lanes = Math.max(1, Math.min(4, (signals.sessions || []).filter((session) => session.active).length || 1));
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    const smoothness = Math.max(0.05, readKnob(signals, "smoothness", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_time"), (signals.time * pace * movement) / smoothness);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_activity"), (signals.activity ?? signals.energy) * sensitivity);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_burst"), Math.min(burst, 1.5));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_lanes"), lanes);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_drift"), readKnob(signals, "drift", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_burst_gain"), readKnob(signals, "burst", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_point"), readKnob(signals, "pointSize", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_breathe"), readKnob(signals, "breathe", 1));
    gl.uniform2f(gl.getUniformLocation(this.prog, "u_res"), this.canvas.width, this.canvas.height);
    const rgb = hexRgb(theme.palette[2]);
    const alt = hexRgb(theme.palette[3]);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_color"), rgb[0], rgb[1], rgb[2]);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_alt"), alt[0], alt[1], alt[2]);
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
