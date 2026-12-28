/** A stand-in for the account's side of saved chats: the Servers API's rules (docs/messages-api.md there), one person. */
interface Row { id: string; sequence: number; role: string; text: string; scope: string; created_at: number; citations: unknown[] }
interface Chat { id: string; title: string; pinned: boolean; createdAt: number; lastMessageAt: number; rows: Row[] }

export function account() {
  const chats = new Map<string, Chat>();
  const deleted = new Set<string>();
  const log: string[] = [];
  let now = Date.UTC(2026, 11, 28);
  const say = (body: unknown, status = 200) => Response.json(body, { status });
  const show = (c: Chat) => ({ ...c, rows: undefined, surface: 'web', projectId: null, messageCount: c.rows.length });
  const taken = (id: string) => [...chats.values()].some((c) => c.rows.some((r) => r.id === id));
  const api = {
    chats,
    deleted,
    log,
    /** What the next request gets instead of an answer. */
    fault: null as null | ((path: string) => Response | 'lost' | 'down' | null),
    texts: (id: string) => chats.get(id)?.rows.map((r) => r.text),
    async fetch(input: string, init: RequestInit = {}): Promise<Response> {
      const url = new URL(input);
      const path = url.pathname.replace('/v1/conversations', '');
      const method = init.method ?? 'GET';
      log.push(`${method} ${path}${url.search}`);
      const fault = api.fault?.(`${method} ${path}`);
      if (fault === 'down') throw new TypeError('no network');
      if (fault instanceof Response) return fault;
      const res = answer(method, path, url.searchParams, String(init.body ?? ''));
      if (fault === 'lost') throw new TypeError('lost'); // it was done, and nobody heard
      return res;
    },
  };
  function answer(method: string, path: string, q: URLSearchParams, body: string): Response {
    now += 1000;
    if (path === '') {
      if (method === 'DELETE') {
        for (const id of chats.keys()) deleted.add(id);
        chats.clear();
        return new Response(null, { status: 204 });
      }
      const before = Number(q.get('before') ?? Infinity);
      const limit = Number(q.get('limit'));
      const all = [...chats.values()].filter((c) => c.lastMessageAt < before).sort((a, b) => b.lastMessageAt - a.lastMessageAt);
      const rows = all.slice(0, limit);
      return say({ conversations: rows.map(show), nextBefore: all.length > limit ? rows.at(-1)!.lastMessageAt : null });
    }
    if (path === '/import') {
      const lines = body.trim().split('\n').map((l) => JSON.parse(l));
      if (lines[0].type !== 'Header') return say({}, 422);
      if (lines.some((l) => l.type === 'Message' && (l.trainable !== false || l.scope === 'personal'))) return say({}, 422);
      for (const c of lines.filter((l) => l.type === 'Conversation')) {
        if (chats.has(c.id) || (deleted.has(c.id) && q.get('restore') !== '1')) continue;
        deleted.delete(c.id);
        const rows = lines.filter((l) => l.type === 'Message' && l.conversation === c.id).map((m) => ({
          id: m.id, sequence: m.sequence, role: m.item.role, text: m.item.content[0].text, scope: m.scope, created_at: Date.parse(m.created), citations: m['shamwari:citations'] ?? [],
        }));
        chats.set(c.id, { id: c.id, title: c.title, pinned: c.pinned, createdAt: Date.parse(c.created), lastMessageAt: Date.parse(c.updated), rows });
      }
      return say({});
    }
    const [, id = '', messages] = path.split('/');
    if (deleted.has(id)) return say({}, 410);
    const chat = chats.get(id);
    if (!chat) return say({}, 404);
    if (messages && method === 'GET') return say({ messages: chat.rows.filter((r) => r.sequence > Number(q.get('after'))).slice(0, Number(q.get('limit'))) });
    if (messages) {
      const { after, messages: ms } = JSON.parse(body) as { after: number; messages: Row[] };
      if (after !== chat.rows.length || ms.some((m) => taken(m.id))) return say({}, 409);
      const stored = ms.map((m, i) => ({ ...m, citations: m.citations ?? [], sequence: after + i + 1, created_at: now }));
      chat.rows.push(...stored);
      chat.lastMessageAt = now;
      return say({ messages: stored }, 201);
    }
    if (method === 'PATCH') Object.assign(chat, JSON.parse(body));
    if (method === 'DELETE') {
      chats.delete(id);
      deleted.add(id);
      return new Response(null, { status: 204 });
    }
    return say(show(chat));
  }
  return api;
}
