import test from "node:test";
import assert from "node:assert/strict";
import { FIXTURES, createSimulator } from "../engine/sim.js";

test("the simulator uses only the fixture session names", () => {
  const sim = createSimulator();
  assert.deepEqual(
    sim.views().map((session) => session.project),
    ["Northwind", "Paperkite", "Lumenbay"],
  );
  assert.deepEqual(
    FIXTURES.map((item) => item.project),
    ["Northwind", "Paperkite", "Lumenbay"],
  );
});

test("start emits paced events and stop holds them", () => {
  const sim = createSimulator();
  sim.configure("northwind", { mode: "tool", eventPace: 10, intensity: 1, tokenRate: 20 });
  sim.start("northwind");
  const first = sim.step(0.05);
  assert.ok(first.events.length >= 1);
  assert.equal(first.events[0].session, "northwind");
  assert.equal(first.events[0].kind, "tool");
  assert.equal(first.sessions.find((session) => session.id === "northwind").status, "tool call");
  sim.stop("northwind");
  const quiet = sim.step(1);
  assert.equal(quiet.events.length, 0);
  assert.equal(quiet.sessions.find((session) => session.id === "northwind").status, "idle");
});

test("repeat restarts a session and keeps emitting", () => {
  const sim = createSimulator();
  sim.configure("paperkite", { mode: "edit", eventPace: 20, repeat: false });
  sim.start("paperkite");
  sim.step(0.1);
  sim.stop("paperkite");
  assert.equal(sim.sessions().find((session) => session.id === "paperkite").running, false);
  sim.repeat("paperkite");
  const again = sim.step(0.05);
  assert.ok(again.events.length >= 1);
  assert.equal(sim.sessions().find((session) => session.id === "paperkite").repeat, true);
});
