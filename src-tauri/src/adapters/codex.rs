use super::{Env, SourceAdapter, Tracker};
use crate::model::{empty_view, Event, Kind, SessionView};
use crate::redact::{self, is_edit_tool};
use crate::timeutil::{num_u64, timestamp_ms};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub struct Codex;

impl Codex {
    pub fn new() -> Self {
        Self
    }
}

impl SourceAdapter for Codex {
    fn id(&self) -> &'static str {
        "codex"
    }
    fn label(&self) -> &'static str {
        "CODEX"
    }
    fn roots(&self, home: &Path, env: &Env) -> Vec<PathBuf> {
        let base = env
            .codex_home
            .clone()
            .unwrap_or_else(|| home.join(".codex"));
        vec![base.join("sessions")]
    }
    fn is_session_file(&self, path: &Path) -> bool {
        let name = path
            .file_name()
            .and_then(|item| item.to_str())
            .unwrap_or("");
        name.starts_with("rollout-") && name.ends_with(".jsonl") && !name.ends_with(".jsonl.zst")
    }
    fn head_bytes(&self) -> usize {
        64 * 1024
    }
    fn new_tracker(&self, path: &Path) -> Box<dyn Tracker> {
        Box::new(CodexTrack::new(path))
    }
}

/// `session_meta.id` is this rollout. On a fork, `session_id` is the parent
/// and must not replace this file's id, or two live sessions share one rate.
fn rollout_id(typ: &str, payload: &Value) -> Option<String> {
    let text = |key: &str| {
        payload
            .get(key)
            .and_then(|item| item.as_str())
            .filter(|item| !item.is_empty())
            .map(str::to_string)
    };
    let id = text("id");
    let session_id = text("session_id");
    if typ == "session_meta" {
        return id.or(session_id);
    }
    match (id, session_id) {
        (Some(id), Some(session_id)) if id == session_id => Some(id),
        (Some(id), None) => Some(id),
        _ => None,
    }
}

struct CodexTrack {
    view: SessionView,
    last_ts_ms: i64,
    partial: bool,
    exact: bool,
    total: u64,
    output: u64,
    waiting: bool,
}

impl CodexTrack {
    fn new(path: &Path) -> Self {
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("codex")
            .to_string();
        Self {
            view: empty_view(&id, "codex", "CODEX"),
            last_ts_ms: 0,
            partial: false,
            exact: false,
            total: 0,
            output: 0,
            waiting: false,
        }
    }

    fn stamp(&mut self, value: &Value) {
        if let Some(ts) = value.get("timestamp").and_then(timestamp_ms) {
            self.last_ts_ms = ts;
        }
    }

    fn project_from(&mut self, cwd: Option<&str>) {
        if let Some(cwd) = cwd {
            self.view.project = redact::project_name(cwd);
        }
    }

