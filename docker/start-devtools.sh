#!/bin/sh
# Optional second tool set: Google's Chrome DevTools MCP (network, console, performance,
# emulation), attached to the same Chrome and exposed over HTTP by supergateway.
set -eu
if ! echo "${ENABLE_DEVTOOLS:-}" | grep -qiE '^(1|true|yes)$'; then
  echo "Chrome DevTools tools are off (set ENABLE_DEVTOOLS=1 to turn them on)"; exec sleep infinity
fi
i=0; until curl -fsS http://127.0.0.1:9222/json/version >/dev/null 2>&1; do i=$((i+1)); [ $i -gt 60 ] && exit 1; sleep 1; done
export CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS=1
exec /app/node_modules/.bin/supergateway \
  --stdio "/app/node_modules/.bin/chrome-devtools-mcp --browserUrl http://127.0.0.1:9222 --usageStatistics false --no-performance-crux" \
  --outputTransport streamableHttp --stateful --host 127.0.0.1 --port 8932 \
  --streamableHttpPath /devtools --toolPrefix devtools_ --logLevel info
