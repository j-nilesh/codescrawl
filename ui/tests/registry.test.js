import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { visualizers, themes } from "../registry.js";

function stems(dir) {
  return readdirSync(new URL(dir, import.meta.url))
    .filter((name) => name.endsWith(".js"))
    .map((name) => name.replace(/\.js$/, ""));
}

test("every visualizer file is registered", () => {
  const files = stems("../visualizers/");
  const ids = visualizers.map((item) => item.id);
  assert.deepEqual(ids.slice().sort(), files.slice().sort());
  for (const item of visualizers) {
    assert.equal(typeof item.init, "function");
    assert.equal(typeof item.render, "function");
    assert.ok(item.kind === "2d" || item.kind === "webgl");
  }
});

test("every theme file is registered", () => {
  const files = stems("../themes/");
  const ids = themes.map((item) => item.id);
  assert.deepEqual(ids.slice().sort(), files.slice().sort());
  for (const theme of themes) {
    assert.ok(theme.palette.length >= 3);
    assert.ok(theme.css["--fg"]);
    assert.ok(theme.glow);
  }
});
