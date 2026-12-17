use crate::adapters::{adapters, Env};
use crate::follow::{parse_json_line, Opened};
use crate::ledger::Ledger;
use crate::model::{feed_event, Kind, Prepared, ReplayItem, SessionView, STALE_AFTER_MS};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn load_home(home: &Path, env: &Env) -> Result<Prepared, String> {
    let files = discover(home, env, false).files;
    if files.is_empty() {
        return Err(format!("no session files under {}", home.display()));
    }
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger);
    let mut tracks: Vec<Box<dyn crate::adapters::Tracker>> = Vec::new();
    let mut timeline = Vec::new();
    let mut seq = 0u64;
    for (adapter_id, path) in &files {
        let Some(adapter) = sources.iter().find(|adapter| adapter.id() == adapter_id) else {
            continue;
        };
        let mut opened = Opened::open(path, adapter.head_bytes())
            .map_err(|err| format!("{}: {err}", path.display()))?;
        let mut tracker = adapter.new_tracker(path);
        tracker.set_partial(opened.partial);
        let mut last_ts = 0i64;
        let index = tracks.len();
        let mut lines = std::mem::take(&mut opened.lines);
        lines.extend(opened.flush_quiet());
        for line in &lines {
            let Some(value) = parse_json_line(line) else {
                continue;
            };
            let events = tracker.ingest(&value);
            let snap = tracker.view();
            for event in events {
                if event.ts_ms > 0 {
                    last_ts = event.ts_ms;
                }
                timeline.push(ReplayItem {
                    ts_ms: last_ts,
                    seq,
                    session_index: index,
                    kind: event.kind,
                    tool: event.tool.as_deref().map(crate::redact::tool_name),
                    status: if event.kind == Kind::Tokens {
                        snap.status.clone()
                    } else {
                        event.kind.status().to_string()
                    },
                    action: snap.action.clone(),
                    tokens: snap.tokens,
                    since_open: snap.since_open,
                    output: snap.output,
                });
                seq += 1;
            }
        }
        tracks.push(tracker);
    }
    if tracks.is_empty() {
        return Err(format!("no session files under {}", home.display()));
    }
    let finals: Vec<SessionView> = tracks.iter().map(|tracker| tracker.view()).collect();
    let initial = finals
        .iter()
        .map(|view| SessionView {
            status: "idle".into(),
            action: "Waiting".into(),
            tokens: view.tokens.map(|_| 0),
            output: view.output.map(|_| 0),
            since_open: false,
            active: false,
            ..view.clone()
        })
        .collect();
    timeline.sort_by(|a, b| a.ts_ms.cmp(&b.ts_ms).then(a.seq.cmp(&b.seq)));
    Ok(Prepared {
        initial,
        timeline,
        finals,
    })
}

#[allow(dead_code)]
pub struct ReadReport {
    pub view: SessionView,
    pub bytes_read: u64,
}

#[allow(dead_code)]
pub fn read_adapter(path: &Path, id: &str) -> std::io::Result<ReadReport> {
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger);
    let adapter = sources
        .iter()
        .find(|adapter| adapter.id() == id)
        .expect("adapter");
    let opened = Opened::open(path, adapter.head_bytes())?;
    let bytes_read = opened.bytes_read;
    let mut tracker = adapter.new_tracker(path);
    tracker.set_partial(opened.partial);
    for line in &opened.lines {
        if let Some(value) = parse_json_line(line) {
            tracker.ingest(&value);
        }
    }
    Ok(ReadReport {
        view: tracker.view(),
        bytes_read,
    })
}

#[derive(Debug, Default)]
pub struct DiscoverReport {
    pub files: Vec<(String, PathBuf)>,
    pub roots_found: usize,
    pub roots_missing: usize,
    pub roots_denied: Vec<String>,
}

impl DiscoverReport {
    pub fn detail(&self) -> String {
        if self.files.is_empty() && !self.roots_denied.is_empty() {
            let agent = agent_label(&self.roots_denied[0]);
            return format!("Cannot read {agent} logs (permission denied).");
        }
        if self.roots_found == 0 {
            return "No agent log folders found. Looked for Claude Code, Codex, Gemini CLI, Grok Build and Copilot CLI.".into();
        }
        if self.files.is_empty() {
            let count = self.roots_found;
            return format!("Found {count} agent folder(s), no activity in the last 24 hours.");
        }
        let count = self.files.len();
        format!("Watching {count} recent session file(s) on this computer.")
    }
}

fn agent_label(id: &str) -> &str {
    match id {
        "claude" => "Claude Code",
        "codex" => "Codex",
        "gemini" => "Gemini CLI",
        "grok" => "Grok Build",
        "copilot" => "Copilot CLI",
        other => other,
    }
}

