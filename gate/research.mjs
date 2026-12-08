// Research tools for Claude, run straight on the shared Chrome through the DevTools protocol.
//
//   web_read_many   open up to 10 pages in parallel background tabs, return clean readable text
//   page_media      list the videos, audio, captions and large images on a page (with URLs)
//   page_transcript get the captions of a YouTube video as text (best effort)
//   page_clean      remove cookie banners, sign-up pop-ups and scroll locks from the front tab
//
// They add to Playwright MCP's step-by-step tools: one call reads many pages, so research is
// much faster. Pages load in the logged-in profile, so sites the owner signed in to (Instagram,
// for example) show their real content. Pacing per site is built in; nothing here hides
// automation or solves CAPTCHAs.

const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
const MAX_URLS = 10;
const PARALLEL = 4;
// Sites that throttle quickly get a pause between page opens (milliseconds).
const SLOW_SITES = { 'instagram.com': 4000, 'facebook.com': 4000, 'x.com': 3000, 'twitter.com': 3000, 'linkedin.com': 4000, 'tiktok.com': 3000, 'reddit.com': 1500 };
const lastOpen = new Map();

class Cdp {
  static async open(wsUrl) {
    const c = new Cdp(); c.ws = new WebSocket(wsUrl); c.n = 0; c.wait = new Map();
    c.ws.onmessage = (ev) => { const m = JSON.parse(ev.data); const w = c.wait.get(m.id); if (w) { c.wait.delete(m.id); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); } };
    await new Promise((ok, bad) => { c.ws.onopen = ok; c.ws.onerror = () => bad(new Error('CDP connection failed')); });
    return c;
  }
  call(method, params = {}, timeout = 20000) {
    return new Promise((res, rej) => {
      const id = ++this.n; this.wait.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.wait.delete(id)) rej(new Error(method + ' timed out')); }, timeout);
    });
  }
  async eval(expression, timeout = 20000) {
    const r = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'page script failed');
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}
const json = async (p) => (await fetch(CDP + p, { signal: AbortSignal.timeout(5000) })).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

// Runs in the page: removes cookie banners, consent walls, sign-up nags and scroll locks.
export const CLEAN_SCRIPT = `(() => {
  let removed = 0;
  const sel = ['#onetrust-banner-sdk','#onetrust-consent-sdk','#CybotCookiebotDialog','.cc-window','.cookie-banner','#cookie-banner',
    '[id*="cookie-consent" i]','[class*="cookie-consent" i]','[id*="gdpr" i]','[class*="consent-banner" i]','.fc-consent-root',
    '#sp_message_container','[id^="sp_message_container"]','.tp-modal','.tp-backdrop','[aria-label*="cookie" i][role="dialog"]'];
  for (const s of sel) document.querySelectorAll(s).forEach((e) => { e.remove(); removed++; });
  const vw = innerWidth, vh = innerHeight;
  for (const e of document.querySelectorAll('body *')) {
    const st = getComputedStyle(e);
    if ((st.position === 'fixed' || st.position === 'sticky') && Number(st.zIndex) >= 100) {
      const r = e.getBoundingClientRect();
      const big = r.width * r.height > vw * vh * 0.3;
      const txt = (e.innerText || '').toLowerCase();
      if (big || /cookie|consent|subscribe|sign up|log in to|newsletter|accept all/.test(txt)) {
        if (!e.querySelector('video') && !/^(header|nav)$/i.test(e.tagName)) { e.remove(); removed++; }
      }
    }
  }
  for (const el of [document.documentElement, document.body]) if (el) { el.style.setProperty('overflow', 'auto', 'important'); el.style.setProperty('position', 'static', 'important'); }
  document.body && document.body.classList.remove('modal-open', 'no-scroll', 'noscroll');
  return removed;
})()`;

// Runs in the page: readable text and key facts.
const READ_SCRIPT = (maxChars) => `(() => {
  const meta = (s) => document.querySelector(s)?.getAttribute('content') || '';
  const root = document.querySelector('article') || document.querySelector('main, [role=main]') || document.body;
  let text = (root?.innerText || '').replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  const full = text.length;
  if (text.length > ${maxChars}) text = text.slice(0, ${maxChars}) + '\\n…[cut, ' + full + ' chars in total]';
  return {
    url: location.href, title: document.title,
    description: meta('meta[name=description]') || meta('meta[property="og:description"]'),
    author: meta('meta[name=author]') || meta('meta[property="article:author"]'),
    published: meta('meta[property="article:published_time"]') || document.querySelector('time[datetime]')?.getAttribute('datetime') || '',
    image: meta('meta[property="og:image"]'),
    loginWall: /log in|sign in|login/i.test(document.title) || !!document.querySelector('input[type=password]'),
    text,
  };
})()`;

