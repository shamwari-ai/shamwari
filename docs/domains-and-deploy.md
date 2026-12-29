# Two Workers, two hostnames: the app and the marketing site

Owner decision, 2026-10-31. Tracking: #83. This is the map of what lives where and the
exact order to switch it on.

**Status, 2026-11-11:** `shamwari-app` is deployed (created with Wrangler from `staging`, not yet
connected to GitHub as a Workers Build, so it is redeployed by hand with
`npx wrangler deploy --config app/wrangler.jsonc` from `site/`). The apex `shamwari.ai` was moved to it
with the Workers custom-domains API (`override_existing_origin`), `www.shamwari.ai` stays on
`shamwari-site`, and `api.shamwari.ai` is the gateway. The root `/` sends a signed-in visitor to the chat at
`/chat/` (since 2026-11-18; the app was at `/lite/` before, and `/lite/` now redirects to `/chat/` for a release,
see `docs/chat-app.md`). The sign-in secrets are not bound yet, so sign-in answers 503 (the chat
is built in Mukoko sign-in mode, the default, so it shows the sign-in screen). To undo the apex move, point `shamwari.ai` back at `shamwari-site` with the
same API call, restore the apex line in `site/wrangler.jsonc` and **remove it from
`site/app/wrangler.jsonc`** (otherwise the next hand deploy of `shamwari-app` takes the apex back).

## What lives where

|                 | Shamwari Chat (the app)                     | Marketing site                                                 |
| --------------- | ------------------------------------------- | -------------------------------------------------------------- |
| Worker          | `shamwari-app`                              | `shamwari-site` (the existing one)                             |
| Hostname        | `https://shamwari.ai` (the apex)            | `https://www.shamwari.ai`                                      |
| Pages           | `/chat/` only. `/` answers 302 to `/chat/`. | Home, Blueprint, Project, Contact, `sitemap.xml`, `robots.txt` |
| Source          | `site/app-src/`, `site/app-public/`         | `site/src/`, `site/public/`                                    |
| Astro config    | `site/astro.app.config.mjs`                 | `site/astro.config.mjs`                                        |
| Wrangler config | `site/app/wrangler.jsonc`                   | `site/wrangler.jsonc`                                          |
| Build           | `npm run build:app` into `site/dist-app/`   | `npm run build` into `site/dist/`                              |
| CI job          | "Chat app (…)" and "Chat app e2e (n/3)"     | "Landing page (build, links, tokens, size)" (name unchanged)   |
| Canonical URLs  | `https://shamwari.ai/chat/`                 | `https://www.shamwari.ai/...`                                  |
| Service worker  | scope `/chat/` (and the retiring `/lite/`)  | none                                                           |

The API is a third hostname, `https://api.shamwari.ai` (the `shamwari-gateway` Worker).

**Neither build can carry the other's pages.** `site/check.mjs` fails the marketing build
if it contains any `/lite/` or `/chat/` file, and fails the app build if it contains any page
that is not `/chat/`, any file under `/lite/` other than the retiring service worker, if the root
can go anywhere but `/chat/`, or if a redirect goes anywhere except `/chat/` or the marketing origin. Canonical and social URLs must be on each Worker's own
origin. The app Worker redirects the three old apex marketing links (`/blueprint/`,
`/project/`, `/contact/`) to `www`; a redirect is not serving a page.

**"Open chat" on the marketing site** points at `https://shamwari.ai/chat/`, the chat this
Worker serves. It is **not shown until the chat is released** (build variable
`PUBLIC_CHAT_LIVE=true` on the marketing build). Until then it shows "Get in touch", because a
link to a chat that cannot answer yet would say the chat is ready when it is not.

## What the code now assumes about hostnames

- **CSP** on the app (`site/scripts/post-build.mjs`): `script-src 'self'` (the app origin
  itself), `connect-src 'self' https://api.shamwari.ai`. The API origin is read from the
  built page, so the policy and the app cannot disagree, and `check.mjs` verifies it.
