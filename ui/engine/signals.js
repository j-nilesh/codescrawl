export function clampDt(dt) {
  if (!Number.isFinite(dt)) return 0.016;
  return Math.min(Math.max(dt, 0.001), 0.1);
}

export function stepToward(value, target, dt, tau) {
  const step = clampDt(dt);
  const k = 1 - Math.exp(-step / tau);
  return value + (target - value) * k;
}

export function hexRgb(hex) {
  const n = Number.parseInt(String(hex).slice(1), 16);
  if (!Number.isFinite(n)) return [1, 1, 1];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** log1p(tok/s) / log1p(300), so 1.6, 35 and 268 tok/s stay visibly apart. */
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

/** Deterministic unit interval from an integer seed. Replay stays frame-stable. */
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
const KINDS = new Set(["thinking", "tool", "edit", "idle", "token"]);
const ONSET_LIFE = 2.8;

export function kindSignature(kind) {
  switch (kind) {
    case "thinking":
      return { strength: 0.55, sharp: 0.15, ticks: 1, swell: 1, life: 1.6 };
    case "tool":
      return { strength: 1, sharp: 1, ticks: 1, swell: 0.1, life: 0.45 };
    case "edit":
      return { strength: 1, sharp: 0.85, ticks: 2, swell: 0.2, life: 0.7 };
    case "token":
      return { strength: 0.28, sharp: 0.2, ticks: 1, swell: 0.5, life: 0.8 };
    default:
      return { strength: 0.16, sharp: 0, ticks: 1, swell: 0.3, life: 1.8 };
  }
}

/** Characteristic waveform for one event. Tool is a spike, edit a double tick, thinking a hump. */
export function onsetMark(kind, age) {
  if (!Number.isFinite(age) || age < 0 || age > 2.6) return 0;
  if (kind === "tool") return Math.exp(-age * 16) * 1.15;
  if (kind === "edit") {
    return Math.exp(-age * 13) * 1.05 + Math.exp(-Math.abs(age - 0.09) * 13) * 1.05;
  }
  if (kind === "thinking") return Math.exp(-((age - 0.42) ** 2) * 3.2) * 0.62;
  if (kind === "token") return Math.exp(-age * 5) * 0.22;
  return Math.exp(-age * 0.7) * 0.05;
}

export function paletteShade(palette, lane) {
  const colors = palette && palette.length ? palette : ["#000000", "#333333", "#cccccc", "#ffffff"];
  const foreground = colors.length > 2 ? colors.slice(2).concat(colors.slice(1, 2)) : colors.slice(1);
  const pool = foreground.length ? foreground : colors;
  const index = Math.abs(Number(lane) || 0) % pool.length;
  return pool[index];
}

export function lanePoint(lane) {
  const index = Math.abs(Number(lane) || 0);
  const col = index % 4;
  const row = Math.floor(index / 4) % 2;
  return [-0.66 + col * 0.44, 0.38 - row * 0.62];
}

function modeName(status) {
  if (status === "editing") return "editing";
  if (status === "tool call") return "tool";
  if (status === "thinking") return "thinking";
  return "idle";
}

function cleanTool(tool) {
  if (tool == null) return null;
  const text = String(tool)
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 24);
  return text || null;
}

function prefersReduced(forced) {
  if (typeof forced === "boolean") return forced;
  try {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches === true;
  } catch {
    return false;
  }
}

function pruneTimes(times, now) {
  const cutoff = now - 5;
  let drop = 0;
  while (drop < times.length && times[drop] < cutoff) drop += 1;
  if (drop) times.splice(0, drop);
}

function rateFromCount(count) {
  return Math.min(1, Math.log1p(count / 5) / Math.log1p(4));
}

function sessionIsIdle(session) {
  return !session || !session.active || (session.status || "idle") === "idle";
}

