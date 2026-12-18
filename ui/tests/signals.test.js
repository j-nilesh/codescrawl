import test from "node:test";
import assert from "node:assert/strict";
import { createEngine, onsetEnvelope } from "../engine/signals.js";

test("three identical tool calls make three onsets", () => {
  const engine = createEngine({ reducedMotion: false });
  engine.note([{ id: "north", status: "tool call", action: "Bash", output: 10, tokens: 10, active: true }], 0.016);
  for (let seq = 1; seq <= 3; seq += 1) {
    engine.mark({ session: "north", kind: "tool", tool: "Bash", seq });
  }
  const sample = engine.sample();
  assert.equal(sample.onsets.length, 3);
  assert.equal(new Set(sample.onsets.map((onset) => onset.seq)).size, 3);
  assert.ok(sample.onsets.every((onset) => onset.lane === 0));
});

test("activity stays at or above the ambient floor after events fade", () => {
  const engine = createEngine({ reducedMotion: false });
  engine.mark({ session: "north", kind: "tool", seq: 1 });
  for (let i = 0; i < 180; i += 1) {
    engine.note([{ id: "north", status: "idle", action: "Idle", active: false }], 0.016);
  }
  assert.ok(engine.sample().activity >= 0.18);
  assert.ok(engine.sample().energy >= 0.18);
});

test("tool, edit, and thinking envelopes stay visible past half a second", () => {
  assert.ok(onsetEnvelope("tool", 0.6) > 0.2);
  assert.ok(onsetEnvelope("edit", 0.45) > 0.2);
  assert.ok(onsetEnvelope("thinking", 0.7) > 0.3);
  assert.equal(onsetEnvelope("tool", 3), 0);
});