    fn set_total(&mut self, total: u64, output: Option<u64>) {
        if self.exact && total == self.total && output == Some(self.output) {
            return;
        }
        self.exact = true;
        self.total = total;
        if let Some(output) = output {
            self.output = output;
        }
        self.view.tokens = Some(self.total);
        self.view.output = Some(self.output);
        self.view.since_open = false;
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

impl Tracker for CodexTrack {
    fn set_partial(&mut self, partial: bool) {
        self.partial = partial;
        if self.view.tokens.is_some() && !self.exact {
            self.view.since_open = partial;
        }
    }
    fn last_ts(&self) -> i64 {
        self.last_ts_ms
    }
    fn waiting(&self) -> bool {
        self.waiting
    }
    fn absorb_usage(&mut self, value: &Value) {
        let typ = value
            .get("type")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        if typ != "event_msg" {
            return;
        }
        let Some(payload) = value.get("payload") else {
            return;
        };
        if payload.get("type").and_then(|item| item.as_str()) != Some("token_count") {
            return;
        }
        let _ = self.token_count(payload);
    }
    fn view(&self) -> SessionView {
        let mut view = self.view.clone();
        if view.project.is_empty() {
            view.project = view.id.clone();
        }
        view
    }
    fn ingest(&mut self, value: &Value) -> Vec<Event> {
        self.stamp(value);
        let typ = value
            .get("type")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        if typ == "token_usage_record" {
            return Vec::new();
        }
        let payload = value.get("payload").unwrap_or(&Value::Null);
        if typ == "session_meta" || typ == "turn_context" {
            self.project_from(payload.get("cwd").and_then(|item| item.as_str()));
            if let Some(id) = rollout_id(typ, payload) {
                self.view.id = id;
            }
            return Vec::new();
        }
        let ptype = payload
            .get("type")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        match (typ, ptype) {
            ("event_msg", "task_started") => vec![self.emit(Kind::Thinking, None, None)],
            ("event_msg", "task_complete") => vec![self.emit(Kind::Idle, None, None)],
            ("event_msg", "token_count") => self.token_count(payload),
            ("event_msg", "patch_apply_end") => {
                vec![self.emit(Kind::Edit, Some("apply_patch".into()), None)]
            }
            ("event_msg", "item_completed") => self.item_completed(payload),
            ("response_item", "custom_tool_call") => self.named_call(payload),
            ("response_item", "function_call") => self.named_call(payload),
            ("response_item", "local_shell_call") => {
                vec![self.emit(Kind::Tool, Some("shell".into()), None)]
            }
            ("response_item", "function_call_output")
            | ("response_item", "custom_tool_call_output")
            | ("event_msg", "user_message") => {
                // Output and user text are not read. The type alone is a pulse.
                vec![self.emit(Kind::Activity, None, None)]
            }
            _ => Vec::new(),
        }
    }
}

impl CodexTrack {
    fn token_count(&mut self, payload: &Value) -> Vec<Event> {
        let info = payload.get("info");
        if info.map(|item| item.is_null()).unwrap_or(true) {
            return Vec::new();
        }
        let Some(total) = payload
            .pointer("/info/total_token_usage/total_tokens")
            .and_then(num_u64)
        else {
            return Vec::new();
        };
        let output = payload
            .pointer("/info/total_token_usage/output_tokens")
            .and_then(num_u64);
        let before = self.view.tokens;
        self.set_total(total, output);
        if self.view.tokens == before && self.exact {
            return Vec::new();
        }
        vec![self.emit(Kind::Tokens, None, None)]
    }

    fn named_call(&mut self, payload: &Value) -> Vec<Event> {
        let name = payload
            .get("name")
            .and_then(|item| item.as_str())
            .unwrap_or("tool");
        // `arguments` is checked first. `input` on a custom `apply_patch` call is the
        // raw patch (`*** Update File:` / `*** Add File:` / `*** Delete File:`),
        // from openai/codex `codex-rs/apply-patch`.
        let mut file = structured_file(payload.get("arguments"))
            .or_else(|| structured_file(payload.get("input")));
        if file.is_none() && name == "apply_patch" {
            file = patch_file_name(payload.get("arguments"))
                .or_else(|| patch_file_name(payload.get("input")));
        }
        if name == "apply_patch" || is_edit_tool(name) {
            vec![self.emit(Kind::Edit, Some(name.to_string()), file)]
        } else {
            vec![self.emit(Kind::Tool, Some(name.to_string()), file)]
        }
    }

    fn item_completed(&mut self, payload: &Value) -> Vec<Event> {
        let Some(item) = payload.get("item") else {
            return Vec::new();
        };
        match item
            .get("type")
            .and_then(|kind| kind.as_str())
            .unwrap_or("")
        {
            "Reasoning" => vec![self.emit(Kind::Thinking, None, None)],
            "CommandExecution" => vec![self.emit(Kind::Tool, Some("Command".into()), None)],
            "McpToolCall" => {
                let name = item
                    .get("tool")
                    .and_then(|tool| tool.as_str())
                    .unwrap_or("tool");
                vec![self.emit(Kind::Tool, Some(name.to_string()), None)]
            }
            "FileChange" => {
                let file = item
                    .get("changes")
                    .and_then(|changes| changes.as_object())
                    .and_then(|obj| obj.keys().next().map(|path| redact::basename(path)));
                vec![self.emit(Kind::Edit, Some("Edit".into()), file)]
            }
            "AgentMessage" => vec![self.emit(Kind::Idle, None, None)],
            _ => Vec::new(),
        }
    }
}

fn structured_file(input: Option<&Value>) -> Option<String> {
    let input = input?;
    if let Some(file) = redact::file_field(input) {
        return Some(file);
    }
    let text = input.as_str()?;
    if let Ok(parsed) = serde_json::from_str::<Value>(text) {
        if let Some(file) = redact::file_field(&parsed) {
            return Some(file);
        }
    }
    None
}

fn patch_file_name(input: Option<&Value>) -> Option<String> {
    let text = input?.as_str()?;
    for line in text.lines() {
        let line = line.trim();
        for marker in ["*** Update File:", "*** Add File:", "*** Delete File:"] {
            let Some(rest) = line.strip_prefix(marker) else {
                continue;
            };
            let base = redact::basename(rest.trim());
            if !base.is_empty() {
                return Some(base);
            }
        }
    }
    None
}
