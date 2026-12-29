/**
 * `/v1/mcp`: the gateway's side of plugins (shamwari-ai/shamwari#436).
 *
 * The plugins themselves are in a Worker of their own (`shamwari-plugins`, in shamwari-ai/plugins): the list of servers
 * and tools, the rate limit, and every call to a server. The gateway keeps three jobs, and they come before the
 * call: who the caller is, the size of what they sent, and the check that tool arguments do not hold the person's
 * own information (AGENTS.md rule 1). When the plugins Worker is down, `/v1/mcp` says so and nothing else stops.
 */
import { personSessionToken } from './auth';
import { fromModule } from './modules';
import { needsOwnInformation } from './personal';
import type { AuthContext, Env } from './types';
import { WORKOS_KEY_TYPE } from './workos';

export const MCP_MAX_BODY = 32_768;
/** A server has 8 seconds to answer the plugins Worker; this leaves room for that and the hop. */
export const PLUGINS_TIMEOUT_MS = 10_000;

/** Who is calling, worked out here. The plugins Worker reads no header: it takes this as it is. */
export interface PluginCaller {
  id: string;
  signedIn: boolean;
  /** The signed-in person's own Mukoko token. Never an API key. */
  token?: string;
}

export interface PluginResult {
  status: number;
  body: unknown;
  retryAfter?: number;
}

/** The typed calls of `shamwari-plugins`, agreed in test/contract/plugins.json. */
export interface PluginsService {
  list(caller: PluginCaller): Promise<PluginResult>;
  call(caller: PluginCaller, envelope: unknown): Promise<PluginResult>;
}

export function pluginCaller(req: Request, auth: AuthContext): PluginCaller {
  const signedIn = auth.keyType === WORKOS_KEY_TYPE;
  const token = signedIn ? personSessionToken(req, auth) : undefined;
  return { id: auth.ownerPersonId || auth.apiKeyId, signedIn, ...(token ? { token } : {}) };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', ...headers },
  });

/** The same answer `moduleResponse` gives (modules.ts) when a module cannot be reached. */
const pluginsDown = () => json({ error: 'module_unavailable', module: 'plugins', retry: true }, 503, { 'Retry-After': '5' });

async function ask(env: Env, call: (plugins: PluginsService) => Promise<PluginResult>): Promise<Response> {
  // A missing binding throws inside the call, and `fromModule` turns that into null like any other failure.
  const got = await fromModule('plugins', () => call(env.PLUGINS as PluginsService), PLUGINS_TIMEOUT_MS);
  if (!got || typeof got.status !== 'number' || got.status < 200 || got.status > 599) return pluginsDown();
  return json(got.body ?? {}, got.status, got.retryAfter ? { 'Retry-After': String(got.retryAfter) } : {});
}

export async function handleMcpList(req: Request, env: Env, auth: AuthContext): Promise<Response> {
  const caller = pluginCaller(req, auth);
  return ask(env, (plugins) => plugins.list(caller));
}

/** Read at most MCP_MAX_BODY bytes of the request, whatever Content-Length says. */
async function readBody(req: Request): Promise<{ body: unknown } | { error: Response }> {
  const len = Number(req.headers.get('Content-Length') ?? '0');
  if (len > MCP_MAX_BODY) return { error: json({ error: 'payload_too_large' }, 413) };
  const reader = req.body?.getReader();
  if (!reader) return { error: json({ error: 'invalid_json' }, 400) };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MCP_MAX_BODY) {
        // Do not wait on a client that keeps sending data.
        void reader.cancel().catch(() => undefined);
        return { error: json({ error: 'payload_too_large' }, 413) };
      }
      text += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(text + decoder.decode()) as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: json({ error: 'invalid_json' }, 400) };
    return { body };
  } catch {
    return { error: json({ error: 'invalid_json' }, 400) };
  } finally {
    reader.releaseLock();
  }
}

/** Everything a caller sent as parameters, as text, for the rule 1 check. */
function paramsText(envelope: Record<string, unknown>): string {
  try {
    return JSON.stringify(envelope.params ?? {});
  } catch {
    return '';
  }
}

export async function handleMcpCall(req: Request, env: Env, auth: AuthContext): Promise<Response> {
  const read = await readBody(req);
  if ('error' in read) return read.error;
  const envelope = read.body as Record<string, unknown>;

  // Rule 1, before anything leaves this Worker. It covers the whole of `params`, whatever the method, so a field the
  // plugins Worker would drop is refused here too.
  if (needsOwnInformation(paramsText(envelope))) {
    const id = typeof envelope.id === 'string' || typeof envelope.id === 'number' ? envelope.id : null;
    return json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'own_information_not_sent' } }, 409);
  }

  const caller = pluginCaller(req, auth);
  // Only the four fields of a call go on. Anything else a caller adds stays here.
  const { server, id, method, params } = envelope;
  return ask(env, (plugins) => plugins.call(caller, { server, id, method, params }));
}
