#!/bin/sh
# Playwright MCP, attached to the shared Chrome. Listens on 127.0.0.1 only; the gate is the only way in.
set -eu
D="${DATA_DIR:-/data}"
# Wait until Chrome answers on its debugging port.
i=0; until curl -fsS http://127.0.0.1:9222/json/version >/dev/null 2>&1; do i=$((i+1)); [ $i -gt 60 ] && exit 1; sleep 1; done
set -- --port 8931 --host 127.0.0.1 \
  --cdp-endpoint http://127.0.0.1:9222 \
  --shared-browser-context \
  --caps "${PLAYWRIGHT_CAPS:-vision,pdf}" \
  --output-dir "$D/output" --output-max-size "${OUTPUT_MAX_BYTES:-209715200}" \
  --timeout-navigation 60000 --timeout-action 10000 \
  --redact-url-params access_token,code,token,id_token,refresh_token,sig,signature \
  --blocked-origins "http://127.0.0.1:8080;http://127.0.0.1:8931;http://127.0.0.1:8932;http://127.0.0.1:9222;http://localhost:8080;http://localhost:8931;http://localhost:8932;http://localhost:9222"
# Optional: named secrets (KEY=value lines). Values are hidden from Claude in tool replies.
[ -s "$D/secrets.env" ] && set -- "$@" --secrets "$D/secrets.env"
cd "$D"
exec /app/node_modules/.bin/playwright-mcp "$@"
