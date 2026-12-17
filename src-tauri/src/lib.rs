mod adapters;
mod demo;
mod follow;
mod ledger;
mod model;
mod redact;
mod session;
mod timeutil;

#[cfg(test)]
mod tests;

use adapters::Env;
use follow::Opened;
use model::{feed_event, push_feed, FeedEvent, Kind, SessionView, EVENT_FEED_CAP, STALE_AFTER_MS};
use serde::{Deserialize, Serialize};
use session::{discover, inter_event_gap_ms, live_view, load_home, now_ms};
use std::collections::HashSet;
use std::io::Write;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

struct Shared {
    mode: Mutex<String>,
    generation: AtomicU64,
    cycle: bool,
    preset: Option<String>,
    theme: Option<String>,
    selftest: bool,
    replay_dir: Option<PathBuf>,
    exit_after: Option<u64>,
    detail: Mutex<String>,
    sessions: Mutex<Vec<SessionView>>,
    started: AtomicBool,
}

#[derive(Clone, Serialize)]
struct Boot {
    mode: String,
    detail: String,
    cycle: bool,
    preset: Option<String>,
    theme: Option<String>,
    selftest: bool,
    sessions: Vec<SessionView>,
    events: Vec<FeedEvent>,
    error: Option<String>,
}

struct Flags {
    replay: Option<PathBuf>,
    preset: Option<String>,
    theme: Option<String>,
    exit_after: Option<u64>,
    selftest: bool,
    cycle: bool,
}

fn log_line(message: &str) {
    println!("{message}");
    let _ = std::io::stdout().flush();
}

pub(crate) fn lock_mutex<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

/// Runs one live-loop step. A panic is reported and the caller continues.
pub(crate) fn catch_live_step(step: impl FnOnce()) -> Result<(), &'static str> {
    catch_unwind(AssertUnwindSafe(step))
        .map(|_| ())
        .map_err(|_| "Live updates hit an error and are retrying")
}

fn boot(shared: &Shared) -> Boot {
    state_payload(shared, Vec::new())
}

fn state_payload(shared: &Shared, mut events: Vec<FeedEvent>) -> Boot {
    if events.len() > EVENT_FEED_CAP {
        events.sort_by_key(|event| event.seq);
        let extra = events.len() - EVENT_FEED_CAP;
        events.drain(0..extra);
    }
    Boot {
        mode: lock_mutex(&shared.mode).clone(),
        detail: lock_mutex(&shared.detail).clone(),
        cycle: shared.cycle,
        preset: shared.preset.clone(),
        theme: shared.theme.clone(),
        selftest: shared.selftest,
        sessions: lock_mutex(&shared.sessions).clone(),
        events,
        error: None,
    }
}

fn emit_state(app: &AppHandle, shared: &Shared, events: Vec<FeedEvent>) {
    let _ = app.emit("state", state_payload(shared, events));
}

#[tauri::command]
fn begin(app: AppHandle, state: State<'_, Arc<Shared>>) -> Boot {
    let shared = state.inner().clone();
    let switching = lock_mutex(&shared.mode).as_str() == "demo";
    if shared.started.swap(true, Ordering::SeqCst) && !switching {
        return boot(&shared);
    }
    let generation = shared.generation.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(seconds) = shared.exit_after {
        let app_exit = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(seconds)).await;
            app_exit.exit(0);
        });
    }
    if let Some(dir) = shared.replay_dir.clone() {
        let started = Instant::now();
        match load_home(&dir, &Env::default()) {
            Ok(prepared) => {
                let ms = started.elapsed().as_millis();
                *lock_mutex(&shared.sessions) = prepared.initial.clone();
                *lock_mutex(&shared.detail) = format!(
                    "Replay mode. Reading only {}. Not reading live agent logs.",
                    dir.display()
                );
                log_line(&format!(
                    "LOADED_SESSIONS n={} ms={ms}",
                    prepared.initial.len()
                ));
                let app_play = app.clone();
                let shared_play = shared.clone();
                tauri::async_runtime::spawn(async move {
                    play(app_play, shared_play, prepared, generation).await;
                });
            }
            Err(err) => {
                *lock_mutex(&shared.detail) = err.clone();
                let mut failed = boot(&shared);
                failed.error = Some(err);
                shared.started.store(false, Ordering::SeqCst);
                return failed;
            }
        }
        return boot(&shared);
    }
    *lock_mutex(&shared.mode) = "live".into();
    *lock_mutex(&shared.detail) =
        "Watching local Claude, Codex, Gemini, Grok, and Copilot logs on this computer.".into();
    let app_live = app.clone();
    let shared_live = shared.clone();
    tauri::async_runtime::spawn(async move {
        run_live(app_live, shared_live, generation).await;
    });
    boot(&shared)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct WindowFrame {
    pub min_width: f64,
    pub min_height: f64,
    pub width: f64,
    pub height: f64,
}

