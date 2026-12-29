# Shamwari Core

The second check on Shamwari's two rules, in a Worker of its own. It takes the records the gateway puts on
the `shamwari-sink` queue, checks each one again from the record alone, and saves it through the Servers API.

## Why it is apart

- **Its check has to be independent.** The gateway stamps a record; Core does not take its word. A bug
  released in one is not a bug in both. Do not share the rules between them.
- **It can fail without anybody noticing.** Nothing waits for it. When it is down, records wait in the queue
  and chat goes on.
- **It never drops a record.** One that is refused is parked in `shamwari-sink-dlq`, where it can be mended
  and sent again. The log line names it.
- **It is released alone.** A change to how records are saved does not release the chat.

It has no public address, no key and no `fetch` handler, so nothing can ask it for anything.

`core/` is the earlier Python service, with the same rules (`check_sink` in `main.py`). It runs nowhere
today. Its other jobs (source search, developer keys) are not here.

## Taking over the queue

A queue has one consumer, and taking it out of a Worker's configuration does not disconnect it. In this order:

1. The Servers API's edge accepts `shamwari-core` as a caller of the sink, and only the sink. Today it
   accepts `shamwari-gateway` alone. The gateway's own keyless saving (#501) is live and has saved a record.
2. This Worker is live. It is connected to nothing, so nothing changes.
3. A second pull request moves the `consumers` block from `gateway/wrangler.jsonc` to this one. Just before
   it is merged, disconnect the gateway:
   `wrangler queues consumer worker remove shamwari-sink shamwari-gateway`. Records wait in the queue until
   this Worker is connected.
4. Look for one saved record, and no new ones in `shamwari-sink-dlq`.

**To undo it:** disconnect this Worker the same way, and put the block back in the gateway. Keep the
gateway's `queue` handler until this has run for a week.
