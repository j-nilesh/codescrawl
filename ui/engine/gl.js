export function compileProgram(gl, vs, fs) {
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.info(gl.getShaderInfoLog(shader));
    }
    return shader;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.info(gl.getProgramInfoLog(prog));
  }
  return prog;
}

export function ensureTarget(gl, cache, width, height) {
  const w = Math.max(2, width | 0);
  const h = Math.max(2, height | 0);
  if (cache.tex && cache.w === w && cache.h === h) return cache;
  if (cache.tex) {
    gl.deleteTexture(cache.tex);
    gl.deleteFramebuffer(cache.fbo);
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  cache.tex = tex;
  cache.fbo = fbo;
  cache.w = w;
  cache.h = h;
  return cache;
}

/** Draw the fullscreen triangle into a smaller target when idle, then blit it up. */
export function drawScaled(gl, cache, width, height, scale, draw) {
  const useTarget = scale < 0.99;
  if (!useTarget) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    draw(width, height);
    return;
  }
  const tw = Math.max(2, Math.floor(width * scale));
  const th = Math.max(2, Math.floor(height * scale));
  ensureTarget(gl, cache, tw, th);
  gl.bindFramebuffer(gl.FRAMEBUFFER, cache.fbo);
  gl.viewport(0, 0, tw, th);
  draw(tw, th);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, cache.fbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
  gl.blitFramebuffer(0, 0, tw, th, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
