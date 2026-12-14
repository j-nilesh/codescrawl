export const EMPTY_COPY =
  "No agent activity in the last 24 hours. Start Claude Code, Codex, Gemini CLI, Grok Build or Copilot CLI, or watch a demo.";

export const BACKEND_SILENCE = "No response from the app backend. Restart CodeScrawl.";

export function shortMessage(error) {
  const text = String(error && error.message ? error.message : error || "unknown error")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 120);
}

export function readerError(error) {
  return `Could not start the log reader: ${shortMessage(error)}`;
}

export function keysHint(presetCount) {
  const count = Number.isFinite(presetCount) ? Math.max(0, Math.floor(presetCount)) : 0;
  return `Keys 1–${count} presets · H hide · T theme · C compact`;
}

export async function startBackend({ invoke, listen, setTimer, clearTimer, onState, onDetail }) {
  let heard = false;
  const timer = setTimer(() => {
    if (!heard) onDetail(BACKEND_SILENCE);
  }, 5000);
  try {
    await listen("state", (event) => {
      heard = true;
      clearTimer(timer);
      onState(event.payload || {});
    });
    const first = await invoke("begin");
    heard = true;
    clearTimer(timer);
    onState(first || {});
  } catch (error) {
    heard = true;
    clearTimer(timer);
    onDetail(readerError(error));
  }
}
