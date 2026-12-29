// Post-build checks. `node check.mjs marketing` checks dist/ (the www.shamwari.ai
// Worker); `node check.mjs app` checks dist-app/ (the shamwari.ai chat Worker).
// Post-build checks on dist/. Astro covers types; these are the things it
// cannot know about. Modelled on docs-site/check.mjs.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { findClaimProblems, selfTest } from './claims.mjs';
import { authModeProblem } from './check-auth-mode.mjs';

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );

// The claim rules are tested before they are used: if a rule has stopped
// catching what it exists to catch, fail here rather than pass every page.
const broken = selfTest();
if (broken.length) {
  console.error('FAIL\n' + broken.map((f) => '  - claims.mjs self-test: ' + f).join('\n'));
  process.exit(1);
}

/**
 * The text a person can read in built HTML: markup removed and the contents of <script> and <style>
 * skipped, by walking the string. It is a check's reading aid, not a sanitiser, and deliberately not
 * a pair of regular expressions (those are the shape CodeQL calls incomplete multi-character
 * sanitisation, and they mishandle a ">" inside a quoted attribute, which this does not).
 */
function visibleText(html) {
  const lower = html.toLowerCase();
  let out = '';
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt) + ' ';
    const raw = lower.startsWith('<script', lt) ? 'script' : lower.startsWith('<style', lt) ? 'style' : null;
    if (raw) {
      const close = lower.indexOf('</' + raw, lt);
      const gt = close === -1 ? -1 : html.indexOf('>', close);
      i = gt === -1 ? html.length : gt + 1;
      continue;
    }
    // The end of this tag: the next ">" that is not inside a quoted attribute value.
    let quote = '';
    let j = lt + 1;
    for (; j < html.length; j++) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    i = j + 1;
  }
  return out;
}

const TARGET = process.argv[2] === 'app' ? 'app' : 'marketing';
const DIST = TARGET === 'app' ? 'dist-app' : 'dist';
const files = walk(DIST);
const pages = files.filter((f) => f.endsWith('.html'));
const fail = [];
if (TARGET === 'marketing' && pages.length < 4) fail.push(`expected at least 4 built pages, found ${pages.length}`);