- **CORS** on the gateway (`CORS_ORIGINS`) allows only `https://shamwari.ai`, the app
  origin, so the chat works the day the gateway with this change is deployed. `www` is not
  listed: the marketing site makes no API calls. Until that deploy, the deployed gateway
  still lists both origins, which is harmless.
- **Service worker** scope `/chat/` on the app origin; it passes `/auth/*` and `/callback` (and the old
  `/lite/auth/*`, `/lite/callback`) straight to the network. `/lite/sw.js` is the retiring worker that
  replaces the old app's worker on devices that used `/lite/` (`docs/chat-app.md`, "Moving from /lite/ to /chat/").
- **WorkOS redirect URI**: `https://shamwari.ai/callback` (the sign-in is at the root of the origin since 2026-11-12, so
  the session does not depend on the app's path; it was `/lite/callback` from 2026-11-01 and `/chat/callback` before
  that). The WorkOS application must also allow the sign-in start `https://shamwari.ai/auth/login` and the logout
  return `https://shamwari.ai/`. The old `https://shamwari.ai/lite/callback` and `/lite/` stay registered while the
  old addresses redirect (one release); remove them after.
- **The shared brand overlay** is `@bundu/ui/styles/brand-shamwari.css` from the pinned `@bundu/ui` 0.17.0 package. The marketing site imports it in `site/src/styles/global.css`; Shamwari Chat takes the same `--primary`/`--ring` values from that file when `site/scripts/chat-tokens.mjs` generates `site/src/chat/tokens.css`.

## Switching it on: the order matters

_Done on 2026-11-11, in a different way from the steps below:_ the app Worker was created with Wrangler
rather than from GitHub (step 2), and the apex was moved with the Workers custom-domains API rather than
two dashboard taps (step 5). The step 6 file change is in the repo. Steps 1, 3, 4 and 6 stand as written;
what is still open is the sign-in section below, and connecting `shamwari-app` to GitHub so it deploys itself.
Step 7 is gone: since 2026-11-18 there is one chat, at `/chat/`.

Everything below is done in the Cloudflare dashboard, on a phone is fine. Do the steps in
this order; each one is safe to stop after.

**Two gates before step 5 (moving the apex).** Both come from the code review of this change:

- **`https://shamwari.ai/chat/` must already answer.** After the move the apex root redirects there.
  Met since 2026-11-18: the app itself is served at `/chat/` by `shamwari-app`, so the apex and `/chat/` move together.
- **Do step 6's config change in the same sitting.** Until `site/wrangler.jsonc` stops
  declaring the apex, the next routine deploy of `shamwari-site` can try to take it back from
  `shamwari-app`, and whether Wrangler does that is **not verified**. Merge step 6's change
  straight after the move, and pause `shamwari-site`'s automatic deploys in between if you
  can.

1. **Merge the code.** The stack and this change reach `main` only when the owner says.
   Nothing changes for visitors yet: `shamwari-site` keeps serving both hostnames until
   step 5. **Also add the check names `Chat app (build, check, unit)` and
   `Chat app e2e (1/3)` to `(3/3)` to the repository's required status checks.** The old name, `Landing page (build, links,
tokens, size)`, now covers the marketing site only; without the new one, a change that
   breaks the chat can merge on a green marketing check.
2. **Create the app Worker from GitHub.** Workers & Pages, Create, Import a repository,
   choose `shamwari-ai/shamwari`. Name it `shamwari-app`. **Root directory `site/app`**: Workers Builds
   reads the default `wrangler.jsonc` in the root directory and checks its `name` against the Worker's
   name, so the app's config is `site/app/wrangler.jsonc` (name `shamwari-app`) and `site/wrangler.jsonc`
   stays the marketing site's. Build command
   `cd .. && npm ci && npm run build:app` (no flag: Mukoko sign-in is the default, and `check.mjs app` fails a build
   that comes out in the developer-key mode, which is only built by `PUBLIC_CHAT_AUTH=developer-key` for local work;
   an earlier version made `mukoko` an opt-in flag, and a build without it shipped "Mukoko sign-in is coming soon"
   to everyone). Do not set `PUBLIC_CHAT_AUTH` on the Workers Build. Deploy command `npx wrangler deploy`.
   Non-production branch deploy command `npx wrangler preview` (needs the `previews` block already in the
   file). Production branch `main`.
   (It is the same repository as `shamwari-site`; it is a second Workers Builds project.)
3. **Check it on its own address.** Open `https://shamwari-app.nyuchi.workers.dev/chat/`.
   The chat should load, and `https://shamwari-app.nyuchi.workers.dev/` should redirect to
   it. It cannot answer a question yet: it calls `https://api.shamwari.ai`, which does
   not exist until step 4. Do not go on if the page does not load.
