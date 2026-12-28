// @ts-check
// The APP: Shamwari Chat, served by the `shamwari-app` Worker at https://shamwari.ai/chat/ (it was /lite/ until 2026-11-18).
// Built from app-src/ (only the chat page) with app-public/ (only the chat's own
// assets), so no marketing page can end up in it. The marketing site is
// astro.config.mjs and the `shamwari-site` Worker on https://www.shamwari.ai.
//
// No React here: the chat is plain TypeScript (see docs/chat-app.md), which is what keeps the first load
// small. Its frame is plain HTML and plain CSS on Mzizi's tokens (src/chat/tokens.css): no Tailwind (issue #329).
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';

// Canonical platform SKILL.md files live at the repo root (`skills/`), outside this package.
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  site: 'https://shamwari.ai',
  srcDir: './app-src',
  publicDir: './app-public',
  output: 'static',
  // Nothing is inlined into the page: the page's content-security policy allows scripts and styles only from
  // its own origin.
  // The build output goes under /chat/_astro/, not /_astro/: the Worker gates only /chat/ (worker/gate.ts), so every file the
  // page loads is inside the gated area, and the service worker's scope (/chat/) covers them all.
  build: { format: 'directory', inlineStylesheets: 'never', assets: 'chat/_astro' },
  // @bundu/ui ships its identity helpers (names, initials, the profile band) but does not export them yet; tsconfig.json has the same path.
  vite: { resolve: { alias: { '@bundu/ui/app/identity': fileURLToPath(new URL('./node_modules/@bundu/ui/src/app/identity.ts', import.meta.url)) } }, build: { assetsInlineLimit: 0 }, server: { fs: { allow: [repoRoot] } } },
});
