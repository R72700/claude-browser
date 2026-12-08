# Claude Browser

A Chrome browser that lives on a small cloud server, which Claude can use from your phone
through a **custom connector**, and which you can watch and use yourself from a phone app.

```
Claude app -> Claude's servers -> https://YOUR-DOMAIN/mcp      -> Caddy -> gate -> Playwright MCP      -+
                                  https://YOUR-DOMAIN/devtools -> Caddy -> gate -> Chrome DevTools MCP -+-> one Chrome (always on)
Your phone -> https://YOUR-DOMAIN/ (password) -> phone app + live view (noVNC) + owner controls ----------+
```

No PC needs to stay on. One Chrome and one saved profile are shared by you and Claude, so a
login you type stays saved for Claude.

## What's new in v2

| Change | Why it matters |
| --- | --- |
| Chrome runs all the time; the tools attach to it | In v1 the browser only started on Claude's first call, so you couldn't log in first |
| Works on ARM servers (Chromium) | Oracle's free tier is ARM, and Google Chrome has no ARM Linux build |
| Stale profile locks cleared on start | Chrome no longer refuses to open after a crash or restart |
| **Pause switch** in the app | Blocks every Claude browser action instantly, until you resume |
| **Activity log** | Every tool call with its time and target; typed text is never stored |
| **Type into the browser** box + keys | Send passwords and text from your phone keyboard instead of the remote one |
| Open-URL box, quick screenshot, Restart Chrome | Fast control without the live view |
| **Files** list | Download the screenshots, PDFs and downloads Claude made |
| PDF saving and click-by-coordinates tools | For saving pages and for canvas-heavy sites |
| Optional Chrome DevTools tools (`ENABLE_DEVTOOLS=1`) | Network traffic, console errors, performance traces, device emulation |
| `DENY_TOOLS` setting | Switch off tools you don't want Claude to use |
| Secrets file, URL-token redaction, output size cap | Keeps passwords and session tokens out of Claude's view; old files are deleted automatically |
| Fixes: no compression on streams, streamed-body size limit, bounded rate limiter, health check covers Chrome | Fixes stalled replies, an oversize-request bypass and slow memory growth |

## v2.1: one browser, several connected versions

A shared **hub** on the server keeps bookmarks, history, open tabs, the downloads list, settings and a
two-way inbox in sync between the phone browser app (planned, see `docs/ANDROID-PLAN.md`), the cloud
browser Claude uses, and the web app. Claude gets six `hub_*` tools on the same connector, so it can
read what you sent from your phone, see your phone's tabs, search your history and bookmarks, and send
pages back to your phone. Set `HUB_TOKEN` in `.env` to switch it on. API: `docs/HUB-API.md`.

## v3: a full research browser for AI

Everything Playwright MCP can do (about 25 tools: open, click, type, fill forms, tabs, screenshots,
PDFs, uploads, click-by-position), plus:

| Tool | What it gives the AI |
| --- | --- |
| `web_read_many` | Opens up to 10 pages at once in background tabs of the logged-in browser and returns clean text, title, author and date for each. Pop-ups are cleared first; busy sites (Instagram, X, LinkedIn, Reddit) are paced automatically. |
| `page_media` | Every video, audio file, caption track, media request and large image on a page, with links |
| `page_transcript` | A YouTube video's captions as timestamped text |
| `page_clean` | Removes cookie banners, consent walls, sign-up pop-ups and scroll locks |
| `hub_*` (6 tools) | Shared bookmarks, history, tabs and inbox with your other devices |
| Chrome DevTools tools (optional) | Network traffic, console, performance, device emulation |

The browser itself: real Google Chrome (Chromium on ARM) with video codecs and autoplay on, the
uBlock Origin Lite ad and tracker blocker installed automatically, and one saved profile, so any site
you log in to once (Instagram, GitHub, YouTube...) stays logged in for the AI.

Not included on purpose: hiding automation from sites or solving CAPTCHAs. Log in yourself and keep a
human pace; sites' own rules still apply.

## Use it from any AI app

It is a standard MCP server over HTTPS (`https://YOUR-ADDRESS/mcp`, header `Authorization: Bearer <MCP_TOKEN>`):