4. **Give the gateway its hostname.** Workers & Pages, `shamwari-gateway`, Settings,
   Domains & Routes, Add, Custom domain, `api.shamwari.ai`. Check
   `https://api.shamwari.ai/health` shows `ok`. (The gateway already allows the app
   origin; see the CORS note above.)
5. **Move the apex, in two quick taps.** The apex is attached to `shamwari-site` today and
   a hostname can belong to only one Worker, so it has to be released first. Have both
   screens open. In `shamwari-site`, Settings, Domains & Routes, remove `shamwari.ai`
   (leave `www.shamwari.ai`). Straight away, in `shamwari-app`, Settings, Domains & Routes,
   Add, Custom domain, `shamwari.ai`. If the dashboard offers to move the domain from
   `shamwari-site`, accept that instead: it avoids the gap. The apex is without a Worker
   for the few seconds between the two taps; that is the one unavoidable moment, and it
   is why this step is last before the check.
6. **Verify.** `https://shamwari.ai/` goes to `/chat/`, which shows the chat. `https://www.shamwari.ai/` shows the
   marketing site. `https://shamwari.ai/lite/` redirects to `/chat/`. `https://shamwari.ai/blueprint/` redirects to `www`. `https://www.shamwari.ai/chat/`
   is a 404.
   **Then make the files match the dashboard, in ONE small change:** add
   `{ "pattern": "shamwari.ai", "custom_domain": true }` to `routes` in
   `site/app/wrangler.jsonc` and delete that same line from `site/wrangler.jsonc`.
   It is deliberately not done in advance: dropping the apex from `shamwari-site`'s file
   before the move could let a deploy release it with nothing else holding it, and
   declaring it on `shamwari-app` before the move would make a deploy fight for it.
   Whether `wrangler deploy` removes a custom domain that is missing from the file is
   **not verified**, which is the reason to keep the two in step. Watch the first deploy
   of each Worker after this change and confirm the hostnames are still attached.
7. **Removed 2026-11-18.** This step used to switch the root between a main chat at `/chat/` (a LibreChat
   fork) and the light chat at `/lite/` with a `CHAT_LIVE` variable. The fork was dropped (owner decision,
   2026-11-18, `docs/chat-app.md`): this app is the chat, at `/chat/`, and the root sends everyone there.
8. **Later, not now:** register the WorkOS redirect URI `https://shamwari.ai/callback`;
   (Mukoko sign-in is on by default now and needs no build setting); set
   `PUBLIC_CHAT_LIVE=true` on the marketing build when the app is released.

**If something is wrong after step 5:** in `shamwari-app` remove `shamwari.ai`, then in
`shamwari-site` add `shamwari.ai` back. The marketing site serves both hostnames again,
as it does today.

## Before sign-in can work, and what the gate does

