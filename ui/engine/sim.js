export const FIXTURES = [
  { id: "northwind", project: "Northwind", source: "claude", label: "CLAUDE" },
  { id: "paperkite", project: "Paperkite", source: "codex", label: "CODEX" },
  { id: "lumenbay", project: "Lumenbay", source: "grok", label: "GROK" },
];

export const SOURCES = [
  { source: "claude", label: "CLAUDE" },
  { source: "codex", label: "CODEX" },
  { source: "gemini", label: "GEMINI" },
  { source: "grok", label: "GROK" },
  { source: "copilot", label: "COPILOT" },
];

export const MODES = ["idle", "thinking", "tool", "edit"];

const STATUS = {
  idle: "idle",
  thinking: "thinking",
  tool: "tool call",
  edit: "editing",
};

const ACTION = {
  idle: "Idle",
  thinking: "Thinking",
  tool: "Bash",
  edit: "Edit",
};

const KIND = {
  idle: "idle",
  thinking: "thinking",
  tool: "tool",
  edit: "edit",
};

function sourceLabel(source) {
  return SOURCES.find((item) => item.source === source)?.label || "CLAUDE";
}

function blankSession(fixture) {
  return {
    id: fixture.id,
    project: fixture.project,
    source: fixture.source,
    label: fixture.label,
    mode: "idle",
    intensity: 0.45,
    tokenRate: 12,
    eventPace: 1.2,
    running: false,
    repeat: false,
    output: 0,
    tokens: 0,
    seq: 0,
    wait: 0,
    cycles: 0,
  };
}

export function createSimulator() {
  const sessions = FIXTURES.map(blankSession);

  function view(session) {
    const status = session.running ? STATUS[session.mode] || "idle" : "idle";
    return {
      id: session.id,
      source: session.source,
      label: session.label,
      project: session.project,
      status,
      action: session.running ? ACTION[session.mode] || "Idle" : "Idle",
      tokens: Math.round(session.tokens),
      output: session.output,
      since_open: false,
      active: session.running && session.mode !== "idle",
    };
  }

  return {
    sessions() {
      return sessions.map((session) => ({ ...session }));
    },
    views() {
      return sessions.map(view);
    },
    configure(id, patch) {
      const session = sessions.find((item) => item.id === id);
      if (!session || !patch) return this.sessions();
      if (typeof patch.source === "string") {
        session.source = patch.source;
        session.label = sourceLabel(patch.source);
      }
      if (MODES.includes(patch.mode)) session.mode = patch.mode;
      if (Number.isFinite(patch.intensity)) session.intensity = Math.min(1, Math.max(0, patch.intensity));
      if (Number.isFinite(patch.tokenRate)) session.tokenRate = Math.max(0, patch.tokenRate);
      if (Number.isFinite(patch.eventPace)) session.eventPace = Math.max(0, patch.eventPace);
      if (typeof patch.repeat === "boolean") session.repeat = patch.repeat;
      return this.sessions();
    },
    start(id) {
      const chosen = id ? sessions.filter((item) => item.id === id) : sessions;
      for (const session of chosen) {
        session.running = true;
        session.wait = 0;
      }
      return this.sessions();
    },
    stop(id) {
      const chosen = id ? sessions.filter((item) => item.id === id) : sessions;
      for (const session of chosen) session.running = false;
      return this.sessions();
    },
    repeat(id) {
      const chosen = id ? sessions.filter((item) => item.id === id) : sessions;
      for (const session of chosen) {
        session.repeat = true;
        session.running = true;
        session.wait = 0;
        session.cycles = 0;
        session.output = 0;
        session.tokens = 0;
      }
      return this.sessions();
    },
    snapshot() {
      return sessions.map((session) => ({
        id: session.id,
        project: session.project,
        source: session.source,
        mode: session.mode,
        intensity: session.intensity,
        tokenRate: session.tokenRate,
        eventPace: session.eventPace,
        running: session.running,
        repeat: session.repeat,
      }));
    },
    restore(rows) {
      if (!Array.isArray(rows)) return this.sessions();
      for (const row of rows) {
        this.configure(row.id, row);
        const session = sessions.find((item) => item.id === row.id);
        if (!session) continue;
        session.running = Boolean(row.running);
        session.repeat = Boolean(row.repeat);
      }
      return this.sessions();
    },
    step(dt) {
      const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;
      const events = [];
      for (const session of sessions) {
        if (!session.running) continue;
        const gain = 0.25 + session.intensity * 0.75;
        if (session.mode !== "idle") {
          session.output += session.tokenRate * gain * step;
          session.tokens = session.output;
        }
        if (session.mode === "idle" || session.eventPace <= 0) continue;
        session.wait -= step;
        const gap = 1 / session.eventPace;
        while (session.wait <= 0) {
          session.seq += 1;
          session.cycles += 1;
          events.push({
            session: session.id,
            kind: KIND[session.mode] || "activity",
            tool: session.mode === "tool" ? "Bash" : session.mode === "edit" ? "Edit" : null,
            seq: session.seq,
          });
          session.wait += gap;
        }
      }
      return { sessions: this.views(), events };
    },
  };
}
