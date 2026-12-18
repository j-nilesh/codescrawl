/** Seconds since the last rendered frame, clamped so a hitch cannot jump the motion. */
export function elapsedSeconds(nowMs, lastRenderedMs) {
  if (!Number.isFinite(nowMs) || !Number.isFinite(lastRenderedMs)) return 0.016;
  const seconds = (nowMs - lastRenderedMs) / 1000;
  if (!Number.isFinite(seconds)) return 0.016;
  return Math.min(Math.max(seconds, 0.001), 0.1);
}