/// Compact keeps the same layout and gives the visualizer the larger share.
/// The previous full-window size is kept so leaving compact restores it.
pub(crate) fn frame_for(
    compact: bool,
    current: (f64, f64),
    saved: &mut Option<(f64, f64)>,
) -> WindowFrame {
    if compact {
        if saved.is_none() && current.0 >= 860.0 && current.1 >= 560.0 {
            *saved = Some(current);
        }
        WindowFrame {
            min_width: 680.0,
            min_height: 420.0,
            width: 820.0,
            height: 500.0,
        }
    } else {
        let (width, height) = saved.take().unwrap_or((1120.0, 700.0));
        WindowFrame {
            min_width: 860.0,
            min_height: 560.0,
            width: width.max(860.0),
            height: height.max(560.0),
        }
    }
}

static FULL_WINDOW: Mutex<Option<(f64, f64)>> = Mutex::new(None);

#[tauri::command]
fn set_compact(app: AppHandle, compact: bool) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "missing window".to_string())?;
    let scale = window.scale_factor().map_err(|err| err.to_string())?;
    let outer = window.outer_size().map_err(|err| err.to_string())?;
    let current = (outer.width as f64 / scale, outer.height as f64 / scale);
    let frame = frame_for(compact, current, &mut lock_mutex(&FULL_WINDOW));
    let size = tauri::LogicalSize::new(frame.width, frame.height);
    let min = tauri::LogicalSize::new(frame.min_width, frame.min_height);
    if compact {
        window
            .set_min_size(Some(min))
            .map_err(|err| err.to_string())?;
        window.set_size(size).map_err(|err| err.to_string())?;
    } else {
        window.set_size(size).map_err(|err| err.to_string())?;
        window
            .set_min_size(Some(min))
            .map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn start_demo(app: AppHandle, state: State<'_, Arc<Shared>>) -> Boot {
    let shared = state.inner().clone();
    if shared.replay_dir.is_some() || lock_mutex(&shared.mode).as_str() == "demo" {
        return boot(&shared);
    }
    let generation = shared.generation.fetch_add(1, Ordering::SeqCst) + 1;
    *lock_mutex(&shared.mode) = "demo".into();
    shared.started.store(true, Ordering::SeqCst);
    match demo::stage()
        .and_then(|dir| load_home(&dir, &Env::default()).map_err(std::io::Error::other))
    {
        Ok(prepared) => {
            *lock_mutex(&shared.sessions) = prepared.initial.clone();
            *lock_mutex(&shared.detail) =
                "Demo mode. Sample sessions only. Not reading live agent logs.".into();
            log_line(&format!("LOADED_SESSIONS n={}", prepared.initial.len()));
            let app_play = app.clone();
            let shared_play = shared.clone();
            tauri::async_runtime::spawn(async move {
                play(app_play, shared_play, prepared, generation).await;
            });
        }
        Err(err) => {
            let message = err.to_string();
            *lock_mutex(&shared.detail) = message.clone();
            let mut failed = boot(&shared);
            failed.error = Some(message);
            return failed;
        }
    }
    boot(&shared)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelftestTiming {
    id: String,
    avg: f64,
    p95: f64,
    #[serde(default)]
    active_ms: f64,
    #[serde(default)]
    idle_ms: f64,
    #[serde(default)]
    idle_burst: f64,
    #[serde(default)]
    idle_pair: f64,
    #[serde(default)]
    think_tool: f64,
    #[serde(default)]
    tool_edit: f64,
    #[serde(default)]
    think_edit: f64,
    #[serde(default)]
    beat3: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelftestReport {
    webgl: bool,
    presets: u32,
    timings: Vec<SelftestTiming>,
}

pub(crate) fn validate_selftest(enabled: bool, report: &SelftestReport) -> Result<String, String> {
    if !enabled {
        return Err("selftest is off".into());
    }
    if report.presets > 32 || report.timings.len() > 32 {
        return Err("selftest report is too large".into());
    }
    let mut line = format!(
        "SELFTEST webgl={} presets={}",
        u8::from(report.webgl),
        report.presets
    );
    for timing in &report.timings {
        if timing.id.is_empty()
            || timing.id.chars().count() > 40
            || !timing
                .id
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
        {
            return Err("selftest timing id is invalid".into());
        }
        if !timing.avg.is_finite()
            || timing.avg < 0.0
            || !timing.p95.is_finite()
            || timing.p95 < 0.0
            || !finite_ms(timing.active_ms)
            || !finite_ms(timing.idle_ms)
            || !finite_ratio(timing.idle_burst)
            || !finite_ratio(timing.idle_pair)
            || !finite_ratio(timing.think_tool)
            || !finite_ratio(timing.tool_edit)
            || !finite_ratio(timing.think_edit)
            || !finite_ratio(timing.beat3)
        {
            return Err("selftest timing is invalid".into());
        }
        line.push_str(&format!(
            " {id}_avg={avg:.2} {id}_p95={p95:.2} {id}_active={active:.2} {id}_idle={idle:.2} {id}_burst={burst:.3} {id}_idlepair={pair:.3} {id}_thinktool={think:.3} {id}_tooledit={tool_edit:.3} {id}_thinkedit={think_edit:.3} {id}_beat3={beat3:.3}",
            id = timing.id,
            avg = timing.avg,
            p95 = timing.p95,
            active = timing.active_ms,
            idle = timing.idle_ms,
            burst = timing.idle_burst,
            pair = timing.idle_pair,
            think = timing.think_tool,
            tool_edit = timing.tool_edit,
            think_edit = timing.think_edit,
            beat3 = timing.beat3
        ));
    }
    if line.len() > 24_000 {
        return Err("selftest report is too large".into());
    }
    Ok(line)
}

fn finite_ms(value: f64) -> bool {
    value.is_finite() && value >= 0.0
}

fn finite_ratio(value: f64) -> bool {
    value.is_finite() && (0.0..=1.0).contains(&value)
}

#[tauri::command]
fn report_selftest(
    app: AppHandle,
    state: State<'_, Arc<Shared>>,
    report: SelftestReport,
) -> Result<(), String> {
    let line = validate_selftest(state.selftest, &report)?;
    log_line(&line);
    app.exit(0);
    Ok(())
}

async fn play(app: AppHandle, shared: Arc<Shared>, prepared: model::Prepared, generation: u64) {
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut sessions = prepared.initial;
    let mut prev_ts: Option<i64> = None;
    for item in &prepared.timeline {
        if shared.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        if let Some(prev) = prev_ts {
            tokio::time::sleep(Duration::from_millis(inter_event_gap_ms(prev, item.ts_ms))).await;
        }
        prev_ts = Some(item.ts_ms);
        let started = Instant::now();
        let mut events = Vec::new();
        if let Some(session) = sessions.get_mut(item.session_index) {
            if item.kind != Kind::Tokens {
                session.status = item.status.clone();
                session.action = item.action.clone();
                session.active = session.status != "idle";
            }
            session.tokens = item.tokens;
            session.output = item.output;
            session.since_open = item.since_open;
            events.push(feed_event(
                &session.id,
                item.kind,
                item.tool.as_deref(),
                item.seq,
            ));
            log_line(&format!(
                "PULSE kind={} status={}",
                item.kind.as_str(),
                session.status
            ));
            if item.kind == Kind::Edit {
                log_line(&format!(
                    "EDIT_APPLIED status={} apply_latency_ms={}",
                    session.status,
                    started.elapsed().as_millis()
                ));
            }
        }
        *lock_mutex(&shared.sessions) = sessions.clone();
        emit_state(&app, &shared, events);
    }
    log_line("REPLAY_DONE");
}

const FOLLOW_CAP: usize = 12;

static FEED_SEQ: AtomicU64 = AtomicU64::new(1);

struct Follower {
    path: PathBuf,
    tracker: Box<dyn adapters::Tracker>,
    opened: Opened,
    errors: u32,
    /// Events since the last snapshot. The tail read at open is cleared so
    /// history does not replay as live onsets.
    pending: Vec<FeedEvent>,
}

#[cfg(test)]
thread_local! {
    pub(crate) static OPEN_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl Follower {
    fn open(path: &Path, adapter: &dyn adapters::SourceAdapter) -> Option<Self> {
        let mut opened = Opened::open(path, adapter.head_bytes()).ok()?;
        let mut tracker = adapter.new_tracker(path);
        tracker.set_partial(opened.partial);
        let lines = std::mem::take(&mut opened.lines);
        let mut follower = Self {
            path: path.to_path_buf(),
            tracker,
            opened,
            errors: 0,
            pending: Vec::new(),
        };
        follower.consume(&lines);
        follower.pending.clear();
        #[cfg(test)]
        OPEN_COUNT.with(|count| count.set(count.get() + 1));
        Some(follower)
    }

    fn consume(&mut self, lines: &[String]) {
        for line in lines {
            if let Some(value) = follow::parse_json_line(line) {
                let produced = self.tracker.ingest(&value);
                if produced.is_empty() {
                    continue;
                }
                let session = self.tracker.view().id;
                for event in produced {
                    let seq = FEED_SEQ.fetch_add(1, Ordering::Relaxed);
                    push_feed(
                        &mut self.pending,
                        feed_event(&session, event.kind, event.tool.as_deref(), seq),
                    );
                }
            }
        }
    }

    fn take_feed(&mut self) -> Vec<FeedEvent> {
        std::mem::take(&mut self.pending)
    }

    fn poll(&mut self) -> bool {
        match self.opened.poll(Instant::now()) {
            Ok(lines) => {
                self.errors = 0;
                if lines.is_empty() {
                    return false;
                }
                self.consume(&lines);
                true
            }
            Err(_) => {
                self.errors = self.errors.saturating_add(1);
                false
            }
        }
    }

    fn failing(&self) -> bool {
        self.errors >= 5
    }
}

async fn run_live(app: AppHandle, shared: Arc<Shared>, generation: u64) {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"));
    let env = Env::from_process();
    let ledger = std::sync::Arc::new(ledger::Ledger::new());
    let mut followers: Vec<Follower> = Vec::new();
    let mut tick = 0u32;
    let mut idle_detail = String::from("No recent session logs on this computer.");
    loop {
        if shared.generation.load(Ordering::SeqCst) != generation {
            return;
        }
        #[allow(clippy::manual_is_multiple_of)]
        if tick % 12 == 0 {
            let home_step = home.clone();
            let env_step = env.clone();
            let ledger_step = ledger.clone();
            let mut taken = std::mem::take(&mut followers);
            let joined = tokio::task::spawn_blocking(move || {
                let sources = adapters::adapters(ledger_step.clone());
                let report = discover(&home_step, &env_step, true);
                let idle = report.detail();
                let stepped = catch_live_step(|| {
                    adopt_sessions(&mut taken, report.files, &sources, now_ms(), &ledger_step);
                });
                (taken, stepped, idle)
            })
            .await;
            match joined {
                Ok((taken, Ok(()), idle)) => {
                    followers = taken;
                    idle_detail = idle;
                }
                Ok((taken, Err(_), _)) => {
                    followers = taken;
                    log_line("live iteration panicked");
                    *lock_mutex(&shared.detail) =
                        "Live updates hit an error and are retrying".into();
                    emit_state(&app, &shared, Vec::new());
                    tokio::time::sleep(Duration::from_millis(1000)).await;
                    tick = tick.wrapping_add(1);
                    continue;
                }
                Err(_) => {
                    log_line("live iteration panicked");
                    *lock_mutex(&shared.detail) =
                        "Live updates hit an error and are retrying".into();
                    emit_state(&app, &shared, Vec::new());
                    tokio::time::sleep(Duration::from_millis(1000)).await;
                    tick = tick.wrapping_add(1);
                    continue;
                }
            }
        }
        let app_step = app.clone();
        let shared_step = shared.clone();
        let stepped = catch_live_step(AssertUnwindSafe(|| {
            #[allow(clippy::manual_is_multiple_of)]
            let mut changed = tick % 12 == 0;
            for follower in &mut followers {
                if follower.poll() {
                    changed = true;
                }
            }
            if changed || tick == 0 {
                let now = now_ms();
                let mut sessions: Vec<SessionView> = followers
                    .iter()
                    .map(|follower| {
                        live_view(follower.tracker.view(), follower.tracker.last_ts(), now)
                    })
                    .collect();
                sessions.sort_by(|a, b| b.active.cmp(&a.active).then(a.project.cmp(&b.project)));
                let count = sessions.len();
                *lock_mutex(&shared_step.sessions) = sessions;
                *lock_mutex(&shared_step.detail) = if followers.iter().any(Follower::failing) {
                    "A session log could not be read. CodeScrawl will keep trying.".into()
                } else if count == 0 {
                    idle_detail.clone()
                } else {
                    format!("Watching {count} recent session file(s) on this computer.")
                };
                let mut events = Vec::new();
                for follower in &mut *followers {
                    events.extend(follower.take_feed());
                }
                emit_state(&app_step, &shared_step, events);
            }
        }));
        if stepped.is_err() {
            log_line("live iteration panicked");
            *lock_mutex(&shared.detail) = "Live updates hit an error and are retrying".into();
            emit_state(&app, &shared, Vec::new());
            tokio::time::sleep(Duration::from_millis(1000)).await;
        }
        tick = tick.wrapping_add(1);
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

pub(crate) fn adopt_sessions(
    followers: &mut Vec<Follower>,
    found: Vec<(String, PathBuf)>,
    sources: &[Box<dyn adapters::SourceAdapter>],
    now: i64,
    ledger: &ledger::Ledger,
) {
    let rotated = followers
        .extract_if(.., |follower| {
            found.iter().any(|(_, path)| path == &follower.path) && !same_file(follower)
        })
        .collect::<Vec<_>>();
    for follower in rotated {
        ledger.forget_owner(&follower.path.display().to_string());
    }
    let followed: HashSet<PathBuf> = followers
        .iter()
        .map(|follower| follower.path.clone())
        .collect();
    let mut keep: HashSet<PathBuf> = found
        .iter()
        .take(FOLLOW_CAP)
        .map(|(_, path)| path.clone())
        .collect();
    for (_, path) in &found {
        if followed.contains(path) {
            keep.insert(path.clone());
        }
    }
    let removed = followers
        .extract_if(.., |follower| !keep.contains(&follower.path))
        .collect::<Vec<_>>();
    for follower in removed {
        ledger.forget_owner(&follower.path.display().to_string());
        remember_skipped(&follower.path);
    }
    for (adapter_id, path) in found {
        if !keep.contains(&path) {
            remember_skipped(&path);
            continue;
        }
        forget_skipped(&path);
        if followers.iter().any(|follower| follower.path == path) {
            continue;
        }
        let Some(adapter) = sources.iter().find(|adapter| adapter.id() == adapter_id) else {
            continue;
        };
        if let Some(follower) = Follower::open(&path, adapter.as_ref()) {
            followers.push(follower);
        }
    }
    while followers.len() > FOLLOW_CAP {
        let worst = (0..followers.len())
            .min_by_key(|index| eviction_key(&followers[*index], now))
            .unwrap_or(0);
        let follower = followers.remove(worst);
        ledger.forget_owner(&follower.path.display().to_string());
    }
}

fn same_file(follower: &Follower) -> bool {
    std::fs::metadata(&follower.path)
        .map(|meta| follow::file_id(&meta) == *follower.opened.id())
        .unwrap_or(false)
}

fn file_stamp(path: &Path) -> Option<(PathBuf, u64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    Some((path.to_path_buf(), mtime, meta.len()))
}

static SKIPPED: LazyLock<Mutex<HashSet<(PathBuf, u64, u64)>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

fn remember_skipped(path: &Path) {
    if let Some(key) = file_stamp(path) {
        lock_mutex(&SKIPPED).insert(key);
    }
}

fn forget_skipped(path: &Path) {
    if let Some(key) = file_stamp(path) {
        lock_mutex(&SKIPPED).remove(&key);
    }
}

#[cfg(test)]
pub(crate) fn is_skipped(path: &Path) -> bool {
    file_stamp(path).is_some_and(|key| lock_mutex(&SKIPPED).contains(&key))
}

fn eviction_key(follower: &Follower, now: i64) -> (u8, i64) {
    let ts = follower.tracker.last_ts();
    let time_stale = ts == 0 || now.saturating_sub(ts) > STALE_AFTER_MS;
    (u8::from(!time_stale), ts)
}

#[cfg(test)]
pub(crate) fn followed_projects(followers: &[Follower]) -> Vec<String> {
    followers
        .iter()
        .map(|follower| follower.tracker.view().project)
        .collect()
}

fn flags_from_args() -> Flags {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut flags = Flags {
        replay: std::env::var("CODESCRAWL_REPLAY")
            .ok()
            .filter(|v| !v.is_empty())
            .map(PathBuf::from),
        preset: None,
        theme: None,
        exit_after: None,
        selftest: args.iter().any(|arg| arg == "--selftest"),
        cycle: args.iter().any(|arg| arg == "--cycle")
            || std::env::var("CODESCRAWL_CYCLE").ok().as_deref() == Some("1"),
    };
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        if let Some(rest) = arg.strip_prefix("--replay=") {
            flags.replay = Some(PathBuf::from(rest));
        } else if arg == "--replay" {
            if let Some(value) = args.get(index + 1) {
                flags.replay = Some(PathBuf::from(value));
                index += 1;
            }
        } else if let Some(rest) = arg.strip_prefix("--preset=") {
            flags.preset = Some(rest.to_string());
        } else if arg == "--preset" {
            flags.preset = args.get(index + 1).cloned();
            index += 1;
        } else if let Some(rest) = arg.strip_prefix("--theme=") {
            flags.theme = Some(rest.to_string());
        } else if arg == "--theme" {
            flags.theme = args.get(index + 1).cloned();
            index += 1;
        } else if arg == "--exit-after" {
            flags.exit_after = args.get(index + 1).and_then(|value| value.parse().ok());
            index += 1;
        }
        index += 1;
    }
    if let Some(path) = flags.replay.as_mut() {
        if !path.is_absolute() {
            *path = std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .join(&path);
        }
    }
    flags
}

pub fn run() {
    let flags = flags_from_args();
    let mode = if flags.replay.is_some() {
        "replay"
    } else {
        "live"
    };
    log_line(&format!("SOURCES {}", adapters::ids().join(",")));
    log_line(&match &flags.replay {
        Some(dir) => format!("MODE replay dir={}", dir.display()),
        None => "MODE live".into(),
    });
    let shared = Arc::new(Shared {
        mode: Mutex::new(mode.into()),
        generation: AtomicU64::new(0),
        cycle: flags.cycle,
        preset: flags.preset,
        theme: flags.theme,
        selftest: flags.selftest,
        replay_dir: flags.replay,
        exit_after: flags.exit_after,
        detail: Mutex::new("Fully local. No network calls, no telemetry, no accounts.".into()),
        sessions: Mutex::new(Vec::new()),
        started: AtomicBool::new(false),
    });
    tauri::Builder::default()
        .manage(shared)
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Regular);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            begin,
            report_selftest,
            start_demo,
            set_compact
        ])
        .run(tauri::generate_context!())
        .expect("failed to run CodeScrawl");
}
