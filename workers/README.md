# Shamwari's parts

Each folder here is one part of Shamwari in a Worker of its own, so it can fail, and be released, without the others.

- **One front door.** `api.shamwari.ai` is the gateway (`gateway/`). It checks who is asking and calls a part over a service
  binding. A part has no address of its own: `workers_dev` is off and it has no route.
- **A part that is down takes only itself down.** The gateway waits a limited time, then answers `503` with `Retry-After` for
  that part's paths. Nothing in the chat waits for a part.
- **No keys.** A part that reads the Servers API does it over its own service binding, whose `props` say which part is
  calling, and with the person's own sign-in.
- **A part is live before the gateway release that binds to it.** Cloudflare refuses a binding to a Worker that does not exist.

| Part                | Worker                      | What it does                                                 | State                                                |
| ------------------- | --------------------------- | ------------------------------------------------------------ | ---------------------------------------------------- |
| `chats/`            | `shamwari-chats`            | Saved chats (`docs/saved-chats.md`)                          | Live. On for one account, to try it (`SAVED_CHATS`). |
| `core/`             | `shamwari-core`             | Checks each record again, then saves it (`core/README.md`)   | Live. Reads the queue the gateway writes to.         |
| `live/`             | `shamwari-live`             | Live facts, such as weather, from our own services           | See its folder.                                      |
| `plugins-external/` | `shamwari-plugins-external` | Reads other people's plugins from public GitHub repositories | Nothing calls it yet. See its README.                |
