// A stand-in for the Shamwari gateway, so the chat app can be built and tested
// before Core is deployed (shamwari-ai/shamwari#81, #19). It speaks the same
// wire contract as gateway/src/index.ts — POST /v1/chat/completions with a
// Bearer key — and answers from a few canned fixtures. It is a test tool, not
// a product: it has no model, no Ground, and no auth beyond the key's prefix.
//
//   node chat-mock/server.mjs [port]       (default 8788)
//
// Magic keys and magic words steer the failures the UI must handle:
//   key  sk_shamwari_mock_ok        answers normally
//   key  sk_shamwari_mock_402       -> 402        key  ..._429  -> 429 + Retry-After
//   key  sk_shamwari_mock_limit     -> 429 with the used-up window and when it starts again
//   key  sk_shamwari_mock_503       -> 503        key  ..._403  -> 403
//   anything else not starting with sk_shamwari_  -> 401
//   body.scope === 'personal'       -> 409 scope_requires_local_inference
//   body.own_information === true   -> an extractive answer (inference_path 'extractive'), as the gateway gives
//   a question containing "slow"    -> answers after 3 s
//   a question containing "hang"    -> answers after 60 s (a test stops it)
//   a question containing "nosource"-> an answer with no citations
//   a question containing "blocked" -> 503 inference_unavailable WITH the gateway's reasons and request id,
//                                      the shape gateway/src/failure.ts gives (an AI Gateway guardrail block)
import { createServer } from 'node:http';

export const FIXTURES = [
  {
    // A table and a code line far wider than a phone: each must scroll inside its own box, never the page.
    match: /\bwide table please\b/i,
    text:
      '| Section | What it protects | Who may rely on it | Where it is enforced |\n|---|---|---|---|\n' +
      '| 49 | Personal liberty, including freedom from arbitrary detention | Every person in Zimbabwe, citizen or not | The High Court, and any other court with jurisdiction |\n\n' +
      '```\nconst reallyLongLineOfCodeThatIsFarWiderThanAnyPhoneScreenCouldShowInOneGo = "abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789";\n```\n\nDone.',
    citations: [
      { title: 'Constitution of Zimbabwe Amendment (No. 20) Act 2013', heading: 'Section 49 — Right to personal liberty', authority: 'Parliament of Zimbabwe', effective_from: '2013-05-22', url: null },
    ],
  },
  {
    // A model that writes markdown: the page must draw it (bold, lists, code, a link, a table), and Copy gives plain words.
    match: /\bmarkdown please\b/i,
    text:
      '## Your rights\n\n**Section 49** says you have the right to _personal liberty_. See `section 50` and [the Constitution](https://www.parlzim.gov.zw/).\n\n' +
      '* You may ask why you are held\n* You may ask for a lawyer\n\n1. Stay calm\n2. Say your name\n\n' +
      '| Right | Section |\n|---|---:|\n| Liberty | 49 |\n| Dignity | 51 |\n\n' +
      '```\nask: "Why am I held?"\n```\n\n> Keep calm.',
    citations: [
      { title: 'Constitution of Zimbabwe Amendment (No. 20) Act 2013', heading: 'Section 49 — Right to personal liberty', authority: 'Parliament of Zimbabwe', effective_from: '2013-05-22', url: null },
    ],
  },
  {
    // An answer an attacker could shape (a poisoned passage, a prompt injection): every mark of it must stay inert text.
    match: /\bmalicious please\b/i,
    text:
      'Safe words first.\n\n<script>window.__pwned = 1</script>\n\n<img src=x onerror="window.__pwned = 2">\n\n' +
      '[click me](javascript:window.__pwned=3) and [data](data:text/html,<script>window.__pwned=4</script>) and ![pic](https://example.org/p.png)\n\n' +
      '[safe](https://example.org/ok)',
    citations: [
      { title: 'Constitution of Zimbabwe Amendment (No. 20) Act 2013', heading: 'Section 49 — Right to personal liberty', authority: 'Parliament of Zimbabwe', effective_from: '2013-05-22', url: null },
    ],
  },
  {
    match: /equal|discriminat|tinashe|ruremekedzo/i,
    text:
      'Section 56 of the Constitution says everyone is equal before the law and has the right to equal protection and benefit of the law. ' +
      'It bars unfair discrimination on grounds such as nationality, race, gender, language and disability.',
    citations: [
      {
        title: 'Constitution of Zimbabwe Amendment (No. 20) Act 2013',
        heading: 'Section 56 — Equality and non-discrimination',
        authority: 'Parliament of Zimbabwe',
        effective_from: '2013-05-22',
        url: 'https://www.parlzim.gov.zw/',
      },
    ],
  },
  {
    match: /./,
    text:
      'Under the Constitution, every person has the right to life (section 48) and to personal liberty (section 49). ' +
      'Ask about a specific section and Shamwari will quote it.',
    citations: [
      {
        title: 'Constitution of Zimbabwe Amendment (No. 20) Act 2013',
        heading: 'Section 48 — Right to life',
        authority: 'Parliament of Zimbabwe',
        effective_from: '2013-05-22',
        url: 'https://www.parlzim.gov.zw/',
      },
      {
        title: 'Constitution of Zimbabwe Amendment (No. 20) Act 2013',
        heading: 'Section 49 — Right to personal liberty',
        authority: 'Parliament of Zimbabwe',
        effective_from: '2013-05-22',
        url: null,
      },
    ],
  },
];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, idempotency-key, x-shamwari-channel',
  'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
  // Without this a browser hides Retry-After from the page, and the app cannot say how long to wait.
  'Access-Control-Expose-Headers': 'Retry-After',
};

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...cors, ...headers });
  res.end(JSON.stringify(body));
};

