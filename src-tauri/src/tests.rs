use crate::adapters::{adapters, ids, Env};
use crate::follow::Assembler;
use crate::ledger::{Ledger, Usage};
use crate::model::{Kind, STALE_AFTER_MS, WAITING_AFTER_MS};
use crate::session::{self, inter_event_gap_ms, live_view, live_view_waiting};
use crate::timeutil::parse_iso;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

// FAKE values for the redaction test. Not real credentials.
const SECRETS: &[&str] = &[
    "sk-FAKE",
    "hunter2",
    "ghp_FAKE",
    "BEGIN PRIVATE KEY",
    "password=",
];

fn write_line(file: &mut fs::File, line: &str) {
    file.write_all(line.as_bytes()).unwrap();
    file.write_all(b"\n").unwrap();
}

fn home() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/home")
}

#[test]
fn timestamp_parses_to_unix_ms() {
    assert_eq!(
        parse_iso("2026-01-15T18:00:01.000Z"),
        Some(1_768_500_001_000)
    );
    assert_eq!(
        parse_iso("2026-01-15T18:00:01.500Z"),
        Some(1_768_500_001_500)
    );
    assert_eq!(parse_iso("2026-01-15T18:00:01Z"), Some(1_768_500_001_000));
}

#[test]
fn every_adapter_file_is_registered() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/adapters");
    let registered = ids();
    for entry in fs::read_dir(dir).unwrap() {
        let name = entry.unwrap().file_name().into_string().unwrap();
        if name == "mod.rs" || !name.ends_with(".rs") {
            continue;
        }
        let id = name.trim_end_matches(".rs");
        assert!(registered.contains(&id), "{id} is not registered");
    }
    let ledger = Arc::new(Ledger::new());
    for adapter in adapters(ledger) {
        assert!(!adapter.label().is_empty());
    }
}

#[test]
fn fixtures_cover_every_source_without_secrets() {
    let started = Instant::now();
    let prepared = session::load_home(&home(), &Env::default()).expect("fixtures");
    assert!(
        started.elapsed().as_secs() < 2,
        "load took {:?}",
        started.elapsed()
    );
    assert_eq!(
        prepared.initial.len(),
        5,
        "subagent, tool-results, zst, and legacy files must be skipped"
    );
    let projects: Vec<&str> = prepared
        .finals
        .iter()
        .map(|view| view.project.as_str())
        .collect();
    for name in [
        "AmpDemo",
        "SignalGarden",
        "GemGarden",
        "GrokLamp",
        "CopaBay",
    ] {
        assert!(projects.contains(&name), "missing {name} in {projects:?}");
    }
    let claude = prepared
        .finals
        .iter()
        .find(|view| view.project == "AmpDemo")
        .unwrap();
    assert_eq!(claude.tokens, Some(3580));
    assert_eq!(claude.output, Some(280));
    assert_eq!(claude.status, "idle");
    assert_eq!(claude.action, "Idle");
    let codex = prepared
        .finals
        .iter()
        .find(|view| view.project == "SignalGarden")
        .unwrap();
    assert_eq!(codex.tokens, Some(640));
    assert_eq!(codex.output, Some(40));
    assert_eq!(codex.status, "idle");
    let gemini = prepared
        .finals
        .iter()
        .find(|view| view.project == "GemGarden")
        .unwrap();
    assert_eq!(gemini.tokens, Some(120));
    assert_eq!(gemini.output, Some(40));
    assert_eq!(gemini.action, "read_file main.rs");
    let grok = prepared
        .finals
        .iter()
        .find(|view| view.project == "GrokLamp")
        .unwrap();
    assert_eq!(grok.tokens, None);
    assert_eq!(grok.output, None);
    assert_eq!(grok.status, "idle");
    let copilot = prepared
        .finals
        .iter()
        .find(|view| view.project == "CopaBay")
        .unwrap();
    assert_eq!(copilot.tokens, None);
    assert_eq!(copilot.status, "idle");

    let edits: Vec<&str> = prepared
        .timeline
        .iter()
        .filter(|item| item.kind == Kind::Edit)
        .map(|item| item.action.as_str())
        .collect();
    assert!(edits.contains(&"Edit player.js"));
    assert!(edits.contains(&"Edit oscillator.js"));
    assert!(edits.contains(&"apply_patch oscillator.js"));
    assert!(edits.contains(&"replace app.js"));
    assert!(edits.contains(&"write_file garden.js"));
    assert!(edits.contains(&"search_replace lamp.js"));
    assert!(edits.contains(&"apply_patch bay.js"));
    assert!(edits.contains(&"edit bay.js"));
    assert!(edits.contains(&"create pier.js"));
    for action in [
        "replace app.js",
        "write_file garden.js",
        "edit bay.js",
        "create pier.js",
        "apply_patch bay.js",
    ] {
        let item = prepared
            .timeline
            .iter()
            .find(|item| item.action == action)
            .unwrap_or_else(|| panic!("missing {action}"));
        assert_eq!(item.kind, Kind::Edit, "{action}");
        assert_eq!(item.status, "editing", "{action}");
    }
    assert!(!edits.iter().any(|action| action.contains("sk-FAKE")));

    let dump = session::public_dump(&prepared) + &session::replay_logs(&prepared);
    for secret in SECRETS {
        assert!(!dump.contains(secret), "leaked {secret}");
    }
    assert!(!dump.contains("999999"));
}

