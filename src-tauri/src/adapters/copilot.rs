use super::{Env, SourceAdapter, Tracker};
use crate::model::{empty_view, Event, Kind, SessionView};
use crate::redact::{self, is_edit_tool};
use crate::timeutil::timestamp_ms;
use serde_json::Value;
use std::path::{Path, PathBuf};

pub struct Copilot;

impl Copilot {
    pub fn new() -> Self {
        Self
    }
}

impl SourceAdapter for Copilot {
    fn id(&self) -> &'static str {
        "copilot"
    }
    fn label(&self) -> &'static str {
        "COPILOT"
    }
    fn roots(&self, home: &Path, env: &Env) -> Vec<PathBuf> {
        vec![env
            .copilot_home
            .clone()
            .unwrap_or_else(|| home.join(".copilot"))
            .join("session-state")]
    }
    fn is_session_file(&self, path: &Path) -> bool {
        path.file_name().and_then(|name| name.to_str()) == Some("events.jsonl")
    }
    fn head_bytes(&self) -> usize {
        64 * 1024
    }
    fn new_tracker(&self, path: &Path) -> Box<dyn Tracker> {
        Box::new(CopilotTrack::new(path))
    }
}

struct CopilotTrack {
    view: SessionView,
    last_ts_ms: i64,
}

impl CopilotTrack {
    fn new(path: &Path) -> Self {
        let id = path
            .parent()
            .and_then(|dir| dir.file_name())
            .and_then(|name| name.to_str())
            .unwrap_or("copilot")
            .to_string();
        Self {
            view: empty_view(&id, "copilot", "COPILOT"),
            last_ts_ms: 0,
        }
    }

    fn emit(&mut self, kind: Kind, tool: Option<String>, file: Option<String>) -> Event {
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

impl Tracker for CopilotTrack {
    fn set_partial(&mut self, _partial: bool) {}
    fn last_ts(&self) -> i64 {
        self.last_ts_ms
    }
    fn view(&self) -> SessionView {
        let mut view = self.view.clone();
        if view.project.is_empty() {
            view.project = view.id.clone();
        }
        view
    }
    fn ingest(&mut self, value: &Value) -> Vec<Event> {
        if let Some(ts) = value.get("timestamp").and_then(timestamp_ms) {
            self.last_ts_ms = ts;
        }
        let typ = value
            .get("type")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        let data = value.get("data").unwrap_or(&Value::Null);
        match typ {
            "session.start" => {
                if let Some(cwd) = data.pointer("/context/cwd").and_then(|item| item.as_str()) {
                    self.view.project = redact::project_name(cwd);
                }
                Vec::new()
            }
            "assistant.turn_start" | "assistant.reasoning" | "assistant.message" => {
                vec![self.emit(Kind::Thinking, None, None)]
            }
            "assistant.turn_end" | "assistant.idle" | "session.idle" => {
                vec![self.emit(Kind::Idle, None, None)]
            }
            "tool.execution_start" => {
                let name = data
                    .get("toolName")
                    .and_then(|item| item.as_str())
                    .unwrap_or("tool");
                let file = data.get("arguments").and_then(redact::file_field);
                if is_edit_tool(name) {
                    vec![self.emit(Kind::Edit, Some(name.to_string()), file)]
                } else {
                    vec![self.emit(Kind::Tool, Some(name.to_string()), file)]
                }
            }
            "tool.execution_complete" => vec![self.emit(Kind::Thinking, None, None)],
            _ => Vec::new(),
        }
    }
}
