import {
  KNOB_HELP,
  PRESET_DEFAULTS,
  allKnobs,
  applyKnobPatch,
  knobRange,
  knobsFor,
  resetKnobs,
  setKnob,
} from "./engine/knobs.js";
import { MODES, SOURCES, createSimulator } from "./engine/sim.js";

const SETTINGS_KEY = "codescrawl.testPanel.settings";

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
}

function slider(label, value, range, help, onInput) {
  const wrap = el("label", { className: "tp-field", title: help || "" });
  const name = el("span", { text: label });
  const input = el("input", {
    type: "range",
    min: String(range.min),
    max: String(range.max),
    step: String(range.step),
    value: String(value),
  });
  const readout = el("span", { className: "tp-read", text: Number(value).toFixed(range.step < 1 ? 2 : 0) });
  input.addEventListener("input", () => {
    const next = Number(input.value);
    readout.textContent = next.toFixed(range.step < 1 ? 2 : 0);
    onInput(next);
  });
  wrap.append(name, input, readout);
  return { wrap, input, readout };
}

export function createTestPanel(host, hooks) {
  const sim = createSimulator();
  let open = false;
  let presetId = "spectrum";
  let settingsPath = "";
  let restored = false;
  const diag = {
    mode: "idle",
    activity: 0,
    events: 0,
    frameMs: 0,
    nearBlank: false,
  };

  const root = el("aside", { id: "test-panel", className: "test-panel", hidden: "true", "aria-label": "Test panel" });
  const head = el("div", { className: "tp-head" }, [
    el("strong", { text: "TEST PANEL" }),
    el("button", { type: "button", text: "Hide", onClick: () => setOpen(false) }),
  ]);
  const diagEl = el("dl", { className: "tp-diag" });
  const sessionHost = el("div", { className: "tp-sessions" });
  const knobHost = el("div", { className: "tp-knobs" });
  const jsonEl = el("textarea", { className: "tp-json", readonly: "true", rows: "6" });
  const pathEl = el("p", { className: "tp-path", text: "Settings JSON is copied or saved locally." });
  const actions = el("div", { className: "tp-actions" }, [
    el("button", { type: "button", text: "Start all", onClick: () => { sim.start(); paintSessions(); } }),
    el("button", { type: "button", text: "Stop all", onClick: () => { sim.stop(); paintSessions(); } }),
    el("button", { type: "button", text: "Repeat all", onClick: () => { sim.repeat(); paintSessions(); } }),
    el("button", { type: "button", text: "Reset knobs", onClick: () => { resetKnobs(); paintKnobs(); hooks.onKnobs?.(); } }),
    el("button", { type: "button", text: "Copy JSON", onClick: () => copySettings() }),
    el("button", { type: "button", text: "Save JSON", onClick: () => saveSettings() }),
  ]);

  root.append(head, diagEl, sessionHost, knobHost, actions, jsonEl, pathEl);
  host.append(root);

  function settingsObject() {
    return {
      version: 1,
      preset: presetId,
      knobs: allKnobs(),
      sessions: sim.snapshot(),
    };
  }

  function settingsText() {
    return `${JSON.stringify(settingsObject(), null, 2)}\n`;
  }

  async function copySettings() {
    const text = settingsText();
    jsonEl.value = text;
    try {
      await navigator.clipboard.writeText(text);
      pathEl.textContent = "Copied settings JSON to the clipboard.";
    } catch {
      pathEl.textContent = "Clipboard copy failed. The JSON is in the box below.";
    }
    try {
      window.localStorage.setItem(SETTINGS_KEY, text);
    } catch {
      /* Local storage is optional. */
    }
  }

  async function saveSettings() {
    const text = settingsText();
    jsonEl.value = text;
    try {
      window.localStorage.setItem(SETTINGS_KEY, text);
    } catch {
      /* Local storage is optional. */
    }
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) {
      settingsPath = "localStorage codescrawl.testPanel.settings";
      pathEl.textContent = `Saved in the app store. Path: ${settingsPath}`;
      return settingsPath;
    }
    try {
      settingsPath = await invoke("save_test_settings", { json: text });
      pathEl.textContent = `Saved ${settingsPath}`;
    } catch (error) {
      pathEl.textContent = `Could not save settings: ${error?.message || error}`;
    }
    return settingsPath;
  }

  function paintDiag() {
    diagEl.replaceChildren(
      row("Mode", diag.mode),
      row("Activity", diag.activity.toFixed(3)),
      row("Events", String(diag.events)),
      row("Frame", `${diag.frameMs.toFixed(1)} ms`),
      row("Near-blank", diag.nearBlank ? "yes" : "no"),
    );
  }

  function row(label, value) {
    const wrap = el("div");
    wrap.append(el("dt", { text: label }), el("dd", { text: value }));
    return wrap;
  }

  function paintSessions() {
    sessionHost.replaceChildren();
    sessionHost.append(el("div", { className: "panel-label", text: "SESSIONS" }));
    for (const session of sim.sessions()) {
      const card = el("article", { className: "tp-card" });
      card.append(el("strong", { text: session.project }));
      const source = el("select");
      for (const item of SOURCES) {
        const option = el("option", { value: item.source, text: item.label });
        if (item.source === session.source) option.selected = true;
        source.append(option);
      }
      source.addEventListener("change", () => {
        sim.configure(session.id, { source: source.value });
      });
      const mode = el("select");
      for (const item of MODES) {
        const option = el("option", { value: item, text: item });
        if (item === session.mode) option.selected = true;
        mode.append(option);
      }
      mode.addEventListener("change", () => {
        sim.configure(session.id, { mode: mode.value });
      });
      card.append(
        field("Source", source),
        field("Mode", mode),
        slider("Intensity", session.intensity, { min: 0, max: 1, step: 0.05 }, "Activity level for this session.", (value) => {
          sim.configure(session.id, { intensity: value });
        }).wrap,
        slider("Token rate", session.tokenRate, { min: 0, max: 80, step: 1 }, "Synthetic tokens per second.", (value) => {
          sim.configure(session.id, { tokenRate: value });
        }).wrap,
        slider("Event pace", session.eventPace, { min: 0, max: 8, step: 0.1 }, "Synthetic events per second.", (value) => {
          sim.configure(session.id, { eventPace: value });
        }).wrap,
      );
      const buttons = el("div", { className: "tp-row" }, [
        el("button", { type: "button", text: session.running ? "Running" : "Start", onClick: () => { sim.start(session.id); paintSessions(); } }),
        el("button", { type: "button", text: "Stop", onClick: () => { sim.stop(session.id); paintSessions(); } }),
        el("button", { type: "button", text: session.repeat ? "Repeating" : "Repeat", onClick: () => { sim.repeat(session.id); paintSessions(); } }),
      ]);
      card.append(buttons);
      sessionHost.append(card);
    }
  }

  function field(label, control) {
    const wrap = el("label", { className: "tp-field" });
    wrap.append(el("span", { text: label }), control);
    return wrap;
  }

  function paintKnobs() {
    knobHost.replaceChildren();
    knobHost.append(el("div", { className: "panel-label", text: `${presetId.toUpperCase()} KNOBS` }));
    const values = knobsFor(presetId);
    for (const key of Object.keys(PRESET_DEFAULTS[presetId] || PRESET_DEFAULTS.spectrum)) {
      knobHost.append(
        slider(key, values[key], knobRange(key), KNOB_HELP[key] || key, (value) => {
          setKnob(presetId, key, value);
          hooks.onKnobs?.();
        }).wrap,
      );
    }
  }

  function restoreSaved() {
    if (restored) return;
    restored = true;
    try {
      const raw = window.localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      applyKnobPatch(parsed.knobs);
      sim.restore(parsed.sessions);
    } catch {
      /* Ignore a bad saved blob. */
    }
  }

  function setOpen(next) {
    open = Boolean(next);
    root.hidden = !open;
    document.body.classList.toggle("test-panel-open", open);
    if (open) {
      restoreSaved();
      hooks.onOpen?.();
      paintSessions();
      paintKnobs();
      paintDiag();
      jsonEl.value = settingsText();
    } else {
      hooks.onClose?.();
    }
  }

  paintDiag();

  return {
    sim,
    isOpen() {
      return open;
    },
    setOpen,
    setPreset(id) {
      presetId = id;
      if (open) paintKnobs();
    },
    setDiagnostics(next) {
      Object.assign(diag, next);
      if (open) paintDiag();
    },
    settingsPath() {
      return settingsPath;
    },
  };
}
