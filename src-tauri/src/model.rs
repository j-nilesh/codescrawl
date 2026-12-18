use serde::Serialize;

/// Newest events kept on one `state` payload. Older events are dropped first.
pub const EVENT_FEED_CAP: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Thinking,
    Tool,
    Edit,
    Idle,
    Tokens,
    /// Content-free sign of life. Refreshes time and adds a small onset.
    /// It does not change the session status word.
    Activity,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Thinking => "thinking",
            Kind::Tool => "tool",
            Kind::Edit => "edit",
            Kind::Idle => "idle",
            Kind::Tokens => "token",
            Kind::Activity => "activity",
        }
    }

    pub fn status(self) -> &'static str {
        match self {
            Kind::Thinking => "thinking",
            Kind::Tool => "tool call",
            Kind::Edit => "editing",
            Kind::Idle => "idle",
            Kind::Tokens | Kind::Activity => "",
        }
    }

    /// Token totals and content-free pulses must not overwrite the status word.
    pub fn keeps_status(self) -> bool {
        matches!(self, Kind::Tokens | Kind::Activity)
    }

    pub fn holds_turn(self) -> bool {
        matches!(self, Kind::Tool | Kind::Edit)
    }
}

/// Normalized activity. `tool` and `file` are allowlisted; adapters must not
/// put commands, prompts, arguments, or tool output in either field.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub ts_ms: i64,
    pub kind: Kind,
    pub tool: Option<String>,
    pub file: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SessionView {
    pub id: String,
    pub source: String,
    pub label: String,
    pub project: String,
    pub status: String,
    pub action: String,
    pub tokens: Option<u64>,
    pub since_open: bool,
    pub output: Option<u64>,
    pub active: bool,
}

#[derive(Clone, Debug)]
pub struct ReplayItem {
    pub ts_ms: i64,
    pub seq: u64,
    pub session_index: usize,
    pub kind: Kind,
    /// Allowlisted tool name only. No path and no arguments.
    pub tool: Option<String>,
    pub status: String,
    pub action: String,
    pub tokens: Option<u64>,
    pub since_open: bool,
    pub output: Option<u64>,
}

#[derive(Clone, Debug)]
pub struct Prepared {
    pub initial: Vec<SessionView>,
    pub timeline: Vec<ReplayItem>,
    #[allow(dead_code)]
    pub finals: Vec<SessionView>,
}

pub const STALE_AFTER_MS: i64 = 30_000;
/// A tool call or edit with no end-of-turn stays active for four minutes.
pub const WAITING_AFTER_MS: i64 = 4 * 60 * 1000;
pub const TAIL_BYTES: u64 = 256 * 1024;
pub const HEAD_CAP: usize = 64 * 1024;

/// One normalized event for the UI. `kind` is the allowlisted enum and `tool`
/// is passed through `redact::tool_name`. Commands, prompts, arguments, paths,
/// file names, and output never get a field here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FeedEvent {
    pub session: String,
    pub kind: String,
    pub tool: Option<String>,
    pub seq: u64,
}

pub fn feed_event(session: &str, kind: Kind, tool: Option<&str>, seq: u64) -> FeedEvent {
    FeedEvent {
        session: session.to_string(),
        kind: kind.as_str().to_string(),
        tool: tool.map(crate::redact::tool_name),
        seq,
    }
}

/// Keeps at most [`EVENT_FEED_CAP`] events, dropping the oldest first.
pub fn push_feed(buf: &mut Vec<FeedEvent>, event: FeedEvent) {
    if buf.len() >= EVENT_FEED_CAP {
        let extra = buf.len() + 1 - EVENT_FEED_CAP;
        buf.drain(0..extra);
    }
    buf.push(event);
}

pub fn empty_view(id: &str, source: &str, label: &str) -> SessionView {
    SessionView {
        id: id.to_string(),
        source: source.to_string(),
        label: label.to_string(),
        project: String::new(),
        status: "idle".into(),
        action: "Waiting".into(),
        tokens: None,
        since_open: false,
        output: None,
        active: false,
    }
}