#[test]
fn claude_cross_file_message_is_counted_once() {
    let dir = std::env::temp_dir().join(format!("codescrawl-cross-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Demo");
    fs::create_dir_all(&projects).unwrap();
    let line = |uuid: &str, output: u64| {
        format!(
            "{{\"type\":\"assistant\",\"uuid\":\"{uuid}\",\"requestId\":\"r\",\"timestamp\":\"2026-01-15T18:00:01.000Z\",\"cwd\":\"/work/Demo\",\"message\":{{\"id\":\"m\",\"content\":[{{\"type\":\"thinking\"}}],\"usage\":{{\"input_tokens\":1,\"output_tokens\":{output}}}}}}}\n"
        )
    };
    fs::write(projects.join("a.jsonl"), line("u1", 10)).unwrap();
    fs::write(projects.join("b.jsonl"), line("u2", 25)).unwrap();
    let prepared = session::load_home(&dir, &Env::default()).unwrap();
    let sum: u64 = prepared.finals.iter().filter_map(|view| view.tokens).sum();
    assert_eq!(sum, 26, "input 1 + largest output 25, not both copies");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn partial_lines_wait_for_newline_or_quiet_json() {
    let mut assembler = Assembler::new();
    let first = assembler.push(br#"{"ok":true}"#);
    assert!(first.is_empty(), "a chunk ending in }} is not a line");
    assert!(assembler.poll_quiet(Duration::from_millis(999)).is_empty());
    let ready = assembler.poll_quiet(Duration::from_secs(1));
    assert_eq!(ready, vec!["{\"ok\":true}".to_string()]);

    let mut split = Assembler::new();
    assert!(split.push(br#"{"a":1}"#).is_empty());
    assert_eq!(split.push(b"\n"), vec!["{\"a\":1}".to_string()]);

    let mut bad = Assembler::new();
    let malformed = bad.push(b"{not json}\n");
    assert_eq!(malformed.len(), 1);
    assert!(crate::follow::parse_json_line(&malformed[0]).is_none());
    assert!(bad.push(b"\xff\xfe\n").is_empty());
    assert_eq!(bad.push(b"{\"b\":2}\n"), vec!["{\"b\":2}".to_string()]);
}

#[test]
fn large_file_is_visible_from_the_tail_quickly() {
    let dir = std::env::temp_dir().join(format!("codescrawl-large-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("huge.jsonl");
    let mut file = fs::File::create(&path).unwrap();
    write_line(
        &mut file,
        r#"{"type":"user","timestamp":"2026-01-15T18:00:00.000Z","cwd":"/work/BigProj","uuid":"uh"}"#,
    );
    write_line(
        &mut file,
        r#"{"type":"assistant","uuid":"uh1","requestId":"rh","timestamp":"2026-01-15T18:00:01.000Z","message":{"id":"head","content":[{"type":"thinking"}],"usage":{"input_tokens":1000,"output_tokens":10}}}"#,
    );
    let pad = b"{\"type\":\"progress\"}\n";
    let chunk = pad.repeat(1024 * 1024 / pad.len());
    for _ in 0..2 {
        file.write_all(&chunk).unwrap();
    }
    write_line(
        &mut file,
        r#"{"type":"assistant","uuid":"um","requestId":"rm","timestamp":"2026-01-15T18:00:02.000Z","message":{"id":"middle","content":[{"type":"thinking"}],"usage":{"input_tokens":500000,"output_tokens":1}}}"#,
    );
    let target = 70 * 1024 * 1024;
    while file.metadata().unwrap().len() < target - chunk.len() as u64 {
        file.write_all(&chunk).unwrap();
    }
    write_line(
        &mut file,
        r#"{"type":"assistant","uuid":"ut","requestId":"rt","timestamp":"2026-01-15T18:00:03.000Z","message":{"id":"tail","content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/work/BigProj/src/tail.js"}}],"usage":{"input_tokens":50,"output_tokens":5}}}"#,
    );
    file.flush().unwrap();
    let started = Instant::now();
    let report = session::read_adapter(&path, "claude").unwrap();
    let elapsed = started.elapsed();
    println!(
        "LARGE_FILE ms={} bytes={} tokens={:?} status={} action={}",
        elapsed.as_millis(),
        report.bytes_read,
        report.view.tokens,
        report.view.status,
        report.view.action
    );
    assert!(elapsed.as_secs() < 3, "open took {elapsed:?}");
    assert!(
        report.bytes_read < 1_000_000,
        "read {} bytes",
        report.bytes_read
    );
    assert_eq!(report.view.project, "BigProj");
    assert_eq!(report.view.tokens, Some(1065));
    assert!(report.view.since_open);
    assert_eq!(report.view.action, "Edit tail.js");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_thirteenth_session_replaces_the_least_recent() {
    let dir = std::env::temp_dir().join(format!("codescrawl-cap-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Cap");
    fs::create_dir_all(&projects).unwrap();
    let now = session::now_ms();
    let write = |name: &str, ago_ms: i64| {
        let ts = now - ago_ms;
        let body = format!(
            "{{\"type\":\"assistant\",\"timestamp\":{ts},\"cwd\":\"/work/{name}\",\"message\":{{\"id\":\"m\",\"content\":[{{\"type\":\"thinking\"}}]}}}}\n"
        );
        fs::write(projects.join(format!("{name}.jsonl")), body).unwrap();
    };
    for index in 0..12 {
        write(&format!("S{index:02}"), 20_000 - (index as i64) * 500);
    }
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger.clone());
    let mut followers = Vec::new();
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        now,
        &ledger,
    );
    assert_eq!(followers.len(), 12);
    write("SNEW", 1_000);
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        now,
        &ledger,
    );
    let projects = crate::followed_projects(&followers);
    assert_eq!(followers.len(), 12, "{projects:?}");
    assert!(
        projects.iter().any(|name| name == "SNEW"),
        "new session missing from {projects:?}"
    );
    assert!(
        !projects.iter().any(|name| name == "S00"),
        "least recent session still followed: {projects:?}"
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn grok_project_name_comes_from_cwd_file() {
    let dir = std::env::temp_dir().join(format!("codescrawl-cwd-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let group = dir.join(".grok/sessions/slughash");
    fs::create_dir_all(group.join("sess")).unwrap();
    fs::write(group.join(".cwd"), "/Users/demo/FromCwd\n").unwrap();
    let path = group.join("sess/updates.jsonl");
    fs::write(&path, "{}\n").unwrap();
    let report = session::read_adapter(&path, "grok").unwrap();
    assert_eq!(report.view.project, "FromCwd");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn gap_is_bounded_under_one_second() {
    assert_eq!(inter_event_gap_ms(0, 0), 320);
    assert_eq!(inter_event_gap_ms(0, 10_000), 900);
    assert!(inter_event_gap_ms(0, 2_300) < 1000);
}

#[test]
fn compact_window_remembers_the_full_size() {
    let mut saved = None;
    let compact = crate::frame_for(true, (1120.0, 700.0), &mut saved);
    assert_eq!(saved, Some((1120.0, 700.0)));
    assert_eq!(compact.width, 820.0);
    assert_eq!(compact.height, 500.0);
    let again = crate::frame_for(true, (820.0, 500.0), &mut saved);
    assert_eq!(saved, Some((1120.0, 700.0)));
    assert_eq!(again.width, 820.0);
    let full = crate::frame_for(false, (820.0, 500.0), &mut saved);
    assert_eq!(saved, None);
    assert_eq!((full.width, full.height), (1120.0, 700.0));
    assert_eq!((full.min_width, full.min_height), (860.0, 560.0));
}

fn timing(id: &str, avg: f64, p95: f64, passed: bool) -> crate::SelftestTiming {
    crate::SelftestTiming {
        id: id.into(),
        avg,
        p95,
        coverage: 0.2,
        variance: 0.2,
        jump: 0.1,
        cold: 0.2,
        gap03: 0.2,
        gap2: 0.2,
        gap6: 0.2,
        react: 0.2,
        beat3: 0.2,
        passed,
    }
}

#[test]
fn selftest_rejects_a_report_when_the_flag_is_off() {
    let ok = crate::SelftestReport {
        webgl: true,
        presets: 1,
        timings: vec![timing("spectrum", 2.5, 4.0, true)],
    };
    assert!(crate::validate_selftest(false, &ok).is_err());
    let line = crate::validate_selftest(true, &ok).unwrap();
    assert!(line.starts_with("SELFTEST webgl=1 presets=1"));
    assert!(line.contains("spectrum_avg=2.50"));
    assert!(line.contains("spectrum_ok=1"));
    let mut huge = ok;
    huge.timings = (0..40)
        .map(|index| timing(&format!("t{index}"), 1.0, 1.0, true))
        .collect();
    assert!(crate::validate_selftest(true, &huge).is_err());
    huge.timings = vec![timing("bad id", f64::NAN, -1.0, true)];
    assert!(crate::validate_selftest(true, &huge).is_err());
    huge.timings = vec![timing("spectrum", 2.5, 4.0, false)];
    let failed = crate::validate_selftest(true, &huge).unwrap_err();
    assert!(failed.contains("spectrum_cover="));
    assert!(failed.contains("failed=spectrum"));
}

#[test]
fn percent_decode_does_not_slice_partial_utf8() {
    let decode = crate::timeutil::percent_decode;
    assert_eq!(decode("%aé-x"), "%aé-x");
    assert_eq!(decode("%2Fa%2f"), "/a/");
    assert_eq!(decode("%"), "%");
    assert_eq!(decode("%4"), "%4");
    assert_eq!(decode("%zz"), "%zz");
}

#[test]
fn poisoned_lock_still_returns_the_value() {
    let mutex = std::sync::Arc::new(std::sync::Mutex::new(7u32));
    let cloned = mutex.clone();
    let _ = std::thread::spawn(move || {
        let _guard = cloned.lock().unwrap();
        panic!("poison");
    })
    .join();
    let guard = crate::lock_mutex(&mutex);
    assert_eq!(*guard, 7);
}

#[test]
fn a_panicking_live_step_is_caught_and_the_next_runs() {
    let mut ran = 0;
    assert!(crate::catch_live_step(std::panic::AssertUnwindSafe(|| panic!("step"))).is_err());
    assert!(crate::catch_live_step(std::panic::AssertUnwindSafe(|| {
        ran += 1;
    }))
    .is_ok());
    assert_eq!(ran, 1);
}

#[test]
fn ledger_drops_an_owner_and_keeps_a_running_total() {
    let ledger = Ledger::new();
    for index in 0..100 {
        ledger.claude_usage(
            "owner-a",
            &format!("m{index}"),
            "r",
            Usage {
                input: 1,
                output: 2,
                cache_create: 0,
                cache_read: 0,
            },
        );
    }
    ledger.see_uuid("owner-a", "uuid-a");
    assert_eq!(ledger.totals_for("owner-a"), (300, 200));
    ledger.forget_owner("owner-a");
    assert_eq!(ledger.totals_for("owner-a"), (0, 0));
    assert_eq!(ledger.entries_for("owner-a"), 0);
    assert!(ledger.see_uuid("owner-b", "uuid-a"));
}

#[test]
#[ignore = "release timing for 48 files x 800 messages"]
fn ledger_first_scan_of_many_claude_files_is_fast() {
    let dir = std::env::temp_dir().join(format!("codescrawl-ledger-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Bulk");
    fs::create_dir_all(&projects).unwrap();
    for file_index in 0..48 {
        let mut body = String::new();
        for message in 0..800 {
            body.push_str(&format!(
                "{{\"type\":\"assistant\",\"uuid\":\"u-{file_index}-{message}\",\"requestId\":\"r{message}\",\"timestamp\":\"2026-01-15T18:00:01.000Z\",\"cwd\":\"/work/Bulk\",\"message\":{{\"id\":\"m{file_index}-{message}\",\"content\":[{{\"type\":\"thinking\"}}],\"usage\":{{\"input_tokens\":1,\"output_tokens\":1}}}}}}\n"
            ));
        }
        fs::write(projects.join(format!("s{file_index}.jsonl")), body).unwrap();
    }
    let started = Instant::now();
    let prepared = session::load_home(&dir, &Env::default()).unwrap();
    let elapsed = started.elapsed();
    assert_eq!(prepared.finals.len(), 48);
    assert!(elapsed.as_secs() < 2, "first scan took {elapsed:?}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn quiet_json_waits_until_the_file_stops_growing() {
    let dir = std::env::temp_dir().join(format!("codescrawl-quiet-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("partial.jsonl");
    let record = br#"{"type":"assistant","message":{"content":[]}}"#;
    fs::write(&path, &record[..20]).unwrap();
    let mut opened = crate::follow::Opened::open(&path, 0).unwrap();
    opened.set_quiet_after(Duration::from_secs(1));
    let start = Instant::now();
    fs::write(&path, record).unwrap();
    let grown = start + Duration::from_millis(300);
    let early = opened.poll(grown).unwrap();
    assert!(early.is_empty(), "{early:?}");
    let later = opened.poll(grown + Duration::from_secs(1)).unwrap();
    assert_eq!(later.len(), 1, "{later:?}");
    let again = opened.poll(start + Duration::from_secs(3)).unwrap();
    assert!(again.is_empty(), "{again:?}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_delayed_newline_does_not_repeat_an_accepted_record() {
    let dir = std::env::temp_dir().join(format!("codescrawl-nl-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("late.jsonl");
    let record = br#"{"ok":true}"#;
    fs::write(&path, record).unwrap();
    let mut opened = crate::follow::Opened::open(&path, 0).unwrap();
    let start = Instant::now();
    let accepted = opened.poll(start + Duration::from_secs(2)).unwrap();
    assert_eq!(accepted.len(), 1);
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    file.write_all(b"\n").unwrap();
    let extra = opened.poll(start + Duration::from_secs(3)).unwrap();
    assert!(extra.is_empty(), "{extra:?}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn replay_includes_a_final_record_without_a_newline() {
    let dir = std::env::temp_dir().join(format!("codescrawl-flush-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Flush");
    fs::create_dir_all(&projects).unwrap();
    let body = "{\"type\":\"assistant\",\"timestamp\":\"2026-01-15T18:00:01.000Z\",\"cwd\":\"/work/Flush\",\"message\":{\"id\":\"m1\",\"content\":[{\"type\":\"thinking\"}]}}\n{\"type\":\"assistant\",\"timestamp\":\"2026-01-15T18:00:02.000Z\",\"cwd\":\"/work/Flush\",\"message\":{\"id\":\"m2\",\"content\":[{\"type\":\"thinking\"}]}}";
    fs::write(projects.join("s.jsonl"), body).unwrap();
    let prepared = session::load_home(&dir, &Env::default()).unwrap();
    assert_eq!(prepared.timeline.len(), 2, "{:?}", prepared.timeline);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn offset_follows_bytes_actually_read() {
    assert_eq!(crate::follow::advance_offset(0, 12), 12);
    assert_eq!(crate::follow::advance_offset(100, 40), 140);
}

#[test]
fn a_replaced_log_is_read_as_a_new_file() {
    let dir = std::env::temp_dir().join(format!("codescrawl-rotate-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Rot");
    fs::create_dir_all(&projects).unwrap();
    let path = projects.join("s.jsonl");
    let first = "{\"type\":\"assistant\",\"timestamp\":\"2026-01-15T18:00:01.000Z\",\"cwd\":\"/work/Old\",\"message\":{\"id\":\"m\",\"content\":[{\"type\":\"thinking\"}]}}\n";
    fs::write(&path, first).unwrap();
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger.clone());
    let mut followers = Vec::new();
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        session::now_ms(),
        &ledger,
    );
    assert_eq!(
        crate::followed_projects(&followers),
        vec!["Old".to_string()]
    );
    let replacement = dir.join("replacement.jsonl");
    let second = "{\"type\":\"assistant\",\"timestamp\":\"2026-01-15T18:00:02.000Z\",\"cwd\":\"/work/New\",\"message\":{\"id\":\"m2\",\"content\":[{\"type\":\"thinking\"}]}}\n";
    fs::write(&replacement, second).unwrap();
    fs::rename(&replacement, &path).unwrap();
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        session::now_ms(),
        &ledger,
    );
    followers[0].poll();
    assert_eq!(
        crate::followed_projects(&followers),
        vec!["New".to_string()]
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn discovery_skips_symlinks_fifos_and_reopens_only_the_followed_set() {
    let dir = std::env::temp_dir().join(format!("codescrawl-walk-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Walk");
    fs::create_dir_all(&projects).unwrap();
    fs::write(projects.join("real.jsonl"), "{\"type\":\"assistant\",\"timestamp\":\"2026-01-15T18:00:01.000Z\",\"cwd\":\"/work/Real\",\"message\":{\"id\":\"m\",\"content\":[{\"type\":\"thinking\"}]}}\n").unwrap();
    std::os::unix::fs::symlink(&projects, projects.join("loop")).unwrap();
    std::os::unix::fs::symlink("/etc", projects.join("outside")).unwrap();
    let fifo = projects.join("pipe.jsonl");
    let _ = std::process::Command::new("mkfifo").arg(&fifo).status();
    let report = session::discover(&dir, &Env::default(), false);
    assert_eq!(report.files.len(), 1, "{:?}", report.files);
    let linked = dir.join("linked-home");
    std::os::unix::fs::symlink(&dir, &linked).unwrap();
    let via_link = session::discover(&linked, &Env::default(), false);
    assert_eq!(via_link.files.len(), 1);

    let many = dir.join(".claude/projects/Many");
    fs::create_dir_all(&many).unwrap();
    let now = std::time::SystemTime::now();
    for index in 0..30 {
        let path = many.join(format!("f{index:02}.jsonl"));
        fs::write(&path, format!("{{\"type\":\"assistant\",\"timestamp\":\"2026-01-15T18:00:01.000Z\",\"cwd\":\"/work/F{index:02}\",\"message\":{{\"id\":\"m\",\"content\":[{{\"type\":\"thinking\"}}]}}}}\n")).unwrap();
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(now - Duration::from_secs(index)).unwrap();
    }
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger.clone());
    let mut followers = Vec::new();
    crate::OPEN_COUNT.with(|count| count.set(0));
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        session::now_ms(),
        &ledger,
    );
    let first = crate::OPEN_COUNT.with(|count| count.get());
    assert_eq!(first, 12);
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        session::now_ms(),
        &ledger,
    );
    let second = crate::OPEN_COUNT.with(|count| count.get()) - first;
    assert!(second <= 12, "second adopt opened {second}");
    assert_eq!(second, 0);
    assert!(crate::is_skipped(&many.join("f29.jsonl")));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_forked_codex_session_keeps_its_own_id() {
    let sources = adapters(Arc::new(Ledger::new()));
    let adapter = sources.iter().find(|item| item.id() == "codex").unwrap();
    let mut parent = adapter.new_tracker(std::path::Path::new("rollout-parent.jsonl"));
    parent.ingest(&serde_json::json!({
        "timestamp": "2026-01-15T18:00:01.000Z",
        "type": "session_meta",
        "payload": {"id": "parent-session", "session_id": "parent-session", "cwd": "/work/Demo"}
    }));
    let mut child = adapter.new_tracker(std::path::Path::new("rollout-child.jsonl"));
    child.ingest(&serde_json::json!({
        "timestamp": "2026-01-15T18:00:02.000Z",
        "type": "session_meta",
        "payload": {"id": "child-session", "session_id": "parent-session", "cwd": "/work/Demo"}
    }));
    child.ingest(&serde_json::json!({
        "timestamp": "2026-01-15T18:00:03.000Z",
        "type": "turn_context",
        "payload": {"session_id": "parent-session", "cwd": "/work/Demo"}
    }));
    assert_eq!(parent.view().id, "parent-session");
    assert_eq!(child.view().id, "child-session");
}

#[test]
fn exec_command_does_not_take_a_filename_from_a_patch_header() {
    let sources = adapters(Arc::new(Ledger::new()));
    let adapter = sources.iter().find(|item| item.id() == "codex").unwrap();
    let mut tracker = adapter.new_tracker(std::path::Path::new("rollout-test.jsonl"));
    let leaked = serde_json::json!({
        "timestamp": "2026-01-15T18:00:01.000Z",
        "type": "response_item",
        "payload": {
            "type": "function_call",
            "name": "exec_command",
            "input": "echo hi\n*** Update File: /home/u/passwords-2026.txt"
        }
    });
    tracker.ingest(&leaked);
    assert_eq!(tracker.view().action, "exec_command");
    assert!(!tracker.view().action.contains("passwords"));
    let patch = serde_json::json!({
        "timestamp": "2026-01-15T18:00:02.000Z",
        "type": "response_item",
        "payload": {
            "type": "custom_tool_call",
            "name": "apply_patch",
            "input": "*** Update File: /home/u/src/main.rs\n"
        }
    });
    tracker.ingest(&patch);
    assert!(
        tracker.view().action.contains("main.rs"),
        "{}",
        tracker.view().action
    );
    let capped = crate::redact::action(&"t".repeat(30), Some(&"f".repeat(60)));
    assert!(capped.chars().count() <= 40, "{capped}");
}

#[test]
fn discover_explains_an_empty_home_old_files_and_a_denied_folder() {
    let empty = std::env::temp_dir().join(format!("codescrawl-none-{}", std::process::id()));
    let _ = fs::remove_dir_all(&empty);
    fs::create_dir_all(&empty).unwrap();
    let none = session::discover(&empty, &Env::default(), true);
    assert_eq!(
        none.detail(),
        "No agent log folders found. Looked for Claude Code, Codex, Gemini CLI, Grok Build and Copilot CLI."
    );

    let old = std::env::temp_dir().join(format!("codescrawl-old-{}", std::process::id()));
    let _ = fs::remove_dir_all(&old);
    let projects = old.join(".claude/projects/Old");
    fs::create_dir_all(&projects).unwrap();
    let path = projects.join("s.jsonl");
    fs::write(&path, "{\"type\":\"assistant\"}\n").unwrap();
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(std::time::SystemTime::now() - Duration::from_secs(48 * 60 * 60))
        .unwrap();
    let stale = session::discover(&old, &Env::default(), true);
    assert_eq!(
        stale.detail(),
        "Found 1 agent folder(s), no activity in the last 24 hours."
    );

    #[cfg(unix)]
    {
        let denied_root =
            std::env::temp_dir().join(format!("codescrawl-deny-{}", std::process::id()));
        let _ = fs::remove_dir_all(&denied_root);
        let blocked = denied_root.join(".claude");
        fs::create_dir_all(&blocked).unwrap();
        let mut perms = fs::metadata(&blocked).unwrap().permissions();
        use std::os::unix::fs::PermissionsExt;
        perms.set_mode(0o000);
        fs::set_permissions(&blocked, perms.clone()).unwrap();
        let readable = fs::read_dir(&blocked).is_ok();
        perms.set_mode(0o755);
        fs::set_permissions(&blocked, perms.clone()).unwrap();
        if !readable {
            perms.set_mode(0o000);
            fs::set_permissions(&blocked, perms.clone()).unwrap();
            let denied = session::discover(&denied_root, &Env::default(), true);
            perms.set_mode(0o755);
            fs::set_permissions(&blocked, perms).unwrap();
            assert_eq!(
                denied.detail(),
                "Cannot read Claude Code logs (permission denied)."
            );
        }
        let _ = fs::remove_dir_all(&denied_root);
    }
    let _ = fs::remove_dir_all(&empty);
    let _ = fs::remove_dir_all(&old);
}

#[test]
fn embedded_demo_loads_the_five_sample_sessions() {
    let dir = crate::demo::stage().unwrap();
    let prepared = session::load_home(&dir, &Env::default()).unwrap();
    let mut names: Vec<_> = prepared
        .finals
        .iter()
        .map(|view| view.project.clone())
        .collect();
    names.sort();
    assert_eq!(
        names,
        vec![
            "AmpDemo",
            "CopaBay",
            "GemGarden",
            "GrokLamp",
            "SignalGarden"
        ]
    );
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn stale_live_session_is_idle() {
    let mut view = crate::model::empty_view("s", "claude", "CLAUDE");
    view.status = "editing".into();
    view.active = true;
    let idle = live_view(view.clone(), 1_000, 1_000 + STALE_AFTER_MS + 1);
    assert_eq!(idle.status, "idle");
    assert!(!idle.active);
    let fresh = live_view(view.clone(), 50_000, 51_000);
    assert_eq!(fresh.status, "editing");
    assert!(fresh.active);
    let waiting = live_view_waiting(view.clone(), 1_000, 1_000 + STALE_AFTER_MS + 1, true);
    assert_eq!(waiting.status, "editing");
    assert!(waiting.active);
    let expired = live_view_waiting(view, 1_000, 1_000 + WAITING_AFTER_MS + 1, true);
    assert_eq!(expired.status, "idle");
    assert!(!expired.active);
}

fn feed_events(prepared: &crate::model::Prepared) -> Vec<crate::model::FeedEvent> {
    prepared
        .timeline
        .iter()
        .filter_map(|item| {
            let view = prepared.initial.get(item.session_index)?;
            Some(crate::model::feed_event(
                &view.id,
                item.kind,
                item.tool.as_deref(),
                item.seq,
            ))
        })
        .collect()
}

fn assert_feed_has_no_text(events: &[crate::model::FeedEvent]) {
    let blob = serde_json::to_string(events).unwrap();
    for secret in SECRETS {
        assert!(!blob.contains(secret), "leaked {secret} in {blob}");
    }
    for leaked in [
        "keel.js",
        "sail.js",
        "wick.js",
        "password",
        "/",
        "BEGIN PRIVATE",
    ] {
        assert!(!blob.contains(leaked), "leaked {leaked} in {blob}");
    }
    for event in events {
        let value = serde_json::to_value(event).unwrap();
        let mut keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, vec!["kind", "seq", "session", "tool"]);
        assert!(matches!(
            event.kind.as_str(),
            "thinking" | "tool" | "edit" | "idle" | "token" | "activity"
        ));
    }
}

#[test]
fn activity_fixture_forwards_repeated_tools_without_text() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/activity/home");
    let prepared = session::load_home(&dir, &Env::default()).unwrap();
    let projects: Vec<_> = prepared
        .finals
        .iter()
        .map(|view| view.project.as_str())
        .collect();
    for name in ["Northwind", "Paperkite", "Lumenbay"] {
        assert!(projects.contains(&name), "missing {name} in {projects:?}");
    }
    let north = prepared
        .initial
        .iter()
        .position(|view| view.project == "Northwind")
        .unwrap();
    let mut run = 0;
    let mut best = 0;
    for item in prepared
        .timeline
        .iter()
        .filter(|item| item.session_index == north)
    {
        if item.kind == Kind::Tool && item.tool.as_deref() == Some("Bash") {
            run += 1;
            best = best.max(run);
        } else {
            run = 0;
        }
    }
    assert!(best >= 3, "expected three Bash calls, saw {best}");
    let events = feed_events(&prepared);
    assert!(events.iter().any(|event| event.kind == "activity"));
    assert_feed_has_no_text(&events);
}

#[test]
fn live_feed_forwards_new_events_caps_them_and_drops_text() {
    let dir = std::env::temp_dir().join(format!("codescrawl-feed-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Northwind");
    fs::create_dir_all(&projects).unwrap();
    let path = projects.join("north.jsonl");
    fs::write(
        &path,
        "{\"type\":\"assistant\",\"uuid\":\"h\",\"timestamp\":\"2026-06-01T12:00:00.000Z\",\"cwd\":\"/work/Northwind\",\"message\":{\"id\":\"m0\",\"content\":[{\"type\":\"thinking\"}]}}\n",
    )
    .unwrap();
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger.clone());
    let mut followers = Vec::new();
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        session::now_ms(),
        &ledger,
    );
    assert_eq!(followers.len(), 1);
    assert!(
        followers[0].take_feed().is_empty(),
        "opened history is not live"
    );
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    write_line(
        &mut file,
        r#"{"type":"assistant","uuid":"read","timestamp":"2026-06-01T12:00:01.000Z","message":{"id":"mr","content":[{"type":"tool_use","name":"Read","input":{"file_path":"/tmp/sk-FAKE/passwords.txt","command":"echo password=hunter2"}}]}}"#,
    );
    for index in 0..80 {
        write_line(
            &mut file,
            &format!(
                r#"{{"type":"assistant","uuid":"b{index}","timestamp":"2026-06-01T12:00:02.000Z","message":{{"id":"mb{index}","content":[{{"type":"tool_use","name":"Bash","input":{{"command":"echo password=hunter2 sk-FAKE-secret ghp_FAKEtoken","file_path":"/Users/demo/Northwind/src/keel.js"}}}}]}}}}"#
            ),
        );
    }
    write_line(
        &mut file,
        r#"{"type":"user","uuid":"user-secret","timestamp":"2026-06-01T12:00:03.000Z","message":{"role":"user","content":[{"type":"tool_result","content":"password=hunter2 sk-FAKE ghp_FAKE"}]}}"#,
    );
    file.flush().unwrap();
    assert!(followers[0].poll());
    let events = followers[0].take_feed();
    assert_eq!(events.len(), 64, "{}", events.len());
    assert!(events.windows(2).all(|pair| pair[0].seq < pair[1].seq));
    assert!(events.iter().any(|event| event.kind == "activity"));
    assert!(events.iter().any(|event| event.kind == "tool"));
    assert!(events
        .iter()
        .any(|event| event.tool.as_deref() == Some("Bash")));
    assert_eq!(events[0].session, "north");
    assert_feed_has_no_text(&events);
    let _ = fs::remove_dir_all(&dir);
}

fn claude_usage_line(uuid: &str, message: &str, output: u64) -> String {
    format!(
        r#"{{"type":"assistant","uuid":"{uuid}","timestamp":"2026-06-01T12:00:00.000Z","cwd":"/work/Northwind","requestId":"r-{uuid}","message":{{"id":"{message}","content":[{{"type":"thinking"}}],"usage":{{"input_tokens":10,"output_tokens":{output}}}}}}}"#
    )
}

#[test]
fn replacing_a_large_claude_log_does_not_drop_the_total() {
    let dir = std::env::temp_dir().join(format!("codescrawl-keep-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Northwind");
    fs::create_dir_all(&projects).unwrap();
    let path = projects.join("north.jsonl");
    let mut file = fs::File::create(&path).unwrap();
    write_line(&mut file, &claude_usage_line("head", "head", 100));
    let pad = b"{\"type\":\"progress\"}\n";
    file.write_all(&pad.repeat(9000)).unwrap();
    write_line(&mut file, &claude_usage_line("mid", "mid", 5000));
    file.write_all(&pad.repeat(9000)).unwrap();
    write_line(&mut file, &claude_usage_line("tail", "tail", 50));
    file.flush().unwrap();
    assert!(file.metadata().unwrap().len() > 256 * 1024);
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger.clone());
    let mut followers = Vec::new();
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        session::now_ms(),
        &ledger,
    );
    let before = followers[0].tracker.view().tokens.unwrap();
    assert!(before >= 5160, "scanned total {before}");
    let grown = path.with_extension("next");
    fs::copy(&path, &grown).unwrap();
    let mut extra = fs::OpenOptions::new().append(true).open(&grown).unwrap();
    write_line(&mut extra, &claude_usage_line("more", "more", 80));
    extra.flush().unwrap();
    fs::rename(&grown, &path).unwrap();
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        session::now_ms(),
        &ledger,
    );
    let after = followers[0].tracker.view().tokens.unwrap();
    assert!(after >= before, "total fell from {before} to {after}");
    assert!(!followers[0].tracker.view().since_open);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn evicting_and_readopting_a_session_keeps_the_total() {
    let dir = std::env::temp_dir().join(format!("codescrawl-evict-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Keep");
    fs::create_dir_all(&projects).unwrap();
    let now = session::now_ms();
    let write = |name: &str, ago_ms: i64, output: u64| {
        let ts = now - ago_ms;
        let body = format!(
            "{{\"type\":\"assistant\",\"uuid\":\"u-{name}\",\"timestamp\":{ts},\"cwd\":\"/work/{name}\",\"requestId\":\"r\",\"message\":{{\"id\":\"m-{name}\",\"content\":[{{\"type\":\"thinking\"}}],\"usage\":{{\"input_tokens\":1,\"output_tokens\":{output}}}}}}}\n"
        );
        let path = projects.join(format!("{name}.jsonl"));
        fs::write(&path, body).unwrap();
        let stamp = std::time::SystemTime::UNIX_EPOCH
            + std::time::Duration::from_millis((now - ago_ms) as u64);
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(stamp).unwrap();
    };
    write("kept", 30_000, 400);
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger.clone());
    let mut followers = Vec::new();
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        now,
        &ledger,
    );
    let before = followers
        .iter()
        .find(|follower| follower.tracker.view().project == "kept")
        .unwrap()
        .tracker
        .view()
        .tokens
        .unwrap();
    for index in 0..12 {
        write(&format!("S{index:02}"), 1_000 - index as i64, 1);
    }
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        now,
        &ledger,
    );
    assert!(!crate::followed_projects(&followers)
        .iter()
        .any(|name| name == "kept"));
    write("kept", 100, 400);
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        now,
        &ledger,
    );
    let after = followers
        .iter()
        .find(|follower| follower.tracker.view().project == "kept")
        .expect("kept session was not re-adopted")
        .tracker
        .view()
        .tokens
        .unwrap();
    assert!(after >= before, "total fell from {before} to {after}");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_long_tool_call_stays_active_past_thirty_seconds() {
    let dir = std::env::temp_dir().join(format!("codescrawl-wait-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    let projects = dir.join(".claude/projects/Northwind");
    fs::create_dir_all(&projects).unwrap();
    let path = projects.join("north.jsonl");
    fs::write(
        &path,
        "{\"type\":\"assistant\",\"uuid\":\"tool\",\"timestamp\":\"2026-06-01T12:00:00.000Z\",\"cwd\":\"/work/Northwind\",\"message\":{\"id\":\"m\",\"content\":[{\"type\":\"tool_use\",\"name\":\"Bash\",\"input\":{\"command\":\"echo password=hunter2\"}}]}}\n",
    )
    .unwrap();
    let ledger = Arc::new(Ledger::new());
    let sources = adapters(ledger.clone());
    let mut followers = Vec::new();
    crate::adopt_sessions(
        &mut followers,
        session::discover(&dir, &Env::default(), true).files,
        &sources,
        session::now_ms(),
        &ledger,
    );
    assert!(followers[0].tracker.waiting());
    let view = followers[0].tracker.view();
    let last = followers[0].tracker.last_ts();
    let still = live_view_waiting(view.clone(), last, last + STALE_AFTER_MS + 1_000, true);
    assert_eq!(still.status, "tool call");
    assert!(still.active);
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    write_line(
        &mut file,
        r#"{"type":"assistant","uuid":"done","timestamp":"2026-06-01T12:05:00.000Z","message":{"id":"end","stop_reason":"end_turn","content":[{"type":"text","text":"password=hunter2"}]}}"#,
    );
    file.flush().unwrap();
    assert!(followers[0].poll());
    assert!(!followers[0].tracker.waiting());
    let events = followers[0].take_feed();
    assert_feed_has_no_text(&events);
    let _ = fs::remove_dir_all(&dir);
}
