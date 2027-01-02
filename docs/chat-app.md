# Shamwari Chat: the R1 chat and R2 Lite PWA, at /chat/

Tracking: #83. Native apps: `docs/app-plan.md` (#86). Tiers and budgets:
`docs/tiered-access-design.md`. Owner direction, 2026-10-31: launching the chat
and the app is very high priority.

Status: **building**. It runs against `site/chat-mock/` (a stand-in for the
gateway), not against a deployed gateway, so it does not answer real questions
yet. The site says "Building", and `site/test/status.test.ts` fails if anyone
flips it to "Live" without `docs/chat-live-evidence.md` recording a real cited
answer.

## Where it lives, and why

**Its own Worker on the apex, at `https://shamwari.ai/chat/`.** The marketing site is a separate
Worker on `https://www.shamwari.ai`. Owner decision, 2026-10-31 (two Workers), and 2026-11-18 (this
app is the chat, at `/chat/`; see "Decision, 2026-11-18" below). It was served at `/lite/` from
2026-11-01 to 2026-11-18, while a LibreChat fork was planned for `/chat/`. The full map, the build
commands and the Cloudflare steps are in `docs/domains-and-deploy.md`.

- The app is the root product, so it gets the short hostname. The marketing site is
  `www`. Neither Worker can serve the other's pages: `site/check.mjs` fails the build if
  one does, and the two build and test independently in CI.
- Same repository and the same `site/` package, so the Mzizi tokens, the brand overlay
  and the checks are shared, but two Astro configs (`astro.config.mjs` for marketing,
  `astro.app.config.mjs` for the app) with separate source (`app-src/`) and public
  (`app-public/`) folders. Chat JS is built only into the app.
- The service worker is scoped to `/chat/` on the app origin. The root `/` answers 302
  to `/chat/` for someone signed in, and to sign-in for anyone else.
- `/lite` and everything under `/lite/` answer 301 to the same path under `/chat/` (query kept) for
  one release, except the old sign-in addresses (`/lite/auth/*`, `/lite/callback`), which keep their
  own behaviour (`docs/chat-signin.md`), and `/lite/sw.js`, which is the retiring service worker
  described under "Moving from /lite/ to /chat/" below.
- The cost is one more Workers Builds project to create and a hostname to move; both are
  dashboard steps in the doc above.

## Decision, 2026-11-18: one chat, ours, at /chat/

Owner decision, 2026-11-18 (#328): **"Go ahead, drop LibreChat and make Lite the chat."** This
supersedes the plan in #146 (Shamwari Chat on a LibreChat fork at `/chat/`, with this app kept as the
light edge chat at `/lite/`).

- **One app we own.** The chat is this app, built in this repository, instead of a fork of a large
  third-party application whose upstream changes would have to be merged in for every release.
- **One Rule 1 boundary.** Every question goes from this page straight to the gateway, where the scope
  gate decides where it may go. LibreChat would have been a second server holding conversations,
  with its own guard (`chat/librechat/guard.mjs`) needed to prove it could reach nothing but the gateway.
- **No MongoDB, Fly app or fork-merge burden.** The fork needed its own database, its own Fly app and
  tunnel, and a reverse-proxy Worker (`chat/proxy/`) to put it under `/chat/`. None of it was ever
  deployed: `https://shamwari.ai/chat/` answered 404, and no Fly app, database or Worker route existed.

Removed in the same change: `chat/librechat/` (config, the Rule 1 guard, the build script and the
stub-gateway e2e), `chat/proxy/` (the `/chat` reverse proxy Worker, which existed only to serve
LibreChat under that path), their CI jobs and Dependabot entries, and `docs/librechat.md` (the design
and runbook; it is in the git history before this change).

## Moving from /lite/ to /chat/

A browser that used the app at `/lite/` has a service worker registered for `/lite/` that answers
every navigation there from its cache, so it would never see the 301 from the Worker on its own. The
build therefore still writes `/lite/sw.js`, as a **retiring worker** (`site/scripts/post-build.mjs`):

1. The old page asks for an update as it always does (on load, when the tab comes back to the front,
   and every hour; `chat/update-reload.ts`). The browser fetches `/lite/sw.js` (public, `no-cache`),
   finds it changed and installs the retiring worker, which takes over at once.
2. On taking over it deletes the old app's cache (the cache holding the `/lite/` shell, and no other),
   unregisters itself and claims the open pages. It has no fetch handler, so from then on every request
   for `/lite/...` goes to the network.
3. The takeover fires `controllerchange`, and the old page reloads once, when nothing is being sent or
   written, exactly as for any update. With no service worker left, the reload reaches the Worker, which
   answers 301 to the same path under `/chat/`. The page at `/chat/` registers `/chat/sw.js`.

Chats, the queue and settings are in IndexedDB and local storage, which belong to the origin, not to
a path, so they are all still there under `/chat/`. The session cookie is `Path=/` and carries over too.

**An installed app (PWA) from `/lite/`** keeps its old identity (manifest `id` `/lite/`): it still opens
`/lite/`, which now redirects to `/chat/`, outside that app's scope, so Chrome shows the address bar
over the page. Everything works, but people get a clean window by installing again from
`https://shamwari.ai/chat/` (manifest `id` `/chat/`, a different app) and removing the old one.
After the redirect release, `/lite/` and its retiring worker can be removed.

## Built for poor devices

No framework. Plain TypeScript, bundled by Astro, with DOM built through
`textContent` (never `innerHTML`, so a Ground passage cannot inject markup).
`@bundu/ui` React components are not used: they render fine statically, but
shipping React to the browser would take most of the budget.

