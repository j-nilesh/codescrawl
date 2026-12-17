import { visualizers, themes } from "./registry.js";
import { createEngine } from "./engine/signals.js";
import { readPref, writePref } from "./storage.js";
import { EMPTY_COPY, keysHint, startBackend } from "./boot.js";
import { rateText, sourceText, statusWord, tokenLabel } from "./format.js";

const engine = createEngine();
const storage = window.localStorage;
let sessions = [];
let presetId = readPref(storage, "codescrawl.preset", "spectrum");
let themeId = readPref(storage, "codescrawl.theme", "lcd-green");
let hideDetails = readPref(storage, "codescrawl.hideDetails", "0") === "1";
let compact = readPref(storage, "codescrawl.compact", "0") === "1";
let current = null;
let canvas = null;
let last = performance.now();
let bootFlags = { cycle: false, selftest: false };
let overallRate = 0;
let rawDetail = "Starting…";
let mode = "LIVE";
let looping = false;
let resizeTimer = 0;
let queuedEvents = [];
let sawFeed = false;
let lastRender = 0;

const listEl = () => document.getElementById("list");
const nowEl = () => document.getElementById("now");
const rateEl = () => document.getElementById("rate");
const stageEl = () => document.getElementById("stage-wrap");

function themeById(id) {
  return themes.find((item) => item.id === id) || themes[0];
}

function visibleVisualizers() {
  return visualizers.filter((item) => {
    let ok = false;
    try {
      ok = item.supported() !== false;
    } catch {
      ok = false;
    }
    if (!ok) console.info(`PRESET_HIDDEN ${item.id}`);
    return ok;
  });
}

function applyTheme(id) {
  themeId = themeById(id).id;
  const theme = themeById(themeId);
  for (const [key, value] of Object.entries(theme.css)) {
    document.documentElement.style.setProperty(key, value);
  }
  document.querySelectorAll("[data-theme]").forEach((button) => {
    button.classList.toggle("on", button.dataset.theme === themeId);
  });
  current?.setTheme?.(theme);
  writePref(storage, "codescrawl.theme", themeId);
  document.title = `CodeScrawl | ${presetId} | ${themeId}`;
}

function mount(id) {
  const available = visibleVisualizers();
  const viz = available.find((item) => item.id === id) || available[0];
  if (!viz) return;
  presetId = viz.id;
  if (current?.dispose) current.dispose();
  const wrap = stageEl();
  const overlay = wrap.querySelector(".now-wrap");
  canvas = document.createElement("canvas");
  wrap.replaceChildren(canvas);
  if (overlay) wrap.appendChild(overlay);
  const rect = wrap.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(2, Math.floor(rect.width * dpr));
  canvas.height = Math.max(2, Math.floor(rect.height * dpr));
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  const theme = themeById(themeId);
  viz.init({ canvas, width: canvas.width, height: canvas.height, dpr, theme });
  viz.setTheme?.(theme);
  current = viz;
  document.querySelectorAll("[data-preset]").forEach((button) => {
    button.classList.toggle("on", button.dataset.preset === presetId);
  });
  writePref(storage, "codescrawl.preset", presetId);
  document.title = `CodeScrawl | ${presetId} | ${themeId}`;
}

function resizeCanvas() {
  if (!canvas || !current) return;
  const rect = stageEl().getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(2, Math.floor(rect.width * dpr));
  const height = Math.max(2, Math.floor(rect.height * dpr));
  if (canvas.width === width && canvas.height === height) return;
  canvas.width = width;
  canvas.height = height;
  current.resize?.({ width, height, dpr });
}

function paintDetail() {
  const el = document.getElementById("detail");
  if (!el) return;
  el.textContent = hideDetails
    ? "Reading local session logs on this computer."
    : rawDetail;
}

function rateLabel(session) {
  return rateText(engine.rateFor(session.id), session.status);
}

