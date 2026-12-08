// Claude Browser gate v2: the only door into the container.
//
//   /healthz                 -> 200 "ok" (health checks)
//   /mcp, /sse, /messages    -> Playwright MCP (main browser tools)       needs Bearer MCP_TOKEN
//   /devtools                -> Chrome DevTools MCP (optional extras)       needs Bearer MCP_TOKEN
//   /admin/...               -> owner controls used by the phone app        needs Bearer MCP_TOKEN
//                               (Caddy adds the token after your viewer password is checked)
//   anything else            -> 404
//
// Neither MCP server has a login of its own, so both listen on 127.0.0.1 only and every
// outside request passes through this file. The gate also keeps an activity log of every
// tool call, enforces the owner's Pause switch and an optional tool block-list, and gives
// the phone app a few direct browser controls (type text, press keys, open a URL, screenshot).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createHub } from './hub.mjs';
import { createResearch } from './research.mjs';

const env = process.env;
const PORT = Number(env.GATE_PORT || 8080);
const PW = { host: '127.0.0.1', port: Number(env.MCP_UPSTREAM_PORT || 8931) };
const DT = { host: '127.0.0.1', port: Number(env.DEVTOOLS_UPSTREAM_PORT || 8932) };
const CDP = env.CDP_URL || 'http://127.0.0.1:9222';
const DATA = env.DATA_DIR || '/data';
const TOKEN = env.MCP_TOKEN || '';
const HUB_TOKEN = env.HUB_TOKEN || '';
const MAX_BODY = 5 * 1024 * 1024;
const RATE = Number(env.RATE_LIMIT_PER_MIN || 300);
const DENY = new Set((env.DENY_TOOLS || '').split(',').map((s) => s.trim()).filter(Boolean));
const DEVTOOLS_ON = /^(1|true|yes)$/i.test(env.ENABLE_DEVTOOLS || '');
const FILE_DIRS = { output: path.join(DATA, 'output'), downloads: path.join(DATA, 'downloads') };
const LOG_DIR = path.join(DATA, 'logs');
const PAUSE_FILE = path.join(DATA, 'state', 'paused');
const STARTED = Date.now();

if (TOKEN.length < 32) {
  console.error('MCP_TOKEN must be set and at least 32 characters long. Generate one with: openssl rand -hex 32');
  process.exit(1);
}
if (HUB_TOKEN && (HUB_TOKEN.length < 32 || HUB_TOKEN === TOKEN)) {
  console.error('HUB_TOKEN must be at least 32 characters and different from MCP_TOKEN.');
  process.exit(1);
}
const hub = createHub(DATA);
const research = createResearch();
const EXTRA_TOOLS = () => [...research.tools, ...hub.tools];
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { hub.flush(); process.exit(0); });
for (const d of [LOG_DIR, path.dirname(PAUSE_FILE), ...Object.values(FILE_DIRS)]) fs.mkdirSync(d, { recursive: true });

// ---------- auth ----------
const sha = (t) => crypto.createHash('sha256').update(t).digest();
const tokenHash = sha(TOKEN);
const hubHash = HUB_TOKEN ? sha(HUB_TOKEN) : null;
function bearerMatches(header, hash) {
  if (!hash || typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return crypto.timingSafeEqual(sha(header.slice(7).trim()), hash); // constant-time
}
const tokenOk = (h) => bearerMatches(h, tokenHash);

// ---------- rate limit (per client IP, sliding minute) ----------
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const rec = hits.get(ip);
  if (!rec || now - rec.t > 60_000) { hits.set(ip, { n: 1, t: now }); return false; }
  rec.n += 1;
  return rec.n > RATE;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (now - v.t > 60_000) hits.delete(k); }, 60_000).unref();

function clientIp(req) {
  // Caddy appends the real client address last; earlier entries could be forged by the client.
  const xff = (req.headers['x-forwarded-for'] || '').toString().split(',').map((s) => s.trim()).filter(Boolean);
  return xff.length ? xff[xff.length - 1] : (req.socket.remoteAddress || '');
}