// Two Workers, two origins, and neither may carry the other's pages. The chat app
// is https://shamwari.ai/chat/ (shamwari-app; it was at /lite/ until 2026-11-18, and /lite/
// now only redirects there). The marketing site is https://www.shamwari.ai (shamwari-site).
const MARKETING_ORIGIN = 'https://www.shamwari.ai';
const APP_ORIGIN = 'https://shamwari.ai';
// Not a page of its own but a piece of the chat page, fetched when Profile or Settings is first opened (src/chat/pages.ts): it has
// no head, its links point into the chat page, and it has its own budget (gzipped) because it is outside the first load. 12 KB held
// Profile and Settings; since 2026-12-29 it also holds Search, Projects, Tasks, Artifacts, Plugins and the panel beside the chat.
const isPiece = (p) => p.endsWith('/chat/pages/index.html');
const gz = (file) => gzipSync(readFileSync(file)).length;
const CHAT_PAGES_BUDGET = 14 * 1024;
// Every built page names an icon (a browser also asks for /favicon.ico by default), and the files they name exist.
if (!files.includes(`${DIST}/favicon.ico`)) fail.push(`${DIST}/favicon.ico is missing (browsers and iPad Safari request it by default)`);
for (const p of pages) {
  if (isPiece(p)) continue;
  const html = readFileSync(p, 'utf8');
  for (const [what, re] of [['an icon link', /<link[^>]+rel="icon"[^>]+href="\/favicon\.ico"/], ['a png icon link', /<link[^>]+rel="icon"[^>]+href="\/favicon\.png"/], ['an apple-touch-icon link', /<link[^>]+rel="apple-touch-icon"/]]) {
    if (!re.test(html)) fail.push(`${p.slice(DIST.length)} has no ${what}`);
  }
}
if (TARGET === 'marketing') {
  for (const f of files) {
    const rel = f.slice(DIST.length);
    if (rel.startsWith('/lite/') || rel.startsWith('/chat/') || rel === '/_redirects') fail.push(`marketing build contains an app file: ${rel}`);
  }
}
if (TARGET === 'app') {
  for (const p of pages) {
    // The chat, its Profile and Settings pages, and its disclaimer and privacy page (no script, no marketing).
    if (!isPiece(p) && !p.endsWith('/chat/index.html') && !p.endsWith('/chat/disclaimer/index.html')) fail.push(`app build contains a page that is not the chat: ${p.slice(DIST.length)}`);
  }
  if (!pages.some((p) => p.endsWith('/chat/index.html'))) fail.push('app build has no /chat/ page');
  // The old address /lite/ only redirects (worker/index.ts). The one file the build still puts there is the retiring service
  // worker, which a browser that used /lite/ fetches as its update: anything else there would be a second copy of the app.
  for (const f of files) {
    const rel = f.slice(DIST.length);
    if (rel.startsWith('/lite/') && rel !== '/lite/sw.js') fail.push(`app build: ${rel} is under the old /lite/ address, which only redirects to /chat/`);
  }
  // The sign-in mode is part of the build: a build that comes out in the developer-key mode (the default used to be that,
  // and a Workers Build without the flag shipped "Mukoko sign-in is coming soon" to everyone) fails here.
  const chatPage = pages.find((p) => p.endsWith('/chat/index.html'));
  if (chatPage) {
    const chatPageHtml = readFileSync(chatPage, 'utf8');
    const problem = authModeProblem(chatPageHtml);
    if (problem) fail.push(`app build: ${problem}`);
    // The Skills tab is on by default (chat/features.ts): the pages piece has it, and the side menu a Plugins row that opens it. Only a
    // build with PUBLIC_CHAT_SKILLS=false leaves it out, and then nothing opens the empty Plugins panel.
    const chatPagesHtml = readFileSync(chatPage.replace(/index\.html$/, 'pages/index.html'), 'utf8');
    const hasSkills = /id="skill-list"/.test(chatPagesHtml) && /id="skill-editor"/.test(chatPagesHtml);
    const pluginsOpens = /data-section="plugins"/.test(chatPageHtml);
    if (process.env.PUBLIC_CHAT_SKILLS === 'false') {
      if (hasSkills || pluginsOpens) fail.push('app build: PUBLIC_CHAT_SKILLS=false, but the Skills tab or a Plugins row that opens it is in the page');
    } else if (!hasSkills || !pluginsOpens) {
      fail.push('app build: the Skills tab (or the Plugins row that opens it) is missing; it is on unless PUBLIC_CHAT_SKILLS=false');
    }
  }
  const redirects = files.includes(`${DIST}/_redirects`) ? readFileSync(`${DIST}/_redirects`, 'utf8') : '';
  // The apex root is answered by the Worker (worker/root.ts), which sends a signed-in visitor to
  // /chat/ (and anyone else to sign-in). A static rule for it in _redirects would be a second, silent
  // answer, so it must not exist; and the Worker must be told to take the root first.
  if (/^\/\s/m.test(redirects)) fail.push('app build: the root / belongs to the Worker (worker/root.ts), not _redirects');
  // Parsed, not pattern-matched: a commented-out line must not satisfy it. The file is JSONC, so
  // comment-only lines and trailing commas are removed before parsing (a "//" inside a string, such
  // as a URL, is never at the start of a line).
  const wranglerText = readFileSync('app/wrangler.jsonc', 'utf8')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n')
    .replace(/,(\s*[}\]])/g, '$1');
  let wrangler;
  try {
    wrangler = JSON.parse(wranglerText);
  } catch (e) {
    fail.push(`app/wrangler.jsonc could not be read: ${e.message}`);
  }
  if (wrangler) {
    if (!Array.isArray(wrangler.assets?.run_worker_first) || !wrangler.assets.run_worker_first.includes('/')) fail.push('app/wrangler.jsonc: assets.run_worker_first must list "/" so the Worker answers the root');
    // The Worker gates /chat/ and redirects the old /lite/: the platform must hand both to it first, or the app would be
    // served ungated and /lite/ would be a 404 instead of a redirect.
    for (const need of ['/chat/*', '/lite/*']) {
      if (!wrangler.assets?.run_worker_first?.includes(need)) fail.push(`app/wrangler.jsonc: assets.run_worker_first must list "${need}"`);
    }
  }
  // It may send a visitor only to the chat.
  const rootSrc = readFileSync('worker/root.ts', 'utf8');
  const dests = [...rootSrc.matchAll(/export const [A-Z_]+ = '(\/[^']*)'/g)].map((m) => m[1]).sort().join(',');
  if (dests !== '/chat/') fail.push(`worker/root.ts: the root may go only to /chat/, found ${dests || 'nothing'}`);
  // Redirects may only go to the chat or the marketing origin: the app Worker
  // sends old marketing links to www but never serves a marketing page itself. The destination
  // is parsed, not prefix-matched, so "//host", "/chat/../x" and "/chat//host" cannot slip past.
  const redirectDestinationOk = (dest) => {
    if (!dest || dest.startsWith('//') || dest.includes('..')) return false;
    let u;
    try {
      u = new URL(dest, APP_ORIGIN);
    } catch {
      return false;
    }
    if (u.origin === APP_ORIGIN) return !u.pathname.includes('//') && u.pathname.startsWith('/chat/');
    return u.origin === MARKETING_ORIGIN;
  };
  for (const line of redirects.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const dest = t.split(/\s+/)[1] ?? '';
    if (!redirectDestinationOk(dest)) fail.push(`app _redirects: "${t}" goes somewhere other than /chat/ or ${MARKETING_ORIGIN}`);
  }
}