| App | How |
| --- | --- |
| Claude (web, desktop, phone) | Settings → Connectors → Add custom connector |
| Claude Code | `claude mcp add --transport http browser https://YOUR-ADDRESS/mcp --header "Authorization: Bearer <MCP_TOKEN>"` |
| Cursor, VS Code, Windsurf, Gemini CLI, other MCP apps | Add an HTTP MCP server with that URL and header in the app's MCP settings |
| ChatGPT | Connectors in developer mode, where your plan offers it |

You can watch and take over at any time in the live view and phone app.

## What's in this folder

| Path | What it is |
| --- | --- |
| `Dockerfile` | The browser container: virtual screen, Chrome/Chromium, both MCP servers, noVNC, gate |
| `docker/supervisord.conf` | Starts and restarts the eight processes inside the container |
| `docker/start-*.sh` | Start scripts for Chrome, Playwright MCP and the optional DevTools MCP |
| `gate/research.mjs` | Research tools: parallel reading, media, transcripts, pop-up cleaning |
| `docker/chrome-policy.json` | Chrome policy: auto-installed ad blocker, autoplay, no promo pop-ups |
| `gate/hub.mjs` | The shared hub: sync API for devices and the `hub_*` tools for Claude |
| `docs/` | Android app build brief and hub API |
| `gate/gate.mjs` | Token check, activity log, Pause switch, tool block-list and owner controls (neither MCP server has a login) |
| `Caddyfile` | HTTPS on port 443; `/mcp` and `/devtools` to the gate; app, viewer and `/api/` behind your password |
| `docker-compose.yml` | Runs the browser container and Caddy together |
| `app/` | The installable phone app (a web app: Chrome's "Add to Home screen" makes it an app icon) |
| `test/e2e.sh`, `test/site/` | 55-check end-to-end test that talks to the server the way Claude does |
| `test/dev-proxy.mjs` | Runs the phone app locally against the gate, for testing without a domain |
| `.env.example` | Four required settings, plus optional ones |

## Fastest start: GitHub Codespaces (no server, no domain)

1. On github.com open this repository → **Code** → **Codespaces** → **Create codespace on main**.
   It builds and starts by itself (first start about 5–10 minutes).
2. Open `CONNECT.md` in the codespace: it has your connector address and key.
3. On claude.ai: Settings → Connectors → Add custom connector with that address and
   `Authorization: Bearer <key>` header.
4. Open the second address in `CONNECT.md` (port 8081) on your phone for the app and live view;
   only your GitHub login can open it.

Limits: free accounts get 120 core-hours a month (about 60 hours on this 2-core machine), and the
codespace sleeps when idle (set up to 4 hours in GitHub Settings → Codespaces). For an always-on
browser, use a server as below. Every push also runs the full test in GitHub Actions and publishes a
ready image to `ghcr.io/<you>/<repo>`.

## What you need

- A Linux server with **2 GB RAM or more** (Chrome is hungry), Ubuntu 22.04/24.04, with a public IP.
  Oracle Cloud's always-free Ampere (ARM) VM or any USD 4–6/month VPS works; x86 and ARM are both supported.
- A domain name pointing at that IP. A free `yourname.duckdns.org` from duckdns.org is fine.
- A Claude plan with connectors. Custom connectors are added on claude.ai (web, works in your phone's
  browser too) or the desktop app; the Android app then uses them.

## Setup (about 30 minutes, all from the phone if you use a browser-based SSH such as your provider's web console)

1. **Create the server** and open ports 80 and 443 in its firewall (and the provider's security list).
2. **Point your domain** at the server's public IP (on duckdns.org: type the IP, press update).
3. **Install Docker** on the server:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
4. **Copy this folder** to the server (`git clone` your copy, or upload the zip and `unzip` it), then:
   ```bash
   cd claude-browser
   cp .env.example .env
   openssl rand -hex 32            # copy the output into MCP_TOKEN in .env
   openssl rand -hex 32            # run again for HUB_TOKEN (phone app sync), a different value
   docker run --rm caddy:2 caddy hash-password --plaintext 'choose-a-strong-password'
   # paste the hash into VIEW_PASSWORD_HASH, writing every $ as $$
   nano .env                       # also set DOMAIN and VIEW_USER
   ```
5. **Start it:**
   ```bash
   docker compose up -d --build
   docker compose logs -f          # wait for "listening on :8080" and Caddy's certificate message
   ```
6. **Test it** from the server:
   ```bash
   MCP_TOKEN=$(grep ^MCP_TOKEN .env | cut -d= -f2) BASE=https://$(grep ^DOMAIN .env | cut -d= -f2) ./test/e2e.sh
   ```
   The full test needs its little test site served inside the container; from the server, the quick
   checks are enough: expect `PASS` for the token checks, initialize and tools. Then ask Claude to open
   any page.
7. **Add it to Claude** (on claude.ai in a browser):
   Settings → Connectors → Add custom connector →
   - URL: `https://YOUR-DOMAIN/mcp`
   - Advanced settings / Request headers: `Authorization` = `Bearer YOUR-MCP_TOKEN`
   - Save, then switch the connector on in a chat's tools menu.
   - Optional, if you set `ENABLE_DEVTOOLS=1`: add a second connector at `https://YOUR-DOMAIN/devtools`
     with the same header. (The Free plan allows one custom connector, so this needs a paid plan.)
8. **Install the phone app:** open `https://YOUR-DOMAIN/` in Chrome on your phone, log in with
   VIEW_USER and your password, then Chrome menu → *Add to Home screen*.

## Daily use

- In Claude (phone app is fine): "Use my Claude Browser connector to open <link> and tell me what it says."
- When a site asks for a login: phone app → *Live view*, tap the field, then send your password from
  *Type into the browser*. Claude never sees it, and the session stays saved on the server.
- Watch live in *Live view*, check *What Claude did*, and press *Pause Claude* to stop it instantly.
- Screenshots and PDFs Claude saves appear under *Files* for download.
- Optional: put `NAME=value` lines in `/data/secrets.env` inside the container
  (`docker compose exec browser sh -c 'cat > /data/secrets.env'`), then `docker compose restart browser`.
  Playwright MCP hides those values from Claude in its replies. This is a convenience, not a security boundary.

## Security notes

- The gate rejects anything without the exact token (constant-time check, 300 requests/min per IP,
  5 MB body limit even for streamed bodies). Both MCP servers and Chrome's debugging port only listen
  inside the container, and Claude's tools are blocked from opening those internal addresses.
- The app, viewer and owner controls are behind Caddy's password. Caddy adds the server token to
  `/api/` calls itself, so your phone never stores Claude's key. Use a long password.
- Web pages can contain text aimed at Claude (prompt injection). Use Pause, keep an eye on the
  activity log, and keep important accounts (bank, main email) out of this browser.
- Anyone with the token can drive this browser and every site it is logged into. Keep `.env`
  private; to rotate, change `MCP_TOKEN`, run `docker compose up -d`, and update the connector header.
- Playwright MCP includes powerful tools such as `browser_evaluate` and `browser_run_code_unsafe`.
  Claude asks before using tools; decline anything you didn't expect, or list them in `DENY_TOOLS`.
- Instagram's terms forbid automated collection without permission, and it restricts accounts it
  thinks are scraping. Use a secondary account, log in yourself, read a few posts at a time,
  never bulk-collect.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Connector says unauthorized | Header must be exactly `Authorization: Bearer <token>` with no extra spaces |
| Connector can't connect | Domain must resolve to the server; ports 80/443 open; no custom port in the URL |
| Live view is black | Chrome is restarting: wait 10 seconds and refresh, or press *Restart Chrome* |
| Claude says the browser is paused | Press *Resume Claude* in the app |
| "Type into the browser" did nothing | Tap the input field in the live view first so it has focus |
| Container keeps restarting | `docker compose logs browser`; usually not enough RAM. Lower `BROWSER_MEM_LIMIT` only if the server has less memory |
| Chrome crashes on heavy pages | Give the server more RAM, or raise `shm_size` in `docker-compose.yml` |
| Lost logins after update | Don't delete the `browser-data` volume; `docker compose down` keeps it, `down -v` deletes it |

## Phase 2 (optional): letting Claude control the phone itself

Possible, but harder and riskier, so it's kept separate. The open-source DroidRun/Mobilerun Portal app
uses Android's accessibility service to expose the screen and taps through a local API with
bearer tokens, and the `droidrun-agent` package wraps that API as an MCP server. To reach Claude it
needs one-time ADB setup from a computer and a permanent secure tunnel from the phone, and it gives an
AI full control of your main phone. Try it on a spare Android phone first.
