import { kindSignature, paletteShade } from "../engine/signals.js";

const COLS = 48;
const LANES = 6;
const SLOT = 12 / COLS;

function shift(arr) {
  arr.copyWithin(0, 1);
}

export default {
  id: "spectrum",
  name: "Spectrum",
  kind: "2d",
  supported() {
    return true;
  },
  init({ canvas }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.master = new Float32Array(COLS);
    this.peaks = new Float32Array(COLS);
    this.spike = new Float32Array(COLS);
    this.lanes = new Float32Array(LANES * COLS);
    this.slot = -1;
    this.maxSeq = -1;
    this.live = 0.04;
    this.liveLanes = new Float32Array(LANES);
  },
  update(signals) {
    this.signals = signals;
    if (this.clock != null && signals.time + 0.05 < this.clock) {
      this.master.fill(0);
      this.peaks.fill(0);
      this.spike.fill(0);
      this.lanes.fill(0);
      this.slot = -1;
      this.maxSeq = -1;
    }
    this.clock = signals.time;
    const slot = Math.floor(signals.time / SLOT);
    if (this.slot < 0) this.slot = slot;
    let jumps = slot - this.slot;
    if (jumps > COLS) jumps = COLS;
    for (let jump = 0; jump < jumps; jump += 1) {
      shift(this.master);
      shift(this.peaks);
      shift(this.spike);
      for (let lane = 0; lane < LANES; lane += 1) {
        this.lanes.copyWithin(lane * COLS, lane * COLS + 1, (lane + 1) * COLS);
      }
      this.master[COLS - 1] = this.live;
      this.peaks[COLS - 1] = this.live;
      this.spike[COLS - 1] = 0;
      for (let lane = 0; lane < LANES; lane += 1) this.lanes[(lane + 1) * COLS - 1] = this.liveLanes[lane];
    }
    if (jumps > 0) this.slot = slot;

    const active = [];
    for (const session of signals.sessions) {
      if (session.active || session.activity > 0.04) active.push(session);
      if (active.length === LANES) break;
    }
    this.liveLanes.fill(0);
    if (active.length === 0) {
      this.live = Math.max(0.035, signals.activity);
    } else {
      let sum = 0;
      for (let i = 0; i < active.length; i += 1) {
        const value = Math.max(0.02, active[i].activity);
        this.liveLanes[i] = value;
        sum += value;
      }
      this.live = Math.max(signals.activity, sum / active.length);
    }
    this.master[COLS - 1] = this.live;
    for (let lane = 0; lane < LANES; lane += 1) this.lanes[(lane + 1) * COLS - 1] = this.liveLanes[lane];

    for (const onset of signals.onsets) {
      if (!Number.isFinite(onset.seq) || onset.seq <= this.maxSeq) continue;
      this.maxSeq = onset.seq;
      const sig = kindSignature(onset.kind);
      const last = COLS - 1;
      if (onset.kind === "edit") {
        for (const center of [last, Math.max(0, last - 8)]) {
          for (let k = 0; k < 3; k += 1) {
            const index = center - k;
            if (index < 0) continue;
            this.spike[index] = Math.max(this.spike[index], 1.2 - k * 0.18);
            this.peaks[index] = Math.max(this.peaks[index], 1.45);
          }
        }
      } else if (onset.kind === "tool") {
        for (let k = 0; k < 4; k += 1) {
          const index = last - k;
          if (index < 0) break;
          this.spike[index] = Math.max(this.spike[index], 1.35 - k * 0.28);
        }
      } else if (onset.kind === "thinking") {
        for (let k = 0; k < 18; k += 1) {
          const index = last - k;
          if (index < 0) break;
          const arch = Math.sin((k / 18) * Math.PI) * 0.62;
          this.spike[index] = Math.max(this.spike[index], arch);
        }
      } else {
        this.spike[last] = Math.min(0.4, this.spike[last] + sig.strength * 0.35);
      }
    }
  },
  render(dt) {
    const { ctx, canvas, signals } = this;
    if (!ctx || !signals) return;
    const step = dt > 0 ? dt : 0.016;
    const w = canvas.width;
    const h = canvas.height;
    const theme = this.theme;
    ctx.clearRect(0, 0, w, h);
    const gap = w / COLS;
    const baseline = h * 0.78;
    const maxBar = Math.max(4, baseline - 8);
    const idle = signals.activity < 0.05 && signals.sinceEvent > 6;
    if (!idle) {
      const newest = signals.onsets.length ? signals.onsets[signals.onsets.length - 1].kind : signals.mode;
      const wash = newest === "edit" ? theme.palette[3] : newest === "thinking" ? theme.palette[1] : theme.palette[2];
      ctx.globalAlpha = 0.16 + signals.activity * 0.28;
      ctx.fillStyle = wash;
      const washH = Math.min(maxBar, (0.12 + signals.activity) * h * 0.62);
      ctx.fillRect(0, baseline - washH, w, washH);
    }
    for (let i = 0; i < COLS; i += 1) {
      this.spike[i] *= Math.exp(-step / 0.18);
      const column = Math.min(1.45, this.master[i] + this.spike[i]);
      if (column > this.peaks[i]) this.peaks[i] = column;
      this.peaks[i] += (column - this.peaks[i]) * (1 - Math.exp(-step / 0.7));
      const bh = Math.min((idle ? 0.035 : column) * h * 0.72, maxBar);
      const x = i * gap + gap * 0.15;
      const bw = gap * 0.7;
      const y = baseline - bh;
      let laneSum = 0;
      for (let lane = 0; lane < LANES; lane += 1) laneSum += this.lanes[lane * COLS + i];
      if (laneSum < 0.02 || idle) {
        ctx.globalAlpha = idle ? 0.45 : 0.9;
        ctx.fillStyle = theme.palette[2];
        ctx.fillRect(x, y, bw, Math.max(1.5, bh));
      } else {
        let stacked = 0;
        for (let lane = 0; lane < LANES; lane += 1) {
          const share = this.lanes[lane * COLS + i] / laneSum;
          if (share <= 0) continue;
          const seg = bh * share;
          ctx.globalAlpha = 0.92;
          ctx.fillStyle = paletteShade(theme.palette, lane);
          ctx.fillRect(x, y + bh - stacked - seg, bw, Math.max(1, seg));
          stacked += seg;
        }
      }
      ctx.globalAlpha = idle ? 0.12 : 0.28;
      ctx.fillStyle = theme.palette[2];
      ctx.fillRect(x, baseline, bw, Math.min(bh * 0.45, h - baseline));
      ctx.globalAlpha = 1;
      ctx.fillStyle = theme.palette[3];
      const peakH = Math.min(this.peaks[i] * h * 0.72, maxBar);
      const peakY = Math.max(2, baseline - peakH - 3);
      ctx.fillRect(x, peakY, bw, idle ? 1 : 2);
    }
    if (!idle) {
      const recent = signals.onsets;
      for (let i = Math.max(0, recent.length - 4); i < recent.length; i += 1) {
        const onset = recent[i];
        if (onset.age > 1.35) continue;
        const travel = 1 - onset.age / 1.35;
        const x = w * (0.06 + travel * 0.86);
        const bw = onset.kind === "thinking" ? w * 0.08 : onset.kind === "edit" ? w * 0.016 : w * 0.045;
        ctx.globalAlpha = Math.max(0, 0.92 * Math.exp(-onset.age * 0.7));
        ctx.fillStyle = onset.kind === "thinking" ? theme.palette[2] : theme.palette[3];
        ctx.fillRect(x, h * 0.06, bw, h * 0.72);
        if (onset.kind === "edit") ctx.fillRect(x + bw * 3.2, h * 0.06, bw, h * 0.72);
      }
    }
    ctx.globalAlpha = 1;
  },
  resize() {},
  setTheme(theme) {
    this.theme = theme;
  },
  dispose() {
    this.ctx = null;
  },
};