export function createEngine(options = {}) {
  let energy = 0.08;
  let tokenRate = 0;
  let visualRaw = 0;
  let tokens = 0;
  let time = 0;
  let status = "idle";
  let activeSessions = 0;
  let sinceEvent = 30;
  let beat = 0;
  let eventRate = 0;
  let activity = 0;
  let mode = "idle";
  let fallbackSeq = 1;
  const pulses = [];
  const onsets = [];
  const eventTimes = [];
  const tracks = new Map();
  const seen = new Map();
  const outputs = new Map();
  const rates = new Map();
  let present = [];
  let nextLane = 0;
  const motionOverride = options.reducedMotion;

  function trackFor(session) {
    let track = tracks.get(session.id);
    if (!track) {
      track = {
        id: session.id,
        lane: nextLane,
        source: session.source || "",
        level: 0.08,
        rateRaw: 0,
        beat: 0,
        lastOnsetAge: 99,
        lastKind: "idle",
        lastTool: null,
        eventTimes: [],
        eventRate: 0,
        mode: "idle",
        active: false,
      };
      nextLane += 1;
      tracks.set(session.id, track);
    }
    if (session.source) track.source = session.source;
    return track;
  }

  function addOnset(raw) {
    const kind = KINDS.has(raw.kind) ? raw.kind : "idle";
    const sig = kindSignature(kind);
    const sessionId = raw.session == null ? "" : String(raw.session);
    if (sessionId && !tracks.has(sessionId)) trackFor({ id: sessionId, source: "" });
    const track = sessionId ? tracks.get(sessionId) : null;
    const onset = {
      kind,
      session: sessionId,
      tool: cleanTool(raw.tool),
      age: 0,
      strength: sig.strength,
      lane: track ? track.lane : 0,
      seq: Number.isFinite(raw.seq) ? raw.seq : fallbackSeq++,
    };
    onsets.push(onset);
    pulses.push({ kind, age: 0, strength: sig.strength });
    beat = Math.min(1, beat + sig.strength);
    eventTimes.push(time);
    if (track) {
      track.beat = Math.min(1, track.beat + sig.strength);
      track.lastOnsetAge = 0;
      track.lastKind = kind;
      track.lastTool = onset.tool;
      track.eventTimes.push(time);
    }
  }

  return {
    note(sessions, dt, events) {
      const step = clampDt(dt);
      time += step;
      const list = Array.isArray(sessions) ? sessions : [];
      const feed = Array.isArray(events) ? events : null;

      let write = 0;
      for (let i = 0; i < onsets.length; i += 1) {
        onsets[i].age += step;
        if (onsets[i].age < ONSET_LIFE) onsets[write++] = onsets[i];
      }
      onsets.length = write;
      if (onsets.length > 48) onsets.splice(0, onsets.length - 48);

      let pulseWrite = 0;
      for (let i = 0; i < pulses.length; i += 1) {
        pulses[i].age += step;
        if (pulses[i].age < 2.2) pulses[pulseWrite++] = pulses[i];
      }
      pulses.length = pulseWrite;
      if (pulses.length > 24) pulses.splice(0, pulses.length - 24);

      beat = stepToward(beat, 0, step, 0.6);

      let target = 0.08;
      status = "idle";
      activeSessions = 0;
      let total = 0;
      let haveOutput = false;
      let instant = 0;
      const touched = new Set();
      const pending = [];
      present = [];
      let leadWeight = -1;
      let leadAge = Infinity;
      mode = "idle";

      for (const session of list) {
        if (!session || session.id == null) continue;
        const weight = RANK[session.status] ?? 0.08;
        if (session.active) activeSessions += 1;
        if (weight > target) {
          target = weight;
          status = session.status || "idle";
        }
        if (typeof session.tokens === "number") total += session.tokens;
        if (touched.has(session.id)) continue;
        touched.add(session.id);
        present.push(session.id);
        const track = trackFor(session);
        track.level = stepToward(track.level, weight, step, 0.32);
        track.beat = stepToward(track.beat, 0, step, 0.6);
        if (track.lastOnsetAge < 90) track.lastOnsetAge = Math.min(99, track.lastOnsetAge + step);
        track.mode = modeName(session.status);
        track.active = Boolean(session.active) && track.mode !== "idle";

        const mark = `${session.status}|${session.action}`;
        const prev = seen.get(session.id);
        if (feed == null && prev && prev !== mark) pending.push({ id: session.id, kind: track.mode === "editing" ? "edit" : track.mode });
        seen.set(session.id, mark);

        if (typeof session.output === "number") {
          haveOutput = true;
          const before = outputs.get(session.id);
          const delta = before == null ? 0 : Math.max(0, session.output - before);
          outputs.set(session.id, session.output);
          const current = rates.get(session.id) ?? 0;
          const goal = session.status === "idle" ? 0 : delta / step;
          rates.set(session.id, stepToward(current, goal, step, 3));
          track.rateRaw = stepToward(track.rateRaw, goal, step, 1);
          instant += delta / step;
        } else {
          rates.set(session.id, null);
          track.rateRaw = stepToward(track.rateRaw, 0, step, 1);
        }

        if (weight > leadWeight || (weight === leadWeight && track.lastOnsetAge < leadAge)) {
          leadWeight = weight;
          leadAge = track.lastOnsetAge;
          mode = track.mode;
        }
      }

      if (!haveOutput) instant = 0;
      energy = stepToward(energy, target, step, 0.32);
      tokenRate = stepToward(tokenRate, status === "idle" ? 0 : instant, step, 3);
      visualRaw = stepToward(visualRaw, status === "idle" ? 0 : instant, step, 1);
      tokens = stepToward(tokens, total, step, 0.7);

      let added = 0;
      if (feed) {
        for (const event of feed) {
          addOnset(event);
          added += 1;
        }
      } else {
        for (const item of pending) {
          addOnset({ session: item.id, kind: item.kind, tool: null, seq: fallbackSeq++ });
          added += 1;
        }
      }

      if (added > 0) sinceEvent = 0;
      else sinceEvent += step;

      pruneTimes(eventTimes, time);
      eventRate = stepToward(eventRate, rateFromCount(eventTimes.length), step, 0.6);
      for (const id of present) {
        const track = tracks.get(id);
        pruneTimes(track.eventTimes, time);
        track.eventRate = stepToward(track.eventRate, rateFromCount(track.eventTimes.length), step, 0.6);
      }

      const allIdle = list.length === 0 || list.every((session) => sessionIsIdle(session));
      const drive = Math.max(energy * 0.6, logRate(visualRaw), eventRate);
      const hot = Math.min(1, drive * 0.75 + beat * 0.9);
      const envelope = allIdle ? Math.exp(-sinceEvent / 1.45) : 1;
      const eased = stepToward(activity, hot * envelope, step, 0.3);
      activity = Math.min(1, Math.max(eased, beat * envelope));
    },
    rateFor(id) {
      const value = rates.get(id);
      return value == null ? null : value;
    },
    sample() {
      const sessions = [];
      for (const id of present) {
        const track = tracks.get(id);
        if (!track) continue;
        const rate = logRate(track.rateRaw);
        const drive = Math.max(track.level * 0.6, rate, track.eventRate);
        sessions.push({
          id: track.id,
          lane: track.lane,
          source: track.source,
          mode: track.mode,
          level: track.level,
          rate,
          beat: track.beat,
          lastOnsetAge: track.lastOnsetAge,
          lastKind: track.lastKind,
          lastTool: track.lastTool,
          active: track.active,
          eventRate: track.eventRate,
          activity: Math.min(1, drive * 0.8 + track.beat * 0.85),
        });
      }
      sessions.sort((a, b) => a.lane - b.lane);
      return {
        energy,
        level: energy,
        tokenRate,
        rate: logRate(visualRaw),
        tokens,
        status,
        mode,
        activeSessions,
        time,
        sinceEvent,
        beat,
        eventRate,
        activity,
        reducedMotion: prefersReduced(motionOverride),
        pulses: pulses.map((pulse) => ({ kind: pulse.kind, age: pulse.age, strength: pulse.strength })),
        onsets: onsets.map((onset) => ({
          kind: onset.kind,
          session: onset.session,
          tool: onset.tool,
          age: onset.age,
          strength: onset.strength,
          lane: onset.lane,
          seq: onset.seq,
        })),
        sessions,
      };
    },
  };
}
