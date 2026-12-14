# Contributing

CodeScrawl stays local. Do not add network calls, telemetry, or accounts. If a log format is unclear, open an issue before guessing fields.

## Add a source adapter

Create `src-tauri/src/adapters/example.rs` and register it in `adapters/mod.rs`.

```rust
pub struct Example;
impl SourceAdapter for Example {
    fn id(&self) -> &'static str { "example" }
    fn label(&self) -> &'static str { "EXAMPLE" }
    fn roots(&self, home: &Path, _env: &Env) -> Vec<PathBuf> {
        vec![home.join(".example/sessions")]
    }
    fn is_session_file(&self, path: &Path) -> bool {
        path.file_name().and_then(|n| n.to_str()) == Some("session.jsonl")
    }
    fn head_bytes(&self) -> usize { 0 }
    fn new_tracker(&self, path: &Path) -> Box<dyn Tracker> {
        Box::new(ExampleTrack::new(path))
    }
}
```

Put a synthetic JSONL file under `fixtures/home/.example/` and extend `cargo test`. The action string may only be a tool name plus a file basename.

```bash
cargo test --manifest-path src-tauri/Cargo.toml fixtures_cover
```

## Add a visualizer

Create `ui/visualizers/bars.js` and add one import plus one list entry in `ui/registry.js`.

```js
export default {
  id: "bars",
  name: "Bars",
  kind: "2d",
  supported() { return true; },
  init({ canvas, theme }) { this.ctx = canvas.getContext("2d"); this.theme = theme; },
  update(signals) { this.signals = signals; },
  render() {
    const { ctx, canvas, signals } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = this.theme.palette[2];
    ctx.fillRect(20, canvas.height * (1 - signals.energy), 40, canvas.height * signals.energy);
  },
  dispose() { this.ctx = null; },
};
```

```bash
node --test ui/tests/registry.test.js
```

## Add a theme

Create `ui/themes/paper.js` and register it the same way.

```js
export default {
  id: "paper",
  name: "Paper",
  css: { "--bg": "#10140f", "--fg": "#d7ff9a", "--dim": "#6d9a52", "--line": "#243828", "--panel": "#10180f", "--bg-2": "#182016", "--hot": "#f3ffd2", "--ink": "#07140c" },
  palette: ["#10140f", "#243828", "#d7ff9a", "#f3ffd2"],
  glow: "#d7ff9a",
};
```

```bash
node --test ui/tests/*.test.js
```