The session Worker (`site/worker/`, see `docs/chat-signin.md`) ships inside `shamwari-app`, and it is also
the **gate** in front of the chat: it runs first for `/chat/*` (the build output is under `/chat/_astro/`, inside the session cookie's Path)
(`assets.run_worker_first`), and serves the page and its scripts only to someone with a session. An
unauthenticated request for `/chat/` is sent straight to the AuthKit hosted sign-in. The only things served
without a session are the privacy page (`/chat/disclaimer/`), the manifest, the three install icons, the
service worker and the stylesheets (the list is in `site/worker/gate.ts` and is asserted exactly by
`site/test/worker/gate.test.ts`), plus the two root icons (`/favicon.png`, `/apple-touch-icon.png`), which the
Worker does not see. The Worker also runs first for `/lite` and `/lite/*`, the app's old address: it answers
301 to the same path under `/chat/` (query kept, `no-store`), except the old sign-in routes, which keep their
behaviour, and `/lite/sw.js`, the retiring service worker, which it serves to anyone.

1. **The two secrets are bound by name, with no values in git.** `site/app/wrangler.jsonc` binds
   `WORKOS_API_KEY` to the Secrets Store secret `CONSOLE_WORKOS_API_KEY` and `COOKIE_PASSWORD` to
   `SESSION_SECRET` (store `56f84bfa8a564c54a95dbf4f4b4281b4`). Both are the shared Mukoko secrets.
   Nothing is created by hand for them.
2. The gate **fails closed**. If either secret does not resolve, a request for the page is a `503` with a
   `Retry-After`, never the page; the public pages above still answer.
3. The first deploy of `shamwari-app` also creates the `SessionRefresh` Durable Object (a migration
   in the same file). It shows up under Workers & Pages > shamwari-app > Bindings.
4. Sign-in cannot be tried on the `workers.dev` address: WorkOS accepts only
   `https://shamwari.ai/callback`. Test it after the apex is attached to `shamwari-app`.

### Verify after deploy

The deploy is a separate, manual step. Nothing in the repository can show that the deployed Worker has the
latest config (when this was written, `shamwari-app` as deployed listed no secret bindings, only its plain
variables and the Durable Object), so check these against `https://shamwari.ai` after deploying:

- [ ] **First, redeploy `shamwari-app` from this change, then look at the dashboard.** Workers & Pages > `shamwari-app` >
      Settings > **Bindings** must list `WORKOS_API_KEY` and `COOKIE_PASSWORD` (Secrets Store), `SESSION_REFRESH` (Durable
      Object) and `ASSETS` (Assets). A Worker that lists none of the secrets was deployed before they were added to
      `site/app/wrangler.jsonc`: it will answer `503` to every page until it is redeployed with them. Then the Secrets Store
      must hold `CONSOLE_WORKOS_API_KEY` and `SESSION_SECRET` (it did when this was written; names only, never values).
- [ ] `GET /chat/` and `GET /` with no cookie answer `302` to `/auth/login`, not `503`, and not the page.
- [ ] `GET /chat/_astro/<any script>.js` with no cookie answers `401`.
- [ ] `GET /chat/disclaimer/`, `/chat/manifest.webmanifest`, `/chat/sw.js` and `/lite/sw.js` answer `200` with no cookie.
- [ ] `GET /lite/?x=1` answers `301` to `/chat/?x=1`; `GET /lite` answers `301` to `/chat/`.
- [ ] Signing in from `/auth/login` lands on `/` (then the app) and the chat loads; `/auth/token` answers `200`; the session cookie is `Path=/`.
- [ ] The old addresses redirect: `/lite/auth/login` is a `302` to `/auth/login`, `/lite/callback` a `302` to `/callback`, `POST /lite/auth/logout` a `307` to `/auth/logout`.
- [ ] `https://shamwari.ai/callback` completes (it is the registered redirect URI).
- [ ] With the cookie cleared, `/chat/` is a `302` to sign-in again.
- [ ] On a phone that used `/lite/` before: opening `/lite/` once more lands on `/chat/` (after one reload), with the
      chats still there.
- [ ] Bindings for `WORKOS_API_KEY`, `COOKIE_PASSWORD`, `SESSION_REFRESH` and `ASSETS` are listed on the Worker.

## Things this has not verified

- **What `wrangler deploy` does to a custom domain that is not in the file.** See step 6.
  Until the move, both files are left as they are for exactly this reason.
- Whether Cloudflare offers a gap-free move of a custom domain between Workers. The steps
  assume it does not, and say so.
- That `api.shamwari.ai` can be added: the owner reported there is no DNS or custom domain
  for it yet, and it needs the `shamwari.ai` zone to be on Cloudflare, which the existing
  custom domains suggest it is.
- The two Workers Builds projects both read this repository. A change that touches only the
  app triggers a build of both; each only deploys its own output.

## WorkOS sign-in on the app Worker (2026-11-11)

`site/app/wrangler.jsonc` binds `WORKOS_API_KEY` (from `CONSOLE_WORKOS_API_KEY`) and `COOKIE_PASSWORD` (from
`SESSION_SECRET`) out of the account's Secrets Store, the shared Mukoko secrets. Deploy with
`npm run deploy:app` from `site/`, which builds (Mukoko sign-in is the default; nothing to set) and then runs `wrangler deploy`.
After a deploy, `GET /auth/login` should answer 302 to the Mukoko Account sign-in page; a real sign-in
needs a person and a registered redirect URI (`https://shamwari.ai/callback`).

## Automatic release to production (shamwari-ai/shamwari#201)

The repository is trunk-based: every pull request targets `main` and merges through the merge queue
once CI is green. A merge to `main` reaches production without a manual step. Only a major version
is gated; it is never automatic.

1. A PR merges to `main` through the queue.
2. **Release:** the organisation's `bundu-release` GitHub App (installed across the organisation;
   nothing to configure in this repository) tags the merged commit `vX.Y.Z` and publishes the
   GitHub release. Not every merge is a release. The tag lands minutes after the build starts, so a build
   names itself by the last release and the merges since: `v0.8.28+2` is the second merge after
   v0.8.28 (`site/scripts/release-version.mjs`). A merge that changes nothing in the chat app
   deploys it again but leaves `sw.js` as it was, so nobody is asked to update.
