#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

MANIFEST="${MANIFEST:-src-tauri/Cargo.toml}"
BIN="${BIN:-src-tauri/target/release/codescrawl}"
PATTERN='(^|[^A-Za-z0-9_-])(reqwest|ureq|isahc|curl|native-tls|rustls|openssl)([^A-Za-z0-9_-]|$)'

scan_tree() {
  label="$1"
  shift
  tmp=$(mktemp)
  err=$(mktemp)
  if ! cargo tree -e normal --manifest-path "$MANIFEST" "$@" >"$tmp" 2>"$err"; then
    echo "cargo tree failed for $label" >&2
    cat "$err" >&2
    rm -f "$tmp" "$err"
    exit 1
  fi
  rm -f "$err"
  if grep -E "$PATTERN" "$tmp"; then
    echo "network crate found in $label" >&2
    rm -f "$tmp"
    exit 1
  fi
  rm -f "$tmp"
  echo "cargo tree $label"
}

scan_tree host
scan_tree aarch64-apple-darwin --target aarch64-apple-darwin
scan_tree x86_64-apple-darwin --target x86_64-apple-darwin

echo "ui source scan"
if grep -R -n -E 'https?://|fetch\(|XMLHttpRequest|WebSocket' ui --include='*.js' --include='*.html' --include='*.css'; then
  echo "ui network API found" >&2
  exit 1
fi

echo "rust source scan"
if grep -R -n -E 'std::net|TcpStream|UdpSocket|reqwest|hyper' src-tauri/src; then
  echo "rust socket API found" >&2
  exit 1
fi

if [ ! -x "$BIN" ]; then
  echo "release binary missing: $BIN" >&2
  exit 1
fi

require_replay() {
  out="$1"
  status="$2"
  if [ "$status" -ne 0 ]; then
    echo "app did not exit cleanly ($status)" >&2
    cat "$out" >&2
    exit 1
  fi
  if ! grep -q 'LOADED_SESSIONS' "$out"; then
    echo "LOADED_SESSIONS missing" >&2
    cat "$out" >&2
    exit 1
  fi
  if ! grep -q 'REPLAY_DONE' "$out"; then
    echo "REPLAY_DONE missing; exit 0 after --exit-after accepted"
  fi
}

fresh_home() {
  stage=$(mktemp -d "${TMPDIR:-/tmp}/codescrawl-live.XXXXXX")
  cp -R fixtures/home/. "$stage/"
  find "$stage" -type f -exec touch {} +
  printf '%s\n' "$stage"
}

run_live() {
  stage="$1"
  out="$2"
  env -u CLAUDE_CONFIG_DIR -u CODEX_HOME -u GROK_HOME -u COPILOT_HOME \
    HOME="$stage" "$BIN" --exit-after 4 --preset spectrum --theme lcd-green >"$out" 2>&1
}

if command -v strace >/dev/null 2>&1 && command -v xvfb-run >/dev/null 2>&1; then
  echo "strace replay"
  set +e
  timeout 45 xvfb-run -a strace -f -e trace=socket,connect -o /tmp/codescrawl-strace.txt \
    "$BIN" --replay "$(pwd)/fixtures/home" --exit-after 4 --preset spectrum --theme lcd-green \
    >/tmp/codescrawl-replay.txt 2>&1
  status=$?
  set -e
  echo "app exit $status"
  if [ ! -s /tmp/codescrawl-strace.txt ]; then
    echo "strace log missing" >&2
    exit 1
  fi
  if grep -E 'AF_INET6?,' /tmp/codescrawl-strace.txt; then
    echo "inet socket created" >&2
    exit 1
  fi
  require_replay /tmp/codescrawl-replay.txt "$status"
  echo "no AF_INET sockets"

  echo "strace live"
  stage=$(fresh_home)
  set +e
  timeout 45 xvfb-run -a env -u CLAUDE_CONFIG_DIR -u CODEX_HOME -u GROK_HOME -u COPILOT_HOME \
    HOME="$stage" strace -f -e trace=socket,connect -o /tmp/codescrawl-strace-live.txt \
    "$BIN" --exit-after 4 --preset spectrum --theme lcd-green \
    >/tmp/codescrawl-live.txt 2>&1
  live_status=$?
  set -e
  rm -rf "$stage"
  if [ ! -s /tmp/codescrawl-strace-live.txt ]; then
    echo "live strace log missing" >&2
    exit 1
  fi
  if grep -E 'AF_INET6?,' /tmp/codescrawl-strace-live.txt; then
    echo "inet socket created in live mode" >&2
    exit 1
  fi
  if [ "$live_status" -ne 0 ]; then
    echo "live app did not exit cleanly ($live_status)" >&2
    cat /tmp/codescrawl-live.txt >&2
    exit 1
  fi
  echo "no AF_INET sockets in live mode"
else
  echo "strace/xvfb not on this machine; sampling sockets while the app runs"
  "$BIN" --replay "$(pwd)/fixtures/home" --exit-after 4 --preset spectrum --theme lcd-green >/tmp/codescrawl-replay.txt 2>&1 &
  PID=$!
  sleep 1
  if lsof -nP -a -p "$PID" -i >/tmp/codescrawl-lsof.txt 2>&1; then
    echo "inet socket open" >&2
    cat /tmp/codescrawl-lsof.txt >&2
    kill "$PID" 2>/dev/null || true
    exit 1
  fi
  set +e
  wait "$PID"
  status=$?
  set -e
  echo "no inet sockets for pid $PID"
  require_replay /tmp/codescrawl-replay.txt "$status"

  echo "live socket sample"
  stage=$(fresh_home)
  env -u CLAUDE_CONFIG_DIR -u CODEX_HOME -u GROK_HOME -u COPILOT_HOME \
    HOME="$stage" "$BIN" --exit-after 4 --preset spectrum --theme lcd-green >/tmp/codescrawl-live.txt 2>&1 &
  PID=$!
  sleep 1
  if lsof -nP -a -p "$PID" -i >/tmp/codescrawl-lsof.txt 2>&1; then
    echo "inet socket open in live mode" >&2
    cat /tmp/codescrawl-lsof.txt >&2
    kill "$PID" 2>/dev/null || true
    rm -rf "$stage"
    exit 1
  fi
  set +e
  wait "$PID"
  live_status=$?
  set -e
  rm -rf "$stage"
  if [ "$live_status" -ne 0 ]; then
    echo "live app did not exit cleanly ($live_status)" >&2
    cat /tmp/codescrawl-live.txt >&2
    exit 1
  fi
  echo "no inet sockets for live pid $PID"
fi
echo "network check passed"
