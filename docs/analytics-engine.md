# Gateway Analytics Engine metrics

Issue: shamwari#427.

The TypeScript gateway writes one privacy-safe data point per request to the
Workers Analytics Engine dataset `shamwari_gateway` (binding `METRICS` in
`gateway/wrangler.jsonc`). The dataset is created on the first write. Local
tests omit the binding; `emitMetric` is then a no-op.

The Rust gateway (`shamwari-gateway-rs`) is a separate Worker and is not
changed here.

## What is recorded

| Field          | Slot          | Values                                                                                                                                                |
| -------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| route          | index1, blob1 | `/health`, `/ready`, `/v1/models`, `/v1/ground/context`, `/v1/chat/completions`, `/v1/responses`, `/v1/channels/sms`, `/v1/channels/ussd`, or `other` |
| model          | blob2         | served model id, or `none` / `unknown`                                                                                                                |
| tier           | blob3         | `economy`, `standard`, `premium`, `extractive`, `retrieval`, `none`                                                                                   |
| status         | blob4         | HTTP status as a string                                                                                                                               |
| cache status   | blob5         | `hit`, `miss`, `none`                                                                                                                                 |
| scope          | blob6         | `platform`, `community`, `personal`, `none`                                                                                                           |
| inference path | blob7         | `gateway`, `workers-ai`, `extractive`, `mind`, `none`                                                                                                 |
| Ground         | blob8         | `hit`, `miss`, `none`                                                                                                                                 |
| outcome        | blob9         | `ok` or `error` (status ≥ 400)                                                                                                                        |
| latency_ms     | double1       | end-to-end milliseconds                                                                                                                               |
| ttfb_ms        | double2       | milliseconds until the Worker returned the response (headers; for SSE, time to first byte of the stream)                                              |
| input tokens   | double3       | prompt tokens, or 0                                                                                                                                   |
| output tokens  | double4       | completion tokens, or 0                                                                                                                               |
| error          | double5       | 1 when status ≥ 400, else 0                                                                                                                           |
| cache hit      | double6       | 1 when cache status is `hit`, else 0                                                                                                                  |

A streamed answer is read from its closing chunk, which carries the metadata and token counts; the text chunks are
dropped unread. An answer that breaks part way is recorded as status `502`, although its status line had already said 200.
Before this was fixed (shipped after 2026-12-28) every streamed answer had model, tier and scope `none`.

**Never stored:** prompt text, answer text, API keys, owner ids, emails,
query strings, citation text.

## AI Gateway logs (payloads off)

On the Nyuchi Web Services account, AI Gateway `shamwari` currently has
`collect_logs: false` (metadata logs stopped 2026-11-23). The Worker now
sends, on every gateway call:

- `cf-aig-collect-log: true` — keep metadata logs (status, model, tokens,
  duration, cache)
- `cf-aig-collect-log-payload: false` — do **not** store request or response
  bodies

That combination restores fallback and upstream visibility without retaining
prompts or completions. Dashboard default, when the owner turns collection
back on: **Logs on, payload storage off**. Payload storage is a per-request
header; the gateway update API exposes `collect_logs`, not a separate
payload flag.

Do not enable Logpush for this gateway while payloads would be exported:
Logpush includes encrypted bodies even when payload collection is off
([Cloudflare Logpush](https://developers.cloudflare.com/ai-gateway/observability/logging/logpush/)).

Owner read-back:

```bash
ACC=125a2dfbc21f76a25c980609609e8218
curl -sS "https://api.cloudflare.com/client/v4/accounts/$ACC/ai-gateway/gateways/shamwari" \
  -H "Authorization: Bearer $CF_API_TOKEN" | jq '{collect_logs: .result.collect_logs, logpush: .result.logpush}'
```

To turn gateway-level collection on (payloads still suppressed by the
Worker header):

```bash
# PUT requires the current rate-limit and cache fields as well as collect_logs.
# Read the gateway first, then send those values back with collect_logs: true.
```

## Starter SQL

Analytics Engine SQL API. Replace the account id. Sampling weights use
`_sample_interval`.

Error rate by route, last day:

```sql
SELECT
  blob1 AS route,
  SUM(_sample_interval * double5) / SUM(_sample_interval) AS error_rate,
  SUM(_sample_interval) AS requests
FROM shamwari_gateway
WHERE timestamp >= NOW() - INTERVAL '1' DAY
GROUP BY route
ORDER BY requests DESC
```

Latency and TTFB by tier:

```sql
SELECT
  blob3 AS tier,
  SUM(_sample_interval * double1) / SUM(_sample_interval) AS avg_latency_ms,
  SUM(_sample_interval * double2) / SUM(_sample_interval) AS avg_ttfb_ms
FROM shamwari_gateway
WHERE timestamp >= NOW() - INTERVAL '1' DAY
  AND blob1 = '/v1/chat/completions'
GROUP BY tier
```

Cache hits and Ground hits:

```sql
SELECT
  blob5 AS cache_status,
  blob8 AS ground,
  SUM(_sample_interval) AS requests
FROM shamwari_gateway
WHERE timestamp >= NOW() - INTERVAL '1' DAY
  AND blob1 = '/v1/chat/completions'
GROUP BY cache_status, ground
```

Status codes:

```sql
SELECT blob4 AS status, SUM(_sample_interval) AS requests
FROM shamwari_gateway
WHERE timestamp >= NOW() - INTERVAL '1' DAY
GROUP BY status
ORDER BY requests DESC
```