The frame is plain HTML in the page (since #329; it was Mzizi's `AppShell` with Tailwind before,
and keeps that component's `data-slot` names). The styles are plain CSS in `src/chat/chat.css`, on
`src/chat/tokens.css`: only the Mzizi tokens the chat uses, generated from `@bundu/ui` by
`site/scripts/chat-tokens.mjs` with their values unchanged (`test/app/tokens.test.ts` fails if the
file and the package disagree). What the chat needs and Mzizi has no token for (its text and icon
sizes, hairlines, shadows, tints, the sidebar's width) has one name in `src/chat/names.css`;
`test/app/names.test.ts` fails when `chat.css` types a colour, a text size, a shadow or a line
instead of using a name. A shape used in more than one place (a round icon button, a full-width row,
a wrapping row, a stack) is one rule in `src/chat/parts.css`; a new part joins its list. They take every size from the Bundu floor tokens (`--fs-body`, `--fs-body-lg`, `--target-floor`,
`--inset-floor`, `--gap-floor`, `--leading-floor`), never from numbers of their own. Dark mode
follows the device. Nothing is inlined into the page, because its content-security policy allows
scripts and styles only from its own origin.

Where the chat departs from the library, and why:

- **Fonts arrive after the page.** The chat is set in Mzizi's Noto Sans, with Noto Serif for the wordmark and titles,
  like Mukoko Events, News and Weather. The shell has to paint on 2G, so it paints in the device's own font and
  `site/src/chat/fonts.ts` fetches both files from this origin after `load` (62 KB, cached for good). With data saving on,
  or on 2G, nothing is fetched and the device's font stays. JetBrains Mono is not loaded: monospace is only for code,
  keyboard keys and request ids, and the device's own is used.
- **One text scale for the whole app** (issue #488). What is read, typed or pressed is 17 px on touch and 16 px with a
  mouse (`--read` and `--ui`, the same size), and what says something about another thing is 15 px (`--meta`). A heading
  inside an answer is that size in bold. Only titles are larger, in the serif. Mzizi's own parts follow it too, because
  `body` points their `--fs-body` and `--fs-small` at the same two sizes. The floor's 14 px is a minimum, so nothing uses
  it. The one exception is the phone's bottom bar: its names are 12 px under a 24 px icon, so that both fit in the pill.
  Mzizi settled those sizes for every Mukoko app, `@bundu/ui` draws them, and `chat.css` must not restyle them.
  `e2e/mobile-dock.spec.ts` holds the bar to them.
- **One icon scale.** 16 px beside a note (`--icon-note`), 20 px beside words (`--icon`), 24 px alone in a bar
  (`--icon-bar`): the sizes in Mzizi's icon guide, which `@bundu/ui` does not ship as tokens yet. An icon never takes the
  size of the text beside it. `e2e/type-scale.spec.ts` reads every screen and fails on any other text or icon size.
- **Everything but the chat is a page made of the same parts.** Search, Projects, Tasks, Artifacts, Plugins, Profile and
  Settings are panels of the chat page (`#search`, `#projects`, `#settings`), and the page inside is the rest of the
  address: `#projects/<id>`, `#plugins/skill/<id>`, `#settings/privacy` and so on, so Back, a reload and a link all work and an answer in progress carries on. They are
  Mzizi's own profile card, tabs, groups and rows (`@bundu/ui/app/*`), the ones every Mukoko app shows. The markup is one
  built piece, `/chat/pages/` (`app-src/pages/chat/pages/index.astro`), and `src/chat/pages.ts` fetches it, its look and
  its words (`page-strings.ts`) when a page is first opened, or once the chat is idle; the service worker keeps it for
  offline use. None of it is in the first load, and `check.mjs` gives it a budget of its own (14 KB gzipped): the markup names each text
  and `pages.ts` writes it, so the words are not sent twice. If it cannot
  be loaded the page says so and offers Try again. A row is added only when Shamwari can really do the thing: there are no
  alerts, interests or places here because nothing is behind them yet. Each list is filled by copying Mzizi's own
  row (`src/chat/rows.ts`; a task, a board column and the menu that moves a card are `TaskItem`, `TaskColumn` and `ActionMenu`, copied by
  `src/chat/task-item.ts`), never by drawing one. The page headings, search boxes, empty and error states are Mzizi's too
  (`mzizi-page.css`, `mzizi-workspace.css`), and `e2e/sidenav.spec.ts` compares every page's title and cards with those of Settings.
- **An update is seen, and applied, from any page.** The card "A new Shamwari is ready" stands outside the chat's dock, because
  every other page hides the dock. "Check for updates" in Settings is a request, so the new version then applies by itself; a
  draft holds it back and is named as the reason, and a download that fails says so (`main.ts`, `update-reload.ts`).
- **One chat in two tabs loses nothing.** Each tab has its own copy, and a chat is stored whole. So the store joins what is
  already there into the copy before it writes it, in one transaction (`merge.ts`): messages another tab added are kept in the
  order they were asked, a question answered twice keeps one answer, and what this tab discarded stays gone. A tab also
  catches up whenever it reads the chats, for example when it is shown again.
- **A brand new person is not told their key is wrong.** Until their account is ready the gateway answers 403
  `not_provisioned`. The app renews the sign-in once (`/auth/token` never hands back a token without a `person_id` when it can
  get a new one), then says the account is being set up, keeps the question and tries again by itself.
- **A part that fails says so where it stands.** Projects, tasks, artifacts and plugins are modules: each has a file of its own
  (`projects-ui.ts`, `tasks-ui.ts`, `artifacts-ui.ts`, `plugins-ui.ts`), is read on its own (`readEach`), and `work.ts` opens
  the one asked for. When one cannot be read, every card that shows its things (`data-of` in the markup), on any page or in the
  panel, says so and offers Try again; a page about one of them, or a form, says it in place of itself. The other cards, the
  chat and the message box are untouched, and a drawing that fails later leaves what is on the screen. A count that could not be
  read is an ellipsis, never a zero. `e2e/modules.spec.ts` breaks each in turn.
- **The brand colour in the dark.** `--primary` fills buttons. Words, icons and the mark take `--brand-ink`, which is the same
  blue in light and halfway to Mzizi's light sodalite in dark. `e2e/brand.spec.ts` measures both.
- **The panel beside the chat.** The last button of the top bar opens it once something has been said (`src/chat/panel.ts`,
  part of the pages piece). Context lists the chat's project, skills, files and sources; Tasks the tasks written from it;
  Artifacts the answers kept from it, and one of those opens there with its versions. From 64rem it is a column beside the
  chat and the device remembers whether it was open; below that it is a sheet which never opens by itself. It reads only this
  device. Its head, body and look are Mzizi's side panel, held in a `<dialog>`, because on a phone the page behind a sheet must not
  be reachable. A browser gets a tab when there is one (#494).
- **One search.** `#search` (`src/chat/search.ts`) looks in chats and everything said in them, projects, tasks, saved answers
  and skills, on this device only. It replaced the side menu's field, which knew only the names of chats.
  - Profile: You (your details, what is on this device), Usage (`docs/usage-limits.md`, asked for again each time it is shown;
    the message for a used-up limit links to it), Apps (the other Mukoko apps).
  - Settings, General: theme, language, offline mode, install, version and updates, the API, sign out. Privacy: save a copy
    of every chat as one text file, delete history, what Shamwari keeps, the disclaimer. Devices (Mukoko sign-in only):
    a link to the account's one Security page (`https://identity.mukoko.com/security`: every device, password, passkeys), and
    sign out of this one.
  - Delete history and Sign out ask on their own page, so no browser dialog opens. Signing out keeps the messages unless
    the person ticks the box. The top bar shows an Offline mode badge only while it is on, and it opens that page.

The Bundu floor (17 px body, 14 px minimum text, a 49 px hit region on every control, 7 px
between controls, 14 px insets, 1.5 leading) is measured on the rendered page by the e2e
tests in `site/e2e/a11y.spec.ts`: the home screen, an answer with its citation card, the
account menu open and the drawer open. A control that falls under it fails the build.

| Budget                         | Limit                 | Measured (this build)        | Check            |
| ------------------------------ | --------------------- | ---------------------------- | ---------------- |
| First-load JS, gzipped         | 100 KB                | 19.7 KB                      | `site/check.mjs` |
| Chat CSS, gzipped              | 30 KB                 | 6.0 KB                       | `site/check.mjs` |
| Whole first load (HTML+CSS+JS) | 50 KB (R2 design)     | 31.3 KB                      | `site/check.mjs` |
| Fonts, after load              | 70 KB                 | 62 KB                        | `site/check.mjs` |
| Hit regions and text sizes     | the Bundu floor       | all at or above the floor    | e2e test         |
| Accessibility                  | axe wcag2a/aa/21/22aa | 0 violations, light and dark | e2e test         |

## How an answer is drawn

An answer is formatted: bold, italics, headings, lists, inline code and code blocks, quotes, links and simple
tables, as the model writes them. `site/src/chat/markdown.ts` (about 2.5 KB gzipped, hand-written, a part of its own
loaded on the first answer and precached for offline, so the first load stays in budget; until it is there an answer
shows as plain words) builds the DOM with `createElement` and text nodes only: raw HTML in an answer is shown as the characters it
is, links are limited to `http:`, `https:` and `mailto:` (with `rel="noopener noreferrer"` and
`target="_blank"`), and an image is drawn as its alt text. It is linear in the size of the answer (no lookbehind,
block nesting capped at 4, inline at 5, an answer over 60 000 characters is one plain paragraph).
`test/app/markdown.test.ts` fails if any of that breaks, and `e2e/markdown.spec.ts` checks a malicious answer in a
real browser. Headings are styled paragraphs with `role="heading"` that start at level 2 and never skip a level, so
the page's outline is untouched; tables and code blocks scroll inside their own boxes. Copy, Share and Save still
use `plainText()`, so the clipboard and a WhatsApp message get plain words. Refs #269.

## Installable and offline

- **Install.** A web manifest scoped to `/chat/` (standalone, sodalite theme,
  192/512 and maskable icons) makes it installable from the browser on Android.
  iOS has no install event, so there people use Share, then Add to Home Screen;
  the page carries the Apple meta tags for that, and its own opaque icon
  (`/chat/icons/apple-touch-icon.png`): iOS fills a transparent one with black.
- **The two cards about the app** (`#update-note`, `#install-note`) share one look:
  the icon, a serif title, one plain line, two buttons. The update card says what
  happens to the person's chats; the version is in Settings. The install card is
  offered from the second visit and once only (`chat/install-card.ts`): "Later" or
  an install ends it, and the Install page in Settings stays. On an iPhone it names the
  taps. An update takes its place, so there is never more than one card.
- **Receipts** (answered, waiting to send, needs attention) hang off the top left
  corner of the question, outside its text, drawn with Mzizi's icons.
- **Messages, the message box, the "/" list and the commands are Mzizi's**
  (`mzizi-chat.css`, by `data-slot`). `render.ts` and `index.astro` write the
  markup of `ChatMessage` and `MessageBox`; `commands.ts` fills Mzizi's pick
  list and leaves its keys to it. `chat.css` keeps only the app's brand tint,
  its icon scale and the one-row box on a phone.
- **The sidebar's rows are Mzizi's** (`mzizi-sidebar.css`, by `data-nav-row` and
  `data-slot`): sections, chats, badges, headings and the foot. The app keeps only
  their height, the collapsed rail and the phone drawer. The open row is marked
  with `aria-current="page"`, for a chat as for a section.
- **Service worker** (`/chat/sw.js`, scope `/chat/`, generated by
  `site/scripts/post-build.mjs` with the exact hashed files of that build).
  The shell opens from cache first and refreshes in the background, so it paints
  at once on a bad connection. It answers only same-origin GETs under `/chat/`
  and `/chat/_astro/`; the API is another origin and a POST, so a question and its
  answer never enter a cache. `check.mjs` fails the build if a precached file
  is missing or the worker could touch API traffic.
- **Offline queue.** Offline, or when an answer does not arrive (a timeout on
  2G), the question is saved on the device as "waiting to send", with the
  person told so, and sent by itself when the network returns (the `online`
  event, the tab becoming visible, and a 15 s to 5 min backoff while the tab is
  open). It is sent oldest first, one at a time, and a question queued in an
  earlier chat is still delivered after New chat. Each question's id is its
  `Idempotency-Key`, so a retry after a dropped connection is replayed by the
  gateway instead of answered and metered twice. Background Sync is not used:
  iOS does not have it, and the people this is for are often on iOS WebViews
  or old Android.
- **Content Security Policy** on `/chat/*` (written to `dist/_headers`, which
  Workers static assets honours): `script-src 'self'`, no inline script or
  style, `connect-src` only this site and the one API origin the build was
  pointed at, `frame-ancestors 'none'`. The e2e tests run under the same
  headers and fail on any violation.

## Data decisions

- **History is local only; the server keeps a service record, not content.** (Chats that follow the account are
  built and off for everyone: `docs/saved-chats.md`.)
  Conversations are kept in IndexedDB on the device and the app never syncs them
  anywhere. "New chat" starts an empty thread; "Delete history" wipes the
  database. Owner decision (2026-10-31): for the `pwa` channel the gateway keeps
  **no message or answer text**; the app sends `X-Shamwari-Channel: pwa` and the
  gateway then writes no `conversations` document (so nothing is trainable),
  only the usage event (request id, scope, model, token counts, path, time).
  The `mukoko` channel, for asking from inside the Mukoko app, follows the same rule
  under its own name, so a change to what this chat keeps doesn't change it.
  Built in #125. One exception is disclosed in the app (Settings, Privacy, What Shamwari keeps): so a retry is
  never charged twice, the idempotent-replay path holds the answer in KV for up to
  10 minutes and then deletes it. The footer says exactly this and nothing more.
  Until #125 is deployed the older gateway still stores the conversation, so
  **this wording is only true once that change is deployed**.
- **The drawer is local too: pinned, projects, chats, artifacts.** A _project_ is a
  named group of chats; a chat is in at most one. _Pinned_ is a shortcut to a chat
  or project, not a move. An _artifact_ is one answer the person chose to keep (its
  text and sources), kept apart from the chat so deleting the chat does not lose
  it. All three live in the same IndexedDB (`projects`, `artifacts` beside
  `threads`, database version 2) and go with "Delete history". Nothing about them
  is sent anywhere. These are defaults, chosen so the drawer could ship; they are
  cheap to change while the data is only on the device.
- **Owner decision, 2026-11-11: the mobile app keeps chats on the device (sync is opt-in);
  every other surface (the web chat and Lite) stores them in the database.** This
  supersedes "History is local only" above for the web. The collections already exist in
  Mongo (`shamwari.conversations`: `ownerPersonId`, `lastMessageAt`, `surfaceContext`,
  `licenseClass`, `promoted`; `shamwari.messages`: `conversationId` + `sequence`, unique,
  `licenseClass`), both empty today. The Nyuchi Servers API (`/v1/shamwari/*`) owns the
  messages routes and the Shamwari API (`api.shamwari.ai`) serves them to the apps; Core
  holds no database login. Both are Rust (#66). Until they are live the web chat keeps
  using the device store described below, so nothing breaks. The footer text ("saved on
  this device only") and the `pwa` channel's "no content stored" rule change with the
  web switch-over, in the same release. Rule 2 still holds: only `open_weight` provenance
  trains Mind, whatever is stored.
- **Offline queue.** A question written offline is stored on the device and sent
  when the network returns, with one `Idempotency-Key` per message so a retry
  after a dropped connection is replayed by the gateway instead of answered and
  metered twice.
- **Scope.** The app sends `scope: community` or `platform` and never
  `personal`. A personal question gets the gateway's 409
  (`scope_requires_local_inference`), and the app explains it kindly: personal
  questions need Shamwari Mind on the device, which is not shipped yet. It is
  never rendered as a generic error. A question asked with a personal-scope skill
  on still sends `scope: platform`, with `own_information: true` beside it, which the
  gateway treats as personal scope (see "Skills" below).
- **Language claims.** The footer says "Answered by Shamwari Cloud (a routed
  model). Answers can be wrong, so check anything important." Shamwari is a
  general-purpose assistant (agriculture, weather, news and places first), not a legal
  or government tool, so the wording does not frame it as legal advice. No sovereignty or residency claim is made
  for Cloud.

## Sign-in

Two providers behind one `AuthProvider` interface (`site/src/chat/auth.ts`), so
the second replaces the first without touching the chat:

1. **Developer key (now, isolated).** The person pastes a `sk_shamwari_…` key.
   It is kept in `localStorage` on the device, sent only to the Shamwari API,
   and the screen says it is for testing.
2. **Mukoko Account (built, OFF).** Owner direction, 2026-10-31: a person signs
   in with WorkOS AuthKit and the gateway verifies their **WorkOS access token**
   (shamwari-ai/shamwari#130). **Nothing here mints or stores a per-user key.**
   The page holds the short-lived access token **in memory only** (never
   localStorage, sessionStorage, IndexedDB, a cookie or the Cache API), gets it
   from the session Worker's cookie-authenticated `GET /auth/token`, and
   sends it as `Authorization: Bearer`. Renewals are serialised, because the
   session behind it rotates single-use refresh tokens. A `401` from the gateway
   triggers **one** silent renewal and one repeat of the ask under the same
   `Idempotency-Key`; a second `401` goes to sign-in, never a loop. Sign-out
   clears the token, asks the Worker to end the session, and does not sign back
   in from the cookie. Being offline is not being signed out: a non-secret
   "signed in before" yes/no (`shamwari.mukoko.hint`) is the only thing kept, so
   an offline reload does not throw a signed-in person at the sign-in screen.
   **Mukoko sign-in is the default build mode** (`site/src/chat/auth-mode.ts`); the developer-key screen is built only by `PUBLIC_CHAT_AUTH=developer-key`, and `node check.mjs app` plus `test/app/auth-mode.test.ts` fail a build that comes out in any other mode. The
   session Worker itself (login, callback, cookie, refresh) is a design in
   `docs/chat-signin.md` on #130, not code; the e2e tests run against a stand-in
   for it (`e2e/serve.mjs --stub-auth`). A found-and-fixed detail: the service
   worker passes `/auth/*` and `/callback` (and the old `/lite/auth/*`, `/lite/callback`) straight to the network, or
   it would answer the sign-in redirect from the cached shell.
   **Rollout note:** that pass-through is in the service worker, and a worker
   update waits until every tab is closed. A returning installed-app user who
   keeps the app open would still be served the cached shell for the sign-in
   redirect until they close it. Turn the flag on only after a release has been
   live long enough for workers to have updated (or add a "reload to update"
   prompt first). Also: sign-out removes the chats from the device (a Mukoko
   account belongs to a person, the phone may not), and a sign-out the session
   Worker did not acknowledge is retried before anything else on the next visit,
   so a surviving cookie cannot sign the previous person back in.

## Gateway changes this needs (not made here)

- **CORS.** The gateway sends no CORS headers today, so a browser on
  `shamwari.ai` cannot call `api.shamwari.ai`. It needs an `OPTIONS` answer and
  `Access-Control-Allow-Origin` for `https://shamwari.ai` (not `*`), allowing the
  `Authorization`, `Content-Type`, `Idempotency-Key` and `X-Shamwari-Channel` request headers, and
  `Access-Control-Expose-Headers: Retry-After` (found by the e2e test: without it
  a browser hides `Retry-After` from the page and the app cannot say how long to
  wait). This is a code
  change with tests, and a deploy the owner must approve.
- **Streaming** (SSE) is deliberately out of this phase. The client's
  `onProgress` hook and the answer component are built so it can be added
  without a rewrite.
- **402.** The gateway answers `429 quota_exceeded` when a plan is used up and
  never 402. The app handles both.

## Run it

```bash
cd site
npm ci
node chat-mock/server.mjs        # gateway stand-in on http://localhost:8788
PUBLIC_SHAMWARI_API=http://localhost:8788 npm run dev:app   # http://localhost:4321/chat/
```

Developer keys for the mock: `sk_shamwari_mock_ok` answers; `_402`, `_403`,
`_429`, `_503` return those errors. Asking about `personal` scope returns the
409, and a question containing "slow" takes 3 s.

## Light and dark, and the drawer's density (2026-11-12)

- **Themes are Mzizi's.** `chat.css` imports `@bundu/ui` `globals.css` (tokens and the density layer), then `color-scheme.css`, then
  the brand overlay last. Without `color-scheme.css` nothing set `.dark` or `data-theme`, so a dark phone got a light page with
  white text (the "before" screenshots in `docs/ui-2026-11-12/` are byte-identical in light and dark). Now the page follows
  `prefers-color-scheme`, and an explicit `data-theme="light"` (or `"dark"`) wins. `body` takes its colour and background from the
  tokens. Tests: `e2e/theme.spec.ts`, and the floor audit and axe run in dark.
- **Density is Mzizi's.** `@bundu/ui` 0.14.0: the hit region is 49px always (`--target-floor`); controls are DRAWN at
  `--size-control-sm`, which is 32px on a desktop with a mouse (64rem up, fine pointer, hover, no touch) and 49px everywhere else. The
  drawer's rows (sections, foot rows, chat titles) use that token, a 14px label, a flat look (no border or fill at rest, a soft
  fill on hover, a stronger one and a marker on the open section) and 7px between rows. The foot holds only the
  account row, which opens Settings. Tests: `e2e-desktop/density.spec.ts` (32px, flat, no icons, no overlap, light and
  dark) and `e2e/density-touch.spec.ts` (49px on touch at any width).
- **Owner's list (2026-11-12), each with a test:** labels never break inside a word (rows wrap at spaces only, the chip stays on one
  line, `e2e-desktop/density.spec.ts` at 1000, 1280 and 1440, light and dark); a fixed sidebar column of 17.5rem; the version line and
  the Install button live in Settings, not the drawer's foot or above the composer; the top bar says "Offline mode" and "New chat"
  from 40rem up; controls use the small radius, not the marketing pill; New chat is a quiet outline and the composer is the filled
  control; the foot rows sit under one hairline; muted text is held to 4.5:1 in both themes (`e2e/theme.spec.ts`).
- **Why not `SideNav`:** the package's `SideNav` renders links with tooltips and 44px touch rows; the drawer needs in-page section
  buttons (`aria-current` follows the open section), a non-interactive "coming soon" row and a different set of foot rows, so
  the rows are the chat's own, built from the same tokens, not from numbers of its own.

## The shell as a chat console (2026-11-12)

The drawer and the page were rebuilt to read like the chat consoles people already know. `e2e/shell.spec.ts` covers the new
behaviour; the geometry tests moved with it. Screenshots (light and dark; 390, 1000, 1280 and 1440px): `docs/ui-2026-11-12/shell-*.png`.

- **Drawer** (a slim 17.5rem column from 64rem): the brand and a collapse toggle at the top; plain rows, 16px icons, no fill: New
  chat, Search chats, then the sections (Chat, Projects, Factory, Artifacts, Plugins); the history under muted, collapsible labels
  (Pinned, Recents) and, inside Recents, Today / Yesterday / Previous 7 days / Older; one line per chat, the title cut with an
  ellipsis and the time muted at the right (the hour today, the weekday this week, else the day and month); the open chat has a
  soft fill. Search opens a page of its own (since 2026-12-29); a chat found there opens at the message that has the words, with them marked. The account row is pinned at the bottom and opens
  the Settings page. There is no version line, Install
  pill or big button in the drawer itself.
- **Page:** one centred column (46rem). The top bar is thin and shows the chat's title (it is the page's `h1`; with no messages it
  is the app name, for screen readers only). Replies are plain prose with a quiet row under them (Copy answer, Save answer); the
  person's own question is a soft block at the right. The composer is one rounded container: the text above, a round send button
  below that is muted and disabled until there is text; Enter sends, Shift+Enter is a new line.
- **Chat menu and sources:** pin, project and delete live in a "…" menu beside the chat's title (a popover; Delete still asks first). A
  source is one compact row (Source badge, the section, an "Open source" link) with the document, issuer and date under a disclosure, with a one-line "Taken from a cited source, not guessed."
  The composer's container is its only edge; its focus ring is the container's.
- **Row menu:** each chat in the list has its own "…" (pin, project, delete). With a mouse it shows over the time on hover and on focus;
  on touch it is always there, beside the row. One shared popover, inside the drawer so opening it does not close the drawer.
- **Did this help:** "Helpful" and "Not helpful" under each answer, then one tap for why. Counts only, no text: `docs/product-signals.md`.
- **Not built yet, on purpose:** read aloud (no Shona/Ndebele text to speech), and the "+" attach and microphone buttons (the next piece).

## Mobile drawer and update card (2026-12-28)

This layout supersedes the historical drawer geometry above. The page slides right to reveal the sidebar underneath:
approximately 85% of the mobile viewport, capped so the top toggle remains usable on narrow screens and at enlarged
text settings. Desktop uses a 25% sidebar. The same top control opens and closes the drawer; swipe left on the page,
tap outside or press Escape to close. Reduced-motion preferences are respected.

The sidebar header has a search icon that reveals search on demand. The footer keeps the profile/settings action and
New chat available while history scrolls. User messages use a subdued, theme-aware primary tint. The update prompt
uses shared spacing and centered button labels; update behavior is unchanged.

Browser coverage includes responsive geometry, touch gestures, text scaling, focus, accessibility and the update
prompt. Per-project colors and a persisted profile photo remain separate work. The shared component contract remains
with Mzizi.

## Tasks (2026-12-29, #453)

`#tasks` lists what a person has to do and `#tasks/done` what they finished; `#tasks/<id>` is one task and `#tasks/edit/new` (or
`/edit/<id>`) the form. A task can be started from a chat's menu, and then keeps that chat and its project. Search covers titles,
notes and finished tasks. `src/chat/task.ts` holds what may follow what, `src/chat/tasks-ui.ts` the pages.

- **By hand only.** `open`, `doing` and `completed` are the person's own. The other states belong to an executor, which does not
  exist yet; no step leads to them from a person's task, so the app never looks as if it had done the work.
- **On this device**, in the same per-account store as the chats. Nothing is sent. Delete everything removes tasks too; deleting a
  project keeps its tasks.
- **The board** (`src/chat/board-ui.ts`). `#tasks/board/all` shows the same tasks side by side by where they stand, and
  `#tasks/board/<project id>` those of one project. A menu on each card moves it and its box finishes it, so it works by touch, keyboard and screen reader;
  dragging is an extra for a mouse. The board keeps no order or state of its own. "Needs you" shows only when something is in it,
  because none of a person's own tasks ever is. Done shows the latest ten and links to the rest.
- **A project's icon and colour** (`src/chat/project-icon.ts`). The form offers the 40 subjects and five colours every Mukoko app
  shares (`@bundu/ui/project-icons`). The project stores their names, never a drawing or a colour value; a name this version does
  not know is drawn as a folder and kept. The drawings are one file, `/chat/pages/project-icons.svg`, kept for offline use.
- **In a project** (`src/chat/projects-ui.ts`). `#projects/<id>` shows the project's tasks, chats and saved answers, and
  `#projects/edit/new` (or `/edit/<id>`) names it and says what it is for. A task, chat or answer says which project it is in; a
  project keeps no list of its own, so the project's page and the Tasks page cannot disagree. What a project is for is shown to the
  person only: it is not sent with a question.
- **GitHub repositories** (`src/chat/repositories-ui.ts`). A project can select up to three repositories together from the
  linked account's permitted list. Search filters that list; typing an arbitrary repository is not required or accepted. The gateway
  rechecks access for each question asked in the project's chats; the device
  keeps only which ones were chosen. They are not sent with a question about the person's own information. When one could not be
  read, the answer says so. Signed-in people only.
- **A person's own GitHub account** (`src/chat/github-account-ui.ts`), for repository selection. The panel shows when linking is
  unavailable rather than falling back to a manual name field. **Link GitHub** goes to GitHub, which sends the browser back to `/chat/github/`: that is the app itself under another
  address (`worker/gate.ts`), which takes GitHub's code out of the address before anything else runs (`src/chat/github-return.ts`), opens
  the project the person left and finishes the link as whoever is signed in. What Shamwari does with a private repository is said above
  the choice, before one can be picked. A newly chosen repository goes with a question as `account: true`, with `private: true` only for private visibility; that gives nobody access, because
  GitHub decides what the asking person's account may open. The page never holds a GitHub token.

## Attachments, phase 1: on this device only (2026-11-12)

A "+" at the left of the composer opens **Add context** (2026-12-28: a sheet from the bottom of a phone, a menu over the box from 40rem) with **Add
files**, whose own words say that files stay here and are not read yet, and **Plugins**, which opens the "/" list. On a phone the file chooser
itself offers the photo library, the camera and files, so there is no separate button for each. A microphone records a **voice note**. Both stay on this device and go nowhere: adding, recording and removing make no network request
(`e2e/attach.spec.ts` watches every request), and what is sent with the question is its text and nothing about the attachment.

- **Where they live:** until the question is sent they are in memory only (up to 4 per question, 10 MB each, a voice note up to
  5 minutes). On send they are written to IndexedDB (`files`, database version 3) next to the question, and every chip says
  "Kept on this device. Not sent." A voice note plays from the copy on the device; a file is offered as "Save a copy". Deleting a chat,
  discarding a queued question or deleting history removes its files; starting another chat leaves unsent ones behind.
- **What it does not do:** no transcription (we promise nothing for Shona or Ndebele speech), no reading of a file's contents, no text to
  speech. The model never sees an attachment.
- **CSP:** `media-src 'self' blob:` was added in `scripts/post-build.mjs` so a recording can play from a blob URL made on the device; nothing
  else may load media.
- **Known limits:** attachments are not encrypted on the device (same as the chats); the attachments code (1.5 KB gzipped) loads on the first tap of "+" or the microphone, so the first load stays under its budget.

## Stopping a slow answer (2026-11-12)

Ten seconds after a question is sent, the thinking bubble says the network is slow and offers **Stop**. Stop cancels the request in the browser
(the client already took an `AbortSignal`); the question is kept on this device, marked "Stopped. Your question is kept on this device and
was not answered.", and is NOT queued, so nothing sends it again by itself. The person can **Send now** (under a fresh idempotency key, since
the gateway may still be finishing the first try) or **Discard**. An answer that arrives in the same moment as the click is shown as usual.
It reuses the offline-mode `local` status with `hint: 'stopped'`. Not covered: Stop during a credential renewal waits for the renewal.

## Plain messages (2026-11-13)

Owner's direction: no markdown marks in messages, no chat bubbles, smaller message text, a really small "thinking", and text (not icons) for
the answer actions. An answer is shown with `plainText()` (`render.ts`): headings, bold, italic, code, quotes, rules, tables and fences lose their
marks, list items become plain dashes, `[text](url)` becomes "text (url)" (the address is the pointer to the source); no regex lookbehind (older phones
cannot parse it). The same plain words are copied, shared and saved (a saved answer from before is shown plain). The question is plain text too,
set apart by weight (600), not by a box; message text is 14px (`--fs-small`, the smallest the Bundu floor allows) and "thinking" is 14px and
muted. Copy answer, Share answer (only where the browser can share; closing the sheet is not an error, any other failure copies the text instead)
and Save answer are text buttons. Refusal and error boxes stay: they are notices, not bubbles.

## "Complete your profile" (2026-12-29, off)

While a first name, last name, username or date of birth is missing from a person's Mukoko account, the first row of every page says which, with one link to
the step on `identity.mukoko.com` that asks for them and brings the person back to the page they were on. It is Mzizi's `Notice`, shown by
`chat/profile-card.ts`, which is fetched after the chat itself. It has no close button, and it never blocks the chat.

- **Off** unless the build has `PUBLIC_CHAT_PROFILE_CARD=true` (`chat/features.ts`). Turn it on only when the step is live. The gateway's
  `GET /v1/profile/missing` (`gateway/src/profile.ts`) names what is missing, never what a person gave. The Servers API answers only for the
  people it is being tried with; everybody else gets a 404 and sees no row.
- It stays hidden when nothing is missing, signed out, offline, in offline mode, on any error or an answer without the list, and while the
  phone's keyboard is open. It asks again when the person comes back to the app, so it goes once the step is done.
- The words are in English in all three languages until a fluent reader has written the Shona and Ndebele lines.

## Skills: Agent Skills from SKILL.md, with a builder (2026-11-17)

Owner's request (2026-11-17), answering the audit in #291 ("Skills as SKILL.md: FAIL, the tab exists with no loader"). The drawer's
**Plugins** row opens again, on a **Skills** tab first (Plugins and MCP list the official first-party servers, on Mzizi's `PluginItem`, with no state or button until chat calls them). It is on by default;
a build with `PUBLIC_CHAT_SKILLS=false` leaves it out and Plugins goes back to a "Coming soon" row (`chat/features.ts`, held by
`check.mjs` and `test/app/features.test.ts`).

- **The standard.** A skill is an [Agent Skill](https://agentskills.io): a `SKILL.md` with YAML frontmatter and a Markdown body. The
  rules are copied from the spec at source, `github.com/agentskills/agentskills` `docs/specification.mdx` and its reference validator
  `skills-ref/src/skills_ref/validator.py`, both at commit `83021e2be457a9b6679148719c1f6074f0ad975e`: `name` 1-64 characters (after
  NFKC), lowercase letters, digits and hyphens, no leading, trailing or double hyphen; `description` 1-1024 characters; optional
  `license`, `compatibility` (1-500), `metadata` (string to string) and `allowed-tools`; no other field. Where the spec's prose (a-z,
  0-9) and its validator (any lowercase Unicode letter) differ, Lite follows the validator. Shamwari's own limit, not the spec's: the
  instructions are at most 12,000 characters, because a skill that is on travels with every question.
- **Reader and writer:** `chat/skill.ts` (`parseSkillMd`, `validateSkill`, `writeSkillMd`), with `test/app/skill.test.ts`. The YAML
  reader is a small subset (plain, quoted, `|` and `>` values, `#` comments, one level of `metadata`); anything else is refused with its
  line number, never guessed. What it writes any YAML reader can read.
- **The builder** (`chat/skills-ui.ts`, loaded with the Plugins section, so the first load does not carry it): name, description and
  instructions, checked live against the spec; each field says what is wrong under it once it has been typed in (`aria-invalid`,
  `aria-describedby`), and Save moves focus to the first field still wrong rather than being disabled. Edit, delete (asks first), export
  (`SKILL.md`; put it in a folder named after the skill, as the spec asks) and import (a `.md` file; one with fixable problems opens in
  the form, a field the spec does not allow is named and left out on save). Two skills cannot share a name.
- **Three sources.** _Personal_: written in Lite (scope `personal`). _Platform_: published by Shamwari (scope `platform`, read-only;
  `PLATFORM_SKILLS` in `chat/skills.ts` is loaded from the canonical `SKILL.md` files under `skills/`). _Plugin_: imported from a SKILL.md file
  (another tool's, or the person's own), with the scope chosen when it is saved (a skill written here too, since 2026-12-29), `personal` unless the person picks the other option.
- **Added from GitHub** (`chat/added-plugins.ts`, on the Plugins tab, 2026-12-29, #493). A person names a public repository set up as a
  plugin, reads every skill in it word for word, and adds it. Its skills are kept as `source: 'plugin'` with `from`: the repository,
  the commit, the folder and the name. A stranger wrote them, so they are never picked by themselves, the plugin and its skills go
  by their address and never by a name of their own, and a question carries **where they are**, never their text (`added_skills`;
  the gateway reads the text itself, `gateway/src/added-skills.ts`). Commands, agents, hooks and online tools are named, not used.
  Once such a skill has helped with an answer, its words may steer the rest of that chat. So from then on links in the chat's
  answers are shown as plain words, private repositories are left out of its questions (the answer says so), and those answers are
  not saved to the person's account, which has no place to keep the mark.
  **Checked by Shamwari** is the list above it: the plugins on our marketplace, from the gateway (`GET /v1/plugins/checked`), each
  at the one commit we read. It is hidden when there is nothing on it or it cannot be had. It is called checked
  only while that version is on the list: nothing about it is kept on the device; everything else above holds for it too.
- **Storage.** On the device: IndexedDB `skills` (database version 4), per person like the chats. Each skill is one self-contained
  record, `{ id, source, scope, skillMd, createdAt, updatedAt }`, where `skillMd` is the whole SKILL.md text and the source of truth,
  so it can move to the person's Bundu Cell (proposed, `siafuDB/cell`, owned by another team) without being reshaped. Deleting chat
  history does not delete skills; the person deletes them in the tab. Syncing skills to the person's server-side profile is **not built**
  (a follow-up), and neither is Cell.
- **Which skill a question gets** (owner, 2026-12-28: "the skills selection should be automatic"). Shamwari picks from its own skills by
  itself, on the device: each published SKILL.md lists the words that call for it in `metadata.when`, and `chat/skill-fit.ts` matches the
  question against them, in English, Shona and Ndebele. A short follow-up is read with the question before it. The question says which skill
  it was given ("Skill: Zimbabwe law and tax") and a retry sends the same one. "/" in the message box picks any skill on purpose, for the
  chat, until its chip is closed; at most 3 go with one question. A skill the person wrote or imported is **never** picked for them: a
  personal one stops the AI model from being asked at all, so that is theirs to choose. There is no switch in the Skills tab any more.
  The words are a first list: a fluent Shona and a fluent Ndebele reader should check them.
- **Rule 1.** A personal-scope skill never leaves the device. A question asked while one is on is marked `ownInformation`; its request
  carries `own_information: true` and **no skill text at all** (`chat/skills.ts`), and the gateway treats it exactly as a question its
  own rules flag: personal scope, no edge embedding, no completion, only the cited Ground passage, and Core is told
  (`needs_own_information`). The gateway reads the flag in `resolveScope` (`gateway/src/scope.ts`), where it can only add the personal
  flag, never remove it; an explicit `scope: personal` is still the 409. Such a question and its answer are also kept out of the context
  of later questions that are not personal. If the skills cannot be read when a question is asked, it is treated as personal (fails
  closed). Platform-scope skills go as `skills: [{ name, description, instructions }]` (at most 3) and the gateway adds them after the
  constant system prompt and the Ground context, never in place of it (`gateway/src/skills.ts`); as a second check it runs the personal
  rules over each skill's own words, and a skill that looks personal makes the request personal scope too. Tests:
  `gateway/test/scope-decision.test.ts` ("skills: ..."), `site/test/app/skills.test.ts`, `site/e2e/skills.spec.ts`.
- **Languages.** What the chat says is in `strings.ts`, `strings-sn.ts` and `strings-nd.ts`; what only a page says is in `page-strings.ts`, out of the first load (a test checks this). The builder's words are English in the Shona
  and Ndebele files (the fallback those files already use for Plugins, Skills and MCP) except Cancel, Delete and Name, which reuse words the
  files already have. A native speaker should write the rest.
- **Published platform skills** (#435): `skills/zimbabwe-law-and-tax`, `skills/shona-ndebele-drafting`,
  `skills/shamwari-api-and-opencode`, `skills/skill-and-plugin-builder` and `skills/mcp-server-builder`. They appear in the Skills tab as "From Shamwari", can be picked and exported, and cannot
  be edited or deleted there. Tests: `site/test/app/platform-skills.test.ts`, `gateway/test/platform-skills.test.ts`.
- **Not built yet:** sync to the profile; skill resources beyond `SKILL.md`
  (`scripts/`, `references/`, `assets/` are not read, and a skill's `allowed-tools` grants nothing: Lite runs no tools).
- **Budget:** the first load went from 49,316 to about 50,800 bytes gzipped of the 51,200 R2 budget (the new English strings, the
  record type and the skill path in the send code); the builder and the SKILL.md reader load only when the Plugins section is opened.

## A denser, quieter chat, modelled on OpenCode (2026-11-18, #329)

Owner, 2026-11-18: "light needs a significant update. The ui is too bulky … I want to model my ui around opencode." The
design language of OpenCode's web app was taken (no code, no assets): dense, quiet and text first.

- **Shape.** A thin session list on the left (a slide-over below 64rem; from 64rem a 17.5rem column that the top bar's panel
  button hides and shows, remembered on the device), a small top bar (the chat's title and a monospace subtitle, then the
  command button, the offline badge and New chat), one reading column of at most 46rem, and one prompt box docked at the
  bottom. Hairline borders and the small radius; no cards around messages and no bubble around the answer. The person's turn
  is a compact tinted block; the answer is plain text.
- **Parts.** Sources are one line each under a quiet "Sources" label (› Source, the section, Open source), opening to the
  detail; the skills a question went with are a monospace part line under it ("Skill: Zimbabwe law and tax", or that a personal
  skill was on). Monospace is used only for metadata (times, the kind of question, keys, hints).
- **The prompt box.** "+" (Add context), the model ("Automatic"), the microphone and Send. The mode chip (General, Personal, Offline mode)
  went on 2026-12-28: a chip at the top of the box already says when offline mode or a picked skill is on. Rule 1 is unchanged: the
  client sends only `platform` (or a saved `community`), and a personal skill sends `own_information: true` and no skill text.
- **"/"** (`picksFor` in `chat/commands.ts`): at the start of the message or after a space, lists what a question can be asked with, under
  a heading per kind. Skills today; plugins and connectors join it when there are any (#436). Picking one removes only the "/word". When
  nothing matches the list goes, so "/" is then only a character.
- **Commands** (`chat/commands.ts`, loaded on first use and precached): Ctrl/Cmd+K anywhere, or the top bar's button. They are the
  chat's existing actions: New chat, Search chats, Plugins, Projects, Artifacts, pin, export this chat as a text file (on the device; nothing is sent), delete, Offline mode, the
  three languages, dark, light or device theme, collapse the list, Settings, Install, sign out and the privacy page. Up and Down
  move, Enter runs, Escape closes and keeps what was typed. Both
  lists are the listbox pattern with `aria-activedescendant`, so focus stays where the person is typing.
- **Kept:** the Bundu floor (17 px body, 14 px text, 49 px hit regions on touch, 32 px drawn with a mouse from 64rem behind a
  49 px hit overlay, 14 px inset, 7 px gaps, 1.5 leading), 7:1 for quiet text, dark following the device, every id, the drawer's
  sections, the Skills tab and builder, Settings, sign-in, offline and the service worker.
- **Removed:** Tailwind and `AppShell` from the app build, and the 13 KB of `@bundu/ui` tokens the chat never used (all minerals,
  heritage, status, tier and chart colours), the decorative mark on the empty screen, and the HTML comments that shipped with the
  page. CSS went from 24.2 KB to 6.0 KB gzipped and the whole first load from 50.8 KB to 31.3 KB; first-load JS went from 19.4 KB
  to 19.7 KB (the keyboard shortcuts and the list toggle; the menu itself is a lazy part).
- **New strings** (`commands`, `commandPlaceholder`, `commandsEmpty`, `keyHints`, `exportChat`, `themeDark`, `themeLight`,
  `themeDevice`) are English in the Shona and Ndebele files, as the skill builder's are, until a native speaker writes them.