const routes = new Set(pages.map((p) => p.replace(new RegExp(`^${DIST}`), '').replace(/index\.html$/, '')));
const assets = new Set(files.map((f) => f.replace(new RegExp(`^${DIST}`), '')));

// The one permitted family of uses: naming the phrase in order to reject it.
const PERMITTED = ['not the same as being open source', 'Say open weights, not open source'];

// The diagram takes its colours from design tokens, so light and dark both
// work; a hard-coded colour would be right in one and wrong in the other.
// Removing a comment can join the text around it into a new comment opener, so
// strip until nothing changes. (This reads our own source, not user input; the
// loop is what makes the removal complete.)
const stripUntilStable = (text, patterns) => {
  let prev;
  do {
    prev = text;
    for (const p of patterns) text = text.replace(p, '');
  } while (text !== prev);
  return text;
};

for (const src of TARGET === 'marketing' ? ['src/components/DataScopes.astro', 'src/pages/index.astro'] : []) {
  const code = stripUntilStable(readFileSync(src, 'utf8'), [
    /<!--[\s\S]*?-->/g,
    /\/\*[\s\S]*?\*\//g,
    /^\s*\/\/.*$/gm,
  ]);
  // Fallbacks inside var() count: a hex fallback is a hard-coded colour too.
  if (/(?<![\w&])#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i.test(code.replace(/href="[^"]*"/g, ''))) {
    fail.push(`${src}: hard-coded colour; use design tokens (var(--…))`);
  }
}

let biggest = 0;
const chatScripts = new Set();

