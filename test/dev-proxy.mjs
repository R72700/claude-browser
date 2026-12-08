// Local stand-in for Caddy, for testing the phone app without a domain:
// serves app/ and forwards /api/* to the gate's /admin/* with the token added.
// Usage: MCP_TOKEN=... node test/dev-proxy.mjs   then open http://127.0.0.1:8090
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const APP = path.resolve(import.meta.dirname, '../app'); const TOKEN = process.env.MCP_TOKEN;
const types = { '.html':'text/html', '.js':'text/javascript', '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json' };
http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) {
    const up = http.request({ host:'127.0.0.1', port:8080, method:req.method, path:'/admin/' + req.url.slice(5), headers:{ ...req.headers, authorization:'Bearer ' + TOKEN } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on('error', () => { res.writeHead(502); res.end(); }); return req.pipe(up);
  }
  const p = path.join(APP, path.normalize(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!p.startsWith(APP) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
}).listen(8090, '127.0.0.1', () => console.log('app on http://127.0.0.1:8090'));
