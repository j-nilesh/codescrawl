import test from "node:test";
import assert from "node:assert/strict";
import { STORAGE_KEYS, readPref, writePref } from "../storage.js";

test("only the local settings keys are written", () => {
  assert.deepEqual(STORAGE_KEYS, [
    "codescrawl.preset",
    "codescrawl.theme",
    "codescrawl.hideDetails",
    "codescrawl.compact",
  ]);
  const saved = new Map();
  const storage = {
    getItem: (key) => (saved.has(key) ? saved.get(key) : null),
    setItem: (key, value) => saved.set(key, value),
  };
  writePref(storage, "codescrawl.preset", "plasma");
  writePref(storage, "codescrawl.theme", "ice-cyan");
  writePref(storage, "codescrawl.hideDetails", "1");
  writePref(storage, "codescrawl.compact", "1");
  assert.equal(readPref(storage, "codescrawl.preset", "spectrum"), "plasma");
  assert.equal(readPref(storage, "codescrawl.hideDetails", "0"), "1");
  assert.throws(() => writePref(storage, "codescrawl.other", "x"));
  assert.deepEqual([...saved.keys()].sort(), [...STORAGE_KEYS].sort());
});