for (const page of pages) {
  const html = readFileSync(page, 'utf8');
  const where = page.replace(new RegExp(`^${DIST}/`), '') || 'index.html';
  if (!isPiece(page)) biggest = Math.max(biggest, Buffer.byteLength(html, 'utf8'));
  else if (gz(page) > CHAT_PAGES_BUDGET) fail.push(`${where} is ${gz(page)} B gzipped, over the ${CHAT_PAGES_BUDGET} B budget`);

  // Canonical and social URLs belong to this Worker's own origin, so a search
  // engine never sees the app under www or the marketing pages on the apex.
  const own = TARGET === 'app' ? APP_ORIGIN : MARKETING_ORIGIN;
  for (const m of html.matchAll(/(?:<link rel="canonical" href|property="og:url" content)="([^"]+)"/g)) {
    if (!m[1].startsWith(own + '/')) fail.push(`${where}: canonical/og:url ${m[1]} is not on ${own}`);
  }

  // Internal page links resolve to a route that was actually built. Asset
  // paths are checked against the file list instead.
  for (const [, href] of html.matchAll(/href="(\/[^"#]*)"/g)) {
    if (/\.(?:[a-z0-9]{2,5}|webmanifest)$/i.test(href)) {
      if (!assets.has(href)) fail.push(`${where}: missing asset ${href}`);
      continue;
    }
    const norm = href.endsWith('/') ? href : href + '/';
    if (!routes.has(norm)) fail.push(`${where}: dead link ${href}`);
  }
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  if (isPiece(page)) {
    // Its addresses are its own pages (data-page) and the panels of the chat page around it.
    for (const [, id] of html.matchAll(/data-page="([^"]+)"/g)) ids.add(id);
    for (const [, id] of readFileSync(page.replace('/pages/', '/'), 'utf8').matchAll(/(?:id|data-panel)="([^"]+)"/g)) ids.add(id);
    ids.add('chat'); // the address of the chat itself (app.ts showSection)
  }
  // A section of the chat page (data-panel) is an address too, and one page can stand for many (`projects/*`).
  for (const [, id] of html.matchAll(/data-panel="([^"]+)"/g)) ids.add(id);
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) {
    if (!ids.has(id) && !ids.has(id.replace(/\/[^/]+$/, '/*'))) fail.push(`${where}: dead anchor #${id}`);
  }

  // og:image / twitter:image resolve to a real file too — a dead social
  // preview image fails silently on every platform that would show it.
  for (const [, url] of html.matchAll(/(?:property="og:image"|name="twitter:image") content="([^"]+)"/g)) {
    const assetPath = new URL(url).pathname;
    if (!assets.has(assetPath)) fail.push(`${where}: missing social preview image ${assetPath}`);
  }

  // Language discipline from CLAUDE.md, mirrored from docs-site.
  const flat = html.replace(/\s+/g, ' ');
  for (const m of flat.matchAll(/open[ -]sourc/gi)) {
    const ctx = flat.slice(Math.max(0, m.index - 90), m.index + 90);
    if (!PERMITTED.some((ok) => ctx.includes(ok))) {
      fail.push(`${where}: says "open source" outside the rule that forbids it — …${ctx.slice(60, 150)}…`);
    }
  }
  // "your data stays in Africa" / national-sovereignty framing is banned for
  // Cloud — sovereignty on this site means user-sovereign, never residency.
  if (/data (stays|remains) in africa/i.test(flat)) {
    fail.push(`${where}: claims data residency, which Cloud cannot promise — see the language table in CLAUDE.md`);
  }

  // Sovereignty is never claimed for Cloud, and it is never an "open source
  // model" or "our own model", on any page.
  // Block ends become sentence ends, so a heading cannot lend its words to the
  // list item after it, and entities are decoded so "isn&#39;t" is "isn't".
  const text = stripUntilStable(html, [/<(script|style)[\s\S]*?<\/\1>/gi])
    .replace(/<\/(p|li|h[1-6]|div|section|figcaption|td|th|tr|text|title|desc|blockquote|summary)>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#39;|&apos;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
  for (const p of findClaimProblems(text)) fail.push(`${where}: ${p}`);

  // The home page is SVG only: no raster image anywhere on it.
  if (where === 'index.html' && /<img[^>]+src="[^"]+\.(png|jpe?g|gif|webp|avif)"/i.test(html)) {
    fail.push(`${where}: a raster <img> on the SVG-only home page`);
  }

  // The scope diagram is an image to a screen reader: role="img" with a title
  // and a description, both real text, both referenced by aria-labelledby.
  if (where === 'index.html') {
    const svgs = [...html.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/g)]
      .map((m) => m[0])
      .filter((tag) => /\brole="img"/.test(tag.slice(0, tag.indexOf('>') + 1)));
    if (!svgs.length) {
      fail.push(`${where}: the data-scopes diagram has no <svg role="img">`);
    }
    for (const svg of svgs) {
      const open = svg.slice(0, svg.indexOf('>') + 1);
      const labelled = open.match(/\baria-labelledby="([^"]+)"/);
      if (!labelled) {
        fail.push(`${where}: an <svg role="img"> has no aria-labelledby`);
        continue;
      }
      for (const id of labelled[1].split(/\s+/)) {
        const el = svg.match(new RegExp(`<(title|desc) id="${id}"[^>]*>([\\s\\S]*?)</\\1>`));
        const t = el ? el[2].replace(/\s+/g, ' ').trim() : '';
        const min = el && el[1] === 'title' ? 8 : 80;
        if (t.length < min) fail.push(`${where}: diagram ${id} is missing or too short to be alt text (${t.length} < ${min})`);
      }
    }
    const scopes = svgs.find((v) => /scopes-title/.test(v));
    if (scopes && !/personal[\s\S]{0,400}Mind[\s\S]{0,400}(never|not)[\s\S]{0,200}provider/i.test(scopes)) {
      fail.push(`${where}: the diagram's description must say personal data goes to Mind and never to a provider`);
    }
  }

  // A `{NAME}` inside a quoted Astro attribute is not interpolated: it ships as literal text. Nothing
  // else notices, so look for it in what was built (visible text only, not scripts or styles).
  const visible = visibleText(html);
  const leaked = visible.match(/\{[A-Za-z_$][\w$.]*\}/);
  if (leaked) fail.push(`${where}: an unrendered placeholder ${leaked[0]} is in the page text (a {…} inside a quoted attribute is not interpolated)`);

  // No client JavaScript anywhere except the chat app. @bundu/ui's React
  // primitives render server-side with no client:* directive, so the
  // marketing pages ship none. The chat page is the one exception, and it may
  // load only its own bundled module from /chat/_astro/ (no third-party script, no
  // inline script), whose size is held to the budget below.
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].filter((m) => !/type="application\/ld\+json"/i.test(m[1]));
  if (where === 'chat/index.html') {
    for (const [, attrs] of scripts) {
      const src = attrs.match(/\bsrc="([^"]+)"/)?.[1];
      if (!src || !src.startsWith('/chat/_astro/')) fail.push(`${where}: script is not a bundled /chat/_astro/ module (${attrs.trim().slice(0, 60)})`);
      else chatScripts.add(src);
    }
    if (!scripts.length) fail.push(`${where}: the chat page ships no script`);
    // A font must never hold up the first paint on 2G: the chat's own come from this origin, after load (src/chat/fonts.ts).
    if (/<link[^>]+\bas="font"/i.test(html)) fail.push(`${where}: preloads a font; the chat's fonts load after the page has painted`);
    if (/fonts\.(googleapis|gstatic)\.com/.test(html)) fail.push(`${where}: loads a third-party web font; the chat's fonts are its own`);
    if (!/<html lang="/.test(html)) fail.push(`${where}: <html> has no lang`);
  } else if (scripts.length) {
    fail.push(`${where}: ships a <script> tag`);
  }
}

