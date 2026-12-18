use super::{Env, SourceAdapter, Tracker};
use crate::ledger::{Ledger, Usage};
use crate::model::{empty_view, Event, Kind, SessionView};
use crate::redact::{self, claude_edit};
use crate::timeutil::{num_u64, timestamp_ms};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub struct Claude {
    ledger: Arc<Ledger>,
}

impl Claude {
    pub fn new(ledger: Arc<Ledger>) -> Self {
        Self { ledger }
    }
}

impl SourceAdapter for Claude {
    fn id(&self) -> &'static str {
        "claude"
    }
    fn label(&self) -> &'static str {
        "CLAUDE"
    }
    fn roots(&self, home: &Path, env: &Env) -> Vec<PathBuf> {
        let base = env
            .claude_config_dir
            .clone()
            .unwrap_or_else(|| home.join(".claude"));
        vec![base.join("projects")]
    }
    fn is_session_file(&self, path: &Path) -> bool {
        if path.extension().and_then(|ext| ext.to_str()) != Some("jsonl") {
            return false;
        }
        let mut in_projects = false;
        for component in path.components() {
            let name = component.as_os_str().to_string_lossy();
            if name == "subagents" || name == "tool-results" {
                return false;
            }
            if name == "projects" {
                in_projects = true;
            }
        }
        in_projects
    }
    fn head_bytes(&self) -> usize {
        64 * 1024
    }
    fn new_tracker(&self, path: &Path) -> Box<dyn Tracker> {
        Box::new(ClaudeTrack::new(path, self.ledger.clone()))
    }
}

struct ClaudeTrack {
    owner: String,
    ledger: Arc<Ledger>,
    view: SessionView,
    last_ts_ms: i64,
    partial: bool,
    saw_usage: bool,
    /// Tool or edit is still the open turn. End-of-turn clears it.
    waiting: bool,
}

impl ClaudeTrack {
    fn new(path: &Path, ledger: Arc<Ledger>) -> Self {
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("claude")
            .to_string();
        Self {
            owner: path.display().to_string(),
            ledger,
            view: empty_view(&id, "claude", "CLAUDE"),
            last_ts_ms: 0,
            partial: false,
            saw_usage: false,
            waiting: false,
        }
    }

    fn stamp(&mut self, value: &Value) {
        if let Some(ts) = value.get("timestamp").and_then(timestamp_ms) {
            self.last_ts_ms = ts;
        }
        if let Some(cwd) = value.get("cwd").and_then(|item| item.as_str()) {
            self.view.project = redact::project_name(cwd);
        }
    }

    fn apply_usage(&mut self, message_id: &str, request_id: &str, usage: &Value) {
        let parsed = Usage {
            input: usage.get("input_tokens").and_then(num_u64).unwrap_or(0),
            output: usage.get("output_tokens").and_then(num_u64).unwrap_or(0),
            cache_create: usage
                .get("cache_creation_input_tokens")
                .and_then(num_u64)
                .unwrap_or(0),
            cache_read: usage
                .get("cache_read_input_tokens")
                .and_then(num_u64)
                .unwrap_or(0),
        };
        self.ledger
            .claude_usage(&self.owner, message_id, request_id, parsed);
        self.saw_usage = true;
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

impl Tracker for ClaudeTrack {
    fn set_partial(&mut self, partial: bool) {
        self.partial = partial;
    }
    fn last_ts(&self) -> i64 {
        self.last_ts_ms
    }
    fn waiting(&self) -> bool {
        self.waiting
    }
    fn absorb_usage(&mut self, value: &Value) {
        if value.get("type").and_then(|item| item.as_str()) != Some("assistant") {
            return;
        }
        let Some(message) = value.get("message") else {
            return;
        };
        let Some(usage) = message.get("usage") else {
            return;
        };
        let Some(message_id) = message.get("id").and_then(|item| item.as_str()) else {
            return;
        };
        if message_id.is_empty() {
            return;
        }
        let request_id = value
            .get("requestId")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        self.apply_usage(message_id, request_id, usage);
    }
    fn view(&self) -> SessionView {
        let mut view = self.view.clone();
        let (total, output) = self.ledger.totals_for(&self.owner);
        if self.saw_usage || total > 0 {
            view.tokens = Some(total);
            view.output = Some(output);
            view.since_open = self.partial;
        }
        if view.project.is_empty() {
            view.project = view.id.clone();
        }
        view
    }
    fn ingest(&mut self, value: &Value) -> Vec<Event> {
        let fresh = match value.get("uuid").and_then(|item| item.as_str()) {
            Some(uuid) => self.ledger.see_uuid(&self.owner, uuid),
            None => true,
        };
        // A re-read of a line already counted still updates the clock and
        // project. Skipping the stamp left a re-adopted session at time zero,
        // and eviction then dropped it before its total could be shown.
        self.stamp(value);
        if !fresh {
            return Vec::new();
        }
        let typ = value.get("type").and_then(|item| item.as_str());
        if typ != Some("assistant") {
            // User prompts and tool results are a content-free pulse. Only the
            // line type is read. Text, commands, and paths stay in the file.
            if typ == Some("user") {
                return vec![self.emit(Kind::Activity, None, None)];
            }
            return Vec::new();
        }
        let Some(message) = value.get("message") else {
            return Vec::new();
        };
        let message_id = message
            .get("id")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        let request_id = value
            .get("requestId")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        if let Some(usage) = message.get("usage") {
            if !message_id.is_empty() {
                self.apply_usage(message_id, request_id, usage);
            }
        }
        let mut out = Vec::new();
        let mut saw_work = false;
        if let Some(blocks) = message.get("content").and_then(|item| item.as_array()) {
            for block in blocks {
                match block
                    .get("type")
                    .and_then(|item| item.as_str())
                    .unwrap_or("")
                {
                    "thinking" => out.push(self.emit(Kind::Thinking, None, None)),
                    "tool_use" => {
                        saw_work = true;
                        let name = block
                            .get("name")
                            .and_then(|item| item.as_str())
                            .unwrap_or("tool");
                        let file = block.get("input").and_then(redact::file_field);
                        if claude_edit(name) {
                            out.push(self.emit(Kind::Edit, Some(name.to_string()), file));
                        } else {
                            out.push(self.emit(Kind::Tool, Some(name.to_string()), file));
                        }
                    }
                    _ => {}
                }
            }
        }
        if message.get("stop_reason").and_then(|item| item.as_str()) == Some("end_turn")
            && !saw_work
        {
            out.push(self.emit(Kind::Idle, None, None));
        } else if out.is_empty() && message.get("usage").is_some() {
            out.push(self.emit(Kind::Tokens, None, None));
        }
        out
    }
}
