# Claude Browser for Android: build brief

One browser, several connected versions that share the same data:

| Version | Runs where | Who uses it | Status |
| --- | --- | --- | --- |
| **Phone app** (this brief) | On your Android phone, native | You. Smooth, no streaming lag | To build |
| **Cloud browser** | Your server, always on | Claude (MCP connector), and you through Live view | Built (v2) |
| **Web app** | Any browser | You: Pause, activity, files, type, open | Built (v2) |
| **Hub** | Your server | Shares bookmarks, history, tabs, downloads list, settings and a two-way inbox between all of them, and gives Claude `hub_*` tools | Built (v2.1), see `HUB-API.md` |

## 1. Base: fork Fulguris

- Open-source Android browser in Kotlin on Android System WebView (the Chrome engine already on the phone).
  MPL-2.0, actively released (2.x in 2026), and already builds itself with GitHub Actions.
- WebView keeps the APK small and fast, and pages render like Chrome.
- Kept from Fulguris: tabs and sessions, ad blocking, settings screens, web-app shortcuts.
- MPL-2.0 means changed Fulguris files stay MPL and their source stays public. New files can use any licence.
- Feature reference only, not copied: Clint Browser (GPL-3; advanced download manager, content blocker)
  and Clint Gecko (media capture). GPL code can't be pasted into the MPL fork.

## 2. Look and feel (the "super-app" smoothness)

- Material 3 design: edge-to-edge, dynamic colour, real dark mode, 120 Hz-friendly animations only.
- Address bar at the bottom (thumb reach) that hides on scroll. Swipe the bar left or right to switch tabs.
- Speed-dial home page from your synced bookmarks. One-tap "Send to Claude" in the bar.
- Fast startup: no splash screen, and tabs restore lazily.
- Haptics and pull-to-refresh, with no jank on long pages (hardware layers, no main-thread I/O).

## 3. Version 1 features (UC/Soul-style)

| Feature | How |
| --- | --- |
| Download manager | OkHttp with multi-part range requests. Pause, resume and retry. Runs as a foreground service with a progress notification. Files are sorted into Video, Images, Docs and Apps. Each finished file is reported to the hub. |
| Media detector | Watches page requests (`shouldInterceptRequest`) and `<video>`/`<audio>` sources. A badge in the bar lists the media files found, with one tap to download. Version 1: direct files (mp4, webm, mp3...). Version 2: HLS (`.m3u8`) stitching. |
| Video tools | Floating mini-player (Android Picture-in-Picture), speed 0.5–3x, fullscreen gestures (seek, volume, brightness), background audio. |
| Image grabber | A script lists every image on the page (`img`, `srcset`, CSS backgrounds) in a grid. Select and save at full size. |
| Ad and tracker blocker | Fulguris's blocker plus EasyList and StevenBlack lists, updated weekly, with a per-site switch. |
| Reader and data saver | Reader view, text zoom, and "lite mode" (no autoplay, lighter images). |

Sites' own rules still apply. YouTube, Instagram and others forbid downloading through anything
but their apps. The app saves files the page delivers, and you decide what to keep.

## 4. Connection to the other versions

- **Setup:** the web app shows a QR code holding the server address and `HUB_TOKEN`. Scan it in the phone
  app (Settings → Connect to Claude Browser).
- **Sync:** pull `/hub/changes?since=` when the app opens and every 5 minutes. Push tabs, history (in
  batches), bookmarks, downloads and settings as they change. Works offline: changes queue and send later.
- **Send to Claude:** a bar button and the Android Share menu. The page lands in Claude's
  `hub_inbox`. Tell Claude "check what I sent you".
- **From Claude:** Claude's `hub_send_to_phone` arrives as a notification. Tap it to open the page.
- **Optional later:** full MCP control of the phone browser. It needs an always-on secure tunnel and
  more battery, so it is left out of version 1.

## 5. Build pipeline

- GitHub repository (your fork) with a GitHub Actions workflow that builds a signed APK on every push.
- You install the APK from the GitHub release page (Android asks you to allow installing from Chrome once).
- Release signing key stored as a GitHub secret. Updates install over the old version.

## 6. What's needed to start

1. Connect GitHub to Claude (claude.ai → Settings → Connectors → GitHub).
2. Create an empty repository, for example `claude-browser-android`, and allow Claude to access it.
3. Claude forks Fulguris into it, adds the features in phases, and fixes build errors from the
   Actions logs until the APK builds. Then you test on the phone and send feedback.

## Phases

| Phase | Contents |
| --- | --- |
| A | Fork, rebrand, new bottom-bar UI, hub connection (QR), sync, Send to Claude |
| B | Download manager, media detector, image grabber |
| C | Video tools (mini-player, speed, gestures), blocker lists, reader and lite mode |
| D | Polish, performance pass, optional phone-control MCP |
