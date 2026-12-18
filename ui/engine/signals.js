export function clampDt(dt) {
  if (!Number.isFinite(dt)) return 0.016;
  return Math.min(Math.max(dt, 0.001), 0.1);
}

export function stepToward(value, target, dt, tau) {
  const step = clampDt(dt);
  const k = 1 - Math.exp(-step / Math.max(tau, 0.001));
  return value + (target - value) * k;
}

export function hexRgb(hex) {
  const n = Number.parseInt(String(hex).slice(1), 16);
  if (!Number.isFinite(n)) return [1, 1, 1];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** log1p(tok/s) / log1p(300), so slow and fast streams stay visibly apart. */
export function logRate(tokPerSec) {
  const value = Number.isFinite(tokPerSec) ? Math.max(0, tokPerSec) : 0;
  return Math.min(1, Math.log1p(value) / Math.log1p(300));
}

export function hashSeed(text) {
  let h = 2166136261;
  const s = String(text ?? "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic unit interval. Replays stay comparable frame to frame. */
export function unitRand(seed) {
  let x = (seed >>> 0) || 1;
  x ^= x >>> 16;
  x = Math.imul(x, 2246822507);
  x ^= x >>> 13;
  x = Math.imul(x, 3266489909);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

const RANK = { editing: 1, "tool call": 0.72, thinking: 0.45, idle: 0.08 };
const AMBIENT = 0.18;
const KINDS = new Set(["thinking", "tool", "edit", "idle", "token", "activity"]);

/** Eased accent. Tool is one crisp pulse, edit a double pulse, thinking a slow swell. */
export function onsetEnvelope(kind, age) {
  if (!Number.isFinite(age) || age < 0 || age > 2.6) return 0;
  const rise = Math.min(1, age / 0.12);
  if (kind === "tool") return rise * Math.exp(-Math.max(0, age - 0.12) / 0.55);
  if (kind === "edit") {
    const first = rise * Math.exp(-Math.max(0, age - 0.12) / 0.48);
    const secondAge = age - 0.38;
    const second = secondAge <= 0 ? 0 : Math.min(1, secondAge / 0.1) * Math.exp(-Math.max(0, secondAge - 0.1) / 0.48);
    return Math.max(first, second * 0.92);
  }
  if (kind === "thinking") {
    const swell = Math.sin(Math.min(1, age / 0.85) * Math.PI);
    return swell * Math.exp(-Math.max(0, age - 0.85) / 0.8);
  }
  if (kind === "token" || kind === "activity") return rise * Math.exp(-age / 0.7) * 0.35;
  return rise * Math.exp(-age / 1.1) * 0.12;
}

export function accentLevel(onsets, kind) {
  let sum = 0;
  for (const onset of onsets || []) {
    if (kind && onset.kind !== kind) continue;
    sum += onsetEnvelope(onset.kind, onset.age) * (onset.strength || 1);
  }
  return Math.min(2, sum);
}

function prefersReduced(forced) {
  if (typeof forced === "boolean") return forced;
  try {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches === true;
  } catch {
    return false;
  }
}

export function createEngine(options = {}) {
  let energy = AMBIENT;
  let activity = AMBIENT;
  let rate = 0;
  let tokens = 0;
  let time = 0;
  let status = "idle";
  let mode = "idle";
  let activeSessions = 0;
  let eventRate = 0;
  let beat = 0;
  let onsets = [];
  const seen = new Map();
  const outputs = new Map();
  const rates = new Map();
  const displayRates = new Map();
  const lanes = new Map();
  const eventTimes = [];
  const reducedMotion = prefersReduced(options.reducedMotion);

  function laneFor(session) {
    const id = String(session || "");
    if (!lanes.has(id)) lanes.set(id, lanes.size);
    return lanes.get(id);
  }

  return {
    note(sessions, dt) {
      const step = clampDt(dt);
      let target = AMBIENT;
      status = "idle";
      activeSessions = 0;
      let total = 0;
      let outputSum = 0;
      let haveOutput = false;
      let instant = 0;
      const touched = new Set();
      const live = [];
      for (const session of sessions || []) {
        const weight = RANK[session.status] ?? 0.08;
        if (session.active) activeSessions += 1;
        if (weight > target) {
          target = Math.max(AMBIENT, weight);
          status = session.status;
        }
        if (typeof session.tokens === "number") total += session.tokens;
        if (touched.has(session.id)) continue;
        touched.add(session.id);
        seen.set(session.id, `${session.status}|${session.action}`);
        const lane = laneFor(session.id);
        let sessionRate = null;
        if (typeof session.output === "number") {
          haveOutput = true;
          outputSum += session.output;
          const before = outputs.get(session.id);
          const delta = before == null ? 0 : Math.max(0, session.output - before);
          outputs.set(session.id, session.output);
          const current = rates.get(session.id) ?? 0;
          const shown = displayRates.get(session.id) ?? 0;
          const goal = session.status === "idle" ? 0 : delta / step;
          rates.set(session.id, stepToward(current, goal, step, 3));
          displayRates.set(session.id, stepToward(shown, goal, step, 1));
          sessionRate = displayRates.get(session.id);
          instant += delta / step;
        } else {
          rates.set(session.id, null);
          displayRates.set(session.id, null);
        }
        live.push({
          id: session.id,
          lane,
          status: session.status,
          active: Boolean(session.active),
          rate: sessionRate,
        });
      }
      if (!haveOutput) instant = 0;
      const cutoff = time - 2;
      while (eventTimes.length && eventTimes[0] < cutoff) eventTimes.shift();
      eventRate = eventTimes.length / 2;
      const drive = Math.max(logRate(instant), Math.min(1, eventRate / 4), status === "idle" ? 0 : 0.25);
      const goal = AMBIENT + (1 - AMBIENT) * drive;
      const tau = goal > activity ? 0.15 : 2;
      activity = stepToward(activity, goal, step, tau);
      if (activity < AMBIENT) activity = AMBIENT;
      energy = stepToward(energy, Math.max(AMBIENT, target), step, energy < target ? 0.15 : 1.8);
      if (energy < AMBIENT) energy = AMBIENT;
      rate = stepToward(rate, status === "idle" ? 0 : instant, step, 3);
      tokens = stepToward(tokens, total, step, 0.7);
      time += reducedMotion ? step * 0.28 : step;
      onsets = onsets
        .map((onset) => ({ ...onset, age: onset.age + step }))
        .filter((onset) => onset.age < 2.6)
        .slice(-24);
      mode = status === "tool call" ? "tool" : status === "editing" ? "edit" : status;
      this._sessions = live;
    },
    mark(event) {
      if (!event || !KINDS.has(event.kind)) return;
      const strength =
        event.kind === "edit" ? 1 : event.kind === "tool" ? 0.9 : event.kind === "thinking" ? 0.55 : 0.28;
      onsets.push({
        kind: event.kind,
        age: 0,
        lane: laneFor(event.session),
        strength,
        seq: event.seq,
        tool: event.tool || null,
      });
      eventTimes.push(time);
      beat += 1;
    },
    rateFor(id) {
      return displayRates.get(id);
    },
    sample() {
      return {
        energy,
        activity,
        tokenRate: rate,
        eventRate,
        tokens,
        status,
        mode,
        beat,
        activeSessions,
        time,
        reducedMotion,
        sessions: this._sessions || [],
        onsets: onsets.map((onset) => ({ ...onset })),
        pulses: onsets.map((onset) => ({ ...onset })),
      };
    },
  };
}
