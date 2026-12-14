import test from "node:test";
import assert from "node:assert/strict";
import { BACKEND_SILENCE, keysHint, readerError, startBackend } from "../boot.js";

test("a rejected begin call explains that the log reader did not start", async () => {
  const details = [];
  await startBackend({
    invoke: async () => {
      throw new Error("backend unavailable");
    },
    listen: async () => {},
    setTimer: () => 1,
    clearTimer: () => {},
    onState: () => {},
    onDetail: (text) => details.push(text),
  });
  assert.deepEqual(details, [readerError(new Error("backend unavailable"))]);
  assert.match(details[0], /^Could not start the log reader: /);
});

test("silence for five seconds asks for a restart", async () => {
  let fire = null;
  let release = null;
  const details = [];
  const pending = startBackend({
    invoke: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    listen: async () => {},
    setTimer: (callback) => {
      fire = callback;
      return 1;
    },
    clearTimer: () => {},
    onState: () => {},
    onDetail: (text) => details.push(text),
  });
  await new Promise((resolve) => setImmediate(resolve));
  fire();
  assert.deepEqual(details, [BACKEND_SILENCE]);
  release({});
  await pending;
});

test("the footer hint counts the visible presets", () => {
  assert.equal(keysHint(6), "Keys 1–6 presets · H hide · T theme · C compact");
});
