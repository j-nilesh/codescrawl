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
use std::io::{BufRead, Write};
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
    test_panel: bool,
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
    test_panel: bool,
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
    test_panel: bool,
    cycle: bool,
    dump_replay: bool,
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
        test_panel: shared.test_panel,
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
    if shared.test_panel {
        *lock_mutex(&shared.mode) = "test".into();
        *lock_mutex(&shared.detail) =
            "Test panel. Synthetic Northwind, Paperkite, and Lumenbay only. Not reading live agent logs."
                .into();
        return boot(&shared);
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
fn enter_test_panel(app: AppHandle, state: State<'_, Arc<Shared>>) -> Boot {
    let shared = state.inner().clone();
    shared.generation.fetch_add(1, Ordering::SeqCst);
    shared.started.store(true, Ordering::SeqCst);
    *lock_mutex(&shared.mode) = "test".into();
    *lock_mutex(&shared.sessions) = Vec::new();
    *lock_mutex(&shared.detail) =
        "Test panel. Synthetic Northwind, Paperkite, and Lumenbay only. Not reading live agent logs."
            .into();
    let payload = boot(&shared);
    emit_state(&app, &shared, Vec::new());
    payload
}

#[tauri::command]
fn save_test_settings(app: AppHandle, json: String) -> Result<String, String> {
    if json.len() > 64_000 {
        return Err("settings are too large".into());
    }
    let dir = app.path().app_data_dir().map_err(|err| err.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
    let path = dir.join("test-panel-settings.json");
    std::fs::write(&path, json).map_err(|err| err.to_string())?;
    Ok(path.display().to_string())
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
    coverage: f64,
    #[serde(default)]
    variance: f64,
    #[serde(default)]
    jump: f64,
    #[serde(default)]
    cold: f64,
    #[serde(default)]
    gap03: f64,
    #[serde(default)]
    gap2: f64,
    #[serde(default)]
    gap6: f64,
    #[serde(default)]
    react: f64,
    #[serde(default)]
    beat3: f64,
    #[serde(default)]
    passed: bool,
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
            || !finite_unit(timing.coverage)
            || !finite_unit(timing.variance)
            || !finite_unit(timing.jump)
            || !finite_unit(timing.cold)
            || !finite_unit(timing.gap03)
            || !finite_unit(timing.gap2)
            || !finite_unit(timing.gap6)
            || !finite_unit(timing.react)
            || !finite_unit(timing.beat3)
        {
            return Err("selftest timing is invalid".into());
        }
        line.push_str(&format!(
            " {id}_avg={avg:.2} {id}_p95={p95:.2} {id}_cover={cover:.3} {id}_var={var:.3} {id}_jump={jump:.3} {id}_cold={cold:.3} {id}_gap03={gap03:.3} {id}_gap2={gap2:.3} {id}_gap6={gap6:.3} {id}_react={react:.3} {id}_beat3={beat3:.3} {id}_ok={ok}",
            id = timing.id,
            avg = timing.avg,
            p95 = timing.p95,
            cover = timing.coverage,
            var = timing.variance,
            jump = timing.jump,
            cold = timing.cold,
            gap03 = timing.gap03,
            gap2 = timing.gap2,
            gap6 = timing.gap6,
            react = timing.react,
            beat3 = timing.beat3,
            ok = u8::from(timing.passed)
        ));
    }
    if line.len() > 24_000 {
        return Err("selftest report is too large".into());
    }
    if report.timings.iter().any(|timing| !timing.passed) {
        let failed = report
            .timings
            .iter()
            .filter(|timing| !timing.passed)
            .map(|timing| timing.id.as_str())
            .collect::<Vec<_>>()
            .join(",");
        return Err(format!("{line} failed={failed}"));
    }
    Ok(line)
}

fn finite_unit(value: f64) -> bool {
    value.is_finite() && (0.0..=1.0).contains(&value)
}

#[tauri::command]
fn report_selftest(
    app: AppHandle,
    state: State<'_, Arc<Shared>>,
    report: SelftestReport,
) -> Result<(), String> {
    match validate_selftest(state.selftest, &report) {
        Ok(line) => {
            log_line(&line);
            app.exit(0);
            Ok(())
        }
        Err(err) => {
            log_line(&format!("SELFTEST_FAIL {err}"));
            app.exit(1);
            Err(err)
        }
    }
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
            if !item.kind.keeps_status() {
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

struct Follower {
    path: PathBuf,
    tracker: Box<dyn adapters::Tracker>,
    opened: Opened,
    errors: u32,
    /// Events since the last snapshot. The tail read at open is cleared so
    /// history does not replay as live onsets.
    pending: Vec<FeedEvent>,
}

static FEED_SEQ: AtomicU64 = AtomicU64::new(1);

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
            let mut events = Vec::new();
            for follower in &mut followers {
                if follower.poll() {
                    changed = true;
                }
                events.extend(follower.take_feed());
            }
            if changed || tick == 0 || !events.is_empty() {
                let now = now_ms();
                let mut sessions: Vec<SessionView> = followers
                    .iter()
                    .map(|follower| {
                        if follower.tracker.waiting() {
                            session::live_view_waiting(
                                follower.tracker.view(),
                                follower.tracker.last_ts(),
                                now,
                                true,
                            )
                        } else {
                            live_view(follower.tracker.view(), follower.tracker.last_ts(), now)
                        }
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
        let shrunk = std::fs::metadata(&follower.path)
            .map(|meta| meta.len() < follower.opened.offset)
            .unwrap_or(true);
        if shrunk {
            ledger.forget_owner(&follower.path.display().to_string());
        }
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
        if let Some(mut follower) = Follower::open(&path, adapter.as_ref()) {
            let len = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            if len > model::TAIL_BYTES && scan_usage(&path, &mut *follower.tracker) {
                follower.tracker.set_partial(false);
            }
            followers.push(follower);
        }
    }
    while followers.len() > FOLLOW_CAP {
        let worst = (0..followers.len())
            .min_by_key(|index| eviction_key(&followers[*index], now))
            .unwrap_or(0);
        followers.remove(worst);
    }
}

/// Reads a large log once for usage totals. History events stay suppressed.
/// Text fields are not copied. Returns true when the whole file was visited.
fn scan_usage(path: &Path, tracker: &mut dyn adapters::Tracker) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let reader = std::io::BufReader::new(file);
    for line in reader.lines() {
        let Ok(line) = line else {
            continue;
        };
        if let Some(value) = follow::parse_json_line(&line) {
            tracker.absorb_usage(&value);
        }
    }
    true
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
        test_panel: args.iter().any(|arg| arg == "--test-panel"),
        cycle: args.iter().any(|arg| arg == "--cycle")
            || std::env::var("CODESCRAWL_CYCLE").ok().as_deref() == Some("1"),
        dump_replay: args.iter().any(|arg| arg == "--dump-replay"),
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

fn install_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    let panel = MenuItem::with_id(
        app,
        "test-panel",
        "Test Panel",
        true,
        Some("CmdOrCtrl+Shift+P"),
    )?;
    let view = Submenu::with_items(app, "View", true, &[&panel])?;
    #[cfg(target_os = "macos")]
    {
        let app_menu = Submenu::with_items(
            app,
            "CodeScrawl",
            true,
            &[
                &PredefinedMenuItem::about(app, None, None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        let menu = Menu::with_items(app, &[&app_menu, &view])?;
        app.set_menu(menu)?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let menu = Menu::with_items(app, &[&view])?;
        app.set_menu(menu)?;
    }
    Ok(())
}

fn dump_replay(dir: &Path) -> Result<(), String> {
    let prepared = load_home(dir, &Env::default())?;
    let mut sessions = Vec::new();
    for view in &prepared.initial {
        sessions.push(serde_json::json!({
            "id": view.id,
            "source": view.source,
            "label": view.label,
            "project": view.project,
        }));
    }
    let mut timeline = Vec::new();
    for item in &prepared.timeline {
        let Some(view) = prepared.initial.get(item.session_index) else {
            continue;
        };
        timeline.push(serde_json::json!({
            "seq": item.seq,
            "session": view.id,
            "project": view.project,
            "kind": item.kind.as_str(),
            "tool": item.tool,
            "status": item.status,
            "tokens": item.tokens,
            "output": item.output,
            "sinceOpen": item.since_open,
        }));
    }
    let payload = serde_json::json!({ "sessions": sessions, "timeline": timeline });
    println!("{}", payload);
    Ok(())
}

pub fn run() {
    let flags = flags_from_args();
    if flags.dump_replay {
        let dir = flags
            .replay
            .unwrap_or_else(|| PathBuf::from("fixtures/activity/home"));
        if let Err(err) = dump_replay(&dir) {
            eprintln!("{err}");
            std::process::exit(1);
        }
        return;
    }
    let mode = if flags.test_panel {
        "test"
    } else if flags.replay.is_some() {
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
        test_panel: flags.test_panel,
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
            install_menu(app)?;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id() == "test-panel" {
                let _ = app.emit("open-test-panel", ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            begin,
            report_selftest,
            start_demo,
            set_compact,
            enter_test_panel,
            save_test_settings
        ])
        .run(tauri::generate_context!())
        .expect("failed to run CodeScrawl");
}
