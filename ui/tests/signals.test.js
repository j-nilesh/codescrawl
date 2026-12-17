import test from "node:test";
import assert from "node:assert/strict";
import { createEngine, logRate, onsetMark } from "../engine/signals.js";

function toolEvent(seq, session = "north") {
  return { session, kind: "tool", tool: "Bash", seq };
}

function hold(engine, session, seconds, dt, eventsFor) {
  const steps = Math.round(seconds / dt);
  let sample = null;
  for (let i = 0; i < steps; i += 1) {
    const events = eventsFor ? eventsFor(i, dt) : [];
    engine.note([session], dt, events);
    sample = engine.sample();
  }
  return sample;
}

test("an onset is recorded for every forwarded event, including repeated tool calls", () => {
  const engine = createEngine();
  const session = { id: "north", status: "tool call", action: "Bash", active: true, output: 10, tokens: 10 };
  engine.note([session], 0.4, [toolEvent(1)]);
  engine.note([session], 0.4, [toolEvent(2)]);
  engine.note([session], 0.4, [toolEvent(3)]);
  const sample = engine.sample();
  const tools = sample.onsets.filter((onset) => onset.kind === "tool" && onset.tool === "Bash");
  assert.equal(tools.length, 3);
  assert.deepEqual(
    tools.map((onset) => onset.seq),
    [1, 2, 3],
  );
  assert.ok(sample.pulses.length >= 3);
});

test("lanes stay in first-seen order", () => {
  const engine = createEngine();
  const north = { id: "north", source: "claude", status: "thinking", action: "Thinking", active: true };
  const kite = { id: "kite", source: "codex", status: "tool call", action: "Bash", active: true };
  engine.note([north], 0.016, []);
  engine.note([north, kite], 0.016, []);
  engine.note([kite], 0.016, []);
  engine.note([kite, north], 0.016, []);
  const sample = engine.sample();
  const byId = Object.fromEntries(sample.sessions.map((item) => [item.id, item.lane]));
  assert.equal(byId.north, 0);
  assert.equal(byId.kite, 1);
  assert.equal(sample.sessions[0].id, "north");
  assert.equal(sample.sessions[1].id, "kite");
  assert.equal(sample.sessions[1].source, "codex");
});

test("activity falls below 0.05 after six idle seconds", () => {
  const engine = createEngine();
  const busy = { id: "north", status: "tool call", action: "Bash", active: true, output: 50, tokens: 50 };
  engine.note([busy], 0.016, [toolEvent(1)]);
  const hit = engine.sample();
  assert.ok(hit.activity > 0.8, `activity ${hit.activity}`);
  assert.ok(hit.beat > 0.8, `beat ${hit.beat}`);
  const idle = { id: "north", status: "idle", action: "Idle", active: false, output: 50, tokens: 50 };
  const settled = hold(engine, idle, 6, 0.05, () => []);
  assert.ok(settled.sinceEvent > 5.9, `since ${settled.sinceEvent}`);
  assert.ok(settled.activity < 0.05, `activity ${settled.activity}`);
  assert.equal(settled.mode, "idle");
});

test("beat decays with about a 0.6s time constant", () => {
  const engine = createEngine();
  const busy = { id: "north", status: "tool call", action: "Bash", active: true };
  engine.note([busy], 0.016, [toolEvent(1)]);
  const hit = engine.sample().beat;
  hold(engine, busy, 0.6, 0.02, () => []);
  const mid = engine.sample().beat;
  hold(engine, busy, 1.6, 0.02, () => []);
  const later = engine.sample().beat;
  assert.ok(mid < hit * 0.55, `${mid} vs ${hit}`);
  assert.ok(mid > 0.15, `mid ${mid}`);
  assert.ok(later < 0.08, `later ${later}`);
});

test("activity and beat are close across frame rates", () => {
  function run(dt) {
    const engine = createEngine();
    const session = { id: "north", status: "tool call", action: "Bash", active: true, output: 0, tokens: 1 };
    engine.note([session], dt, [toolEvent(1)]);
    return hold(engine, session, 1, dt, () => []);
  }
  const slow = run(1 / 30);
  const fast = run(1 / 60);
  assert.ok(Math.abs(slow.beat - fast.beat) < 0.05, `${slow.beat} vs ${fast.beat}`);
  assert.ok(Math.abs(slow.activity - fast.activity) < 0.08, `${slow.activity} vs ${fast.activity}`);
});

test("log-scaled token rates separate 1.6, 35 and 268 tok/s", () => {
  const low = logRate(1.6);
  const mid = logRate(35);
  const high = logRate(268);
  assert.ok(mid - low > 0.3, `${low} ${mid}`);
  assert.ok(high - mid > 0.2, `${mid} ${high}`);
  assert.ok(high < 1);

  function settle(tokPerSec) {
    const engine = createEngine();
    const session = { id: "north", status: "tool call", action: "Bash", active: true, output: 0, tokens: 1 };
    engine.note([session], 0.05, []);
    for (let i = 0; i < 80; i += 1) {
      session.output += tokPerSec * 0.05;
      session.tokens = session.output;
      engine.note([session], 0.05, []);
    }
    return engine.sample();
  }
  const a = settle(1.6).rate;
  const b = settle(35).rate;
  const c = settle(268).rate;
  assert.ok(b - a > 0.25, `${a} ${b}`);
  assert.ok(c - b > 0.15, `${b} ${c}`);
});

test("event rate rises for a session without token data", () => {
  const engine = createEngine();
  const grok = { id: "lumen", source: "grok", status: "tool call", action: "read_file", active: true };
  for (let seq = 1; seq <= 6; seq += 1) {
    engine.note([grok], 0.2, [{ session: "lumen", kind: "tool", tool: "read_file", seq }]);
  }
  const sample = engine.sample();
  assert.equal(sample.sessions[0].source, "grok");
  assert.ok(sample.eventRate > 0.2, `eventRate ${sample.eventRate}`);
  assert.equal(engine.rateFor("lumen"), null);
});

test("reduced motion is reported from the engine option", () => {
  assert.equal(createEngine({ reducedMotion: true }).sample().reducedMotion, true);
  assert.equal(createEngine({ reducedMotion: false }).sample().reducedMotion, false);
});

test("tool, edit and thinking marks have different shapes", () => {
  const tool = onsetMark("tool", 0.02);
  const edit = onsetMark("edit", 0.09);
  const thinking = onsetMark("thinking", 0.42);
  assert.ok(tool > 0.7);
  assert.ok(edit > tool);
  assert.ok(thinking > 0.4 && thinking < tool);
  assert.ok(onsetMark("tool", 0.4) < 0.05);
});

test("status changes still pulse when no event feed is present", () => {
  const engine = createEngine();
  const session = { id: "north", status: "idle", action: "Idle", active: false };
  engine.note([session], 0.016);
  session.status = "tool call";
  session.action = "Bash";
  session.active = true;
  engine.note([session], 0.016);
  const sample = engine.sample();
  assert.equal(sample.onsets.length, 1);
  assert.equal(sample.onsets[0].kind, "tool");
});
