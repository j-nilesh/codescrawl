# CodeScrawl

CodeScrawl is a fully local desktop window for coding-agent sessions on this computer. Sessions are on the left. A generative visualizer is on the right.

![Fixture replay](docs/replay.gif)

![Spectrum](docs/screenshots/spectrum-lcd-green.png)

![Compact window](docs/screenshots/compact-spectrum-lcd-green.png)

![Presets](docs/screenshots/contact-sheet.png)

**Fully local. No network calls, no telemetry, no accounts.**

## Platforms

| Platform | Status |
| --- | --- |
| macOS | Supported. The app is ad-hoc signed and not notarized. |
| Linux | Supported. Debian/Ubuntu `.deb` and an AppImage. |
| Windows | Not supported yet. |

## Download

Download the latest build from the [Releases page](https://github.com/j-nilesh/codescrawl/releases).

The macOS build is for Apple Silicon. It is ad-hoc signed and not notarized. An app downloaded in a browser can be blocked by Gatekeeper. Open **System Settings → Privacy & Security** and choose **Open Anyway**, or clear the quarantine flag:

```bash
xattr -dr com.apple.quarantine /Applications/CodeScrawl.app
```

There is no auto-updater. To upgrade later, download a newer build and replace the app. Your session logs stay where the agents wrote them. Or build from source, below.

## Install from source

Rust 1.92 or newer is required (`rust-version` in `src-tauri/Cargo.toml`). `cargo tauri build` produces the installable bundle. `cargo build --release` produces a working binary because the UI is embedded.

### macOS

Requirements: Xcode command line tools and Rust.

```bash
xcode-select --install
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
cargo install tauri-cli --version "^2"
cargo tauri build
```

The bundle is `src-tauri/target/release/bundle/macos/CodeScrawl.app`. A disk image, when the bundle step is asked for one, is `src-tauri/target/release/bundle/dmg/CodeScrawl_1.1.0_aarch64.dmg`. The binary is `src-tauri/target/release/codescrawl`.

This build is ad-hoc signed (`signingIdentity` is `"-"`) and not notarized. If macOS blocks the first launch, right-click the app and choose **Open**, or use **System Settings → Privacy & Security → Open Anyway**. The quarantine command is in Download, above.

### Linux

Debian and Ubuntu need the WebKitGTK 4.1 development packages before a source build.

```bash
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf build-essential pkg-config curl
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
cargo install tauri-cli --version "^2"
cargo tauri build --bundles deb,appimage
```

Install the package, or run the AppImage directly:

```bash
sudo apt install ./CodeScrawl_1.1.0_amd64.deb
chmod +x CodeScrawl_1.1.0_amd64.AppImage
./CodeScrawl_1.1.0_amd64.AppImage
```

The files are written under `src-tauri/target/release/bundle/deb/` and `src-tauri/target/release/bundle/appimage/`. On Fedora, Arch, and other distributions, install the matching WebKitGTK 4.1 development package and the usual C build tools, then run the same `cargo tauri build --bundles deb,appimage`.

## Run

Replay the sample sessions. `--replay` is a fake home directory, not a single log file:

```bash
./src-tauri/target/release/codescrawl --replay "$(pwd)/fixtures/home"
```

Without `--replay`, the app watches live logs. `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, and `COPILOT_HOME` override the default directories under your home folder.

Keys `1`–`6` switch the visible presets. `H` hides project names and actions. `T` cycles color themes. `C` switches to a smaller window with the same layout, giving the visualizer most of the space. The last preset, theme, hide-details choice, and compact choice are stored in `localStorage` on this machine only. The footer shows the app version when the window can read it.

The action line shows a tool name plus a file name. File names can be sensitive. **Hide details** (`H`, or the header button) replaces the project with "Session N", the action with the status, and a replay path in the footer with "Reading local session logs on this computer."

An empty window says no agent activity was found in the last 24 hours and offers **Watch demo**. The demo plays embedded sample sessions named AmpDemo, SignalGarden, GemGarden, GrokLamp, and CopaBay. **Back to live** returns to the logs on this computer. Demo and live sessions are not mixed.

## Privacy

What is read: local session logs for Claude Code, Codex, Gemini CLI, Grok Build, and GitHub Copilot CLI, under your home directory or the override variables above. Replay mode reads only the directory you pass.

What is shown: a project name, a status, a tool name, a file basename, and token totals when the log contains them. The action line is capped at 40 characters.

What never leaves the machine: log contents, project names, file names, and token counts. The app does not phone home, does not have an account, and does not update itself.

To check that a build does not link a network client or open a socket during a short replay and live sample, run:

```bash
bash scripts/check-no-network.sh
```

## Supported agents

| Agent | Path | Tested with |
| --- | --- | --- |
| Claude Code | `$CLAUDE_CONFIG_DIR` or `~/.claude/projects/**/*.jsonl` | 2.1.346 |
| Codex | `$CODEX_HOME` or `~/.codex/sessions/**/rollout-*.jsonl` | 0.177.1 |
| Gemini CLI | `~/.gemini/tmp/<id>/chats/session-*.jsonl` and `~/.cache/.gemini/tmp/<id>/chats/session-*.jsonl` | Supported; not yet tested against real logs |
| Grok Build | `$GROK_HOME` or `~/.grok/sessions/<cwd>/<id>/updates.jsonl` | 1.0.112 |
| GitHub Copilot CLI | `$COPILOT_HOME` or `~/.copilot/session-state/<id>/events.jsonl` | Supported; not yet tested against real logs |

Live mode watches session files touched in the last 24 hours and follows at most 12 of them. A new file replaces an idle session, or the least recently updated one. It tails every 250 ms. A session is active while its latest record is less than 30 seconds old and its status is not idle. The first open reads the last 256 KB, plus the first 64 KB when the format keeps metadata at the start. Token totals from that partial read are labelled "since open" unless the file carries an exact running total (Codex `token_count`).

Files under Claude `subagents/` and `tool-results/`, Gemini `chats/<id>/` subagent directories, legacy Gemini `.json` files, and Codex `.jsonl.zst` files are not sessions.

### Tokens

- **Claude Code.** `input_tokens + output_tokens + cache_creation_input_tokens + cache_read_input_tokens`, once per `message.id` and `requestId`, using the largest value seen for each field. The same id copied into another file is not added again. The nested `cache_creation` object is ignored.
- **Codex.** The running `total_token_usage.total_tokens` on `token_count`. Cached tokens already sit inside the input count and are not added again. A null `info` is ignored. `token_usage_record` is ignored.
- **Gemini CLI.** The latest `tokens.total` for each message id, summed. `$patch` replaces fields on that id. `$rewindTo` drops later messages.
- **Grok Build and Copilot CLI.** "—". This version does not read Grok `turn_completed.usage` or Copilot `assistant.usage`, `session.usage_info`, and `session.shutdown`.

**Rate** is output tokens per second, smoothed. It falls toward 0 while a session is idle. Sources without an output count show "—" for the rate too.

### Status

| Status | When |
| --- | --- |
| thinking | Assistant thinking, reasoning, or a task starting |
| tool call | A tool call that is not a file edit |
| editing | Claude `Edit` / `Write` / `MultiEdit` / `NotebookEdit`; Codex `apply_patch`, `patch_apply_end`, or `FileChange`; Gemini `replace` and `write_file`; Grok `search_replace` and `write_file`; Copilot `apply_patch`, `create`, `edit`, and `str_replace_editor` |
| idle | The turn finished, or the log has been quiet for 30 seconds |

## Troubleshooting

- The window says no agent folders were found. The agents above have not written logs under the default paths, or the override variables point somewhere else.
- It found folders but no activity in the last 24 hours. Live mode ignores older files. Use **Watch demo** or `--replay` to see the sample sessions.
- It says a log folder could not be read. The directory exists but this user cannot list it.
- The visualizer is blank after a download on macOS. Use **Open Anyway** in Privacy & Security, as above. This build is not notarized.
- Hide details is on and every row says "Session N". Press `H` to show project names and file names again.

## Not yet supported

- **Windows.** Not supported yet.
- **Cursor.** Not a plain JSONL source in this version.
- **OpenCode.** Not wired; its logs are a different layout.
- **Goose.** Not wired; its logs are a different layout.
- **Cline / Roo.** Not wired; their transcripts are a different layout.
- **Aider.** Not wired; its history is a different layout.
- **Amp.** Not wired.
- **Windsurf.** Not wired.
- **SQLite session stores.** Out of scope for this version.

## Checks

```bash
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
node --test ui/tests/*.test.js
bash scripts/check-no-network.sh
```

`--selftest` prints one `SELFTEST` line with WebGL availability and per-preset frame times, then exits. It does not print session text.

## License

[MIT](LICENSE).
