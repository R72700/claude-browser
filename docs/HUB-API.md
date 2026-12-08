# Hub API: shared data for every browser version

Base URL: `https://YOUR-DOMAIN/hub`

Headers on every request:
- `Authorization: Bearer <HUB_TOKEN>`
- `X-Device: <name>` (for example `pixel-8`)
- `Content-Type: application/json` on POST and PUT

`HUB_TOKEN` is separate from Claude's `MCP_TOKEN`: a lost phone can't control the cloud browser, and
Claude's key can't use the phone API. The web app reaches the same data at `/api/hub/...`, behind your password.

| Method and path | Body or query | Does |
| --- | --- | --- |
| `GET /changes?since=ISO` | | Everything changed since that time, plus the current settings. Use `now` from the reply as the next `since`. |
| `POST /bookmarks` | `{url, title, folder}` | Add a bookmark (no duplicates) |
| `DELETE /bookmarks/{id}` | | Delete it. Kept as `deleted: true` so other devices remove it too. |
| `POST /history` | `{items:[{url, title, ts}]}` | Upload history in batches (up to 500 per call; 5,000 kept) |
| `PUT /tabs` | `{tabs:[{url, title, active}]}` | Replace this device's open-tab list |
| `POST /inbox` | `{to: "claude" or "phone" or "any", url, title, note}` | Send a page or note |
| `GET /inbox?to=phone` | `&all=1` includes handled items | Read the inbox |
| `POST /inbox/{id}/done` | | Mark an item handled |
| `POST /downloads` | `{url, name, size, mime}` | Record a finished download |
| `GET /settings`, `PUT /settings` | `{searchEngine, homePage, adBlock, theme, desktopMode, textZoom}` | Shared settings; unknown keys are ignored |
| `GET /search?q=&in=all or bookmarks or history or downloads` | | Search |

## Claude's tools (same connector as the browser)

| Tool | Does |
| --- | --- |
| `hub_inbox` | Pages and notes you sent to Claude. `mark_done: true` clears them. |
| `hub_send_to_phone` | Sends a link and note to your phone app |
| `hub_phone_tabs` | What's open on your phone and other devices |
| `hub_search` | Searches synced bookmarks, history (phone and cloud) and downloads |
| `hub_add_bookmark` | Saves a bookmark to all devices |
| `hub_settings` | Reads the shared settings |

Pages Claude opens in the cloud browser are added to shared history as device `claude-cloud`.
The Pause switch blocks the hub tools too. Data lives in `/data/hub/hub.json` on the server volume.
