// Claude Browser Hub: one shared memory for every version of the browser.
//
// The phone app, the cloud Chrome that Claude drives, and the web app all read and write
// the same bookmarks, history, open tabs, downloads list, settings and a two-way "send to"
// inbox. Devices use the REST API under /hub (Bearer HUB_TOKEN). Claude gets the same data
// as extra tools on its existing connector (hub_* tools), so no second connector is needed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const LIMITS = { history: 5000, downloads: 1000, inbox: 500, bookmarks: 5000 };
const DEFAULT_SETTINGS = {
  searchEngine: 'https://www.google.com/search?q=%s',
  homePage: 'about:blank',
  adBlock: true,
  theme: 'system',
  desktopMode: false,
  textZoom: 100,
};

export function createHub(dataDir) {
  const dir = path.join(dataDir, 'hub');
  const file = path.join(dir, 'hub.json');
  fs.mkdirSync(dir, { recursive: true });
  let db = { bookmarks: [], history: [], tabs: {}, inbox: [], downloads: [], settings: { ...DEFAULT_SETTINGS }, settingsTs: new Date(0).toISOString() };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}

  let timer = null;
  function save() { // batched, atomic write
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db));
      fs.renameSync(tmp, file);
    }, 300);
  }
  const now = () => new Date().toISOString();
  const id = () => crypto.randomBytes(6).toString('hex');
  const cap = (arr, n) => { if (arr.length > n) arr.splice(0, arr.length - n); };
  const str = (v, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
  const okUrl = (u) => typeof u === 'string' && /^(https?|about|data):/i.test(u) && u.length <= 4000;

  // ---------- operations shared by the REST API and Claude's tools ----------
  const ops = {
    addBookmark({ url, title, folder, device }) {
      if (!okUrl(url)) throw new Error('a valid http(s) url is required');
      const existing = db.bookmarks.find((b) => b.url === url && !b.deleted);
      if (existing) return existing;
      const b = { id: id(), url, title: str(title, 300), folder: str(folder, 100) || 'Bookmarks', device: str(device, 60) || '?', ts: now() };
      db.bookmarks.push(b); cap(db.bookmarks, LIMITS.bookmarks); save(); return b;
    },
    deleteBookmark(bid) {
      const b = db.bookmarks.find((x) => x.id === bid);
      if (!b) throw new Error('bookmark not found');
      b.deleted = true; b.ts = now(); save(); return { ok: true }; // tombstone so other devices remove it too
    },
    addHistory(items, device) {
      for (const it of (Array.isArray(items) ? items : [items]).slice(0, 500)) {
        if (!okUrl(it?.url) || /^about:/i.test(it.url)) continue;
        const last = db.history[db.history.length - 1];
        if (last && last.url === it.url && last.device === device) { last.ts = it.ts || now(); last.title = str(it.title, 300) || last.title; continue; }
        db.history.push({ url: it.url, title: str(it.title, 300), device: str(device, 60) || '?', ts: it.ts || now() });
      }
      cap(db.history, LIMITS.history); save(); return { ok: true, count: db.history.length };
    },
    setTabs(device, tabs) {
      device = str(device, 60); if (!device) throw new Error('device name required');
      db.tabs[device] = { ts: now(), tabs: (Array.isArray(tabs) ? tabs : []).slice(0, 200).filter((t) => okUrl(t?.url)).map((t) => ({ url: t.url, title: str(t.title, 300), active: !!t.active })) };
      save(); return { ok: true };
    },
    send({ to, url, title, note, from }) {
      if (!['claude', 'phone', 'any'].includes(to)) throw new Error('to must be claude, phone or any');
      if (url && !okUrl(url)) throw new Error('invalid url');
      if (!url && !note) throw new Error('url or note required');
      const m = { id: id(), to, url: url || '', title: str(title, 300), note: str(note, 4000), from: str(from, 60) || '?', ts: now(), done: false };
      db.inbox.push(m); cap(db.inbox, LIMITS.inbox); save(); return m;
    },
    inbox(to, includeDone = false) {
      return db.inbox.filter((m) => (m.to === to || m.to === 'any') && (includeDone || !m.done)).slice(-100).reverse();
    },
    markDone(mid) {
      const m = db.inbox.find((x) => x.id === mid);
      if (!m) throw new Error('item not found');
      m.done = true; m.doneTs = now(); m.ts = m.doneTs; save(); return { ok: true };
    },
    addDownload({ url, name, size, mime, device }) {
      const d = { id: id(), url: okUrl(url) ? url : '', name: str(name, 300) || 'file', size: Number(size) || 0, mime: str(mime, 100), device: str(device, 60) || '?', ts: now() };
      db.downloads.push(d); cap(db.downloads, LIMITS.downloads); save(); return d;
    },
    setSettings(patch) {
      for (const [k, v] of Object.entries(patch || {})) {
        if (!(k in DEFAULT_SETTINGS)) continue;
        if (typeof v !== typeof DEFAULT_SETTINGS[k]) continue;
        db.settings[k] = typeof v === 'string' ? v.slice(0, 500) : v;
      }
      db.settingsTs = now(); save(); return db.settings;
    },
    search(query, where = 'all', limit = 20) {
      const q = String(query || '').toLowerCase();
      const hit = (x) => !q || (x.url + ' ' + (x.title || '')).toLowerCase().includes(q);
      const out = {};
      if (where === 'all' || where === 'bookmarks') out.bookmarks = db.bookmarks.filter((b) => !b.deleted && hit(b)).slice(-limit).reverse();
      if (where === 'all' || where === 'history') out.history = db.history.filter(hit).slice(-limit).reverse();
      if (where === 'all' || where === 'downloads') out.downloads = db.downloads.filter((d) => !q || (d.name + ' ' + d.url).toLowerCase().includes(q)).slice(-limit).reverse();
      return out;
    },
    changes(since) {
      const s = since || new Date(0).toISOString();
      return {
        now: now(),
        bookmarks: db.bookmarks.filter((b) => b.ts > s),
        history: db.history.filter((h) => h.ts > s).slice(-1000),
        tabs: Object.fromEntries(Object.entries(db.tabs).filter(([, v]) => v.ts > s)),
        inbox: db.inbox.filter((m) => m.ts > s),
        downloads: db.downloads.filter((d) => d.ts > s),
        settings: db.settings, settingsTs: db.settingsTs, // small, so always included
      };
    },
    // Called by the gate when Claude opens a page in the cloud browser, so shared history includes it.
    logClaudeVisit(url) { if (okUrl(url)) ops.addHistory([{ url }], 'claude-cloud'); },
  };

  // ---------- REST API for devices ----------
  async function rest(req, res, sub, body, send) {
    const q = new URL(req.url, 'http://x').searchParams;
    const device = str(req.headers['x-device'] || q.get('device') || '', 60) || 'web';
    const m = req.method;
    try {
      if (sub === '/changes' && m === 'GET') return send(res, 200, ops.changes(q.get('since')));
      if (sub === '/bookmarks' && m === 'POST') return send(res, 200, ops.addBookmark({ ...body, device }));
      let mm = sub.match(/^\/bookmarks\/([a-f0-9]+)$/);
      if (mm && m === 'DELETE') return send(res, 200, ops.deleteBookmark(mm[1]));
      if (sub === '/history' && m === 'POST') return send(res, 200, ops.addHistory(body.items || body, device));
      if (sub === '/tabs' && m === 'PUT') return send(res, 200, ops.setTabs(device, body.tabs));
      if (sub === '/inbox' && m === 'POST') return send(res, 200, ops.send({ ...body, from: device }));
      if (sub === '/inbox' && m === 'GET') return send(res, 200, ops.inbox(q.get('to') || 'phone', q.get('all') === '1'));
      mm = sub.match(/^\/inbox\/([a-f0-9]+)\/done$/);
      if (mm && m === 'POST') return send(res, 200, ops.markDone(mm[1]));
      if (sub === '/downloads' && m === 'POST') return send(res, 200, ops.addDownload({ ...body, device }));
      if (sub === '/settings' && m === 'GET') return send(res, 200, db.settings);
      if (sub === '/settings' && m === 'PUT') return send(res, 200, ops.setSettings(body));
      if (sub === '/search' && m === 'GET') return send(res, 200, ops.search(q.get('q'), q.get('in') || 'all', Math.min(Number(q.get('limit')) || 20, 100)));
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 400, { error: e.message });
    }
  }

  // ---------- Claude's tools ----------
  const tools = [
    { name: 'hub_inbox', description: 'List pages and notes the user sent to Claude from their phone browser ("Send to Claude"). Call this when the user says they sent you something. Items stay until marked done.', inputSchema: { type: 'object', properties: { mark_done: { type: 'boolean', description: 'Mark the returned items as handled' } } } },
    { name: 'hub_send_to_phone', description: "Send a link (and optional note) to the user's phone browser. It appears in the phone app's inbox and opens with one tap.", inputSchema: { type: 'object', properties: { url: { type: 'string' }, title: { type: 'string' }, note: { type: 'string' } }, required: ['url'] } },
    { name: 'hub_phone_tabs', description: "List the tabs currently open in the user's phone browser and other synced devices.", inputSchema: { type: 'object', properties: {} } },
    { name: 'hub_search', description: "Search the user's synced bookmarks, browsing history (phone and cloud) and downloads list.", inputSchema: { type: 'object', properties: { query: { type: 'string' }, in: { type: 'string', enum: ['all', 'bookmarks', 'history', 'downloads'] }, limit: { type: 'number' } } } },
    { name: 'hub_add_bookmark', description: "Save a bookmark that syncs to all of the user's browsers.", inputSchema: { type: 'object', properties: { url: { type: 'string' }, title: { type: 'string' }, folder: { type: 'string' } }, required: ['url'] } },
    { name: 'hub_settings', description: 'Read the shared browser settings (search engine, home page, ad blocking, theme, desktop mode, text zoom).', inputSchema: { type: 'object', properties: {} } },
  ];
  const names = new Set(tools.map((t) => t.name));
  function callTool(name, a = {}) {
    let out;
    switch (name) {
      case 'hub_inbox': out = ops.inbox('claude'); if (a.mark_done) out.forEach((m) => ops.markDone(m.id)); break;
      case 'hub_send_to_phone': out = ops.send({ to: 'phone', url: a.url, title: a.title, note: a.note, from: 'claude' }); break;
      case 'hub_phone_tabs': out = db.tabs; break;
      case 'hub_search': out = ops.search(a.query, a.in || 'all', Math.min(Number(a.limit) || 20, 100)); break;
      case 'hub_add_bookmark': out = ops.addBookmark({ url: a.url, title: a.title, folder: a.folder, device: 'claude' }); break;
      case 'hub_settings': out = db.settings; break;
      default: throw new Error('unknown hub tool');
    }
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] };
  }

  return { ops, rest, tools, names, callTool, flush: () => { if (timer) { clearTimeout(timer); timer = null; fs.writeFileSync(file, JSON.stringify(db)); } } };
}
