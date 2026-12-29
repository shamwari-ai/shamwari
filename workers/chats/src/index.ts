/**
 * A signed-in person's saved chats (#179): Shamwari's part that keeps them, in a Worker of its own.
 *
 * Only the gateway reaches it, over a service binding, with the person's own sign-in already checked. It holds no chat
 * and no key. It lets a fixed list of requests through to the Servers API, which checks the sign-in again and answers
 * for that person and nobody else. When this fails only saving fails: the chat never waits for it.
 *
 * Rule 1: a chat's personal exchanges stay on the device. The app never sends one, and one that is sent is refused here
 * before it goes anywhere. Rule 2: nothing saved is training material, and nothing here goes to the sink.
 */
export interface Env {
  /** The Servers API over a service binding. Its `props` (wrangler.jsonc) are what say who is calling. */
  SERVERS_API?: Fetcher;
  /** Requests one person may make in a minute, and how many of those may be whole batches of chats. */
  PER_PERSON?: RateLimit;
  IMPORTS_PER_PERSON?: RateLimit;
}

const PATH = '/v1/conversations';
/** The host is ignored by a service binding. `.internal` resolves nowhere. */
const ORIGIN = 'https://servers-api.internal/v1/shamwari';
const TIMEOUT_MS = 10_000;
/** The Servers API's own limits: one exchange, and a batch of chats. */
const MAX_BODY = 64 * 1024;
const MAX_IMPORT = 2 * 1024 * 1024;
const NDJSON = 'application/x-ndjson';

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
const unavailable = () => json({ error: 'saving_unavailable' }, 503, { 'Retry-After': '30' });

/** The request as the Servers API knows it, or null when it is not one that is passed on. */
export function upstream(method: string, url: URL): string | null {
  if (url.pathname !== PATH && !url.pathname.startsWith(`${PATH}/`)) return null;
  const rest = url.pathname.slice(PATH.length);
  const page = (...names: string[]) => {
    const q = new URLSearchParams();
    for (const n of names) {
      const v = url.searchParams.get(n);
      if (v !== null && /^\d{1,16}$/.test(v)) q.set(n, v);
    }
    return q.size ? `?${q}` : '';
  };
  if (rest === '') {
    if (method === 'GET') return `/conversations${page('before', 'limit')}`;
    return method === 'DELETE' ? '/history' : null;
  }
  if (rest === '/import') {
    if (method !== 'POST') return null;
    // A device sending its copy: what the person deleted since stays deleted, unless they asked for it back.
    return url.searchParams.get('restore') === '1' ? '/import' : '/import?deleted=stay';
  }
  const m = /^\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/messages)?$/.exec(rest);
  if (!m) return null;
  if (!m[2]) return ['GET', 'PATCH', 'DELETE'].includes(method) ? `/conversations/${m[1]}` : null;
  if (method === 'GET') return `/conversations/${m[1]}/messages${page('after', 'limit')}`;
  return method === 'POST' ? `/conversations/${m[1]}/messages` : null;
}

/** Reads a body, or null once it is over `max`. */
async function read(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get('Content-Length') ?? 0) > max) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (req.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return new Response(new Blob(chunks as unknown as ArrayBuffer[])).text();
}

/** Who a sign-in names, only to count by: the gateway checked it, and the Servers API checks it again. */
function personOf(signIn: string): string | null {
  try {
    const part = signIn.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const { sub } = JSON.parse(atob(part)) as { sub?: unknown };
    return typeof sub === 'string' && sub ? sub : null;
  } catch {
    return null;
  }
}

const mayLeave = (scope: unknown): boolean => scope === 'platform' || scope === 'community';

/** Every message in the body names a scope that may leave the device, and a batch holds chats and nothing else (no saved
 *  answer or project, which name no scope). False for a body that can't be read. */
function onlyWhatMayLeave(text: string, stream: boolean): boolean {
  try {
    if (stream) {
      return text
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as { type?: unknown; scope?: unknown })
        .every((r) => r.type === 'Header' || r.type === 'Conversation' || (r.type === 'Message' && mayLeave(r.scope)));
    }
    const { messages } = JSON.parse(text) as { messages?: { scope?: unknown }[] };
    return Array.isArray(messages) && messages.every((m) => mayLeave(m?.scope));
  } catch {
    return false;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const path = upstream(req.method, new URL(req.url));
    if (!path) return json({ error: 'not_found' }, 404);
    const signIn = req.headers.get('Authorization');
    const person = signIn && personOf(signIn);
    if (!person) return json({ error: 'unauthorized' }, 401);
    if (!env.SERVERS_API) return unavailable();

    const counts = [env.PER_PERSON, path.startsWith('/import') ? env.IMPORTS_PER_PERSON : undefined];
    for (const count of counts) {
      if (count && !(await count.limit({ key: person })).success) {
        return json({ error: 'too_many_requests' }, 429, { 'Retry-After': '60' });
      }
    }

    const headers: Record<string, string> = { Authorization: signIn };
    let body: string | undefined;
    if (req.method === 'POST' || req.method === 'PATCH') {
      const stream = path.startsWith('/import');
      const text = await read(req, stream ? MAX_IMPORT : MAX_BODY);
      if (text === null) return json({ error: 'too_large' }, 413);
      if (req.method === 'POST' && !onlyWhatMayLeave(text, stream)) {
        return json({ error: 'personal_stays_on_device' }, 409);
      }
      headers['Content-Type'] = stream ? NDJSON : 'application/json';
      body = text;
    }
    let res: Response;
    try {
      res = await env.SERVERS_API.fetch(`${ORIGIN}${path}`, {
        method: req.method,
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      console.warn('saved chats not reached', e instanceof Error ? e.name : 'error');
      return unavailable();
    }
    // The gateway accepted this sign-in, so a 401 there is a setting that is wrong, not a person who must sign in again.
    if (res.status === 401 || res.status >= 500) {
      await res.body?.cancel();
      console.warn('saved chats failed', res.status);
      return unavailable();
    }
    const out = new Headers({ 'Cache-Control': 'no-store' });
    for (const name of ['Content-Type', 'Retry-After']) {
      const v = res.headers.get(name);
      if (v) out.set(name, v);
    }
    return new Response(res.body, { status: res.status, headers: out });
  },
} satisfies ExportedHandler<Env>;
