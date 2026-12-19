import test from "node:test";
import assert from "node:assert/strict";
import {
  PRESET_DEFAULTS,
  allKnobs,
  applyKnobPatch,
  knobsFor,
  resetKnobs,
  setKnob,
  withKnobs,
} from "../engine/knobs.js";

test("preset knobs start at the shipped defaults", () => {
  resetKnobs();
  assert.equal(knobsFor("spectrum").pace, 1);
  assert.equal(knobsFor("spectrum").follow, 0.12);
  assert.equal(knobsFor("geometry").rings, 5);
  assert.equal(knobsFor("tunnel").ribs, 8);
  assert.deepEqual(allKnobs().plasma.gain, PRESET_DEFAULTS.plasma.gain);
});

test("changing a knob does not rewrite another preset", () => {
  resetKnobs();
  setKnob("scope", "amp", 1.8);
  assert.equal(knobsFor("scope").amp, 1.8);
  assert.equal(knobsFor("spectrum").pace, 1);
  resetKnobs();
});

test("withKnobs leaves a signal sample readable by the visualizers", () => {
  resetKnobs();
  const sample = withKnobs({ activity: 0.4, time: 1 }, "tunnel");
  assert.equal(sample.activity, 0.4);
  assert.equal(sample.knobs.flight, 1);
  applyKnobPatch({ tunnel: { flight: 2 } });
  assert.equal(knobsFor("tunnel").flight, 2);
  resetKnobs();
});
