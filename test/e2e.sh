#!/usr/bin/env bash
# End-to-end test of Claude Browser, speaking MCP over HTTP the way Claude does.
# Usage: MCP_TOKEN=... BASE=http://localhost:8080 TEST_URL=http://127.0.0.1:8765/ ./test/e2e.sh
# Serve the test pages first:  (cd test/site && python3 -m http.server 8765 --bind 127.0.0.1)
set -u
BASE=${BASE:-http://localhost:8080}
TEST_URL=${TEST_URL:-http://127.0.0.1:8765/}
DEVTOOLS=${DEVTOOLS:-1}
H=(-H "Content-Type: application/json" -H "Accept: application/json, text/event-stream")
A=(-H "Authorization: Bearer $MCP_TOKEN")
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"e2e","version":"1"}}}'

# start a session on an endpoint; sets SID
session() {
  local hdrs; hdrs=$(mktemp)
  INIT_BODY=$(curl -s -D "$hdrs" "${H[@]}" "${A[@]}" -d "$INIT" "$BASE$1")
  SID=$(grep -i '^mcp-session-id:' "$hdrs" | awk '{print $2}' | tr -d '\r')
  curl -s -o /dev/null "${H[@]}" "${A[@]}" -H "mcp-session-id: $SID" -d '{"jsonrpc":"2.0","method":"notifications/initialized"}' "$BASE$1"
}
call() { # endpoint sid id tool argsjson
  curl -s --max-time 90 "${H[@]}" "${A[@]}" -H "mcp-session-id: $2" -d "{\"jsonrpc\":\"2.0\",\"id\":$3,\"method\":\"tools/call\",\"params\":{\"name\":\"$4\",\"arguments\":$5}}" "$BASE$1"
}
adm() { curl -s --max-time 30 "${A[@]}" -H "Content-Type: application/json" "$@"; }

echo "== Security"
code=$(curl -s -o /dev/null -w "%{http_code}" "${H[@]}" -d "$INIT" "$BASE/mcp"); check "no token rejected" "$code" "401"
code=$(curl -s -o /dev/null -w "%{http_code}" "${H[@]}" -H "Authorization: Bearer wrong-token" -d "$INIT" "$BASE/mcp"); check "wrong token rejected" "$code" "401"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/admin/status"); check "owner controls need token" "$code" "401"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/somewhere"); check "unknown path 404" "$code" "404"
code=$(curl -s -o /dev/null -w "%{http_code}" "${A[@]}" "$BASE/admin/files/output/..%2F..%2Fetc%2Fpasswd"); check "file path escape blocked" "$code" "400"
big=$(head -c 6000000 /dev/zero | tr '\0' 'a')
code=$(printf '%s' "$big" | curl -s -o /dev/null -w "%{http_code}" "${H[@]}" "${A[@]}" -H "Transfer-Encoding: chunked" -H "Expect:" --data-binary @- "$BASE/mcp"); check "oversized chunked body refused" "$code" "413"

