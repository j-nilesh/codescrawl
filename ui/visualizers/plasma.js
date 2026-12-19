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
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision mediump float;
uniform float u_time;
uniform float u_activity;
uniform float u_tool;
uniform float u_edit;
uniform float u_think;
uniform vec3 u_a;
uniform vec3 u_b;
uniform vec2 u_res;
uniform float u_gain;
uniform float u_flow;
uniform float u_spatial;
uniform float u_ripple;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = uv * 2.0 - 1.0;
  p.x *= u_res.x / u_res.y;
  float flow = u_time * (0.7 + u_activity * 0.8) * u_flow;
  float v = sin(p.x * 6.0 * u_spatial + flow) + sin(p.y * 5.0 * u_spatial - flow * 0.8);
  v += sin((p.x + p.y) * 4.0 * u_spatial + flow * 1.4);
  v += sin(length(p) * 10.0 * u_spatial - flow * 2.0) * (0.45 + u_activity);
  float ripple = sin(length(p) * 14.0 * u_spatial - u_time * 4.0) * u_tool * u_ripple;
  ripple += sin(length(p) * 11.0 * u_spatial - u_time * 3.2) * u_edit * u_ripple;
  float t = 0.5 + 0.5 * sin(v + u_activity * 2.0 + ripple);
  vec3 col = mix(u_a, u_b, t);
  col *= u_gain + u_activity * 0.7 + u_think * 0.15 + u_tool * 0.2 + u_edit * 0.28;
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
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: true });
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
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.prog);
    const pace = readKnob(signals, "pace", 1);
    const sensitivity = readKnob(signals, "sensitivity", 1);
    const rhythm = readKnob(signals, "rhythm", 1);
    const movement = readKnob(signals, "movement", 1);
    const smoothness = Math.max(0.05, readKnob(signals, "smoothness", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_time"), (signals.time * pace * movement) / smoothness);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_activity"), (signals.activity ?? signals.energy) * sensitivity);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_tool"), accentLevel(signals.onsets, "tool") * rhythm);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_edit"), accentLevel(signals.onsets, "edit") * rhythm);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_think"), accentLevel(signals.onsets, "thinking") * rhythm);
    gl.uniform2f(gl.getUniformLocation(this.prog, "u_res"), this.canvas.width, this.canvas.height);
    const synth = theme.id === "synthwave";
    const a = hexRgb(synth ? theme.palette[2] : theme.palette[1]);
    const b = hexRgb(synth ? theme.palette[3] : theme.palette[2]);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_gain"), (synth ? 0.62 : 0.48) * readKnob(signals, "gain", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_flow"), readKnob(signals, "flow", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_spatial"), readKnob(signals, "spatial", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_ripple"), readKnob(signals, "ripple", 1));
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