function renderList() {
  const host = listEl();
  host.replaceChildren();
  if (sessions.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = EMPTY_COPY;
    const button = document.createElement("button");
    button.type = "button";
    button.id = "demo";
    button.textContent = mode === "DEMO" ? "Back to live" : "Watch demo";
    button.addEventListener("click", () => {
      const command = mode === "DEMO" ? "begin" : "start_demo";
      window.__TAURI__?.core?.invoke(command)?.catch((error) => {
        rawDetail = `Could not start the log reader: ${error?.message || error}`;
        paintDetail();
      });
    });
    host.append(empty, button);
  }
  sessions.forEach((session, index) => {
    const row = document.createElement("article");
    row.className = "row";
    if (session.active) row.classList.add("active");
    const project = hideDetails ? `Session ${index + 1}` : session.project;
    const action = hideDetails ? session.status : session.action;
    row.innerHTML = `<header><strong></strong><span class="src"></span></header><div class="meta"><span class="pill"><span class="dot" aria-hidden="true"></span><span class="pill-label"></span></span><span class="tok"></span></div><p class="action"></p>`;
    row.querySelector("strong").textContent = project;
    row.querySelector(".src").textContent = sourceText(session.label, compact);
    const pill = row.querySelector(".pill");
    pill.dataset.status = session.status;
    pill.querySelector(".pill-label").textContent = statusWord(session.status, compact);
    row.querySelector(".tok").textContent = `${tokenLabel(session, compact)} · ${rateLabel(session)}`;
    row.querySelector(".action").textContent = action;
    host.appendChild(row);
  });
  const lead = sessions.find((session) => session.active) || sessions[0];
  nowEl().textContent = lead ? `${hideDetails ? "Session" : lead.project} · ${lead.status}` : "Waiting";
  const finite = sessions.some((session) => engine.rateFor(session.id) != null);
  rateEl().textContent = finite ? `${Math.max(0, overallRate).toFixed(1)} tok/s` : "— tok/s";
  const actionEl = document.getElementById("now-action");
  if (actionEl) {
    const showAction = compact && lead && !hideDetails;
    actionEl.hidden = !showAction;
    actionEl.textContent = showAction ? lead.action : "";
  }
  document.getElementById("hide").classList.toggle("pressed", hideDetails);
  paintDetail();
}

function startFrame() {
  if (looping) return;
  looping = true;
  last = performance.now();
  requestAnimationFrame(frame);
}

function frame(now) {
  if (document.hidden) {
    looping = false;
    return;
  }
  const dt = Math.min(Math.max((now - last) / 1000, 0.001), 0.1);
  last = now;
  const batch = sawFeed ? queuedEvents.splice(0, queuedEvents.length) : undefined;
  engine.note(sessions, dt, batch);
  const signals = engine.sample();
  overallRate = signals.tokenRate;
  const idle = signals.activity < 0.05 && signals.sinceEvent > 6;
  if (idle && now - lastRender < 1000 / 12) {
    requestAnimationFrame(frame);
    return;
  }
  lastRender = now;
  current?.update(signals);
  current?.render(dt);
  requestAnimationFrame(frame);
}

function buildControls() {
  const presets = document.getElementById("presets");
  const themeHost = document.getElementById("themes");
  for (const viz of visibleVisualizers()) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.preset = viz.id;
    button.dataset.name = viz.name;
    button.setAttribute("aria-label", viz.name);
    button.addEventListener("click", () => mount(viz.id));
    presets.appendChild(button);
  }
  for (const theme of themes) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "swatch";
    button.dataset.theme = theme.id;
    button.title = theme.name;
    button.setAttribute("aria-label", theme.name);
    button.style.background = theme.css["--fg"];
    button.addEventListener("click", () => applyTheme(theme.id));
    themeHost.appendChild(button);
  }
  paintPresetLabels();
  const keys = document.getElementById("keys");
  if (keys) keys.textContent = keysHint(visibleVisualizers().length);
  document.getElementById("hide").addEventListener("click", () => {
    hideDetails = !hideDetails;
    writePref(storage, "codescrawl.hideDetails", hideDetails ? "1" : "0");
    renderList();
  });
  document.getElementById("compact").addEventListener("click", () => {
    setCompact(!compact);
  });
  paintCompact();
}

