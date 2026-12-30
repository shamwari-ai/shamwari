# Shamwari workspace convergence — 2026-12-27

Status: implementation direction and staged acceptance gates, not a release claim.
Tracking: #451. Refs #430, #439, #436, #435, #431, #432, #267, #328, #291.

## Product direction

Shamwari is a general-purpose companion and agent workspace. The useful
interaction model is a persistent, channel-organised place to converse, hand
off work, see progress, review outputs, and return later — not another
standalone chat app. Use our own Mzizi visual language and accessibility
contracts; do not duplicate another product's screen or assets.

One application, one identity/session model, one permission boundary. Chat,
work, projects, artifacts, connected tools and settings are different views
of the same work. Agriculture, weather, news and places remain first-class
platform use cases (#267); law is one specialist capability.

## Default companion and project workspaces

Shamwari is the built-in default workspace. After any required sign-in, open directly into Chat. People can start or resume a conversation without creating or selecting a project or workspace.

A project is a coordinated workspace for a specific outcome the person is building. Shamwari is the project coordinator. Projects group related chats, tasks and artifacts. Shamwari has a default sandbox. Each project has its own isolated sandbox and is the place where that sandbox is managed. There is no separate sandbox to select or attach. Entering a project selects its sandbox context for new work without changing the signed-in account. Projects and the default workspace retain their own execution permissions and files. Opening or leaving a project changes the context inside Shamwari. It does not switch accounts or gate entry into Chat.

Chat is where work begins. Tasks track work handed off from a chat and may belong to a project. Artifacts has one global library across standalone chats and projects, within the reader's access. Project and chat views surface the same artifacts. An artifact links back to its source chat, project and task where those records exist and the reader can open them. Saved answers currently stay on the device.

Projects start private and can be explicitly shared with an organization once the server can enforce its membership and resource permissions (#601, #552). A shared project keeps its project ID and sandbox. Chat, artifact and context access stays scoped to the allowed audience. Running OpenCode requires its own Build permission (#430, #597).

Use [Campfire](https://crates.io/crates/nyuchi-campfire) for message ordering, reactions and monotonic human read boundaries. Use [Circles](https://crates.io/crates/nyuchi-circles) for the owner and participant contract on member-only conversations, with organization membership resolved by Bundu Identity. Shamwari's adapter keeps AI acknowledgement and task status distinct from human receipts and preserves personal scope. Share the composer, conversation rows and message timeline through [Mzizi Roots and `@bundu/ui`](https://github.com/mzizi-dev/mzizi-registry/issues/959). Follow [Campfire's convergence issue](https://github.com/mukoko-dev/campfire/issues/5) for the storage and offline delivery contracts.

## Repo ownership and migration

| Source today                                         | Responsibility and next gate                                                                                                                          |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shamwari/site/src/chat`, `site/app-src`             | Canonical web/PWA workspace; add Tasks/Activity and channel filtering to the existing shell; preserve offline and low-bandwidth budgets.              |
| `shamwari/mobile`                                    | Native client parity for navigation, tasks, review, voice, notifications and account isolation; reuse stable domain contracts, not web DOM code.      |
| `shamwari/gateway`                                   | Current edge, model routing, streams, tool policy and request limits; keep parity with `shamwari-gateway` Rust port (#66). No duplicate live gateway. |
| `shamwari/core`, `db`                                | Authoritative scope, policy, provenance and service contracts; resolve Core health before claiming release readiness; extract together.               |
| `shamwari/factory`                                   | Build execution, checkpoint and cancellation; join Chat and Build through a session identity, not a second app (#430, #431).                          |
| `shamwari-mind`, `shamwari-sandbox`                  | Local inference and isolated personal execution; do not unlock cloud processing of personal content while these remain incomplete.                    |
| `shamwari-web`, `shamwari-platform`, `shamwari-core` | Extraction/console targets, not independently rewritten products; retain existing migration gates in repo-split.md.                                   |
| `github-app`                                         | Existing GitHub MCP, per-repository permission boundaries; no agent approval/merge escalation.                                                        |
| `docs`, `.github`                                    | Public claims match delivered code; org-wide CI, security and contribution gates.                                                                     |
| `librechat`                                          | No new product development; owner decision #328 retains owned Chat. Do not delete/archive without explicit migration review.                          |

## Owner runtime direction — 2026-12-27

Rust is the default for new backend and shared domain implementation. Prioritise
the existing Rust gateway, Core extraction, execution and sandbox services,
scope/consent/provenance policy and workspace task contracts. Prefer Rust/Wasm
for shared browser and native domain logic where measured compatibility and
size budgets permit. Browser storage, UI, device APIs and platform integration
may retain thin native adapters; do not introduce duplicate implementations of
security policy or business rules.

Deno is the preferred JavaScript/TypeScript runtime and tooling where a
non-Rust runtime is necessary. Existing Astro/Vite, Expo, Workers and SDK
tooling remain transitional until their Deno or Rust replacements have
reproducible build, deploy, parity and rollback evidence. No new Node-only
backend service. Do not claim Node or Python has been removed until production
entry points and deployment manifests prove it. The owner confirmed usage is
currently low: favour prompt replacement of transitional runtimes instead of
maintaining parallel stacks; keep privacy, build, parity and rollback gates.
Track #66 and the existing
per-repo extraction issues; keep current production healthy while porting.

## Workspace model

- Default view: conversations and work activity across the **active account**
  only. Channels organise work; existing Project records can initially act as
  local channel groups. Real team channels require a distinct membership and
  access contract; a named local project is not shared.
- A chat can have zero or more tasks. A task has a stable ID, optional project
  and chat links, title, created/updated times and a state: draft, queued,
  running, needs input, ready for review, completed, failed, stopped.
  Creation is not execution, review is not permission, and a retry must not
  duplicate side effects. An inbox is a filtered projection, not another
  store. Approval for a write is separately bound to action, target, actor,
  scope, expiry and idempotency key and revalidated at execution.
- First slice: device-local task records and transitions in the existing
  per-account IndexedDB and memory fallback. Add UI against those records in
  the next slice. There is no worker, network sync or execution in this
  contract. Do not mark working/completed merely because a chat was sent.
- Next: shared session ID and event stream with durable execution only for
  eligible scopes. User actions must show review requests and result
  artifacts, as well as explicit cancel, retry and failed states.
- Context and notifications must not cross an account switch. Personal
  records, voice, files, task descriptions and session transcripts remain on
  the device; cross-device storage must first resolve the open personal
  storage decision in chat-app.md/repo-split.md. Do not implement #430 as
  blanket cloud transcript persistence.
- Plugins: discover, connect, reconnect, disconnect, report actual health,
  show precise permissions and allow per-channel/tool enablement. Public
  sessions get read-only allowlists. A plugin connection never authorises a
  write. Personal content cannot be sent to third-party inference or external
  connector calls by default; preserve existing Rule 1 checks independently.
- Skills and rules: use canonical SKILL.md inputs, local personal skills,
  explicit opt-ins, and separate app preferences from mandatory policy.
- Voice: start with text and user-approved async voice notes; live calls,
  device shortcuts, quiet hours and background notifications follow with
  explicit permissions, account isolation and verified local-language tests.

## Mzizi component adoption

Confirmed through the Mzizi registry on 2026-12-27:

| Surface               | Existing candidates                                                       | Required work                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace navigation  | mzizi-sidebar, mzizi-bottom-nav, chat-layout                              | Channel/project grouping, active-account unread counts, responsive shell; use in-flow bottom navigation with the composer.              |
| Conversation          | ai-chat, chat-input, prompt-input, message-thread, mzizi-conversation-row | Compose streaming, citations, cancel and attachments using shared primitives. Do not adopt Campfire-specific data bindings in Shamwari. |
| Task inbox            | task-board, progress, priority-selector, date-label                       | Extend upstream with a compact accessible task row/state indicator and artifact/review actions; avoid a product-only card fork.         |
| Settings              | mzizi-settings-page, mzizi-settings-group, mzizi-settings-row             | Searchable account, model, permissions, notifications, voice, language, appearance.                                                     |
| Updates               | mzizi-update-prompt                                                       | Connect actual service-worker lifecycle without interrupting a draft or active request (#439).                                          |
| Plugins and artifacts | Existing generic rows, cards and filters                                  | Confirm gaps before adding a shared connection-health row, searchable connector directory and artifact preview.                         |

Use Mzizi Roots/Rust and pure Astro variants when available, React where
appropriate for existing consumers, and preserve the current plain-TS PWA
budget. A registry-listed React component is not proof that it can be shipped
unchanged into the low-bandwidth PWA or Expo. Shared contracts/tokens and
accessible implementations belong upstream; no inline one-off UI styles.
Validate each target, including light/dark, reduced motion, keyboard, screen
reader, touch and constrained network.

## Owner refinement: channel appearance and Plugins

The user-facing surface is **Plugins**, not Connections. Connection health is a plugin state. Channels have their own icon and colour, selected from the existing curated set (owner estimates about 40 choices; verify its source before adopting). Mzizi has 21 named colour families and theme variants; do not treat every light/dark value as a distinct user colour. Save canonical palette and icon IDs, never arbitrary SVG paths or ad-hoc hex. Use the shared semantic icons and washed theme, with accessible contrast and explicit text labels independent of status. Channel creation/editing supports name, description, colour, icon, live preview and save/cancel. Use the actual Shamwari network mark and the Mzizi header, mineral strip, sidebar, floating/in-flow bottom navigation and settings rows; no solid indigo custom header. Track #453, #454, mzizi-dev/mzizi-registry#910 and #913.

## Order of delivery

1. **Production gate:** investigate #450 (Core health smoke failure) and
   other smoke reports; prove live Core/gateway health and a cited answer.
   Verify the closed streaming #417, timeout #418, history-size #420,
   mobile #421 and markdown preload #423 issues in deployed builds.
2. **Unblock existing PRs:** #442 (skills), #447 (MCP plugins), #449
   (Factory checkpoints) were open and not mergeable at this audit. Reconcile
   conflicts and checks against current main, keep their scope/provenance
   and licence tests; do not reimplement or bypass review.
3. **Shared workspace:** task contract/store, Mzizi-backed shell and task
   inbox, account-scoped activity, channel/project navigation and artifact
   references. No fake executing states. Keep all existing chats.
4. **Execution:** #430 same-session Chat/Build, explicit approval events,
   reconnect/cancel/retry, checkpoints (#431), background work and notification
   routing. Cross-account, scope-change, revoked-permission, replay, tool
   injection and duplicate-action tests are release gates.
5. **Capabilities:** public Ground ingestion #433, voice #432, model and
   usage settings, plugin health and permission UX; mobile parity. Track
   #291 harness gaps and upstream Mzizi improvements rather than adding a
   private design system.
6. **Repo cutovers:** Rust edge parity and soak, Core/schema extraction, web
   and console adoption; every step has a tested rollback and one deployed
   source. Avoid a big-bang rewrite.

## Evidence required to mark a slice delivered

Test both signed-in accounts and anonymous state; offline/restore, persistence,
clear/delete, account switches, access denial, streaming interruption, task
status transitions and publish/retry idempotency. Confirm UI on phone and
desktop, and mobile build/device where relevant. Verify no personal scope
leaves its boundary, and training provenance plus explicit consent remain
enforced. Green CI and the configured review/merge queue are necessary;
production smoke and rollback evidence are separate. No deployment is
claimed here.

## Reuse in the Mzizi workspace

| Source                                                                                                                                                      | Adopt in Shamwari                                                                                                                                                                                          | Verification before enabling it                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [LibreChat projects](https://www.librechat.ai/docs/user_guides/projects) and [tool approvals](https://www.librechat.ai/docs/user_guides/agent_tools)        | Project instructions, a context library, private-by-default chats and human approval in the task thread.                                                                                                   | Each source and action stays scoped to the signed-in actor and project. A decision names the exact run, tool and target.                                                                   |
| [Open WebUI resource access](https://docs.openwebui.com/features/authentication-access/rbac/) and [channels](https://docs.openwebui.com/features/channels/) | Show who can read a resource separately from who can write or execute. Use Mzizi rows, dialogs, and task states for the interaction.                                                                       | Resolve user, entity, and project scope before opening resources, and before every action.                                                                                                 |
| [OpenCode instructions](https://opencode.ai/docs/instructions/) and [permissions](https://opencode.ai/docs/permissions/)                                    | Keep Factory's existing OpenCode runtime. Link a task to a session in its project environment. Expose a read-only plan and an explicit build approval.                                                     | Test the pinned Factory version before adopting newer permission syntax. Recheck the scope at the gateway, bind approvals to a specific action, and deny out-of-project access by default. |
| [Agentic AI Foundation projects](https://aaif.io/projects)                                                                                                  | Use MCP for tools, resources and connectors, and keep AGENTS.md and Agent Skills portable. Evaluate Open Responses at the streaming boundary and A2A when a task needs to cross an agent runtime boundary. | Verify interoperability on the existing Rust gateway and OpenCode path first. Evaluate Goose and sandbox protocols when a concrete compatibility gap needs them.                           |

The first project settings step saves guidance on the device and lets the person explicitly copy it into a chat. Automatically applying
instructions or file context needs a scoped runtime path. Track task execution and approvals in [#597](https://github.com/shamwari-ai/shamwari/issues/597).

### Task conversation and attention (PR #609)

The task detail shows the task's own saved conversation, with earlier messages
collapsed, previous/next task navigation and horizontal touch swipes within its
project. Reply opens the existing chat composer at that task's dedicated chat.
The originating chat and dedicated chat expose links to their associated tasks;
links resolve existing account-local task IDs, not model-authored URLs.
Attention markers use the project's Mzizi palette tone (the app primary tone
for an uncoloured task). They reflect the persisted needs-input, review or failed
state, or an unread response in the dedicated task chat.

This is an account-local UI projection, not a cloud executor or proof of
server-side task persistence. Durable run events, task steps, approval cards,
AI-created tasks and authorized cross-device replay still need the runtime
contracts in #597 and #598. No tool permission is granted by opening a task.
