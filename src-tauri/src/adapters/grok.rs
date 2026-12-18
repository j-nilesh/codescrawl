use super::{Env, SourceAdapter, Tracker};
use crate::model::{empty_view, Event, Kind, SessionView};
use crate::redact::{self, is_edit_tool};
use crate::timeutil::{percent_decode, timestamp_ms};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub struct Grok;

impl Grok {
    pub fn new() -> Self {
        Self
    }
}

impl SourceAdapter for Grok {
    fn id(&self) -> &'static str {
        "grok"
    }
    fn label(&self) -> &'static str {
        "GROK"
    }
    fn roots(&self, home: &Path, env: &Env) -> Vec<PathBuf> {
        vec![env
            .grok_home
            .clone()
            .unwrap_or_else(|| home.join(".grok"))
            .join("sessions")]
    }
    fn is_session_file(&self, path: &Path) -> bool {
        path.file_name().and_then(|name| name.to_str()) == Some("updates.jsonl")
    }
    fn head_bytes(&self) -> usize {
        0
    }
    fn new_tracker(&self, path: &Path) -> Box<dyn Tracker> {
        Box::new(GrokTrack::new(path))
    }
}

struct GrokTrack {
    view: SessionView,
    last_ts_ms: i64,
    waiting: bool,
}

impl GrokTrack {
    fn new(path: &Path) -> Self {
        let id = path
            .parent()
            .and_then(|dir| dir.file_name())
            .and_then(|name| name.to_str())
            .unwrap_or("grok")
            .to_string();
        let mut view = empty_view(&id, "grok", "GROK");
        view.project = project_for(path);
        Self {
            view,
            last_ts_ms: 0,
            waiting: false,
        }
    }

    fn emit(&mut self, kind: Kind, tool: Option<String>, file: Option<String>) -> Event {
        if kind.holds_turn() {
            self.waiting = true;
        } else if kind == Kind::Idle {
            self.waiting = false;
        }
        if !kind.keeps_status() {
            self.view.status = kind.status().to_string();
            self.view.action = match kind {
                Kind::Thinking => "Thinking".into(),
                Kind::Idle => "Idle".into(),
                Kind::Tool | Kind::Edit => {
                    redact::action(tool.as_deref().unwrap_or("tool"), file.as_deref())
                }
                Kind::Tokens | Kind::Activity => self.view.action.clone(),
            };
            self.view.active = self.view.status != "idle";
        }
        Event {
            ts_ms: self.last_ts_ms,
            kind,
            tool,
            file,
        }
    }
}

impl Tracker for GrokTrack {
    fn set_partial(&mut self, _partial: bool) {}
    fn last_ts(&self) -> i64 {
        self.last_ts_ms
    }
    fn waiting(&self) -> bool {
        self.waiting
    }
    fn view(&self) -> SessionView {
        self.view.clone()
    }
    fn ingest(&mut self, value: &Value) -> Vec<Event> {
        if let Some(ts) = value.get("timestamp").and_then(timestamp_ms) {
            self.last_ts_ms = ts;
        }
        let update = value.pointer("/params/update").unwrap_or(&Value::Null);
        let kind = update
            .get("sessionUpdate")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        match kind {
            "agent_thought_chunk" | "agent_message_chunk" | "plan" => {
                vec![self.emit(Kind::Thinking, None, None)]
            }
            "tool_call" => vec![self.tool_event(update)],
            "tool_call_update" => {
                let status = update
                    .get("status")
                    .and_then(|item| item.as_str())
                    .unwrap_or("");
                if status == "completed" || status == "failed" {
                    vec![self.emit(Kind::Thinking, None, None)]
                } else {
                    vec![self.tool_event(update)]
                }
            }
            "turn_completed" | "subagent_finished" => vec![self.emit(Kind::Idle, None, None)],
            "subagent_spawned" => vec![self.emit(Kind::Tool, Some("subagent".into()), None)],
            "" => Vec::new(),
            _ => vec![self.emit(Kind::Activity, None, None)],
        }
    }
}

impl GrokTrack {
    fn tool_event(&mut self, update: &Value) -> Event {
        let name = update
            .get("_meta")
            .and_then(|meta| meta.get("x.ai/tool"))
            .and_then(|tool| tool.get("name"))
            .and_then(|item| item.as_str())
            .unwrap_or("tool");
        let file = update.get("rawInput").and_then(redact::file_field);
        if is_edit_tool(name) {
            self.emit(Kind::Edit, Some(name.to_string()), file)
        } else {
            self.emit(Kind::Tool, Some(name.to_string()), file)
        }
    }
}

fn project_for(path: &Path) -> String {
    // Group directory is the parent of the session id. When its encoded name
    // would exceed 255 bytes, Grok writes the real path in `<group>/.cwd`
    // (xai-org/grok-build user-guide/17-sessions.md).
    let group = path.parent().and_then(|dir| dir.parent());
    if let Some(group) = group {
        if let Ok(text) = std::fs::read_to_string(group.join(".cwd")) {
            let line = text.lines().next().unwrap_or("").trim();
            if !line.is_empty() {
                return redact::project_name(line);
            }
        }
    }
    let Some(encoded) = group
        .and_then(|dir| dir.file_name())
        .and_then(|name| name.to_str())
    else {
        return "grok".into();
    };
    redact::project_name(&percent_decode(encoded))
}
