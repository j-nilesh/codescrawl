#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
BIN="${BIN:-src-tauri/target/release/codescrawl}"
OUT="docs/screenshots"
mkdir -p "$OUT"
PRESETS="spectrum scope particles plasma geometry tunnel"
STAGE="/tmp/codescrawl-replay"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R fixtures/home "$STAGE/home"
HOME_FIX="$STAGE/home"

window_id() {
  swift -e 'import CoreGraphics
let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
for item in info {
  let owner = item[kCGWindowOwnerName as String] as? String ?? ""
  let layer = item[kCGWindowLayer as String] as? Int ?? 0
  if owner.lowercased() == "codescrawl" && layer == 0 {
    let id = item[kCGWindowNumber as String] as? Int ?? 0
    print(id)
    break
  }
}'
}

capture() {
  preset="$1"
  theme="$2"
  dest="$OUT/${preset}-${theme}.png"
  if command -v xvfb-run >/dev/null 2>&1; then
    xvfb-run -a -s "-screen 0 1120x700x24" "$BIN" --replay "$HOME_FIX" --preset "$preset" --theme "$theme" --exit-after 3 >/tmp/codescrawl-shot.txt 2>&1 &
    sleep 1.8
    import -window root "$dest"
    wait || true
  else
    "$BIN" --replay "$HOME_FIX" --preset "$preset" --theme "$theme" --exit-after 5 >/tmp/codescrawl-shot.txt 2>&1 &
    PID=$!
    sleep 1.6
    swift -e "import AppKit
_ = NSRunningApplication(processIdentifier: $PID)?.activate(options: [.activateAllWindows])" >/dev/null
    sleep 0.25
    WID="$(window_id)"
    if [ -z "$WID" ] || [ "$WID" = "0" ]; then
      echo "window missing for $preset $theme" >&2
      kill "$PID" 2>/dev/null || true
      exit 1
    fi
    screencapture -x -l "$WID" "$dest"
    wait "$PID" 2>/dev/null || true
  fi
  if ! grep -q "LOADED_SESSIONS" /tmp/codescrawl-shot.txt; then
    echo "UI did not load for $preset $theme" >&2
    cat /tmp/codescrawl-shot.txt >&2
    exit 1
  fi
  if command -v sips >/dev/null 2>&1; then
    sips -z 700 1120 "$dest" >/dev/null
  fi
  echo "$dest"
}

for preset in $PRESETS; do
  capture "$preset" lcd-green
done

# Plasma on the synthwave theme washes out the corner label, so that shot is not kept.

# Two columns by three rows. A single row scaled to 1680px wide is too short to read.
ffmpeg -y \
  -i "$OUT/spectrum-lcd-green.png" -i "$OUT/scope-lcd-green.png" -i "$OUT/particles-lcd-green.png" \
  -i "$OUT/plasma-lcd-green.png" -i "$OUT/geometry-lcd-green.png" -i "$OUT/tunnel-lcd-green.png" \
  -filter_complex "xstack=inputs=6:layout=0_0|w0_0|0_h0|w0_h0|0_h0+h2|w0_h0+h2,scale=1680:-1" \
  -frames:v 1 "$OUT/contact-sheet.png"

# One short replay of the default preset for the README animation.
"$BIN" --replay "$HOME_FIX" --preset spectrum --theme lcd-green --exit-after 6 >/tmp/codescrawl-shot.txt 2>&1 &
GPID=$!
sleep 1.6
swift -e "import AppKit
_ = NSRunningApplication(processIdentifier: $GPID)?.activate(options: [.activateAllWindows])" >/dev/null
sleep 0.25
GWID="$(window_id)"
GIFDIR=/tmp/codescrawl-gif
rm -rf "$GIFDIR"
mkdir -p "$GIFDIR"
i=1
while [ "$i" -le 8 ]; do
  screencapture -x -l "$GWID" "$GIFDIR/frame-$i.png"
  sips -z 280 448 "$GIFDIR/frame-$i.png" >/dev/null
  i=$((i + 1))
  sleep 0.35
done
wait "$GPID" 2>/dev/null || true
ffmpeg -y -framerate 8 -i "$GIFDIR/frame-%d.png" \
  -vf "scale=448:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=64[p];[s1][p]paletteuse" \
  -loop 0 docs/replay.gif

# Compact is a remembered preference. A fresh bundle opens full size, and a
# synthesized C does not reach the webview. Click Compact in the running app
# and save that window as docs/screenshots/compact-spectrum-lcd-green.png.

rm -f \
  "$OUT/scope-lcd-green.png" \
  "$OUT/particles-lcd-green.png" \
  "$OUT/plasma-lcd-green.png" \
  "$OUT/geometry-lcd-green.png" \
  "$OUT/tunnel-lcd-green.png"
echo "screenshots done"
