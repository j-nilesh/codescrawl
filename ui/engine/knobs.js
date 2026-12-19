/** Shipped visual defaults. The test panel may override these at runtime. */
export const GLOBAL_DEFAULTS = {
  pace: 1,
  sensitivity: 1,
  rhythm: 1,
  movement: 1,
  smoothness: 1,
};

export const PRESET_DEFAULTS = {
  spectrum: {
    ...GLOBAL_DEFAULTS,
    wave: 1,
    follow: 0.12,
    peakFollow: 0.7,
    travel: 1,
    reflection: 0.45,
  },
  scope: {
    ...GLOBAL_DEFAULTS,
    amp: 1,
    freq: 1,
    glow: 12,
    traces: 4,
  },
  particles: {
    ...GLOBAL_DEFAULTS,
    drift: 1,
    burst: 1,
    pointSize: 1,
    breathe: 1,
  },
  plasma: {
    ...GLOBAL_DEFAULTS,
    flow: 1,
    spatial: 1,
    ripple: 1,
    gain: 1,
  },
  geometry: {
    ...GLOBAL_DEFAULTS,
    spin: 1,
    breathe: 1,
    orbit: 1,
    rings: 5,
  },
  tunnel: {
    ...GLOBAL_DEFAULTS,
    flight: 1,
    ribs: 8,
    rings: 1,
    glow: 1,
  },
};

export const KNOB_HELP = {
  pace: "Animation clock. Higher is faster.",
  sensitivity: "How strongly activity drives the picture.",
  rhythm: "Tool, edit, and thinking accent strength.",
  movement: "Spatial motion: waves, drift, spin, flight.",
  smoothness: "Follow and ease. Higher is slower and softer.",
  wave: "Spectrum wave speed.",
  follow: "Spectrum bar follow time, in seconds.",
  peakFollow: "Spectrum peak-cap fall time, in seconds.",
  travel: "Spectrum tool-pulse travel.",
  reflection: "Spectrum reflection height.",
  amp: "Scope wave amplitude.",
  freq: "Scope wave frequency.",
  glow: "Stroke or field glow.",
  traces: "Maximum extra session traces.",
  drift: "Particle drift.",
  burst: "Particle tool and edit burst.",
  pointSize: "Particle point size.",
  breathe: "Idle breathe amount.",
  flow: "Plasma flow speed.",
  spatial: "Plasma spatial frequency.",
  ripple: "Plasma tool and edit ripples.",
  gain: "Plasma brightness.",
  spin: "Geometry rotation speed.",
  orbit: "Geometry session-marker orbit.",
  rings: "Geometry outline count, or tunnel ring travel.",
  flight: "Tunnel depth speed.",
  ribs: "Tunnel rib density.",
};

const PRESET_IDS = Object.keys(PRESET_DEFAULTS);

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function clampNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

let current = clone(PRESET_DEFAULTS);

export function resetKnobs() {
  current = clone(PRESET_DEFAULTS);
}

export function presetIds() {
  return PRESET_IDS.slice();
}

export function knobsFor(presetId) {
  const id = PRESET_IDS.includes(presetId) ? presetId : "spectrum";
  return { ...current[id] };
}

export function allKnobs() {
  return clone(current);
}

export function setKnob(presetId, key, value) {
  const id = PRESET_IDS.includes(presetId) ? presetId : "spectrum";
  if (!(key in PRESET_DEFAULTS[id])) return knobsFor(id);
  current[id][key] = clampNumber(value, PRESET_DEFAULTS[id][key]);
  return knobsFor(id);
}

export function applyKnobPatch(patch) {
  if (!patch || typeof patch !== "object") return allKnobs();
  for (const id of PRESET_IDS) {
    const row = patch[id];
    if (!row || typeof row !== "object") continue;
    for (const key of Object.keys(PRESET_DEFAULTS[id])) {
      if (key in row) setKnob(id, key, row[key]);
    }
  }
  return allKnobs();
}

export function knobRange(key) {
  if (key === "follow" || key === "peakFollow") return { min: 0.02, max: 1.5, step: 0.01 };
  if (key === "glow") return { min: 0, max: 32, step: 1 };
  if (key === "traces" || key === "rings") return { min: 1, max: 8, step: 1 };
  if (key === "ribs") return { min: 2, max: 16, step: 0.5 };
  if (key === "smoothness") return { min: 0.25, max: 3, step: 0.05 };
  return { min: 0, max: 3, step: 0.05 };
}

/** Attach the active preset knobs so visualizers can read them. Defaults are identity. */
export function withKnobs(signals, presetId) {
  return { ...signals, knobs: knobsFor(presetId) };
}

export function readKnob(signals, key, fallback) {
  const value = signals?.knobs?.[key];
  return Number.isFinite(value) ? value : fallback;
}
