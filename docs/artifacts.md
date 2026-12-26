# Cloudflare Artifacts: Factory checkpoints and Ground corpus revisions

Tracking: #431. Related: #430 (unified Chat ↔ Build, Artifacts tab), #330
(Factory). Code: `factory/src/artifacts.ts`, `gateway/src/artifacts.ts`.

Cloudflare Artifacts is Git-compatible versioned storage. Shamwari uses it
for two platform-scope jobs:

1. **Factory build checkpoints.** One repository per Factory workspace.
   Each checkpoint is a commit with metadata (session, project, step,
   timestamp, summary, file diff and snapshot ref). A sleeping Sandbox
   otherwise loses its clone (`docs/factory.md`).
2. **Ground corpus revisions.** One public repository, `ground-corpus`,
   holds snapshots of the public corpus and `core/eval/` datasets so a
   citation or retrieval audit can name an exact revision.

**Hard constraint.** Platform-scope only. Personal-scope content is refused
(`scope: "personal"` → 409). `docs/scaling-and-memory.md` still marks
personal storage on Cloudflare as undecided; this change does not decide it.

## Binding is optional

`wrangler.jsonc` in `gateway/` and `factory/` does **not** declare the
Artifacts binding yet. The Nyuchi Web Services account had no Artifacts
namespace when this was written (2026-12-26). Until the owner provisions
one:

- Workers start and deploy as today.
- `GET /health` on the gateway reports `"artifacts": false`.
- List endpoints return `{ "configured": false, "artifacts": [] }` (or
  `revisions`).
- Writes answer 503 `unconfigured`.
- Unit tests use `MemoryArtifactsClient`; they do not need a namespace.

Do not add the binding to `wrangler.jsonc` before the namespace exists:
`wrangler deploy` would fail, and Factory's `test/config.test.ts` allow-list
would fail until that test is updated in the same reviewed change.

## Owner steps to switch Artifacts on

None of these is done by this change.

1. **Namespace.** In the Nyuchi Web Services account
   (`125a2dfbc21f76a25c980609609e8218`), create a namespace, for example
   `shamwari`. Dashboard: Artifacts → Namespaces. API:

   ```http
   POST /accounts/125a2dfbc21f76a25c980609609e8218/artifacts/namespaces
   { "name": "shamwari" }
   ```

   Wrangler can list and inspect namespaces
   (`npx wrangler artifacts namespaces list`). Creating a repo under a
   namespace name that does not exist also creates the namespace
   (Cloudflare docs, "Namespaces"). Prefer creating it explicitly so the
   jurisdiction is chosen once
   ([data localization](https://developers.cloudflare.com/artifacts/guides/data-localization/)).

2. **Binding.** After the namespace exists, add to **both**
   `gateway/wrangler.jsonc` and `factory/wrangler.jsonc`:

   ```jsonc
   "artifacts": [
     { "binding": "ARTIFACTS", "namespace": "shamwari" }
   ]
   ```

   Factory's `test/config.test.ts` allow-list must gain `"artifacts"` in
   the same change. Local `wrangler dev` uses the Artifacts simulator
   unless `remote = true` is set on the binding.

3. **Deploy** gateway (and Factory, once that Worker is live). Confirm
   `GET https://api.shamwari.ai/health` reports `"artifacts": true`.

The binding is not a secret. Repo-scoped Git tokens are minted at runtime
with a short TTL and never stored in git.

## Repositories

| Name | Purpose |
| --- | --- |
| `fw-<sha256(owner)[0:40]>` | One Factory workspace. Gateway keys `owner` by `ownerPersonId` (else `ownerEntityId`). Factory keys it by the verified WorkOS `sub`. |
| `ground-corpus` | Public Ground corpus and eval snapshots. Shared, not per person. |

Repo names follow Artifacts rules: start with a letter or digit, then
letters, digits, `.`, `_` or `-`.

Each Factory checkpoint commit contains the snapshot files plus
`.shamwari/checkpoint.json`. Each Ground revision commit contains the
snapshot files plus `.shamwari/revision.json`. The Git commit hash is the
version id citations and audits can pin.

Writes from the Worker use the Artifacts binding to create or open the
repo and mint a short-lived write token, then `isomorphic-git` (MIT) to
commit and push. Reads use the binding (`log`, `readFile`) and never
return a Git token to the browser.

## HTTP APIs

Authenticated like the rest of `/v1` (Bearer API key or WorkOS token).
Not metered. CORS allows the chat origin `https://shamwari.ai` so the
Artifacts tab can list and fetch.

### Gateway (`api.shamwari.ai`)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/v1/artifacts` | List the caller's Factory checkpoints. Query: `session`, `project`. |
| `POST` | `/v1/artifacts/checkpoints` | Save a checkpoint. Body: `summary`, `files[{path,content}]`, optional `sessionId`, `projectId`, `step`. |
| `GET` | `/v1/artifacts/:id` | Fetch one checkpoint, including the snapshot. `:id` is the checkpoint id or commit hash. |
| `GET` | `/v1/ground/revisions` | List Ground corpus revisions. |
| `POST` | `/v1/ground/revisions` | Save a public corpus / eval snapshot. |
| `GET` | `/v1/ground/revisions/:id` | Fetch one revision. |

### Factory (once the Factory Worker is live)

Behind the Factory session gate, on the person's own workspace:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/checkpoints` | List. Query: `session`, `project`. |
| `POST` | `/checkpoints` | Save. Same body as the gateway, without `owner` (the gate names the person). |
| `GET` | `/checkpoints/:id` | Fetch one. |
| `POST` | `/checkpoints/fork` | Fork this workspace repo. Body: `targetOwner`. Short-lived tokens stay on the Worker. |

Checkpoint routes do not start the Sandbox container.

## What is not stored

- Chat transcripts, memories, personal skills, or any personal-scope
  Ground result.
- Artifacts Git tokens, WorkOS tokens, or API keys.
- Other people's checkpoints: list and fetch are scoped to the
  authenticated owner.

## Tests

```bash
# gateway/
npm run typecheck && npm test

# factory/
npm run typecheck && npm test
```

Covered: checkpoint create / list / get, successive diffs, Ground
revision versioning, personal-scope refusal, unconfigured-binding
fallback, and Factory checkpoint routes that do not start a container.