function paintCompact() {
  document.body.classList.toggle("compact", compact);
  const button = document.getElementById("compact");
  if (!button) return;
  button.textContent = compact ? "Full size" : "Compact";
  button.classList.toggle("pressed", compact);
  button.setAttribute("aria-pressed", compact ? "true" : "false");
  paintPresetLabels();
  renderList();
}

function paintPresetLabels() {
  const viz = document.querySelector(".viz");
  const narrow = compact && viz && viz.clientWidth > 0 && viz.clientWidth < 600;
  document.querySelectorAll("[data-preset]").forEach((button) => {
    const name = button.dataset.name || "";
    button.textContent = narrow ? name.slice(0, 4) : name;
  });
}

async function setCompact(next) {
  compact = next;
  writePref(storage, "codescrawl.compact", compact ? "1" : "0");
  paintCompact();
  try {
    await window.__TAURI__?.core?.invoke("set_compact", { compact });
  } catch {
    /* The layout still changes when the window command is unavailable. */
  }
  resizeCanvas();
  paintPresetLabels();
}

function onKey(event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const index = Number(event.key) - 1;
  const available = visibleVisualizers();
  if (index >= 0 && index < available.length) mount(available[index].id);
  if (event.key === "h") {
    hideDetails = !hideDetails;
    writePref(storage, "codescrawl.hideDetails", hideDetails ? "1" : "0");
    renderList();
  }
  if (event.key === "c" && !event.repeat) setCompact(!compact);
  if (event.key === "t") {
    const at = themes.findIndex((item) => item.id === themeId);
    applyTheme(themes[(at + 1) % themes.length].id);
  }
}

async function measure(viz) {
  mount(viz.id);
  const samples = [];
  let previous = performance.now();
  for (let i = 0; i < 40; i += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const now = performance.now();
    samples.push(now - previous);
    previous = now;
    engine.note(sessions, 0.016);
    const signals = engine.sample();
    current?.update(signals);
    current?.render(0.016);
  }
  samples.sort((a, b) => a - b);
  const avg = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  const p95 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))];
  return { avg, p95 };
}