// ---------- helpers ----------
function send(res, code, body, type = 'text/plain; charset=utf-8') {
  if (res.headersSent) return res.end();
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': typeof body === 'string' ? type : 'application/json', 'cache-control': 'no-store', ...(code === 413 ? { connection: 'close' } : {}) });
  res.end(payload);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { // stop keeping data; drain the rest so the 413 reply can be delivered
        if (!req.tooLarge) { req.tooLarge = true; chunks.length = 0; reject(Object.assign(new Error('too large'), { code: 413 })); }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const isPaused = () => fs.existsSync(PAUSE_FILE);

// ---------- activity log ----------
const recent = [];
const logFile = () => path.join(LOG_DIR, `activity-${new Date().toISOString().slice(0, 10)}.jsonl`);
function summarize(tool, args = {}) {
  // Keep what helps you follow along; never store typed text or code verbatim.
  const out = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (['text', 'value', 'code', 'function', 'script', 'fields', 'values'].includes(k)) {
      out[k] = `<${typeof v === 'string' ? v.length + ' chars' : 'hidden'}>`;
    } else if (typeof v === 'string') out[k] = v.length > 200 ? v.slice(0, 200) + '…' : v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}
function record(entry) {
  const e = { ts: new Date().toISOString(), ...entry };
  recent.push(e); if (recent.length > 300) recent.shift();
  fs.appendFile(logFile(), JSON.stringify(e) + '\n', () => {});
}
// Delete activity logs older than 30 days.
setInterval(() => {
  for (const f of fs.readdirSync(LOG_DIR)) {
    const p = path.join(LOG_DIR, f);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 30 * 864e5) fs.unlinkSync(p); } catch {}
  }
}, 6 * 3600e3).unref();

function rpcError(res, id, message) {
  send(res, 200, { jsonrpc: '2.0', id: id ?? null, error: { code: -32000, message } });
}

// ---------- MCP proxy ----------
async function proxyMcp(req, res, upstream, server, ip) {
  let body = Buffer.alloc(0);
  let listReq = false;
  if (req.method === 'POST') {
    try { body = await readBody(req); } catch (e) { return send(res, e.code === 413 ? 413 : 400, 'bad request'); }
    let msgs = [];
    try { const j = JSON.parse(body.toString('utf8')); msgs = Array.isArray(j) ? j : [j]; } catch {}
    if (server === 'playwright' && msgs.length === 1 && msgs[0]?.method === 'tools/list') listReq = true;
    for (const m of msgs) {
      if (m && m.method === 'tools/call') {
        const tool = m.params?.name || '?';
        if (isPaused()) { record({ server, tool, ip, result: 'blocked: paused' }); return rpcError(res, m.id, 'The owner has paused Claude Browser. Ask them to press Resume in the Claude Browser app.'); }
        if (DENY.has(tool)) { record({ server, tool, ip, result: 'blocked: denied tool' }); return rpcError(res, m.id, `The tool ${tool} is switched off on this server.`); }
        record({ server, tool, ip, args: summarize(tool, m.params?.arguments) });
        if (server === 'playwright' && research.names.has(tool)) {
          try { return send(res, 200, { jsonrpc: '2.0', id: m.id, result: await research.callTool(tool, m.params?.arguments || {}) }); }
          catch (e) { return send(res, 200, { jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } }); }
        }
        if (server === 'playwright' && hub.names.has(tool)) {
          try { return send(res, 200, { jsonrpc: '2.0', id: m.id, result: hub.callTool(tool, m.params?.arguments || {}) }); }
          catch (e) { return send(res, 200, { jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } }); }
        }
        if (tool === 'browser_navigate') hub.ops.logClaudeVisit(m.params?.arguments?.url);
        if (tool === 'web_read_many') for (const u of m.params?.arguments?.urls || []) hub.ops.logClaudeVisit(u);
      } else if (m && m.method === 'initialize') {
        record({ server, tool: 'connect', ip, args: { client: m.params?.clientInfo?.name || '?' } });
      }
    }
  }
  // Host is rewritten to loopback so each server's own DNS-rebinding check stays on;
  // the bearer token never reaches the browser side.
  const headers = { ...req.headers, host: `${upstream.host}:${upstream.port}` };
  delete headers['authorization'];
  if (body.length) { headers['content-length'] = String(body.length); delete headers['transfer-encoding']; }
  const up = http.request({ ...upstream, method: req.method, path: req.url, headers }, (upRes) => {
    if (listReq && upRes.statusCode === 200) {
      // Add the shared-hub tools to Claude's tool list, so one connector carries both.
      const chunks = [];
      upRes.on('data', (c) => chunks.push(c));
      upRes.on('end', () => {
        let text = Buffer.concat(chunks).toString('utf8');
        const add = (j) => { if (j?.result?.tools) j.result.tools.push(...EXTRA_TOOLS()); return j; };
        try {
          if ((upRes.headers['content-type'] || '').includes('text/event-stream')) {
            text = text.replace(/^data: (.*)$/m, (_, d) => 'data: ' + JSON.stringify(add(JSON.parse(d))));
          } else text = JSON.stringify(add(JSON.parse(text)));
        } catch (e) { console.error('[gate] could not add hub tools:', e.message); }
        const h = { ...upRes.headers }; delete h['content-length']; delete h['transfer-encoding'];
        res.writeHead(200, h); res.end(text);
      });
      return;
    }
    res.writeHead(upRes.statusCode || 502, upRes.headers);
    upRes.pipe(res); // streams Server-Sent Events as they arrive
  });
  up.on('error', (e) => {
    console.error(`[gate] ${server} upstream error:`, e.message);
    if (!res.headersSent) send(res, 502, `${server} server not reachable`); else res.end();
  });
  res.on('close', () => { if (!res.writableEnded) up.destroy(); });
  if (req.method === 'POST') up.end(body); else req.pipe(up);
}

