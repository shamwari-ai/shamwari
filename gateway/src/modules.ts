import { withTimeout } from './timeout';

/**
 * How the gateway calls a module: a Worker of its own behind a service binding (`workers/<name>/`).
 * A module that throws, hangs, or is not deployed costs its own part of the page and nothing else.
 *
 * `call` is any call on the binding, a typed one or a `fetch`. Who the person is goes in as an argument of
 * that call, decided here first: never forward the caller's own headers for a module to trust. The rule 1
 * check (scope.ts) also comes before the call, not inside the module.
 */
export type ModuleName = 'live' | 'plugins' | 'plugins_external' | 'projects' | 'artifacts' | 'tasks' | 'chats' | 'sources';

export const MODULE_TIMEOUT_MS = 5_000;
const RETRY_AFTER_S = 5;

/** Only the kind of failure is logged: an error's text could repeat what was sent. */
function down(module: ModuleName, why: string): void {
  console.error(`module unavailable: module=${module} why=${why}`);
}

async function settle<T>(module: ModuleName, call: () => Promise<T>, ms: number): Promise<{ value: T } | null> {
  let late = false;
  const timer = setTimeout(() => (late = true), ms);
  try {
    // Inside an async function, so that a missing binding (which throws at once) is caught too.
    return { value: await withTimeout((async () => call())(), ms, `module ${module}`) };
  } catch {
    down(module, late ? 'timeout' : 'error');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * For a page's own request. The module's answer, whole and within the time limit, or a 503 with Retry-After
 * that names the module. A 5xx from the module becomes that same 503, without its body.
 */
export async function moduleResponse(
  module: ModuleName,
  call: () => Promise<Response>,
  ms: number = MODULE_TIMEOUT_MS,
): Promise<Response> {
  const got = await settle(
    module,
    async () => {
      const res = await call();
      // Read here, so that an answer that starts and never ends is cut off as well.
      return { res, body: res.status < 500 ? await res.arrayBuffer() : null };
    },
    ms,
  );
  if (got && got.value.res.status < 500) {
    const { res, body } = got.value;
    return new Response(body?.byteLength ? body : null, res);
  }
  if (got) down(module, `status_${got.value.res.status}`);
  const wait = got?.value.res.headers.get('Retry-After') ?? '';
  return new Response(JSON.stringify({ error: 'module_unavailable', module, retry: true }), {
    status: 503,
    headers: { 'Content-Type': 'application/json', 'Retry-After': /^\d{1,4}$/.test(wait) ? wait : String(RETRY_AFTER_S) },
  });
}

/** For a part of an answer that the answer can do without: what the module gave, or null to carry on. */
export async function fromModule<T>(module: ModuleName, call: () => Promise<T>, ms: number = MODULE_TIMEOUT_MS): Promise<T | null> {
  return (await settle(module, call, ms))?.value ?? null;
}
