export const SOURCE_CODE = {
  CLAUDE: "CLA",
  CODEX: "CDX",
  GEMINI: "GEM",
  GROK: "GRK",
  COPILOT: "COP",
};

const SHORT_STATUS = {
  editing: "edit",
  "tool call": "tool",
  thinking: "think",
  idle: "idle",
};

export function sourceText(label, compact) {
  const name = String(label || "");
  if (!compact) return name.toLowerCase();
  return SOURCE_CODE[name.toUpperCase()] || name.slice(0, 3).toUpperCase();
}

export function statusWord(status, compact) {
  if (!compact) return status;
  return SHORT_STATUS[status] || String(status || "").split(" ")[0];
}

export function tokenLabel(session, compact) {
  if (session.tokens == null) return "—";
  const n = Math.round(session.tokens);
  if (compact) return n > 999 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString("en-US");
  const text = `${n.toLocaleString("en-US")} tok`;
  return session.since_open ? `${text} since open` : text;
}

export function rateText(rate, status, eventRate) {
  const flowing = Number.isFinite(rate) && rate >= 1;
  if (flowing) return `${Math.max(0, rate).toFixed(1)}/s`;
  if (status && status !== "idle") {
    if (Number.isFinite(eventRate) && eventRate >= 0.5) return `${eventRate.toFixed(1)}/s`;
    return status;
  }
  if (rate == null || !Number.isFinite(rate)) return "—";
  return `${Math.max(0, rate).toFixed(1)}/s`;
}

/** Overall HUD label. tok/s only while tokens are flowing. */
export function hudRate(rate, status, eventRate, hasTokenRate) {
  if (!hasTokenRate && (!status || status === "idle")) return "— tok/s";
  const text = rateText(rate, status, eventRate);
  if (text.endsWith("/s") && Number.isFinite(rate) && rate >= 1) return `${text.slice(0, -2)} tok/s`;
  if (text.endsWith("/s")) return `${text.slice(0, -2)} evt/s`;
  return text;
}
