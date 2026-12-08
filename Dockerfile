# Claude Browser v2: one always-on Chrome on a virtual screen, shared by
#  - you, through the live viewer (noVNC) and the phone app,
#  - Claude, through Playwright MCP (main tools) and, optionally, Chrome DevTools MCP.
# Works on x86 (Google Chrome) and ARM servers such as Oracle's free Ampere VMs (Chromium).
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    DISPLAY=:99 \
    SCREEN_SIZE=1280x900x24 \
    DATA_DIR=/data

# Virtual screen, light window manager, VNC server, browser-based VNC viewer, process supervisor
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb fluxbox x11vnc novnc websockify supervisor \
      fonts-noto fonts-noto-color-emoji fonts-noto-cjk fonts-noto-extra \
      ca-certificates curl tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# Versions are pinned so an upgrade can't rename tools under Claude. Upgrade on purpose.
RUN npm init -y >/dev/null \
    && npm install --omit=dev @playwright/mcp@0.0.86 chrome-devtools-mcp@1.15.0 supergateway@4.4.0 \
    && npm cache clean --force

# The browser: Google Chrome on x86-64; Debian's Chromium on ARM (Google ships no ARM Linux Chrome).
RUN if [ "$(dpkg --print-architecture)" = "amd64" ]; then \
      npx playwright install --with-deps chrome; \
    else \
      apt-get update && apt-get install -y --no-install-recommends chromium && rm -rf /var/lib/apt/lists/*; \
    fi

COPY gate/ /app/gate/
COPY docker/start-chrome.sh docker/start-playwright.sh docker/start-devtools.sh /app/docker/
# Browser policy: ad and tracker blocker (uBlock Origin Lite) installed automatically,
# videos may autoplay, no sign-in or promo pop-ups. Works for Chrome and Chromium.
COPY docker/chrome-policy.json /etc/opt/chrome/policies/managed/claude-browser.json
COPY docker/chrome-policy.json /etc/chromium/policies/managed/claude-browser.json
COPY docker/supervisord.conf /etc/supervisor/conf.d/claude-browser.conf

# Unprivileged user; the browser profile (your logins), files and logs live on the /data volume
RUN chmod +x /app/docker/*.sh \
    && useradd -m -u 1001 pw \
    && mkdir -p /data/profile /data/output /data/downloads /data/logs /data/state \
    && chown -R pw:pw /data /app /home/pw
VOLUME ["/data"]

# 8080 = gate (Claude's tools + owner controls), 6080 = noVNC viewer.
# Neither is published directly: Caddy is the only thing facing the internet.
EXPOSE 8080 6080
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/healthz && curl -fsS http://127.0.0.1:9222/json/version >/dev/null || exit 1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/usr/bin/supervisord", "-n", "-c", "/etc/supervisor/supervisord.conf"]