// ---------- Chrome DevTools Protocol (for the owner's direct controls) ----------
async function cdpJson(p) {
  const r = await fetch(CDP + p, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`CDP ${p}: ${r.status}`);
  return r.json();
}
async function pages() {
  const list = await cdpJson('/json/list');
  return list.filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
}
// Run CDP commands on the front tab (Chrome lists the most recently active tab first).
async function onFrontTab(fn) {
  const [tab] = await pages();
  if (!tab) throw new Error('no open tab');
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let n = 0; const waiting = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (waiting.has(m.id)) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); } };
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('CDP connection failed')); });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++n; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (waiting.delete(id)) reject(new Error(method + ' timed out')); }, 15000);
  });
  try { return await fn(call, tab); } finally { ws.close(); }
}
const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
};

// ---------- owner API ----------
async function admin(req, res, sub, ip) {
  const json = async () => { try { return JSON.parse((await readBody(req)).toString() || '{}'); } catch { return {}; } };
  try {
    if (sub === '/status' && req.method === 'GET') {
      let chrome = false, tabs = [], version = null, extensions = [];
      try {
        version = (await cdpJson('/json/version')).Browser; tabs = (await pages()).map((t) => ({ title: t.title, url: t.url })); chrome = true;
        extensions = [...new Set((await cdpJson('/json/list')).map((t) => (t.url.match(/^chrome-extension:\/\/([a-p]{32})/) || [])[1]).filter(Boolean))];
      } catch {}
      const ping = (u) => new Promise((ok) => { const r = http.get({ ...u, path: '/', timeout: 2000 }, (x) => { x.resume(); ok(true); }); r.on('error', () => ok(false)); r.on('timeout', () => { r.destroy(); ok(false); }); });
      return send(res, 200, { paused: isPaused(), chrome, version, tabs, extensions, playwright: await ping(PW), devtools: DEVTOOLS_ON ? await ping(DT) : null, denied: [...DENY], uptimeSec: Math.round((Date.now() - STARTED) / 1000) });
    }
    if (sub === '/activity' && req.method === 'GET') return send(res, 200, recent.slice(-100).reverse());
    if (sub === '/pause' && req.method === 'POST') { fs.writeFileSync(PAUSE_FILE, new Date().toISOString()); record({ server: 'owner', tool: 'pause', ip }); return send(res, 200, { paused: true }); }
    if (sub === '/resume' && req.method === 'POST') { fs.rmSync(PAUSE_FILE, { force: true }); record({ server: 'owner', tool: 'resume', ip }); return send(res, 200, { paused: false }); }
    if (sub === '/type' && req.method === 'POST') {
      const { text } = await json();
      if (typeof text !== 'string' || !text.length || text.length > 5000) return send(res, 400, { error: 'text required (max 5000 chars)' });
      await onFrontTab((call) => call('Input.insertText', { text }));
      record({ server: 'owner', tool: 'type', ip, args: { text: `<${text.length} chars>` } });
      return send(res, 200, { ok: true });
    }
    if (sub === '/key' && req.method === 'POST') {
      const { key } = await json(); const k = KEYS[key];
      if (!k) return send(res, 400, { error: 'unknown key', allowed: Object.keys(KEYS) });
      await onFrontTab(async (call) => {
        await call('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: k.keyCode, key: k.key, code: k.code, ...(k.text ? { text: k.text } : {}) });
        await call('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: k.keyCode, key: k.key, code: k.code });
      });
      return send(res, 200, { ok: true });
    }
    if (sub === '/open' && req.method === 'POST') {
      let { url } = await json();
      if (typeof url !== 'string' || !url.trim()) return send(res, 400, { error: 'url required' });
      url = url.trim(); if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      if (!/^https?:\/\//i.test(url)) return send(res, 400, { error: 'only http(s) addresses' });
      await onFrontTab((call) => call('Page.navigate', { url }));
      record({ server: 'owner', tool: 'open', ip, args: { url } });
      return send(res, 200, { ok: true });
    }
    if (sub === '/screenshot' && req.method === 'GET') {
      const r = await onFrontTab((call) => call('Page.captureScreenshot', { format: 'jpeg', quality: 70 }));
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-store' });
      return res.end(Buffer.from(r.data, 'base64'));
    }
    if (sub === '/restart-browser' && req.method === 'POST') {
      // Closing Chrome makes the supervisor start a fresh one with the same saved profile.
      const v = await cdpJson('/json/version');
      const ws = new WebSocket(v.webSocketDebuggerUrl);
      await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('CDP connection failed')); });
      ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
      setTimeout(() => ws.close(), 500);
      record({ server: 'owner', tool: 'restart-browser', ip });
      return send(res, 200, { ok: true });
    }
    if (sub === '/files' && req.method === 'GET') {
      const out = [];
      for (const [dir, abs] of Object.entries(FILE_DIRS)) {
        for (const f of fs.readdirSync(abs, { withFileTypes: true })) {
          if (!f.isFile()) continue;
          // Skip Playwright's internal page snapshots and console logs unless asked for everything.
          if (dir === 'output' && /\.(ya?ml|log|md)$/i.test(f.name) && !/[?&]all=1/.test(req.url)) continue;
          const st = fs.statSync(path.join(abs, f.name));
          out.push({ dir, name: f.name, size: st.size, mtime: st.mtime.toISOString() });
        }
      }
      out.sort((a, b) => b.mtime.localeCompare(a.mtime));
      return send(res, 200, out.slice(0, 200));
    }
    if (sub.startsWith('/hub/')) return hub.rest(req, res, sub.slice(4), ['POST', 'PUT'].includes(req.method) ? await json() : {}, send);
    const m = sub.match(/^\/files\/(output|downloads)\/([^/]+)$/);
    if (m && req.method === 'GET') {
      const name = decodeURIComponent(m[2]);
      if (name !== path.basename(name) || name.startsWith('.')) return send(res, 400, 'bad name');
      const abs = path.join(FILE_DIRS[m[1]], name);
      if (!fs.existsSync(abs)) return send(res, 404, 'not found');
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${name.replace(/"/g, '')}"` });
      return fs.createReadStream(abs).pipe(res);
    }
    return send(res, 404, 'not found');
  } catch (e) {
    console.error('[gate] admin error:', e.message);
    return send(res, 502, { error: e.message });
  }
}

// ---------- router ----------
const server = http.createServer((req, res) => {
  const p = (req.url || '/').split('?')[0];
  const ip = clientIp(req);
  if (p === '/healthz') return send(res, 200, 'ok');

  const isPw = p === '/mcp' || p.startsWith('/mcp/') || p === '/sse' || p.startsWith('/sse/') || p === '/messages';
  const isDt = p === '/devtools' || p.startsWith('/devtools/');
  const isAdmin = p.startsWith('/admin/');
  const isHub = p.startsWith('/hub/');
  if (!isPw && !isDt && !isAdmin && !isHub) return send(res, 404, 'not found');
  if (limited(ip)) return send(res, 429, 'too many requests');
  if (isHub) { // device sync API for the phone app and other browser versions
    if (!hubHash) return send(res, 404, 'sync is off (set HUB_TOKEN)');
    if (!bearerMatches(req.headers['authorization'], hubHash)) { res.setHeader('WWW-Authenticate', 'Bearer'); return send(res, 401, 'unauthorized'); }
    return (async () => {
      let body = {};
      if (['POST', 'PUT'].includes(req.method)) {
        try { body = JSON.parse((await readBody(req)).toString() || '{}'); } catch (e) { return send(res, e.code === 413 ? 413 : 400, { error: 'bad json' }); }
      }
      return hub.rest(req, res, p.slice(4), body, send);
    })();
  }
  if (!tokenOk(req.headers['authorization'])) {
    console.warn(`[gate] 401 from ${ip} ${req.method} ${p}`);
    res.setHeader('WWW-Authenticate', 'Bearer');
    return send(res, 401, 'unauthorized');
  }
  if (Number(req.headers['content-length'] || 0) > MAX_BODY) return send(res, 413, 'request too large');

  if (isAdmin) return admin(req, res, p.slice('/admin'.length), ip);
  if (isDt) {
    if (!DEVTOOLS_ON) return send(res, 404, 'Chrome DevTools tools are switched off (set ENABLE_DEVTOOLS=1)');
    return proxyMcp(req, res, DT, 'devtools', ip);
  }
  return proxyMcp(req, res, PW, 'playwright', ip);
});
server.requestTimeout = 0; // SSE streams stay open
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[gate] :${PORT} -> playwright ${PW.port}${DEVTOOLS_ON ? `, devtools ${DT.port}` : ''}; ${DENY.size} tools blocked`);
});
