import test from "node:test";
import assert from "node:assert/strict";
import { elapsedSeconds } from "../engine/elapsed.js";

test("elapsed time is the gap since the last rendered frame", () => {
  assert.equal(elapsedSeconds(1000, 984), 0.016);
  assert.ok(Math.abs(elapsedSeconds(1100, 1000) - 0.1) < 1e-9);
});

test("a long hitch is clamped and a missing clock falls back to one frame", () => {
  assert.equal(elapsedSeconds(5000, 1000), 0.1);
  assert.equal(elapsedSeconds(Number.NaN, 0), 0.016);
  assert.equal(elapsedSeconds(10, 20), 0.001);
});
