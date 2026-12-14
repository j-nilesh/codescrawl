import test from "node:test";
import assert from "node:assert/strict";
import { rateText, sourceText, statusWord, tokenLabel } from "../format.js";

test("full size shows the source in lowercase and compact uses a three-letter code", () => {
  assert.equal(sourceText("CLAUDE", false), "claude");
  assert.equal(sourceText("CODEX", true), "CDX");
  assert.equal(sourceText("GEMINI", true), "GEM");
  assert.equal(sourceText("GROK", true), "GRK");
  assert.equal(sourceText("COPILOT", true), "COP");
});

test("compact status words stay short", () => {
  assert.equal(statusWord("editing", false), "editing");
  assert.equal(statusWord("editing", true), "edit");
  assert.equal(statusWord("tool call", true), "tool");
  assert.equal(statusWord("thinking", true), "think");
});

test("compact token counts use a short form past 999", () => {
  assert.equal(tokenLabel({ tokens: 1240 }, false), "1,240 tok");
  assert.equal(tokenLabel({ tokens: 1240, since_open: true }, false), "1,240 tok since open");
  assert.equal(tokenLabel({ tokens: 1240 }, true), "1.2k");
  assert.equal(tokenLabel({ tokens: 999 }, true), "999");
  assert.equal(tokenLabel({ tokens: null }, true), "—");
});

test("a zero rate stays blank unless the session is idle", () => {
  assert.equal(rateText(null, "thinking"), "—");
  assert.equal(rateText(0, "thinking"), "—");
  assert.equal(rateText(0, "idle"), "0.0/s");
  assert.equal(rateText(12.44, "editing"), "12.4/s");
});