function finiteOr(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function probeSession(id, status, output) {
  return {
    id,
    source: "claude",
    status,
    action: status,
    tokens: output,
    output,
    active: status !== "idle",
  };
}

function paintProbe(viz, probe, frames, dt, list, events) {
  for (let i = 0; i < frames; i += 1) {
    probe.note(list, dt, i === 0 ? events : []);
    const signals = probe.sample();
    viz.update(signals);
    viz.render(dt);
  }
}

function grabStage(viz) {
  const canvas = viz.canvas;
  if (!canvas || canvas.width < 2 || canvas.height < 2) return null;
  try {
    if (viz.gl) {
      const gl = viz.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    }
    if (!viz.ctx) return null;
    return viz.ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  } catch {
    return null;
  }
}

function diffRatio(left, right) {
  if (!left || !right) return 0;
  const pixels = Math.floor(Math.min(left.length, right.length) / 4);
  if (!pixels) return 0;
  let changed = 0;
  let seen = 0;
  for (let i = 0; i < pixels; i += 2) {
    const offset = i * 4;
    const delta =
      Math.abs(left[offset] - right[offset]) +
      Math.abs(left[offset + 1] - right[offset + 1]) +
      Math.abs(left[offset + 2] - right[offset + 2]);
    if (delta > 24) changed += 1;
    seen += 1;
  }
  return seen ? changed / seen : 0;
}

function syncGl(viz) {
  const gl = viz.gl;
  if (!gl) return;
  if (!viz.syncPixel) viz.syncPixel = new Uint8Array(4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, viz.syncPixel);
}

function timeCost(viz, probe, frames, dt, list, eventsFor) {
  let total = 0;
  for (let i = 0; i < frames; i += 1) {
    probe.note(list, dt, eventsFor(i));
    const signals = probe.sample();
    const started = performance.now();
    viz.update(signals);
    viz.render(dt);
    syncGl(viz);
    total += performance.now() - started;
  }
  return total / frames;
}

function probePreset(viz) {
  const idleList = [probeSession("north", "idle", 40), probeSession("kite", "idle", 20)];
  const idleProbe = createEngine();
  for (let i = 0; i < 80; i += 1) idleProbe.note(idleList, 0.1, []);
  paintProbe(viz, idleProbe, 3, 0.016, idleList, []);
  const idleA = grabStage(viz);
  for (let i = 0; i < 10; i += 1) idleProbe.note(idleList, 0.1, []);
  paintProbe(viz, idleProbe, 3, 0.016, idleList, []);
  const idleB = grabStage(viz);

  function kindFrame(kind, status) {
    const probe = createEngine();
    const quiet = [probeSession("north", "idle", 30), probeSession("kite", "idle", 10)];
    for (let i = 0; i < 30; i += 1) probe.note(quiet, 0.05, []);
    const list = [probeSession("north", status, 420), probeSession("kite", "idle", 10)];
    const tool = kind === "edit" ? "Edit" : kind === "thinking" ? null : "Bash";
    paintProbe(viz, probe, 18, 0.016, list, [{ session: "north", kind, tool, seq: 1 }]);
    return grabStage(viz);
  }

  const thinking = kindFrame("thinking", "thinking");
  const tool = kindFrame("tool", "tool call");
  const edit = kindFrame("edit", "editing");
  const multiProbe = createEngine();
  const multiList = [
    probeSession("north", "tool call", 500),
    probeSession("kite", "editing", 280),
    probeSession("lumen", "thinking", 90),
  ];
  paintProbe(viz, multiProbe, 18, 0.016, multiList, [
    { session: "north", kind: "tool", tool: "Bash", seq: 11 },
    { session: "kite", kind: "edit", tool: "Edit", seq: 12 },
    { session: "lumen", kind: "thinking", tool: null, seq: 13 },
  ]);
  const multi = grabStage(viz);

  const beatProbe = createEngine();
  const beatList = [probeSession("north", "tool call", 180)];
  paintProbe(viz, beatProbe, 8, 0.016, beatList, []);
  let previous = grabStage(viz);
  let beat3 = 1;
  for (let seq = 1; seq <= 3; seq += 1) {
    paintProbe(viz, beatProbe, 14, 0.016, beatList, [{ session: "north", kind: "tool", tool: "Bash", seq }]);
    const framePixels = grabStage(viz);
    beat3 = Math.min(beat3, diffRatio(previous, framePixels));
    previous = framePixels;
  }

  const activeList = [
    probeSession("north", "tool call", 640),
    probeSession("kite", "editing", 240),
    probeSession("lumen", "thinking", 80),
  ];
  const activeProbe = createEngine();
  const activeMs = timeCost(viz, activeProbe, 24, 0.016, activeList, (index) =>
    index % 6 === 0
      ? [{ session: "north", kind: "tool", tool: "Bash", seq: 100 + index }]
      : [],
  );
  const idleCost = createEngine();
  for (let i = 0; i < 80; i += 1) idleCost.note(idleList, 0.1, []);
  const idleMs = timeCost(viz, idleCost, 12, 0.016, idleList, () => []);
  return {
    activeMs: finiteOr(activeMs),
    idleMs: finiteOr(idleMs),
    idleBurst: Math.min(1, finiteOr(Math.max(diffRatio(idleA, tool), diffRatio(idleA, multi)))),
    idlePair: Math.min(1, finiteOr(diffRatio(idleA, idleB))),
    thinkTool: Math.min(1, finiteOr(diffRatio(thinking, tool))),
    toolEdit: Math.min(1, finiteOr(diffRatio(tool, edit))),
    thinkEdit: Math.min(1, finiteOr(diffRatio(thinking, edit))),
    beat3: Math.min(1, finiteOr(beat3)),
  };
}

async function runSelfTest() {
  const available = visibleVisualizers();
  const gl = document.createElement("canvas").getContext("webgl2");
  const timings = [];
  for (const viz of available) {
    const { avg, p95 } = await measure(viz);
    let extra = {
      activeMs: 0,
      idleMs: 0,
      idleBurst: 0,
      idlePair: 0,
      thinkTool: 0,
      toolEdit: 0,
      thinkEdit: 0,
      beat3: 0,
    };
    try {
      extra = probePreset(current);
    } catch (error) {
      console.info(`REACTCHECK ${viz.id} ${error && error.message ? error.message : error}`);
    }
    timings.push({ id: viz.id, avg, p95, ...extra });
    const pass =
      extra.idleBurst >= 0.08 &&
      extra.idlePair <= 0.035 &&
      extra.thinkTool >= 0.02 &&
      extra.toolEdit >= 0.02 &&
      extra.thinkEdit >= 0.02 &&
      extra.beat3 >= 0.015;
    console.info(
      `REACTCHECK ${viz.id} burst=${extra.idleBurst.toFixed(3)} idlepair=${extra.idlePair.toFixed(3)} thinktool=${extra.thinkTool.toFixed(3)} tooledit=${extra.toolEdit.toFixed(3)} thinkedit=${extra.thinkEdit.toFixed(3)} beat3=${extra.beat3.toFixed(3)} active=${extra.activeMs.toFixed(2)} idle=${extra.idleMs.toFixed(2)} ok=${pass ? 1 : 0}`,
    );
  }
  await window.__TAURI__.core.invoke("report_selftest", {
    report: { webgl: Boolean(gl), presets: available.length, timings },
  });
}

function applyBoot(flags) {
  bootFlags = flags;
  if (flags.preset) presetId = flags.preset;
  if (flags.theme) themeId = flags.theme;
  applyTheme(themeId);
  mount(presetId);
  if (flags.cycle) {
    const order = ["particles", "scope", "plasma", "geometry", "tunnel"];
    order.forEach((id, index) => {
      window.setTimeout(() => mount(id), 1600 * (index + 1));
    });
    window.setTimeout(() => applyTheme("amber-terminal"), 2200);
    window.setTimeout(() => applyTheme("synthwave"), 5200);
  }
  if (flags.selftest) runSelfTest();
}

function applyState(payload) {
  sessions = payload.sessions || [];
  if (Array.isArray(payload.events)) {
    sawFeed = true;
    for (let i = 0; i < payload.events.length; i += 1) queuedEvents.push(payload.events[i]);
    if (queuedEvents.length > 64) queuedEvents.splice(0, queuedEvents.length - 64);
  }
  mode = (payload.mode || "live").toUpperCase();
  const modeLabel = document.getElementById("mode-label");
  if (modeLabel) modeLabel.textContent = mode;
  rawDetail = payload.detail || "";
  renderList();
}

async function boot() {
  document.body.classList.toggle("compact", compact);
  buildControls();
  if (compact) setCompact(true);
  applyTheme(themeId);
  mount(presetId);
  renderList();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) startFrame();
  });
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeCanvas();
      paintPresetLabels();
    }, 150);
  });
  startFrame();
  const tauri = window.__TAURI__;
  if (!tauri) return;
  let primed = false;
  try {
    const version = await tauri.app?.getVersion?.();
    const versionEl = document.getElementById("version");
    if (version && versionEl) versionEl.textContent = version;
  } catch {
    /* The version label stays blank when the command is unavailable. */
  }
  await startBackend({
    invoke: (command) => tauri.core.invoke(command),
    listen: (name, handler) =>
      tauri.event.listen(name, (event) => {
        handler(event);
        if (!primed) {
          primed = true;
          applyBoot(event.payload || {});
        }
      }),
    setTimer: (callback, ms) => window.setTimeout(callback, ms),
    clearTimer: (id) => window.clearTimeout(id),
    onState: (payload) => {
      applyState(payload);
      if (!primed) {
        primed = true;
        applyBoot(payload);
      }
    },
    onDetail: (text) => {
      rawDetail = text;
      paintDetail();
    },
  });
}

boot();
