import test from "node:test";
import assert from "node:assert/strict";
import { createEngine, stepToward } from "../engine/signals.js";

function simulate(fps, seconds, tau) {
  let value = 0;
  const dt = 1 / fps;
  const steps = Math.round(seconds * fps);
  for (let i = 0; i < steps; i += 1) value = stepToward(value, 1, dt, tau);
  return value;
}

test("easing is frame-rate independent", () => {
  const a = simulate(30, 1, 0.3);
  const b = simulate(60, 1, 0.3);
  const c = simulate(144, 1, 0.3);
  assert.ok(Math.abs(a - b) < 0.02, `${a} vs ${b}`);
  assert.ok(Math.abs(b - c) < 0.02, `${b} vs ${c}`);
  assert.ok(a > 0.9 && a < 1);
});

test("the same session id cannot pump the rate by appearing twice", () => {
  const engine = createEngine();
  const sessions = [
    { id: "same", status: "tool call", action: "exec", output: 15000, tokens: 100, active: true },
    { id: "same", status: "thinking", action: "Thinking", output: 800, tokens: 50, active: true },
  ];
  engine.note(sessions, 0.016);
  engine.note(sessions, 0.016);
  const sample = engine.sample();
  assert.equal(sample.pulses.length, 0);
  assert.ok(sample.tokenRate < 50, `rate ${sample.tokenRate}`);
});

test("token rate eases toward zero when idle", () => {
  let rate = 40;
  for (let i = 0; i < 60; i += 1) rate = stepToward(rate, 0, 1 / 60, 3);
  const later = stepToward(rate, 0, 1, 3);
  assert.ok(later < rate);
  assert.ok(later > 0);
});
