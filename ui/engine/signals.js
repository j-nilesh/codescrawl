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
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const RANK = { editing: 1, "tool call": 0.72, thinking: 0.45, idle: 0.08 };

export function createEngine() {
  let energy = 0.08;
  let rate = 0;
  let tokens = 0;
  let time = 0;
  let status = "idle";
  let activeSessions = 0;
  let pulses = [];
  const seen = new Map();
  const outputs = new Map();
  const rates = new Map();

  return {
    note(sessions, dt) {
      const step = clampDt(dt);
      let target = 0.08;
      status = "idle";
      activeSessions = 0;
      let total = 0;
      let outputSum = 0;
      let haveOutput = false;
      let instant = 0;
      const touched = new Set();
      for (const session of sessions) {
        const weight = RANK[session.status] ?? 0.08;
        if (session.active) activeSessions += 1;
        if (weight > target) {
          target = weight;
          status = session.status;
        }
        if (typeof session.tokens === "number") total += session.tokens;
        if (touched.has(session.id)) continue;
        touched.add(session.id);
        const mark = `${session.status}|${session.action}`;
        const prev = seen.get(session.id);
        if (prev && prev !== mark) {
          const kind =
            session.status === "editing"
              ? "edit"
              : session.status === "tool call"
                ? "tool"
                : session.status === "thinking"
                  ? "thinking"
                  : "idle";
          pulses.push({ kind, age: 0, strength: Math.max(weight, 0.2) });
        }
        seen.set(session.id, mark);
        if (typeof session.output === "number") {
          haveOutput = true;
          outputSum += session.output;
          const before = outputs.get(session.id);
          const delta = before == null ? 0 : Math.max(0, session.output - before);
          outputs.set(session.id, session.output);
          const current = rates.get(session.id) ?? 0;
          const goal = session.status === "idle" ? 0 : delta / step;
          rates.set(session.id, stepToward(current, goal, step, 3));
          instant += delta / step;
        } else {
          rates.set(session.id, null);
        }
      }
      if (!haveOutput) instant = 0;
      pulses = pulses
        .map((pulse) => ({ ...pulse, age: pulse.age + step }))
        .filter((pulse) => pulse.age < 2.2)
        .slice(-24);
      energy = stepToward(energy, target, step, 0.32);
      rate = stepToward(rate, status === "idle" ? 0 : instant, step, 3);
      tokens = stepToward(tokens, total, step, 0.7);
      time += step;
    },
    rateFor(id) {
      return rates.get(id);
    },
    sample() {
      return {
        energy,
        tokenRate: rate,
        tokens,
        status,
        activeSessions,
        time,
        pulses: pulses.map((pulse) => ({ ...pulse })),
      };
    },
  };
}
