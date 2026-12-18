use super::{Env, SourceAdapter, Tracker};
use crate::model::{empty_view, Event, Kind, SessionView};
use crate::redact::{self, is_edit_tool};
use crate::timeutil::{num_u64, timestamp_ms};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

pub struct Gemini;

impl Gemini {
    pub fn new() -> Self {
        Self
    }
}

impl SourceAdapter for Gemini {
    fn id(&self) -> &'static str {
        "gemini"
    }
    fn label(&self) -> &'static str {
        "GEMINI"
    }
    fn roots(&self, home: &Path, _env: &Env) -> Vec<PathBuf> {
        vec![home.join(".gemini/tmp"), home.join(".cache/.gemini/tmp")]
    }
    fn is_session_file(&self, path: &Path) -> bool {
        let name = path
            .file_name()
            .and_then(|item| item.to_str())
            .unwrap_or("");
        if !name.starts_with("session-") || !name.ends_with(".jsonl") {
            return false;
        }
        path.parent()
            .and_then(|dir| dir.file_name())
            .and_then(|name| name.to_str())
            == Some("chats")
    }
    fn head_bytes(&self) -> usize {
        64 * 1024
    }
    fn new_tracker(&self, path: &Path) -> Box<dyn Tracker> {
        Box::new(GeminiTrack::new(path))
    }
}

struct Msg {
    total: u64,
    output: u64,
    tools: Vec<(String, Option<String>)>,
}

struct GeminiTrack {
    view: SessionView,
    last_ts_ms: i64,
    partial: bool,
    order: Vec<String>,
    messages: HashMap<String, Msg>,
}

impl GeminiTrack {
    fn new(path: &Path) -> Self {
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("gemini")
            .to_string();
        let mut view = empty_view(&id, "gemini", "GEMINI");
        view.project = project_for(path);
        view.tokens = Some(0);
        view.output = Some(0);
        Self {
            view,
            last_ts_ms: 0,
            partial: false,
            order: Vec::new(),
            messages: HashMap::new(),
        }
    }

    fn recount(&mut self) {
        let mut total = 0u64;
        let mut output = 0u64;
        for id in &self.order {
            if let Some(msg) = self.messages.get(id) {
                total = total.saturating_add(msg.total);
                output = output.saturating_add(msg.output);
            }
        }
        self.view.tokens = Some(total);
        self.view.output = Some(output);
        self.view.since_open = self.partial;
    }

    fn emit_from_msg(&mut self, id: &str) -> Vec<Event> {
        let Some(msg) = self.messages.get(id) else {
            return vec![self.emit(Kind::Idle, None, None)];
        };
        if msg.tools.is_empty() {
            return vec![self.emit(Kind::Thinking, None, None)];
        }
        msg.tools
            .clone()
            .into_iter()
            .map(|(name, file)| {
                if is_edit_tool(&name) {
                    self.emit(Kind::Edit, Some(name), file)
                } else {
                    self.emit(Kind::Tool, Some(name), file)
                }
            })
            .collect()
    }

