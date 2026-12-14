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

export function rateText(rate, status) {
  if (rate == null || !Number.isFinite(rate)) return "—";
  if (status !== "idle" && rate <= 0) return "—";
  return `${Math.max(0, rate).toFixed(1)}/s`;
}
