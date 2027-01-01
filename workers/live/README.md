# shamwari-live

Live facts for Shamwari's answers, read from our own services when a question needs them. Everyone has it: there
is nothing to install or choose. It has no public address. Only `shamwari-gateway` calls it, over a service binding.

```text
shamwari-gateway (gateway/src/live.ts)  ->  shamwari-live  ->  mukoko-weather-api, mukoko-events-gateway, kweli-mcp
                                                 (every 15 minutes)  ->  mukoko-news-gateway
```

It is a Worker of its own so that a fault in a service, or a release of this code, cannot take chat down.

## What it answers

| Service | Asked of                | Used for                                                                                   |
| ------- | ----------------------- | ------------------------------------------------------------------------------------------ |
| Weather | `mukoko-weather-api`    | present conditions and the next 7 days for a town, by name                                 |
| Events  | `mukoko-events-gateway` | up to 6 public listings for a town, by date and kind, soonest first                        |
| Both    | `mukoko-weather-api`    | with events for a named town and time, the forecast for those days                         |
| Places  | `kweli-mcp`             | up to 5 clinics, schools, shops and so on in a town, with how far each is verified         |
| News    | `mukoko-news-gateway`   | up to 8 recent headlines from Zimbabwe, by subject or town, from headlines collected ahead |

`POST /v1/live` takes `{ "question": "...", "previous": "..." }` and answers:

```json
{
  "items": [
    {
      "service": "weather",
      "title": "Weather in Harare",
      "content": "...",
      "authority": "Mukoko Weather",
      "url": "https://weather.mukoko.com/harare"
    }
  ],
  "notes": []
}
```

An item becomes a cited source in the answer. A note tells the model what to do when a service was needed but had no
fact to give: ask which town, say the place is not known, or say the weather can't be checked. It never guesses.

## Rules

- **Reads only.** Anything that changes data needs the owner's decision first.
- **Plain rules decide** whether a question is for a service (`plan` in each service). No model, and no call for any
  other question.
- **Personal questions never arrive.** The gateway sends only questions a cloud model may already see, and only the
  last two. The service is sent the town's name and nothing else.
- **Each service has its own time limit**, and they run side by side. A slow one costs its own fact only.
- The forecast beside events (`src/weather-for-events.ts`) is an extra. It's dropped when no event is found, and when it
  fails the answer doesn't mention it. It needs a town and a time within the 7 days Weather forecasts.
- Logs hold a service's name and the kind of fault, never a question or a place.
- A question about "my area" counts as personal, so it is not sent here and gets no live weather.
- The Shona and Ndebele words in `src/weather.ts`, `src/events.ts`, `src/kweli.ts`,
  `src/news.ts` and `src/topic.ts` still need a native speaker's check.
- With no town named, events are looked up in Harare, Bulawayo and Victoria Falls only.
- Event hosts write their own listings, so only the name, venue, town, date and host are read, never the description.
- Kweli's search is good for Harare and Bulawayo and thin elsewhere (checked 2026-12-29), and nearly every place in it is
  still unverified, so each answer says so.
- Kweli allows 60 open searches a minute per address, and calls over a binding all count as one address. Past that, the
  answer says Kweli can't be checked.
- News is collected every 15 minutes into the `HEADLINES` store, because its search takes 3 seconds or more. Stories
  stay 4 days. If no collection has worked for 6 hours, the answer says news can't be checked.
- Only a headline, its publisher, date and link reach an answer, never the article, which may be behind the
  publisher's paywall. A few publishers filed under Zimbabwe carry world news or adverts and are left out
  (`NOT_ZIMBABWEAN` in `src/news.ts`).
- The store holds public news only. Nothing about a person or a question is written to it.

## Release order

Deploy this Worker before the gateway release that binds to it (`LIVE` in `gateway/wrangler.jsonc`): a binding to a
Worker that doesn't exist fails the gateway's deploy. The gateway works without the binding.

```bash
npm ci && npm run typecheck && npm test
npm run deploy
```

To switch it off, take the `LIVE` binding out of the gateway.

## Adding a service

Write a `LiveService` (`src/types.ts`), add it to `SERVICES` in `src/index.ts`, and bind its Worker in
`wrangler.jsonc`.
