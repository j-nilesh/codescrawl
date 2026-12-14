# Architecture

CodeScrawl is a Tauri 2 shell around a static HTML/JS UI. Rust reads local JSONL logs and sends session snapshots over Tauri events. The UI never opens those files and never makes a network call.

## Sources

Each agent is a `SourceAdapter` in `src-tauri/src/adapters/`. A `Tracker` turns one JSON value into normalized `Event` values: kind, tool name, and an optional file basename. Commands, prompts, arguments, and tool output are dropped before an event exists.

`--replay <dir>` treats `<dir>` as a fake home directory and uses the same discovery rules as live mode. Live mode polls every 250 ms and rescans every 3 s, keeping at most 12 files modified in the last 24 hours.

The first open of a large file reads the first 64 KB when the adapter needs head metadata, plus the last 256 KB. A line is complete only when it ends in a newline, or when the unread tail parses as one JSON value after the file has been quiet for 1 second.

## Tokens

Claude totals are the largest `message.usage` fields per `message.id` and `requestId`, shared across files. Codex displays `token_count` running totals and ignores `token_usage_record`. Gemini sums the latest `tokens.total` per message id. Grok and Copilot have no reliable on-disk output series, so their token cells stay "—".

The UI smooths output tokens per second with a 3 second exponential average. That rate is separate from the visualizer, which moves from tool, edit, and status events.

## UI

`ui/registry.js` lists every visualizer and theme. `ui/engine/signals.js` turns snapshots into frame-rate-independent signals. Preset, theme, hide-details, and compact live in `localStorage` under `codescrawl.*` keys. Rust does not write preferences to disk.