const MEDIA_SCRIPT = `(() => {
  const abs = (u) => { try { return new URL(u, location.href).href; } catch { return u; } };
  const meta = (s) => document.querySelector(s)?.getAttribute('content') || '';
  const videos = [...document.querySelectorAll('video')].map((v) => ({
    src: v.currentSrc || v.src || '', sources: [...v.querySelectorAll('source')].map((s) => abs(s.src)),
    poster: v.poster || '', duration: isFinite(v.duration) ? Math.round(v.duration) : null,
    tracks: [...v.querySelectorAll('track')].map((t) => ({ label: t.label, lang: t.srclang, src: abs(t.src) })) }));
  const audio = [...document.querySelectorAll('audio')].map((a) => a.currentSrc || a.src).filter(Boolean);
  const images = [...document.images].filter((i) => i.naturalWidth >= 300 && i.naturalHeight >= 200)
    .map((i) => ({ src: i.currentSrc || i.src, alt: (i.alt || '').slice(0, 200), w: i.naturalWidth, h: i.naturalHeight })).slice(0, 60);
  const files = [...new Set(performance.getEntriesByType('resource').map((r) => r.name)
    .filter((u) => /\\.(mp4|webm|m3u8|mpd|mp3|m4a|ogg|wav)(\\?|$)/i.test(u)))].slice(0, 40);
  return { url: location.href, title: document.title, ogVideo: meta('meta[property="og:video"]') || meta('meta[property="og:video:url"]'),
    videos, audio, mediaRequests: files, images };
})()`;

const YT_TRANSCRIPT_SCRIPT = (lang) => `(async () => {
  const pr = window.ytInitialPlayerResponse || (window.ytplayer && window.ytplayer.config && JSON.parse(window.ytplayer.config.args.player_response || '{}'));
  const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  if (!tracks.length) return { error: 'This video has no captions available.' };
  const t = tracks.find((x) => x.languageCode === ${JSON.stringify(lang)}) || tracks.find((x) => x.languageCode?.startsWith('en')) || tracks[0];
  const r = await fetch(t.baseUrl + '&fmt=json3', { credentials: 'include' });
  const body = await r.text();
  if (!body) return { error: 'YouTube returned empty captions; open the transcript panel on the page instead.', languages: tracks.map((x) => x.languageCode) };
  const j = JSON.parse(body);
  const lines = (j.events || []).filter((e) => e.segs).map((e) => {
    const s = Math.floor((e.tStartMs || 0) / 1000);
    return '[' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + '] ' + e.segs.map((x) => x.utf8).join('').replace(/\\n/g, ' ');
  });
  return { title: pr?.videoDetails?.title, author: pr?.videoDetails?.author, language: t.languageCode,
    languages: tracks.map((x) => x.languageCode), transcript: lines.join('\\n') };
})()`;

async function frontTab() {
  const list = (await json('/json/list')).filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!list.length) throw new Error('no open tab');
  return list[0];
}
async function onPage(target, fn) {
  const c = await Cdp.open(target.webSocketDebuggerUrl);
  try { return await fn(c); } finally { c.close(); }
}

async function waitLoaded(c, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if ((await c.eval('document.readyState', 3000)) === 'complete') break; } catch {}
    await sleep(400);
  }
  await sleep(1200); // let late content (feeds, comments) render
}

async function paceFor(url) {
  const h = hostOf(url);
  const key = Object.keys(SLOW_SITES).find((s) => h === s || h.endsWith('.' + s));
  if (!key) return;
  const gap = SLOW_SITES[key];
  const last = lastOpen.get(key) || 0;
  const wait = last + gap - Date.now();
  lastOpen.set(key, Math.max(Date.now(), last + gap));
  if (wait > 0) await sleep(wait);
}

async function readOne(browser, url, maxChars, timeoutMs) {
  await paceFor(url);
  const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank', background: true });
  try {
    const t = (await json('/json/list')).find((x) => x.id === targetId);
    return await onPage(t, async (c) => {
      await c.call('Page.enable');
      await c.call('Page.navigate', { url }, timeoutMs);
      await waitLoaded(c, timeoutMs);
      await c.eval(CLEAN_SCRIPT).catch(() => {});
      await c.eval('window.scrollTo(0, document.body.scrollHeight / 2)').catch(() => {});
      await sleep(500);
      return await c.eval(READ_SCRIPT(maxChars));
    });
  } catch (e) {
    return { url, error: e.message };
  } finally {
    browser.call('Target.closeTarget', { targetId }).catch(() => {});
  }
}

