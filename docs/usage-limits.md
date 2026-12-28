# Usage and limits

What a signed-in person can use, how it is counted, and what they see when it runs out.

> **A limit stops a person only when their plan is known.** When it cannot be read, they are counted, shown the Free
> amounts, and answered.

## The plans

The plans are the ecosystem's own, the same in every Mukoko app: Free, Plus, Pro and Custom. They are defined in the
Servers API and priced in the public product record (`GET https://api.nyuchi.com/v1/commerce/products`). Shamwari adds no
tier. It only says how much of itself each plan includes, in model tokens (question, sources and answer together).
The owner chose these amounts on 2026-12-28; they live in `gateway/usage-limits.json`:

| Plan | 7 hours | Week      | Month     | Full answers a month | Most it can cost us a month |
| ---- | ------- | --------- | --------- | -------------------- | --------------------------- |
| Free | 60,000  | 240,000   | 600,000   | about 150            | about $1.30                 |
| Plus | 160,000 | 640,000   | 1,600,000 | about 400            | about $3.50                 |
| Pro  | 400,000 | 1,800,000 | 4,800,000 | about 1,200          | about $10.50                |

A full answer with sources is taken as 4,000 tokens and just under 1 US cent on GLM-5.3. That rests on two measured
answers, so check it against real use before relying on it. Custom is agreed one by one and has no amounts here yet.

**How the plan is read** (`gateway/src/plan.ts`). The Servers API holds it. The gateway asks over its service binding,
`GET /v1/events/me/plan`, with the person's own sign-in and no key: the binding's `props` say which Worker is calling, and
the Servers API checks the sign-in and answers for that person alone. The answer is kept in memory for ten minutes. It is
read again before anyone is stopped, and for the usage page, so moving to a bigger plan counts within 15 seconds.

Not known is not Free: treating it so would stop a paying Plus or Pro member at the Free amounts. So a plan that cannot be
read in 1.5 seconds stops nobody, and is asked for again after a minute. The log says `plan not read`. A Custom plan stops
nobody either, until its amounts are written down.

### When to raise them

The owner's plan (2026-12-28) is to start here and be more generous once there are enough people and paying members, if
limits are reached too quickly. To raise an amount, change the number in `gateway/usage-limits.json` and release. To see how
often each limit is reached, ask the Analytics Engine dataset `shamwari_limits`. It holds a plan and a window, nothing about
who, and it also counts people whose plan could not be read (plan `unknown`, measured against the Free amounts):

```sql
SELECT blob1 AS plan, blob2 AS window, SUM(_sample_interval) AS times
FROM shamwari_limits WHERE timestamp > NOW() - INTERVAL '30' DAY GROUP BY plan, window
```

## The windows

- **7 hours** starts with a person's first question and ends seven hours later.
- **Week** starts on Monday, **month** on the 1st, both at midnight in Harare (UTC+2).

All three run at once. When more than one is used up, the person is told about the one that ends last.

## How it is counted

One Durable Object per person (`PersonUsage`, SQLite storage, not D1) adds up tokens and answers, by window and by model.
It is addressed by a one-way hash of the person id. It never holds a question, an answer, a name or an id, and deletes
itself a week after the month ends if the person has not come back. The usage events on the sink queue are still the durable
record; they arrive too late to stop anything.

- An answer is counted when it finishes. The one that crosses the line is given in full; the next is refused. Several
  questions sent at the same moment can each get through.
- A stopped answer is counted for what was sent, estimated at four characters to a token.
- Input the model provider had just seen counts at a fifth, which is about what it costs (see Long chats).
- A cached answer, a cited passage given without a model, and a replayed retry take nothing.
- If the counter cannot be reached, the person is answered and the limit is not enforced. The log says
  `usage counter failed, limits not enforced`.

API keys, SMS and USSD are not people and keep their own monthly cap.

**Chosen models.** Every plan may choose any model in the picker, and a token counts the same whichever answers. The
amounts were worked out on GLM-5.3, the dearest of them, so a choice can only make a plan cheaper to serve. At 4,000
tokens (85% input) an answer costs about 0.74 US cents on GLM-5.3, 0.35 on Qwen 3.8 27B and 0.17 on DeepSeek V4.1 Flash
(Cloudflare prices, 2026-12-28). Before adding a dearer model, give it its own rate here.

## Long chats

Plus and Pro have their whole chat remembered; Free and an unknown plan have the last few messages. The owner chose this on
2026-12-28, with 400,000 tokens as the most a chat may hold before its older part is summarised. Both are in
`gateway/usage-limits.json` (`memory`). A chat with Data Saver on sends two messages, on any plan.

- **The device holds the chat.** Each answer says how much of it to send next time (`shamwari.memory_chars`, 0 for the last
  few messages), so a change of plan takes effect with the next answer. The gateway checks the plan itself and cuts what
  a plan does not include, whatever was sent.
- **Shortening.** Past 360,000 tokens (which leaves room for the sources and the answer) the web chat asks for a summary of
  all but the last ten exchanges: the same endpoint with `summarise: true`. The summary is kept on the device and sent in
  place of what it covers. The person still sees every message. It is asked for once, by the answer that filled the chat
  up. If it fails, the oldest half is left out until the chat fills up again. The phone app keeps a chat only while it is
  open, so it always does that. Half goes at once, not one exchange with every question, because a start that keeps
  changing is read, and counted, in full every time.
- **Rule 1.** A question that held the person's own information is never sent again as context, with its answer. The device
  leaves out those the gateway answered from cited sources alone, and the gateway checks every earlier question again.
- **Cost.** The prompt is ordered so that its start does not change: instructions, the chat, then this question's sources.
  Measured on GLM-5.3 on 2026-12-28 with a chat of 103,000 tokens: the first call took 5.8 seconds with nothing already
  seen; the next took 1.0 second with 99.9% already seen, at about a fifth of the cost. A chat left for a while is read in
  full again, and counts in full: at 100,000 tokens that is most of a Plus plan's seven hours.
- **A model that reads less.** Qwen 3.8 27B holds 262,144 tokens, so its chats are shortened sooner.
- **When it is too slow.** If the model does not start in time, the last step answers from the last few messages.

Tokens are estimated at three characters each when deciding what fits, which keeps Shona and Ndebele under the ceiling too.

## What a person sees

`GET /v1/usage`, with their own sign-in (`plan` is null while it is not known, and the amounts are Free's):

```json
{
  "plan": "free",
  "windows": [
    { "window": "seven_hours", "used": 4000, "limit": 60000, "resets_at": "2026-12-28T21:30:00.000Z" },
    { "window": "week", "used": 4000, "limit": 240000, "resets_at": "2027-01-03T22:00:00.000Z" },
    { "window": "month", "used": 4000, "limit": 600000, "resets_at": "2026-12-31T22:00:00.000Z" }
  ],
  "models": [{ "model": "@cf/zai-org/glm-5.3", "answers": 1, "tokens": 4000 }]
}
```

The chat app draws it with `site/src/chat/usage.ts`. An API key gets a 404 there.

At a limit the chat endpoint answers 429 with `error: "quota_exceeded"`, `plan`, `window` and `resets_at`. `Retry-After` is
never more than a day, because a longer one overflows a client's timer; `resets_at` is exact. The app says which limit was
reached, when it starts again on the reader's own clock, and that their chats are still there.
