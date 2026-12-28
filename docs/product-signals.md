# Product signals: the loop

Three questions, answered every week: do people come back, does Shamwari help them, and where does it fail. Each answer
should end in one change to Shamwari, and the next week's numbers say whether the change worked.

1. **Count.** The web chat sends a small count when it is opened, when a question is answered, when one fails, and when a
   person taps "Helpful" or "Not helpful" under an answer (and why).
2. **Read.** `node scripts/product-report.mjs` prints the week: who came back, what was unhelpful, what failed.
3. **Change one thing**, the largest cause on the list, and say in the pull request which number it should move.
4. **Check** that number the next week.

## What is counted

`POST /chat/signals` on the `shamwari-app` Worker (`site/worker/signals.ts`) writes one point per event to the Workers
Analytics Engine dataset `shamwari_product` (binding `PRODUCT`). The full schema is at the top of that file.

| Kind       | When                                              | What it carries                                                      |
| ---------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| `open`     | the chat is opened, once a day per device         | the week this device first opened it; first time this week or not     |
| `answered` | a question gets an answer, once a day per device  | the same                                                             |
| `failed`   | a question does not get an answer                 | the kind of error the person saw                                     |
| `rating`   | "Helpful" or "Not helpful" is tapped              | up or down, language, kind of question, how it was made, any source  |
| `reason`   | a reason is tapped after "Not helpful"            | wrong, unclear, source or language, and the same                     |

Taking a rating back writes a count of -1, so sums are right.

## What is never counted

- The question, the answer, or anything typed. There is no comment box: a comment about an answer is likely to repeat a
  personal question. Adding one is the owner's decision.
- A name, email, account id, session id, device id or request id. The Worker checks that there is a session and
  then forgets it. Every field is matched against a fixed list and anything else is refused (`test/worker/signals.test.ts`).
- Anything in offline mode, or before sign-in.

Two points cannot be tied to the same person. The first-open week is kept on the device (`shamwari.seen.*` in localStorage).
The disclaimer and privacy page says what is counted (`countsDetail`); change it in the same pull request as the counts.

## What the numbers cannot say

- A person with two devices, or who clears their browser, counts twice.
- Everyone starts as new in the week this ships, so "back 1 week later" needs a week and "4 weeks later" needs four.
- With a handful of people a percentage means little. The report always shows the count beside it.
- A failure on a dead network is not counted: nothing can be sent.
- Analytics Engine keeps about three months. Copy out a number that has to last longer.
- The mobile app, SMS and USSD send none of this yet.

## Reading it

```bash
CF_API_TOKEN=... node scripts/product-report.mjs      # last 28 days; the token needs Account Analytics: Read
node scripts/product-report.mjs --sql                 # only print the queries
```

The gateway's own metrics (`docs/analytics-engine.md`) supply the refused and broken requests in the report.