    fn upsert(&mut self, id: String, msg: Msg) {
        if !self.order.iter().any(|have| have == &id) {
            self.order.push(id.clone());
        }
        self.messages.insert(id, msg);
        self.recount();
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

impl Tracker for GeminiTrack {
    fn set_partial(&mut self, partial: bool) {
        self.partial = partial;
        self.view.since_open = partial;
    }
    fn last_ts(&self) -> i64 {
        self.last_ts_ms
    }
    fn view(&self) -> SessionView {
        self.view.clone()
    }
    fn ingest(&mut self, value: &Value) -> Vec<Event> {
        if let Some(ts) = value.get("timestamp").and_then(timestamp_ms) {
            self.last_ts_ms = ts;
        }
        if value.get("sessionId").is_some()
            && value.get("type").is_none()
            && value.get("$set").is_none()
        {
            if let Some(id) = value.get("sessionId").and_then(|item| item.as_str()) {
                self.view.id = id.to_string();
            }
            return Vec::new();
        }
        if let Some(id) = value.get("$rewindTo").and_then(|item| item.as_str()) {
            if let Some(pos) = self.order.iter().position(|have| have == id) {
                let dropped: Vec<String> = self.order.split_off(pos + 1);
                for id in dropped {
                    self.messages.remove(&id);
                }
            }
            self.recount();
            return self
                .order
                .last()
                .cloned()
                .map(|id| self.emit_from_msg(&id))
                .unwrap_or_else(|| vec![self.emit(Kind::Idle, None, None)]);
        }
        if let Some(body) = value.get("$set").or_else(|| value.get("$patch")) {
            let Some(id) = body.get("id").and_then(|item| item.as_str()) else {
                return Vec::new();
            };
            let msg = if value.get("$patch").is_some() {
                let mut prior = self.messages.get(id).map(|msg| Msg {
                    total: msg.total,
                    output: msg.output,
                    tools: msg.tools.clone(),
                });
                let parsed = message_from(body);
                if let Some(prior) = prior.as_mut() {
                    if body.get("tokens").is_some() {
                        prior.total = parsed.total;
                        prior.output = parsed.output;
                    }
                    if body.get("toolCalls").is_some() {
                        prior.tools = parsed.tools;
                    }
                    prior.clone_msg()
                } else {
                    parsed
                }
            } else {
                message_from(body)
            };
            self.upsert(id.to_string(), msg);
            return self.emit_from_msg(id);
        }
        let typ = value
            .get("type")
            .and_then(|item| item.as_str())
            .unwrap_or("");
        if !matches!(typ, "user" | "gemini" | "info" | "error" | "warning") {
            return Vec::new();
        }
        if typ != "gemini" {
            return Vec::new();
        }
        let Some(id) = value.get("id").and_then(|item| item.as_str()) else {
            return Vec::new();
        };
        let msg = message_from(value);
        self.upsert(id.to_string(), msg);
        self.emit_from_msg(id)
    }
}

impl Msg {
    fn clone_msg(&self) -> Self {
        Self {
            total: self.total,
            output: self.output,
            tools: self.tools.clone(),
        }
    }
}

fn message_from(value: &Value) -> Msg {
    let tokens = value.get("tokens");
    let total = tokens
        .and_then(|item| item.get("total"))
        .and_then(num_u64)
        .unwrap_or(0);
    let output = tokens
        .and_then(|item| item.get("output"))
        .and_then(num_u64)
        .unwrap_or(0);
    let mut tools = Vec::new();
    if let Some(calls) = value.get("toolCalls").and_then(|item| item.as_array()) {
        for call in calls {
            let name = call
                .get("name")
                .and_then(|item| item.as_str())
                .unwrap_or("tool")
                .to_string();
            let file = call.get("args").and_then(redact::file_field);
            tools.push((name, file));
        }
    }
    Msg {
        total,
        output,
        tools,
    }
}

fn project_for(path: &Path) -> String {
    let Some(chats) = path.parent() else {
        return "gemini".into();
    };
    let Some(id_dir) = chats.parent() else {
        return "gemini".into();
    };
    let id = id_dir
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("gemini");
    let root_file = id_dir.join(".project_root");
    if let Ok(text) = fs::read_to_string(&root_file) {
        let line = text.lines().next().unwrap_or("").trim();
        if !line.is_empty() {
            return redact::project_name(line);
        }
    }
    if let Some(name) = projects_json_name(id_dir, id) {
        return name;
    }
    id.to_string()
}

fn projects_json_name(id_dir: &Path, id: &str) -> Option<String> {
    let mut cursor = id_dir;
    for _ in 0..6 {
        let candidate = cursor.join("projects.json");
        if candidate.is_file() {
            let text = fs::read_to_string(&candidate).ok()?;
            let value: Value = serde_json::from_str(&text).ok()?;
            let projects = value.get("projects")?.as_object()?;
            for (path, value) in projects {
                if value.as_str() == Some(id) {
                    return Some(redact::project_name(path));
                }
            }
        }
        cursor = cursor.parent()?;
    }
    None
}
