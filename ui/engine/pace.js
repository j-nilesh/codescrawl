const CAP = 64;
const GAP = 0.07;
const COMPRESSED_GAP = 0.028;
const BACKLOG = 2;

/**
 * Releases queued events in seq order.
 * Normal spacing is about 70 ms and at most one event leaves per call.
 * A backlog older than 2 s compresses the spacing and may release up to 3,
 * and never merges two events into one.
 */
export function createPacer() {
  const queue = [];
  let lastRelease = Number.NEGATIVE_INFINITY;
  let pace = 1;

  return {
    setPace(next) {
      const value = Number(next);
      pace = Number.isFinite(value) && value > 0 ? value : 1;
    },
    push(event, now) {
      if (!event || !Number.isFinite(event.seq)) return;
      queue.push({
        session: String(event.session || ""),
        kind: String(event.kind || ""),
        tool: event.tool == null ? null : String(event.tool),
        seq: event.seq,
        arrived: Number.isFinite(now) ? now : 0,
      });
      queue.sort((a, b) => a.seq - b.seq);
      while (queue.length > CAP) queue.shift();
    },
    release(now) {
      const at = Number.isFinite(now) ? now : 0;
      const released = [];
      const oldest = queue[0];
      const compressed = Boolean(oldest) && at - oldest.arrived > BACKLOG;
      const gap = (compressed ? COMPRESSED_GAP : GAP) / pace;
      const limit = compressed ? 3 : 1;
      while (queue.length && released.length < limit && at - lastRelease >= gap) {
        released.push(queue.shift());
        lastRelease = at;
      }
      return released;
    },
    size() {
      return queue.length;
    },
  };
}
