const FLOOR = {
  spectrum: 0.06,
  scope: 0.008,
  particles: 0.006,
  plasma: 0.45,
  geometry: 0.015,
  tunnel: 0.12,
};

function readPixels(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx2d = canvas.getContext("2d");
  if (ctx2d) return ctx2d.getImageData(0, 0, w, h).data;
  const gl = canvas.getContext("webgl2");
  if (!gl) return null;
  const buf = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  return buf;
}

export function stageCoverage(canvas) {
  if (!canvas) return 0;
  const data = readPixels(canvas);
  if (!data) return 0;
  const count = canvas.width * canvas.height;
  let lit = 0;
  for (let i = 0, p = 0; i < count; i += 1, p += 4) {
    const a = data[p + 3] / 255;
    const y = ((0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255) * Math.max(a, data[p + 3] === 255 ? 1 : a);
    if (y > 0.06) lit += 1;
  }
  return count ? lit / count : 0;
}

export function isNearBlank(canvas, presetId) {
  const floor = FLOOR[presetId] ?? 0.01;
  return stageCoverage(canvas) < floor;
}
