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
uniform float u_lanes;
uniform vec3 u_color;
uniform vec3 u_alt;
uniform vec2 u_res;
uniform float u_flight;
uniform float u_ribs;
uniform float u_rings;
uniform float u_glow;
out vec4 outColor;
void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  float ang = atan(uv.y, uv.x);
  float dist = length(uv) + 0.15;
  float speed = (0.28 + u_activity * 0.85) * u_flight;
  float z = 1.0 / dist + u_time * speed;
  float ribs = abs(sin(z * u_ribs + ang * 3.0));
  float stars = smoothstep(0.9, 1.0, fract(sin(floor(z * 6.0) * 12.9 + floor(ang * 8.0) * 78.2) * 43758.5));
  float ring = smoothstep(0.08, 0.0, abs(dist - fract(u_time * 0.45 * u_rings) * 0.7));
  float ring2 = smoothstep(0.07, 0.0, abs(dist - fract(u_time * 0.45 * u_rings + 0.35) * 0.7));
  float glow = (ribs * (0.62 + u_activity * 0.7 + u_think * 0.2) + stars * (0.45 + u_activity * 0.3)) * u_glow;
  glow += ring * u_tool * 0.8 + (ring + ring2) * u_edit * 0.7;
  float lane = step(0.5, mod(floor(ang * u_lanes / 3.14159), 2.0));
  vec3 col = mix(u_color, u_alt, lane * step(1.5, u_lanes)) * glow;
  col += u_color * 0.08;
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
    const lanes = Math.max(1, Math.min(4, (signals.sessions || []).filter((session) => session.active).length || 1));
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
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_lanes"), lanes);
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_flight"), readKnob(signals, "flight", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_ribs"), readKnob(signals, "ribs", 8));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_rings"), readKnob(signals, "rings", 1));
    gl.uniform1f(gl.getUniformLocation(this.prog, "u_glow"), readKnob(signals, "glow", 1));
    gl.uniform2f(gl.getUniformLocation(this.prog, "u_res"), this.canvas.width, this.canvas.height);
    const rgb = hexRgb(theme.palette[2]);
    const alt = hexRgb(theme.palette[3]);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_color"), rgb[0], rgb[1], rgb[2]);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_alt"), alt[0], alt[1], alt[2]);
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
