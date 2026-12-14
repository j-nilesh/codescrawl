use std::fs;
use std::path::PathBuf;

const FILES: &[(&str, &str)] = &[
    (
        ".claude/projects/AmpDemo/demo-claude.jsonl",
        include_str!("../../fixtures/home/.claude/projects/AmpDemo/demo-claude.jsonl"),
    ),
    (
        ".codex/sessions/2026/01/15/rollout-demo.jsonl",
        include_str!("../../fixtures/home/.codex/sessions/2026/01/15/rollout-demo.jsonl"),
    ),
    (
        ".gemini/tmp/gem-1/chats/session-demo.jsonl",
        include_str!("../../fixtures/home/.gemini/tmp/gem-1/chats/session-demo.jsonl"),
    ),
    (
        ".gemini/projects.json",
        include_str!("../../fixtures/home/.gemini/projects.json"),
    ),
    (
        ".grok/sessions/%2FUsers%2Fdemo%2FGrokLamp/grok-demo/updates.jsonl",
        include_str!(
            "../../fixtures/home/.grok/sessions/%2FUsers%2Fdemo%2FGrokLamp/grok-demo/updates.jsonl"
        ),
    ),
    (
        ".copilot/session-state/cop1/events.jsonl",
        include_str!("../../fixtures/home/.copilot/session-state/cop1/events.jsonl"),
    ),
];

/// Writes the embedded sample sessions into a process-local temp directory.
pub fn stage() -> std::io::Result<PathBuf> {
    let dir = std::env::temp_dir().join(format!("codescrawl-demo-{}", std::process::id()));
    for (relative, body) in FILES {
        let path = dir.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, body)?;
    }
    Ok(dir)
}