struct Hit {
    id: String,
    path: PathBuf,
    mtime: u128,
}

pub fn discover(home: &Path, env: &Env, recent_only: bool) -> DiscoverReport {
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger);
    let mut report = DiscoverReport::default();
    let mut hits = Vec::new();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|dur| dur.as_secs())
        .unwrap_or(0);
    for adapter in &sources {
        for root in adapter.roots(home, env) {
            let id = adapter.id().to_string();
            match classify_root(&root) {
                RootKind::Missing => report.roots_missing += 1,
                RootKind::Denied => report.roots_denied.push(id),
                RootKind::Found => {
                    report.roots_found += 1;
                    walk(&root, 0, &mut |path| {
                        if !adapter.is_session_file(path) {
                            return;
                        }
                        let Ok(meta) = fs::metadata(path) else {
                            return;
                        };
                        if !meta.is_file() {
                            return;
                        }
                        let stamp = mtime_of(&meta);
                        if recent_only && !is_fresh((stamp / 1_000_000_000) as u64, now) {
                            return;
                        }
                        hits.push(Hit {
                            id: id.clone(),
                            path: path.to_path_buf(),
                            mtime: stamp,
                        });
                    });
                }
            }
        }
    }
    hits.sort_by(|left, right| {
        right
            .mtime
            .cmp(&left.mtime)
            .then(left.path.cmp(&right.path))
    });
    let mut seen = std::collections::HashSet::new();
    hits.retain(|hit| {
        let key = fs::canonicalize(&hit.path).unwrap_or_else(|_| hit.path.clone());
        seen.insert(key)
    });
    if recent_only {
        hits.truncate(48);
    }
    report.files = hits.into_iter().map(|hit| (hit.id, hit.path)).collect();
    report
}

enum RootKind {
    Found,
    Missing,
    Denied,
}

fn classify_root(root: &Path) -> RootKind {
    match fs::metadata(root) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => RootKind::Missing,
        Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => RootKind::Denied,
        Err(_) => RootKind::Missing,
        Ok(meta) if !meta.is_dir() => RootKind::Missing,
        Ok(_) => match fs::read_dir(root) {
            Ok(_) => RootKind::Found,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => RootKind::Missing,
            Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => RootKind::Denied,
            Err(_) => RootKind::Denied,
        },
    }
}

fn walk(dir: &Path, depth: usize, visit: &mut impl FnMut(&Path)) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        if kind.is_dir() {
            walk(&path, depth + 1, visit);
        } else if kind.is_file() {
            visit(&path);
        }
    }
}

fn is_fresh(mtime: u64, now: u64) -> bool {
    now.saturating_sub(mtime) <= 24 * 60 * 60
}

fn mtime_of(meta: &fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|dur| dur.as_nanos())
        .unwrap_or(0)
}

pub fn live_view(mut view: SessionView, last_ts_ms: i64, now_ms: i64) -> SessionView {
    let stale = last_ts_ms == 0 || now_ms.saturating_sub(last_ts_ms) > STALE_AFTER_MS;
    if stale {
        view.status = "idle".into();
        view.active = false;
    }
    view
}

pub fn inter_event_gap_ms(prev_ts: i64, next_ts: i64) -> u64 {
    let delta = if next_ts > prev_ts {
        (next_ts - prev_ts) as u64
    } else {
        0
    };
    delta.clamp(320, 900)
}

#[allow(dead_code)]
pub fn public_dump(prepared: &Prepared) -> String {
    let mut out = String::new();
    for view in prepared.finals.iter().chain(prepared.initial.iter()) {
        if let Ok(text) = serde_json::to_string(view) {
            out.push_str(&text);
            out.push('\n');
        }
    }
    for item in &prepared.timeline {
        out.push_str(&format!(
            "{} {} {} {:?} {:?}\n",
            item.kind.as_str(),
            item.status,
            item.action,
            item.tokens,
            item.output
        ));
        if let Some(view) = prepared
            .initial
            .get(item.session_index)
            .or_else(|| prepared.finals.get(item.session_index))
        {
            let event = feed_event(&view.id, item.kind, item.tool.as_deref(), item.seq);
            if let Ok(text) = serde_json::to_string(&event) {
                out.push_str(&text);
                out.push('\n');
            }
        }
    }
    out
}

#[allow(dead_code)]
pub fn replay_logs(prepared: &Prepared) -> String {
    let mut out = String::new();
    for item in &prepared.timeline {
        out.push_str(&format!(
            "PULSE kind={} status={}\n",
            item.kind.as_str(),
            item.status
        ));
        if item.kind == Kind::Edit {
            out.push_str("EDIT_APPLIED\n");
        }
    }
    out
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|dur| dur.as_millis() as i64)
        .unwrap_or(0)
}
