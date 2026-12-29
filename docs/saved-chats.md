# Saved chats

Chats that follow a person's Mukoko account, so they are there on every phone and computer they sign in on (#179).

> **On for one account, to try it.** The owner said yes on 2026-12-29 to turning it on for their own account, and for
> nobody else. For everybody else nothing leaves the device. See "Turning it on".

## What a person sees

One row in Settings, Privacy: "Chats on all your devices". It is shown only when the service says it is on offer to them.
Until they turn it on, nothing leaves the device.

- **Chats from before** stay on the device. The page says how many there are and offers "Add to my account".
- **On another device** they sign in and their chats are there. A device follows by itself only if the account already has
  saved chats and that device was never asked.
- **Turning it off** stops saving from that device. The page then says what is still in the account and offers to delete it.
- **Deleting a chat**, or "Delete history", deletes it from the account and from every device.
- **Signing out**, with or without "delete my messages", leaves the account alone.

## What never goes

- An exchange about the person's own information (Rule 1). The app does not send it. `shamwari-chats` refuses it as well.
- A title made from such a question. The account gets a title from the first exchange that may go.
- Files, voice notes, a question still waiting for its answer, projects and saved answers.

Saving is not consent (Rule 2). Every saved message is marked not trainable, and the import says `trainable: false`.

## The rules for two devices

- The device's copy is the one the app works with. The chat never waits for the account, and works the same offline.
- A message has the id its device gave it, so one that is sent twice is stored once.
- A chat belongs to the family of the person who wrote it (`ownerEntityId`; an organisation later), and only that person can
  read, change or delete it. The Servers API finds the family itself. Somebody with no family yet keeps their chats on the
  device: the app says so, and tries again.
- The account gives each message its number. A device says which number it last saw. If another device added something
  first, it reads that and then adds its own after it. Nothing is overwritten.
- **Deleted is not the same as unknown.** Only `410 Gone` takes a chat off a device. A `404` means the account does not
  have it, and the device sends it again.
- A chat deleted on another device keeps only the messages that were never saved. They stay on this device.
- A deletion made offline is remembered and is the first thing sent when the connection returns.

- **Off is not the same as unknown either.** While it is not on offer the gateway answers `404 saved_chats_off`, and a
  deletion that is waiting goes on waiting.
- Before each request the app checks that the sign-in is still that of the person whose chats these are. Tabs share one
  sign-in, and another person may have signed in beside this one.

## The path

| Step | Where                        | What it does                                                                                                         |
| ---- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 1    | `site/src/chat/sync.ts`      | Loaded only when needed. Decides what goes and puts what comes back in its place.                                    |
| 2    | `gateway/src/saved-chats.ts` | The front door, `/v1/conversations`. A person's sign-in only, never an API key. `SAVED_CHATS` says who it is on for. |
| 3    | `workers/chats/`             | The private Worker `shamwari-chats`. A fixed list of routes, size limits, a ceiling for each person, and Rule 1.     |
| 4    | Servers API                  | Checks the sign-in and takes the person from it. Rules, storage and deletion.                                        |

There is no key anywhere. Step 3 calls step 4 over a service binding whose `props` say which Worker is calling, and passes
on the person's own sign-in. If any step after the app is slow or down, saving answers `503` with `Retry-After`, the app
tries again later, and everything else goes on.

## Turning it on

Each of these needs the owner's yes, in this order:

1. Merge the Servers API change that opens a person's own chats to `shamwari-chats`.
2. Create and deploy `shamwari-chats` (`workers/chats/`).
3. Add the `CHATS` service binding to `gateway/wrangler.jsonc`. Cloudflare refuses a binding to a Worker that does not
   exist, so this comes after step 2.
4. Set `SAVED_CHATS`. A list of `sha256:` of person ids turns it on for those people only. `on` turns it on for everyone.
   Start with a list.
5. For everyone: in the same release, change the disclaimer page and the other places that say chats are on the device only.

Before step 4 says `on`: the Servers API needs a ceiling on how much one person can keep, and its limit of 3,000 requests
a minute has to be looked at, because all of Shamwari's Workers may count as one caller there. Neither matters for a list.

To turn it off, set `SAVED_CHATS` to `off`. Chats already on devices stay there.

**What to measure:** people who come back in a later week, and how many of them open a chat that began on another device.