3. **Main only:** the release moves `main`; the platforms (step 4) do the deploying.
4. **Deploy:** when `main` updates, Workers Builds deploys `shamwari-site` (connected) and
   `shamwari-app` (once the owner connects it in the Cloudflare dashboard). The gateway Worker
   and Core deploy the same way, through their own platform connections (owner decision,
   2026-11-13, shamwari-ai/shamwari#266: no deploy secrets in GitHub): **Cloudflare Workers
   Builds for `shamwari-gateway`** and **Fly's GitHub deployment for `shamwari-core`**. Neither
   is gated on CI; `main` only moves through the merge queue, and step 5 checks the gateway's `/health`
   address afterwards. The
   owner's one-time steps for both are in docs/core-fly-runbook.md, Deploy. Until they are
   done, the gateway and Core are deployed by hand
   (`.github/workflows/deploy.yml` is the manual break-glass version and needs secrets
   the owner has chosen not to add).
5. **Smoke:** `smoke-production.yml` checks production for up to 18 minutes: `/chat/`
   unauthenticated is a 302 to `/auth/login`; `/lite/` is a 301 to `/chat/` with its query; `/chat/disclaimer/`,
   `/chat/manifest.webmanifest`, `/chat/sw.js` and `/lite/sw.js` are 200; a `/chat/_astro/*.js` script named in
   `sw.js` is 401 without a session; `www.shamwari.ai` is 200; `/health` is 200 on the gateway
   and the GitHub App; after a release, the `commit` in the gateway's `/health` holds the newest change to `gateway/` (its build
   runs `npm run deploy`, which tags the version with the commit); the gateway's `/ready` says `ready` (it asks the Servers API over the private link, because the
   public address answers GitHub's machines with a bot check); and `/auth/login`, followed through every redirect, does not end on
   `redirect-uri-invalid` (the WorkOS redirect address is registered; docs/chat-signin.md). It also runs every 30 minutes. On failure it opens an
   issue (or comments on the one that is open).

**Rollback:** for the gateway and Core, `npx wrangler rollback` in `gateway/` and `fly releases` / `fly deploy --image`
(docs/core-fly-runbook.md, Rollback); nothing rolls back by itself. For the
`shamwari-app` and `shamwari-site` Workers: Cloudflare dashboard, Workers & Pages, the Worker, Deployments, roll back to the
previous version (a deploy keeps the previous version ids), then fix forward on `main`.

The repository's own `release-to-main.yml` (which needed the secrets `RELEASE_APP_ID` and
`RELEASE_APP_PRIVATE_KEY`) is retired: the `bundu-release` app does that job for the whole
organisation.
