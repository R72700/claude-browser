#!/usr/bin/env bash
# Runs every time the codespace starts: creates secret keys once, starts the browser,
# makes the connector port public (it is protected by the token) and writes CONNECT.md.
set -uo pipefail
exec > >(tee -a /tmp/claude-browser-start.log) 2>&1
cd "$(dirname "$0")/.."
if [ ! -f .env ]; then
  {
    echo "MCP_TOKEN=$(openssl rand -hex 32)"
    echo "HUB_TOKEN=$(openssl rand -hex 32)"
    echo "ENABLE_DEVTOOLS=0"
  } > .env
  chmod 600 .env
fi
set -a; . ./.env; set +a
for i in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 2; done
docker compose -f docker-compose.codespaces.yml up -d --build || { echo "BUILD FAILED: send a screenshot of the lines above"; exit 1; }
if [ -n "${CODESPACE_NAME:-}" ]; then
  gh codespace ports visibility 8080:public -c "$CODESPACE_NAME" >/dev/null 2>&1 || echo "Could not make port 8080 public: do it in the Ports tab."
  BASE="https://${CODESPACE_NAME}-8080.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
  APP="https://${CODESPACE_NAME}-8081.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
else
  BASE="http://localhost:8080"; APP="http://localhost:8081"
fi
cat > CONNECT.md <<MD
# Connect Claude to this browser

Codespace started. Keep this file private: it contains your keys.

1. On claude.ai: Settings → Connectors → Add custom connector
   - URL: ${BASE}/mcp
   - Request header: Authorization = Bearer ${MCP_TOKEN}
2. Your phone app and live view (GitHub login): ${APP}/
3. Phone browser sync key (HUB_TOKEN): ${HUB_TOKEN}

The codespace stops after it has been idle (GitHub Settings → Codespaces → Default idle timeout, up to 4 hours).
Restart it from github.com → Your codespaces. The address stays the same; logins are kept.
MD
echo "Claude Browser is starting. Open CONNECT.md for the connector address and key."