echo "== Playwright tools"
session /mcp; P=$SID
echo "$INIT_BODY" | grep -q '"serverInfo"'; check "initialize ok" "$?" "0"
[ -n "$P" ]; check "session id issued" "$?" "0"
tl=$(curl -s "${H[@]}" "${A[@]}" -H "mcp-session-id: $P" -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' "$BASE/mcp")
echo "$tl" | grep -q 'browser_navigate'; check "tools listed" "$?" "0"
echo "$tl" | grep -q 'browser_pdf_save'; check "PDF tool on" "$?" "0"
echo "$tl" | grep -q 'browser_mouse_click_xy'; check "coordinate-click tool on" "$?" "0"
call /mcp "$P" 3 browser_navigate "{\"url\":\"$TEST_URL\"}" >/dev/null
snap=$(call /mcp "$P" 4 browser_snapshot '{}')
echo "$snap" | grep -q 'Gate Test Page'; check "page opened and read" "$?" "0"
ref=$(echo "$snap" | grep -o 'link \\"Next page\\" \[ref=[a-z0-9]*\]' | grep -o 'ref=[a-z0-9]*' | cut -d= -f2 | head -1)

echo "== Owner controls"
st=$(adm "$BASE/admin/status")
echo "$st" | grep -q '"chrome":true'; check "status sees Chrome" "$?" "0"
echo "$st" | grep -q 'Gate Test Page'; check "status lists Claude's tab (shared browser)" "$?" "0"
adm -X POST -d '{"text":"Arun typed this"}' "$BASE/admin/type" | grep -q '"ok":true'; check "type into page" "$?" "0"
val=$(call /mcp "$P" 5 browser_evaluate '{"function":"() => document.getElementById(\"name\").value"}')
echo "$val" | grep -q 'Arun typed this'; check "typed text reached the input" "$?" "0"
ctype=$(curl -s -o /tmp/shot.jpg -w "%{content_type}" "${A[@]}" "$BASE/admin/screenshot"); check "quick screenshot" "$ctype" "image/jpeg"
adm -X POST "$BASE/admin/pause" >/dev/null
blk=$(call /mcp "$P" 6 browser_snapshot '{}')
echo "$blk" | grep -q 'paused'; check "Pause blocks Claude" "$?" "0"
adm -X POST "$BASE/admin/resume" >/dev/null
call /mcp "$P" 7 browser_snapshot '{}' | grep -q 'Gate Test Page'; check "Resume lets Claude back in" "$?" "0"
if [ -n "$ref" ]; then
  call /mcp "$P" 8 browser_click "{\"element\":\"Next page link\",\"target\":\"$ref\"}" >/dev/null
  call /mcp "$P" 9 browser_snapshot '{}' | grep -q 'Second page reached'; check "clicked through to page two" "$?" "0"
fi
call /mcp "$P" 10 browser_pdf_save '{}' >/dev/null
adm "$BASE/admin/files" | grep -q '\.pdf'; check "PDF appears in Files" "$?" "0"
adm "$BASE/admin/activity" | grep -q 'browser_navigate'; check "activity log records tool calls" "$?" "0"
adm "$BASE/admin/activity" | grep -q 'Arun typed this'; check "typed text NOT stored in log" "$?" "1"

if [ "$DEVTOOLS" = 1 ]; then
  echo "== Chrome DevTools tools (same browser)"
  session /devtools; D=$SID
  [ -n "$D" ]; check "devtools session" "$?" "0"
  dl=$(curl -s "${H[@]}" "${A[@]}" -H "mcp-session-id: $D" -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' "$BASE/devtools")
  echo "$dl" | grep -q 'devtools_list_network_requests'; check "devtools tools listed" "$?" "0"
  pg=$(call /devtools "$D" 3 devtools_list_pages '{}')
  echo "$pg" | grep -q 'page2.html'; check "devtools sees the shared tab" "$?" "0"
fi

echo "== Research tools"
tl=$(curl -s "${H[@]}" "${A[@]}" -H "mcp-session-id: $P" -d '{"jsonrpc":"2.0","id":40,"method":"tools/list"}' "$BASE/mcp")
echo "$tl" | grep -q 'web_read_many'; check "research tools listed" "$?" "0"
B=${TEST_URL%/}
rm_out=$(call /mcp "$P" 41 web_read_many "{\"urls\":[\"$B/article.html\",\"$B/page2.html\",\"$B/index.html\"]}")
echo "$rm_out" | grep -q 'Rubber outsoles grip'; check "reads page 1 of 3 in parallel" "$?" "0"
echo "$rm_out" | grep -q 'Second page reached'; check "reads page 2 of 3" "$?" "0"
echo "$rm_out" | grep -q 'Gate Test Page'; check "reads page 3 of 3" "$?" "0"
echo "$rm_out" | grep -q '2026-12-01'; check "finds publish date" "$?" "0"
md=$(call /mcp "$P" 42 page_media "{\"url\":\"$B/media.html\"}")
echo "$md" | grep -q 'clip.mp4'; check "finds the page's video" "$?" "0"
echo "$md" | grep -q 'clip.vtt'; check "finds its caption track" "$?" "0"
echo "$md" | grep -q 'big.png'; check "finds large images" "$?" "0"
call /mcp "$P" 43 browser_navigate "{\"url\":\"$B/article.html\"}" >/dev/null
call /mcp "$P" 44 page_clean '{}' | grep -qE 'removed[^0-9]{1,6}[1-9]'; check "removes the cookie banner" "$?" "0"
call /mcp "$P" 45 page_transcript '{"url":"https://example.org/x"}' | grep -q 'YouTube'; check "transcript tool rejects non-YouTube links" "$?" "0"
if [ "${CHECK_ADBLOCK:-0}" = 1 ]; then
  ok=1; for i in $(seq 1 12); do adm "$BASE/admin/status" | grep -q ddkjiahejlhfcafbddmgiahcphecmpfh && { ok=0; break; }; sleep 5; done
  check "ad blocker (uBlock Origin Lite) installed" "$ok" "0"
fi

if [ -n "${HUB_TOKEN:-}" ]; then
  echo "== Shared hub (phone app <-> cloud <-> Claude)"
  HB=(-H "Authorization: Bearer $HUB_TOKEN" -H "Content-Type: application/json" -H "X-Device: test-phone")
  code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/hub/changes"); check "hub needs its token" "$code" "401"
  code=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $MCP_TOKEN" "$BASE/hub/changes"); check "Claude's key can't use the phone API" "$code" "401"
  curl -s "${HB[@]}" -X PUT -d '{"tabs":[{"url":"https://example.org/recipe","title":"Phone recipe tab","active":true}]}' "$BASE/hub/tabs" | grep -q '"ok":true'; check "phone uploads its tabs" "$?" "0"
  curl -s "${HB[@]}" -X POST -d '{"to":"claude","url":"https://example.org/shoes","title":"Shoe idea","note":"compare soles"}' "$BASE/hub/inbox" | grep -q '"id"'; check "phone sends a page to Claude" "$?" "0"
  curl -s "${HB[@]}" -X POST -d '{"url":"https://example.org/bm","title":"Phone bookmark"}' "$BASE/hub/bookmarks" | grep -q '"id"'; check "phone adds a bookmark" "$?" "0"
  curl -s "${HB[@]}" -X POST -d '{"items":[{"url":"https://example.org/visited","title":"Visited on phone"}]}' "$BASE/hub/history" | grep -q '"ok":true'; check "phone uploads history" "$?" "0"
  tl=$(curl -s "${H[@]}" "${A[@]}" -H "mcp-session-id: $P" -d '{"jsonrpc":"2.0","id":30,"method":"tools/list"}' "$BASE/mcp")
  echo "$tl" | grep -q 'hub_inbox'; check "hub tools added to Claude's connector" "$?" "0"
  echo "$tl" | grep -q 'browser_navigate'; check "browser tools still listed" "$?" "0"
  call /mcp "$P" 31 hub_inbox '{"mark_done":true}' | grep -q 'compare soles'; check "Claude reads what the phone sent" "$?" "0"
  call /mcp "$P" 32 hub_inbox '{}' | grep -q 'compare soles'; check "inbox item marked done" "$?" "1"
  call /mcp "$P" 33 hub_phone_tabs '{}' | grep -q 'Phone recipe tab'; check "Claude sees phone tabs" "$?" "0"
  call /mcp "$P" 34 hub_send_to_phone '{"url":"https://example.org/from-claude","note":"read this"}' >/dev/null
  curl -s "${HB[@]}" "$BASE/hub/inbox?to=phone" | grep -q 'from-claude'; check "Claude sends a page to the phone" "$?" "0"
  HOSTQ=$(echo "$TEST_URL" | sed -E 's#^[a-z]+://##; s#/.*##')
  call /mcp "$P" 35 hub_search "{\"query\":\"$HOSTQ\"}" | grep -q 'claude-cloud'; check "Claude's own visits join shared history" "$?" "0"
  call /mcp "$P" 36 hub_search '{"query":"bm","in":"bookmarks"}' | grep -q 'Phone bookmark'; check "Claude searches phone bookmarks" "$?" "0"
  ch=$(curl -s "${HB[@]}" "$BASE/hub/changes?since=2000-01-01T00:00:00Z")
  echo "$ch" | grep -q '"settings"'; check "phone pulls all changes incl. settings" "$?" "0"
  curl -s "${HB[@]}" -X PUT -d '{"adBlock":false,"bogus":1}' "$BASE/hub/settings" | grep -q '"adBlock":false'; check "settings sync (unknown keys ignored)" "$?" "0"
  adm "$BASE/admin/hub/search?q=visited" | grep -q 'Visited on phone'; check "web app reads the same hub" "$?" "0"
fi

echo "== Recovery"
adm -X POST "$BASE/admin/restart-browser" >/dev/null; sleep 6
adm "$BASE/admin/status" | grep -q '"chrome":true'; check "Chrome came back after restart" "$?" "0"
call /mcp "$P" 20 browser_navigate "{\"url\":\"$TEST_URL\"}" >/dev/null
r=$(call /mcp "$P" 21 browser_snapshot '{}')
if ! echo "$r" | grep -q 'Gate Test Page'; then session /mcp; P=$SID; call /mcp "$P" 22 browser_navigate "{\"url\":\"$TEST_URL\"}" >/dev/null; r=$(call /mcp "$P" 23 browser_snapshot '{}'); fi
echo "$r" | grep -q 'Gate Test Page'; check "Claude works again after Chrome restart" "$?" "0"

echo "---- $pass passed, $fail failed"
[ "$fail" = 0 ]