// First-load JS budget for the chat app, gzipped as a CDN would send it: the
// module the page loads plus every static import it pulls in. Anything lazily
// imported is not first load and is not counted, but is listed.
const CHAT_JS_BUDGET = 100 * 1024;
const CHAT_CSS_BUDGET = 30 * 1024;
const CHAT_FIRST_LOAD_BUDGET = 50 * 1024;
const CHAT_FONT_BUDGET = 70 * 1024; // woff2, already compressed; fetched after load, never on 2G or with data saving on
const closure = new Set();
const visit = (src) => {
  if (closure.has(src)) return;
  closure.add(src);
  const code = readFileSync(DIST + src, 'utf8');
  for (const [, dep] of code.matchAll(/(?:^|[;}\s])(?:import|export)[^'"`;]*?from\s*["']\.\/([^"']+)["']/g)) visit('/chat/_astro/' + dep);
};
for (const src of chatScripts) if (assets.has(src)) visit(src);
const chatJs = [...closure].reduce((n, src) => n + gz(DIST + src), 0);
if (chatJs > CHAT_JS_BUDGET) fail.push(`chat first-load JS is ${chatJs} B gzipped, over the ${CHAT_JS_BUDGET} B budget`);

let chatCss = 0;
let chatFirstLoad = 0;
let chatFonts = 0;
const chatHtml = pages.find((p) => p.endsWith('/chat/index.html'));
if (chatHtml) {
  for (const [, href] of readFileSync(chatHtml, 'utf8').matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)) chatCss += gz(DIST + href);
  if (chatCss > CHAT_CSS_BUDGET) fail.push(`chat CSS is ${chatCss} B gzipped, over the ${CHAT_CSS_BUDGET} B budget`);
  // docs/tiered-access-design.md: "R2 first load <= 50 KB over the wire" (HTML + CSS + JS, gzipped).
  chatFirstLoad = gz(chatHtml) + chatCss + chatJs;
  if (chatFirstLoad > CHAT_FIRST_LOAD_BUDGET) fail.push(`chat first load is ${chatFirstLoad} B gzipped, over the ${CHAT_FIRST_LOAD_BUDGET} B R2 budget`);
  for (const f of readdirSync(join(DIST, 'chat/_astro')).filter((f) => f.endsWith('.woff2'))) chatFonts += statSync(join(DIST, 'chat/_astro', f)).size;
  if (chatFonts > CHAT_FONT_BUDGET) fail.push(`chat fonts are ${chatFonts} B, over the ${CHAT_FONT_BUDGET} B budget`);
}

// The installable shell: manifest, icons, service worker and headers have to
// agree with each other and with what the build produced. A service worker that
// precaches a file the build no longer emits fails to install, silently, and the
// app then has no offline mode: so every precache entry is checked here.
if (chatHtml) {
  const html = readFileSync(chatHtml, 'utf8');
  if (!/<link rel="manifest" href="\/chat\/manifest\.webmanifest"/.test(html)) fail.push('chat: no <link rel="manifest">');
  if (!/<meta name="theme-color" content="#[0-9a-f]{6}" media="\(prefers-color-scheme: light\)"/i.test(html) || !/<meta name="theme-color" content="#[0-9a-f]{6}" media="\(prefers-color-scheme: dark\)"/i.test(html)) {
    fail.push('chat: theme-color must have a light and a dark variant (the browser bar follows the scheme)');
  }
  if (!assets.has('/chat/manifest.webmanifest')) fail.push('chat: manifest missing from the build');
  else {
    const m = JSON.parse(readFileSync(`${DIST}/chat/manifest.webmanifest`, 'utf8'));
    if (m.start_url !== '/chat/' || m.scope !== '/chat/') fail.push('chat manifest: start_url and scope must both be /chat/');
    // A new id, not the old app's (/lite/): with the same id the browser would call the app already installed and never offer it
    // at /chat/, and an app installed from /lite/ keeps opening /lite/ (now a redirect) whatever this file says.
    if (m.id !== '/chat/') fail.push('chat manifest: id must be /chat/');
    if ('orientation' in m) fail.push('chat manifest: do not lock orientation (WCAG 1.3.4)');
    if (m.display !== 'standalone') fail.push('chat manifest: display must be standalone');
    const sizes = new Set((m.icons ?? []).map((i) => `${i.sizes}/${i.purpose}`));
    for (const want of ['192x192/any', '512x512/any', '512x512/maskable']) if (!sizes.has(want)) fail.push(`chat manifest: missing icon ${want}`);
    for (const i of m.icons ?? []) if (!assets.has(i.src)) fail.push(`chat manifest: missing icon file ${i.src}`);
  }
  if (!assets.has('/chat/sw.js')) fail.push('chat: sw.js missing (post-build did not run?)');
  else {
    const sw = readFileSync(`${DIST}/chat/sw.js`, 'utf8');
    const list = JSON.parse(sw.match(/const PRECACHE = (\[.*?\]);/)?.[1] ?? '[]');
    if (!list.includes('/chat/')) fail.push('chat sw: the shell (/chat/) is not precached');
    if (!sw.includes("const SCOPE = '/chat/';")) fail.push('chat sw: its scope must be /chat/');
    for (const f of list) if (!assets.has(f) && !routes.has(f)) fail.push(`chat sw: precaches ${f}, which the build did not produce`);
    if (/caches\.put\([^)]*v1\/chat/.test(sw) || /completions/.test(sw)) fail.push('chat sw: must never cache API traffic');
  }
  // The retiring worker for the old /lite/ address (docs/chat-app.md, "Moving from /lite/ to /chat/"). It must exist (the old
  // page's update check fetches it, and a 404 or a redirect would leave the old worker serving the old app for good), take
  // over at once, answer nothing (no fetch handler: every request reaches the Worker and its 301), and unregister itself.
  if (!assets.has('/lite/sw.js')) fail.push('the retiring /lite/sw.js is missing: an old /lite/ service worker would keep serving the old app');
  else {
    const old = readFileSync(`${DIST}/lite/sw.js`, 'utf8');
    if (/addEventListener\(\s*'fetch'/.test(old) || /respondWith/.test(old)) fail.push('retiring /lite/sw.js: must not answer any request');
    if (!/skipWaiting\(\)/.test(old)) fail.push('retiring /lite/sw.js: must take over at once (skipWaiting)');
    if (!/registration\.unregister\(\)/.test(old)) fail.push('retiring /lite/sw.js: must unregister itself');
    if (!/c\.match\('\/lite\/'\)/.test(old)) fail.push('retiring /lite/sw.js: must delete only the cache that holds the old /lite/ shell');
  }
  if (!assets.has('/_headers')) fail.push('chat: _headers missing');
  else {
    const headers = readFileSync(`${DIST}/_headers`, 'utf8');
    const csp = headers.match(/Content-Security-Policy:\s*(.+)/)?.[1] ?? '';
    if (!csp) fail.push('chat: no Content-Security-Policy on /chat/*');
    const metaApi = html.match(/<meta name="shamwari-api" content="([^"]+)"/)?.[1];
    if (!metaApi || !csp.includes(`connect-src 'self' ${new URL(metaApi).origin}`)) fail.push('chat CSP: connect-src does not name the API origin the page calls');
    if (/unsafe-(inline|eval)/.test(csp)) fail.push('chat CSP: unsafe-inline / unsafe-eval are not allowed');
    if (!/script-src 'self'(;|$)/.test(csp)) fail.push("chat CSP: script-src must be exactly 'self'");
    if (!/frame-ancestors 'none'/.test(csp)) fail.push("chat CSP: frame-ancestors 'none' missing");
  }
}

// The audience is assumed to be on a slow connection.
if (biggest > 51_200) fail.push(`largest page is ${biggest} bytes, over the 50KB budget`);

if (TARGET === 'marketing') {
  // The sitemap names only pages that were built, on the marketing origin.
  const sm = assets.has('/sitemap.xml') ? readFileSync(`${DIST}/sitemap.xml`, 'utf8') : null;
  if (!sm) fail.push('marketing build has no sitemap.xml');
  else {
    for (const [, loc] of sm.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      if (!loc.startsWith(MARKETING_ORIGIN + '/')) fail.push(`sitemap.xml: ${loc} is not on ${MARKETING_ORIGIN}`);
      else if (!routes.has(new URL(loc).pathname)) fail.push(`sitemap.xml: ${loc} is not a built page`);
    }
  }
  const robots = assets.has('/robots.txt') ? readFileSync(`${DIST}/robots.txt`, 'utf8') : '';
  if (!robots.includes(`Sitemap: ${MARKETING_ORIGIN}/sitemap.xml`)) fail.push('robots.txt must point at the marketing sitemap');
  // If the chat link is on the page at all, it goes to the app origin, never a relative path.
  for (const p of pages) {
    for (const [, href] of readFileSync(p, 'utf8').matchAll(/href="([^"]*\/chat\/?[^"]*)"/g)) {
      if (href !== APP_ORIGIN + '/chat/') fail.push(`${p.slice(DIST.length)}: a chat link must be exactly ${APP_ORIGIN}/chat/, found ${href}`);
    }
  }
}

if (fail.length) {
  console.error('FAIL\n' + [...new Set(fail)].map((f) => '  - ' + f).join('\n'));
  process.exit(1);
}
console.log(
  TARGET === 'app'
    ? `ok (app) — ${pages.length} page, links and assets resolve, client JS only on /chat/ (${chatJs} B gzipped first load, budget ${CHAT_JS_BUDGET}; CSS ${chatCss} B, budget ${CHAT_CSS_BUDGET}; whole first load ${chatFirstLoad} B, budget ${CHAT_FIRST_LOAD_BUDGET}; fonts after load ${chatFonts} B, budget ${CHAT_FONT_BUDGET}), language rules held`
    : `ok (marketing) — ${pages.length} pages, largest ${biggest} bytes, links and assets resolve, no client JS, no app files, canonical and sitemap on ${MARKETING_ORIGIN}, language rules held`,
);
