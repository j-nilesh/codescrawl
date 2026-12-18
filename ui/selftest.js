const FLOOR = {
  spectrum: { coverage: 0.06, variance: 0.02, jump: 0.08 },
  scope: { coverage: 0.008, variance: 0.01, jump: 0.08 },
  particles: { coverage: 0.006, variance: 0.015, jump: 0.12 },
  plasma: { coverage: 0.45, variance: 0.02, jump: 0.36 },
  geometry: { coverage: 0.015, variance: 0.01, jump: 0.1 },
  tunnel: { coverage: 0.12, variance: 0.02, jump: 0.55 },
};

function readPixels(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx2d = canvas.getContext("2d");
  if (ctx2d) return ctx2d.getImageData(0, 0, w, h).data;
  const gl = canvas.getContext("webgl2");
  const buf = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  return buf;
}

function metrics(canvas) {
  const data = readPixels(canvas);
  const w = canvas.width;
  const h = canvas.height;
  let lit = 0;
  let sum = 0;
  let sumSq = 0;
  const count = w * h;
  const luma = new Float32Array(count);
  for (let i = 0, p = 0; i < count; i += 1, p += 4) {
    const a = data[p + 3] / 255;
    const y = ((0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255) * Math.max(a, data[p + 3] === 255 ? 1 : a);
    luma[i] = y;
    sum += y;
    sumSq += y * y;
    if (y > 0.06) lit += 1;
  }
  const mean = sum / count;
  const variance = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
  return { coverage: lit / count, variance: Math.min(1, variance), luma };
}

function jumpBetween(a, b) {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) sum += Math.abs(a[i] - b[i]);
  return Math.min(1, sum / n);
}

function meanLuma(luma) {
  let sum = 0;
  for (let i = 0; i < luma.length; i += 1) sum += luma[i];
  return sum / luma.length;
}

function idleSession() {
  return [{ id: "north", status: "idle", action: "Idle", output: 0, tokens: 0, active: false }];
}

function activeSession(status, output) {
  return [{ id: "north", status, action: status, output, tokens: output, active: true }];
}

/**
 * Renders each preset on a synthetic clock and checks coverage, variance,
 * smoothness, cold start, gap samples, and reactivity.
 */
export async function runVisualSelfTest({ mount, current, canvas, engine, themes }) {
  const timings = [];
  const order = ["spectrum", "scope", "particles", "plasma", "geometry", "tunnel"];
  for (const id of order) {
    mount(id);
    const viz = current();
    const floor = FLOOR[id];
    let prev = null;
    let maxJump = 0;
    let minCover = 1;
    let minVar = 1;
    let cold = 1;
    const step = (sessions, dt) => {
      engine.note(sessions, dt);
      const signals = engine.sample();
      viz.update(signals);
      viz.render(dt);
      const sample = metrics(canvas());
      if (prev) maxJump = Math.max(maxJump, jumpBetween(prev, sample.luma));
      prev = sample.luma;
      minCover = Math.min(minCover, sample.coverage);
      minVar = Math.min(minVar, sample.variance);
      return sample;
    };
    for (let i = 0; i < 60; i += 1) {
      const sample = step(idleSession(), 0.016);
      if (i < 60) cold = Math.min(cold, sample.coverage);
    }
    const idleLuma = prev;
    engine.mark({ session: "north", kind: "thinking", seq: 1 });
    const think = step(activeSession("thinking", 40), 0.016);
    engine.mark({ session: "north", kind: "tool", tool: "Bash", seq: 2 });
    const tool = step(activeSession("tool call", 40), 0.016);
    const gap03 = step(activeSession("tool call", 40), 0.016);
    for (let i = 0; i < 18; i += 1) step(activeSession("tool call", 40), 0.016);
    const after03 = metrics(canvas());
    for (let i = 0; i < 110; i += 1) step(idleSession(), 0.016);
    const gap2 = metrics(canvas());
    for (let i = 0; i < 240; i += 1) step(idleSession(), 0.016);
    const gap6 = metrics(canvas());
    engine.mark({ session: "north", kind: "edit", tool: "Edit", seq: 3 });
    const edit = step(activeSession("editing", 80), 0.016);
    const peaks = [];
    for (let beat = 0; beat < 3; beat += 1) {
      const before = prev;
      engine.mark({ session: "north", kind: "tool", tool: "Bash", seq: 10 + beat });
      let peak = 0;
      for (let i = 0; i < 12; i += 1) {
        const sample = step(activeSession("tool call", 90 + beat), 0.016);
        peak = Math.max(peak, jumpBetween(before, sample.luma));
      }
      if (peak > 0.0015) peaks.push(peak);
    }
    const reactGap = Math.max(
      jumpBetween(idleLuma, think.luma),
      jumpBetween(idleLuma, tool.luma),
      jumpBetween(tool.luma, edit.luma),
    );
    const coverage = minCover;
    const variance = minVar;
    const jump = maxJump;
    const passed =
      coverage >= floor.coverage &&
      cold >= floor.coverage &&
      after03.coverage >= floor.coverage &&
      gap2.coverage >= floor.coverage &&
      gap6.coverage >= floor.coverage &&
      variance >= floor.variance &&
      jump <= floor.jump &&
      reactGap > 0.002 &&
      peaks.length === 3 &&
      themes.length === 4;
    timings.push({
      id,
      avg: 0,
      p95: 0,
      coverage,
      variance,
      jump,
      cold,
      gap03: after03.coverage,
      gap2: gap2.coverage,
      gap6: gap6.coverage,
      react: Math.min(1, reactGap),
      beat3: peaks.length / 3,
      passed,
    });
    void gap03;
  }
  return timings;
}

export { FLOOR };
