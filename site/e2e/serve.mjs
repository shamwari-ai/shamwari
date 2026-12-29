// A static file server for dist-e2e/, standing in for Workers static assets
// (directory index, correct content types, service workers allowed on /chat/).
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const port = Number(process.argv[2] ?? 4322);
const root = new URL(`../${process.argv[3] ?? 'dist-e2e'}/`, import.meta.url).pathname;
const stubAuth = process.argv.includes('--stub-auth');
// --gate: stand in for the Worker's gate (worker/gate.ts). Everything under /chat/ except the short public list needs the
// session cookie, and a REAL BROWSER decides whether the cookie is sent (its Path is /), which is the point: a gated
// file outside the cookie's Path never loads.
const gated = process.argv.includes('--gate');
const PUBLIC = /^\/chat\/(disclaimer\/?|manifest\.webmanifest|sw\.js|icons\/[\w.-]+\.png|_astro\/[\w.-]+\.css)$/;

// A STAND-IN for the chat session Worker (docs/chat-signin.md), which is a design,
// not code. It speaks only the three calls the page makes and keeps its state in
// memory; the tests steer it through POST /__stub/auth and read it back with GET.
const stub = { session: false, tokens: [], tokenCalls: 0, logoutCalls: 0, tokenStatus: null, tokenDelayMs: 0, logoutDelayMs: 0, person: null, devices: [], devicesStatus: null };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};
async function stubRoute(req, res, path) {
  if (path === '/__stub/auth') {
    if (req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      Object.assign(stub, { tokenCalls: 0, logoutCalls: 0, tokenStatus: null, tokens: [], session: false, tokenDelayMs: 0, logoutDelayMs: 0, person: null, devices: [], devicesStatus: null }, JSON.parse(raw || '{}'));
    }
    return json(res, 200, { tokenCalls: stub.tokenCalls, logoutCalls: stub.logoutCalls, session: stub.session });
  }
  if (path === '/auth/login') {
    stub.session = true;
    // Like the real Worker: the sign-in is at the root and the session cookie is Path=/; it lands on the app.
    res.writeHead(302, { Location: '/chat/', 'Set-Cookie': 'stub_session=1; Path=/; HttpOnly; SameSite=Lax' });
    return res.end();
  }
  if (path === '/auth/token' || path === '/lite/auth/token') {
    stub.tokenCalls += 1;
    if (stub.tokenDelayMs) await sleep(stub.tokenDelayMs); // a slow link to the Worker
    if (stub.tokenStatus) return json(res, stub.tokenStatus, { error: 'session_ended' });
    // The session is a flag here, not a real cookie check: what is under test is the page, not the Worker.
    if (!stub.session) return json(res, 401, { error: 'no_session' });
    const token = stub.tokens.length ? stub.tokens.shift() : `eyJhbGciOiJSUzI1NiJ9.valid-${stub.tokenCalls}.sig`;
    return json(res, 200, { access_token: token, expires_at: Math.floor(Date.now() / 1000) + 300 });
  }
  if (path === '/auth/me') {
    if (!stub.session) return json(res, 401, { error: 'signed_out' });
    return stub.person ? json(res, 200, stub.person) : json(res, 503, { error: 'unavailable' });
  }
  if (path === '/auth/devices') {
    if (!stub.session) return json(res, 401, { error: 'signed_out' });
    if (stub.devicesStatus) return json(res, stub.devicesStatus, { error: 'unavailable' });
    if (req.method !== 'POST') return json(res, 200, { devices: stub.devices });
    let raw = '';
    for await (const c of req) raw += c;
    const { end } = JSON.parse(raw);
    if (!stub.devices.some((d) => d.id === end)) return json(res, 404, { error: 'unknown_device' });
    stub.devices = stub.devices.filter((d) => d.id !== end);
    res.writeHead(204);
    return res.end();
  }
  if (path === '/auth/logout' && req.method === 'POST') {
    stub.logoutCalls += 1;
    if (stub.logoutDelayMs) await sleep(stub.logoutDelayMs); // a request that hangs
    stub.session = false;
    res.writeHead(204, { 'Set-Cookie': 'stub_session=; Path=/; Max-Age=0; HttpOnly' });
    return res.end();
  }
  return false;
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

// Honour dist-e2e/_headers the way Workers static assets does, so the CSP the
// production build sends is the CSP the e2e tests run under.
const rules = [];
try {
  let cur = null;
  for (const line of readFileSync(join(root, '_headers'), 'utf8').split('\n')) {
    if (/^\S/.test(line)) rules.push((cur = { path: line.trim(), headers: {} }));
    else if (cur && line.includes(':')) cur.headers[line.slice(0, line.indexOf(':')).trim()] = line.slice(line.indexOf(':') + 1).trim();
  }
} catch {}
// Honour dist-e2e/_redirects the way Workers static assets does (exact paths and a
// trailing /* splat), so the root 302 and the apex-to-www 301s are exercised.
const redirects = [];
try {
  for (const line of readFileSync(join(root, '_redirects'), 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const [from, to, status] = t.split(/\s+/);
    redirects.push({ from, to, status: Number(status ?? 302) });
  }
} catch {}
const redirectFor = (p) => {
  for (const r of redirects) {
    if (r.from.endsWith('/*') ? p.startsWith(r.from.slice(0, -1)) : p === r.from) {
      return { status: r.status, location: r.to.replace(':splat', r.from.endsWith('/*') ? p.slice(r.from.length - 1) : '') };
    }
  }
  return null;
};
const headersFor = (p) => {
  const out = {};
  for (const r of rules) {
    const match = r.path.endsWith('*') ? p.startsWith(r.path.slice(0, -1)) : p === r.path;
    if (match) Object.assign(out, r.headers);
  }
  return out;
};

// A test hook: each GET /__sw/bump makes /chat/sw.js a different file (a comment line is added), which is exactly what a
// new release is to a browser, so a test can drive a real service worker update. The release is PER BROWSER CONTEXT: the count lives in a
// cookie (swbump) that the bumping test's own context keeps and sends, so one test's release never reaches another test's page, whichever
// spec files run side by side. (A server-wide counter reloaded unrelated pages in the middle of their tests.)
// The stand-in for the old /lite/ app's worker (see the legacysw hook below). Its shell is made in the worker itself, since
// the server no longer has a /lite/ page to cache; like the real one it registers /lite/sw.js, checks for an update on load
// and reloads once when a new worker takes over (chat/update-reload.ts, without the idle and loop guards).
const LEGACY_SW = `
const CACHE = 'shamwari-chat-0ld000000000';
const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>old</title></head><body><h1 id="old">The old /lite/ app</h1><script src="/lite/old.js"></script></body></html>';
const JS = "navigator.serviceWorker.register('/lite/sw.js', { scope: '/lite/', updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});" +
  "navigator.serviceWorker.addEventListener('controllerchange', () => location.reload());";
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all([
    c.put('/lite/', new Response(PAGE, { headers: { 'Content-Type': 'text/html' } })),
    c.put('/lite/old.js', new Response(JS, { headers: { 'Content-Type': 'text/javascript' } })),
  ])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (!url.pathname.startsWith('/lite/') || url.pathname === '/lite/sw.js') return;
  e.respondWith(caches.match(e.request.mode === 'navigate' ? '/lite/' : e.request).then((hit) => hit || fetch(e.request)));
});
`;

const swBumpOf = (req) => Number(/(?:^|;\s*)swbump=(\d+)/.exec(req.headers.cookie ?? '')?.[1] ?? 0);

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  if (path === '/__sw/bump') {
    const next = swBumpOf(req) + 1;
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Set-Cookie': `swbump=${next}; Path=/` });
    return res.end(String(next));
  }
  // Like the Worker (worker/index.ts, liteRedirect): the app's old address /lite/ answers 301 to the same path under /chat/,
  // query kept, except the old sign-in routes and the retiring service worker /lite/sw.js.
  const rawPath = new URL(req.url, 'http://x').pathname;
  if ((rawPath === '/lite' || rawPath.startsWith('/lite/')) && rawPath !== '/lite/sw.js' && !/^\/lite\/(auth\/(login|token|logout)|callback)$/.test(rawPath)) {
    const q = new URL(req.url, 'http://x').search;
    res.writeHead(301, { Location: `/chat/${rawPath === '/lite' ? '' : rawPath.slice('/lite/'.length)}${q}`, 'Cache-Control': 'no-store' });
    return res.end();
  }
  // A test hook for the move from /lite/ (e2e/lite-move.spec.ts): a browser context that holds the cookie legacysw=1 is
  // served, at /lite/sw.js, a stand-in for the OLD app's worker: it caches an old shell and answers every /lite/ navigation
  // from it, as the real one did. Without the cookie /lite/sw.js is the build's own retiring worker.
  if (path === '/lite/sw.js' && /(?:^|;\s*)legacysw=1/.test(req.headers.cookie ?? '')) {
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' });
    return res.end(LEGACY_SW);
  }
  const redirect = redirectFor(path);
  if (redirect) {
    res.writeHead(redirect.status, { Location: redirect.location });
    return res.end();
  }
  if (stubAuth && (path.startsWith('/__stub/') || path.startsWith('/auth/') || path === '/lite/auth/token')) {
    if ((await stubRoute(req, res, path)) !== false) return;
  }
  // As the gate does: GitHub's way back is the app itself (worker/gate.ts, GITHUB_RETURN).
  const page = path === '/chat/github/' ? '/chat/' : path;
  if (gated && (path.startsWith('/chat/') || path.startsWith('/_astro/')) && !PUBLIC.test(path)) {
    if (!/(^|;\s*)stub_session=1/.test(req.headers.cookie ?? '')) {
      const shell = page === '/chat/' || path === '/chat/index.html';
      res.writeHead(shell ? 302 : 401, shell ? { Location: '/auth/login', 'Cache-Control': 'no-store' } : { 'Cache-Control': 'no-store' });
      return res.end();
    }
  }
  let file = join(root, page);
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    let body = await readFile(file);
    const bump = swBumpOf(req);
    if (path === '/chat/sw.js' && bump) body = Buffer.concat([body, Buffer.from(`\n// e2e bump ${bump}\n`)]);
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', ...headersFor(new URL(req.url, 'http://x').pathname) });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
}).listen(port, '127.0.0.1');
