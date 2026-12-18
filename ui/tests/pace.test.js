import test from "node:test";
import assert from "node:assert/strict";
import { createPacer } from "../engine/pace.js";

test("events leave in seq order, one at a time, about 70 ms apart", () => {
  const pacer = createPacer();
  pacer.push({ session: "north", kind: "tool", seq: 3 }, 0);
  pacer.push({ session: "north", kind: "tool", seq: 1 }, 0);
  pacer.push({ session: "north", kind: "edit", seq: 2 }, 0);
  assert.deepEqual(
    pacer.release(0).map((event) => event.seq),
    [1],
  );
  assert.equal(pacer.release(0.04).length, 0);
  assert.deepEqual(
    pacer.release(0.08).map((event) => event.seq),
    [2],
  );
  assert.equal(pacer.size(), 1);
});

test("a backlog older than two seconds compresses spacing and never merges events", () => {
  const pacer = createPacer();
  for (let seq = 1; seq <= 6; seq += 1) {
    pacer.push({ session: "north", kind: "tool", seq }, 0);
  }
  const first = pacer.release(2.1);
  assert.equal(first.length, 1);
  const burst = pacer.release(2.14);
  assert.ok(burst.length >= 1 && burst.length <= 3);
  assert.ok(burst.every((event, index) => index === 0 || event.seq === burst[index - 1].seq + 1));
  assert.equal(pacer.size(), 6 - first.length - burst.length);
});

test("the pacer keeps at most 64 events and drops the oldest", () => {
  const pacer = createPacer();
  for (let seq = 1; seq <= 70; seq += 1) pacer.push({ session: "north", kind: "tool", seq }, 0);
  assert.equal(pacer.size(), 64);
  assert.equal(pacer.release(0)[0].seq, 7);
});
