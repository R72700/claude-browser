#!/bin/sh
# Starts the one Chrome that you (in the live view) and Claude (through both tool sets) share.
# It runs all the time, so you can log in to sites before asking Claude for anything.
set -eu
PROFILE="${DATA_DIR:-/data}/profile"
mkdir -p "$PROFILE" "${DATA_DIR:-/data}/downloads"
# After a crash or a forced restart Chrome leaves lock files behind and then refuses
# to open the profile ("profile in use"). Nothing else uses this profile, so clear them.
rm -f "$PROFILE"/SingletonLock "$PROFILE"/SingletonCookie "$PROFILE"/SingletonSocket
# Tell Chrome the last session ended cleanly, so it doesn't show a "restore pages?" bubble.
PREFS="$PROFILE/Default/Preferences"
[ -f "$PREFS" ] && sed -i 's/"exit_type":"Crashed"/"exit_type":"Normal"/; s/"exited_cleanly":false/"exited_cleanly":true/' "$PREFS" || true

BIN="${CHROME_BIN:-}"
[ -z "$BIN" ] && BIN="$(command -v google-chrome || command -v chromium || command -v chromium-browser)"
SIZE="${SCREEN_SIZE:-1280x900x24}"; W="${SIZE%%x*}"; REST="${SIZE#*x}"; H="${REST%%x*}"

exec "$BIN" \
  --user-data-dir="$PROFILE" \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 \
  --no-first-run --no-default-browser-check --disable-search-engine-choice-screen \
  --no-sandbox --disable-dev-shm-usage --password-store=basic \
  --window-position=0,0 --window-size="$W,$H" --start-maximized \
  --lang="${BROWSER_LANG:-en-US}" \
  ${CHROME_EXTRA_FLAGS:-} about:blank