const replays = new Map();
/** Every Authorization credential the gateway has seen, for tests (GET /__seen, DELETE to reset). */
const seen = [];

export function createMock() {
  return createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });
    if (req.url === '/__seen' && process.env.MOCK_RECORD) {
      if (req.method === 'DELETE') seen.length = 0;
      return send(res, 200, { seen });
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      return send(res, 404, { error: 'not_found' });
    }
    const key = (req.headers.authorization ?? '').replace(/^Bearer\s+/, '');
    if (process.env.MOCK_RECORD) seen.push(key);
    // A WorkOS access token (three-segment JWT, shamwari-ai/shamwari#130). A token
    // whose payload part says "expired" stands in for one the gateway has refused.
    if (key.startsWith('eyJ')) {
      if (key.includes('.expired.')) return send(res, 401, { error: 'invalid_token' });
    } else if (!key.startsWith('sk_shamwari_')) return send(res, 401, { error: 'invalid_key' });
    if (key.endsWith('_402')) return send(res, 402, { error: 'payment_required' });
    if (key.endsWith('_403')) return send(res, 403, { error: 'scope_not_permitted_for_key' });
    if (key.endsWith('_429'))
      return send(res, 429, { error: 'quota_exceeded', upgrade: 'https://platform.shamwari.ai/billing' }, { 'Retry-After': '30' });
    // A signed-in person's used-up weekly limit, the shape gateway/src/index.ts gives.
    if (key.endsWith('_limit'))
      return send(res, 429, { error: 'quota_exceeded', plan: 'free', window: 'week', resets_at: '2027-01-03T22:00:00.000Z' }, { 'Retry-After': '86400' });
    if (key.endsWith('_503')) return send(res, 503, { error: 'auth_unavailable' }, { 'Retry-After': '5' });

    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return send(res, 400, { error: 'invalid_json' });
    }
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return send(res, 400, { error: 'messages_required' });
    }
    if (body.scope === 'personal') {
      // Same payload as gateway/src/scope.ts ScopeRefusal.toPayload().
      return send(res, 409, {
        error: 'scope_requires_local_inference',
        scope: 'personal',
        message: 'Personal-layer data cannot be sent to an external inference provider.',
        capability: 'cloud_inference',
        docs: 'https://docs.shamwari.ai/scopes',
      });
    }

    const idem = req.headers['idempotency-key'];
    if (idem && replays.has(idem)) {
      const stored = replays.get(idem);
      if (body.stream === true) return sendStream(req, res, stored);
      return send(res, 200, stored);
    }

    const q = String(body.messages.at(-1)?.content ?? '');
    if (/\bblocked\b/i.test(q)) {
      return send(
        res,
        503,
        {
          error: 'inference_unavailable',
          retry: true,
          request_id: '7a9ee814-3ff5-4bdf-95bc-2339047fabe6',
          reasons: [
            { step: 'ai-gateway', status: 424, code: 2016, message: 'Prompt blocked due to security configurations' },
            { step: 'workers-ai', message: 'workers ai returned no text' },
          ],
        },
        { 'Retry-After': '15' },
      );
    }
    if (/slow/i.test(q)) await new Promise((r) => setTimeout(r, 3000));
    if (/\bhang\b/i.test(q)) {
      // Never answers in time; a test stops it. The wait ends when the caller goes away, so it does not hold the server open.
      await new Promise((r) => {
        const t = setTimeout(r, 60_000);
        req.on('close', () => (clearTimeout(t), r(undefined)));
      });
    }
    const fx = FIXTURES.find((f) => f.match.test(q));
    const out = {
      id: `mock-${Math.random().toString(36).slice(2, 10)}`,
      model: 'shamwari-economy',
      choices: [{ index: 0, message: { role: 'assistant', content: fx.text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 40, total_tokens: 50 },
      shamwari: {
        tier: 'economy',
        scope: body.scope ?? 'platform',
        language: null,
        grounded: !/nosource/i.test(q),
        truncated: false,
        // `own_information: true` (a personal-scope skill is on in the chat) takes the gateway's personal path: the cited
        // passage, with nothing generated (gateway/src/skills.ts, index.ts).
        inference_path: body.own_information === true ? 'extractive' : 'gateway',
        ...(body.own_information === true ? { answered_without_own_information: true } : { model_served: 'workers-ai/mock' }),
        citations: /nosource/i.test(q) ? [] : fx.citations,
      },
    };
    if (idem) replays.set(idem, out);
    if (body.stream === true) return sendStream(req, res, out);
    send(res, 200, out);
  });
}

/** OpenAI-style SSE: role, a few content chunks, a finish chunk with shamwari, then [DONE]. */
function sendStream(req, res, out) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', ...cors });
  const text = out.choices[0].message.content;
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta, finish, extra = {}) =>
    `data: ${JSON.stringify({ id: out.id, object: 'chat.completion.chunk', created, model: out.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
  const write = (s) => {
    if (!res.writableEnded) res.write(s);
  };
  write(chunk({ role: 'assistant', content: '' }, null));
  const parts = [];
  for (let i = 0; i < text.length; i += 24) parts.push(text.slice(i, i + 24));
  if (!parts.length) parts.push('');
  let i = 0;
  const tick = () => {
    if (res.writableEnded) return;
    if (i < parts.length) {
      write(chunk({ content: parts[i++] }, null));
      setTimeout(tick, 15);
      return;
    }
    write(chunk({}, out.choices[0].finish_reason ?? 'stop', { usage: out.usage, shamwari: out.shamwari }));
    write('data: [DONE]\n\n');
    res.end();
  };
  req.on('close', () => {
    if (!res.writableEnded) res.end();
  });
  tick();
}

// Run directly: start listening.
import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 8788);
  createMock().listen(port, () => console.log(`shamwari gateway mock on http://localhost:${port}`));
}
