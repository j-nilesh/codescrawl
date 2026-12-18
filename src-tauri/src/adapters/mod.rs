mod claude;
mod codex;
mod copilot;
mod gemini;
mod grok;

use crate::ledger::Ledger;
use crate::model::{Event, SessionView};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Clone, Default)]
pub struct Env {
    pub claude_config_dir: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    pub grok_home: Option<PathBuf>,
    pub copilot_home: Option<PathBuf>,
}

impl Env {
    pub fn from_process() -> Self {
        Self {
            claude_config_dir: std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from),
            codex_home: std::env::var_os("CODEX_HOME").map(PathBuf::from),
            grok_home: std::env::var_os("GROK_HOME").map(PathBuf::from),
            copilot_home: std::env::var_os("COPILOT_HOME").map(PathBuf::from),
        }
    }
}

pub trait SourceAdapter: Send + Sync {
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    fn roots(&self, home: &Path, env: &Env) -> Vec<PathBuf>;
    fn is_session_file(&self, path: &Path) -> bool;
    fn head_bytes(&self) -> usize;
    fn new_tracker(&self, path: &Path) -> Box<dyn Tracker>;
}

pub trait Tracker: Send {
    fn ingest(&mut self, line: &Value) -> Vec<Event>;
    fn view(&self) -> SessionView;
    fn set_partial(&mut self, partial: bool);
    fn last_ts(&self) -> i64;
    /// True while the latest work is a tool call or edit and no end-of-turn arrived.
    fn waiting(&self) -> bool {
        false
    }
    /// Apply usage numbers from a line without copying text or emitting a live event.
    fn absorb_usage(&mut self, _line: &Value) {}
}

pub fn adapters(ledger: Arc<Ledger>) -> Vec<Box<dyn SourceAdapter>> {
    vec![
        Box::new(claude::Claude::new(ledger.clone())),
        Box::new(codex::Codex::new()),
        Box::new(gemini::Gemini::new()),
        Box::new(grok::Grok::new()),
        Box::new(copilot::Copilot::new()),
    ]
}

pub fn ids() -> Vec<&'static str> {
    let ledger = Arc::new(Ledger::new());
    adapters(ledger)
        .iter()
        .map(|adapter| {
            let _ = adapter.label();
            adapter.id()
        })
        .collect()
}