export function createResearch() {
  const tools = [
    { name: 'web_read_many', description: 'Open up to 10 web pages at once in background tabs of the logged-in browser and return each page\'s clean readable text (title, description, author, date, main text). Much faster than opening pages one by one. Cookie banners and pop-ups are removed first. Sites like Instagram are paced automatically. Use for research across several sources.', inputSchema: { type: 'object', properties: { urls: { type: 'array', items: { type: 'string' }, maxItems: MAX_URLS }, max_chars: { type: 'number', description: 'Text per page, default 6000, max 30000' }, timeout_sec: { type: 'number', description: 'Per page, default 30' } }, required: ['urls'] } },
    { name: 'page_media', description: 'List the videos, audio files, caption tracks, media requests and large images on a page, with their URLs. Give a url to open it first, or leave it out to use the current front tab.', inputSchema: { type: 'object', properties: { url: { type: 'string' } } } },
    { name: 'page_transcript', description: 'Get the captions of a YouTube video as timestamped text, so a video can be researched without watching it. Best effort: some videos have no captions.', inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'YouTube video URL' }, lang: { type: 'string', description: 'Caption language code, default en' } }, required: ['url'] } },
    { name: 'page_clean', description: 'Remove cookie banners, consent walls, sign-up pop-ups and scroll locks from the current front tab.', inputSchema: { type: 'object', properties: {} } },
  ];
  const names = new Set(tools.map((t) => t.name));
  const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }] });

  async function withTempPage(url, fn) {
    const v = await json('/json/version');
    const browser = await Cdp.open(v.webSocketDebuggerUrl);
    try {
      await paceFor(url);
      const { targetId } = await browser.call('Target.createTarget', { url: 'about:blank', background: true });
      try {
        const t = (await json('/json/list')).find((x) => x.id === targetId);
        return await onPage(t, async (c) => { await c.call('Page.navigate', { url }, 40000); await waitLoaded(c, 30000); return fn(c); });
      } finally { browser.call('Target.closeTarget', { targetId }).catch(() => {}); }
    } finally { setTimeout(() => browser.close(), 300); }
  }

  async function callTool(name, a = {}) {
    if (name === 'web_read_many') {
      const urls = (Array.isArray(a.urls) ? a.urls : []).filter((u) => /^https?:\/\//i.test(u)).slice(0, MAX_URLS);
      if (!urls.length) throw new Error('give 1 to 10 http(s) urls');
      const maxChars = Math.min(Math.max(Number(a.max_chars) || 6000, 500), 30000);
      const timeoutMs = Math.min(Math.max(Number(a.timeout_sec) || 30, 5), 90) * 1000;
      const v = await json('/json/version');
      const browser = await Cdp.open(v.webSocketDebuggerUrl);
      try {
        const out = new Array(urls.length); let next = 0;
        await Promise.all(Array.from({ length: Math.min(PARALLEL, urls.length) }, async () => {
          while (next < urls.length) { const i = next++; out[i] = await readOne(browser, urls[i], maxChars, timeoutMs); }
        }));
        return text(out);
      } finally { setTimeout(() => browser.close(), 300); }
    }
    if (name === 'page_media') {
      if (a.url) { if (!/^https?:\/\//i.test(a.url)) throw new Error('url must be http(s)'); return text(await withTempPage(a.url, (c) => c.eval(MEDIA_SCRIPT))); }
      return text(await onPage(await frontTab(), (c) => c.eval(MEDIA_SCRIPT)));
    }
    if (name === 'page_transcript') {
      if (!/^https?:\/\/([a-z0-9-]+\.)?(youtube\.com|youtu\.be)\//i.test(a.url || '')) throw new Error('give a YouTube video url');
      return text(await withTempPage(a.url, (c) => c.eval(YT_TRANSCRIPT_SCRIPT(a.lang || 'en'), 30000)));
    }
    if (name === 'page_clean') return text({ removed: await onPage(await frontTab(), (c) => c.eval(CLEAN_SCRIPT)) });
    throw new Error('unknown research tool');
  }
  return { tools, names, callTool };
}
