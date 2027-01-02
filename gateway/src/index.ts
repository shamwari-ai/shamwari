import { usedSources } from './used-sources';
import { STORE_SCHEMA_VERSION } from './types';
import type { Env, Message, SinkMessage, AuthContext, GroundChunk } from './types';
import { authenticate, personSessionToken } from './auth';
import type { AuthResult } from './auth';
import { modelList } from './models';
import { keyService, permittedScopes, usageMeter } from './keys';
import { estimateCostUsd, PRICE_TABLE_VERSION } from './pricing';
import { resolveScope, ScopeRefusal } from './scope';
import type { Capability, ScopeResolution } from './scope';
import { OWN_INFORMATION_CODE, OWN_INFORMATION_NOTICE } from './personal';
import { applyReach, chatModel, isReach, isUnofferedModel, policy, REACHES, route } from './router';
import type { Reach } from './router';
import { infer, inferStream } from './gateway';
import type { InferOptions } from './gateway';
import {
  agenticAllowed,
  callerSystemMessages,
  isFactoryChannel,
  nonSystemMessages,
  normalizeMessages,
  parseTools,
  requestWantsTools,
} from './agentic';
import {
  SSE_DONE,
  chatChunk,
  encodeSse,
  jsonCompletionResponseToSse,
  sseData,
  sseResponse,
} from './sse';
import { BASE, ground } from './ground';
import type { GroundResult } from './ground';
import { extractiveAnswer, NO_SOURCE_MESSAGE } from './extractive';
import { FORMATS, isFormat, toCompact } from './envelope';
import type { Format } from './envelope';
import { handleChannel } from './channels/channel';
import { handleResponses } from './responses';
import { sms } from './channels/sms';
import { ussd } from './channels/ussd';
import * as idem from './idempotency';
import { drain } from './sink';
import { detectLanguage } from './lang';
import { probe, healthDoc } from './probe';
import { preflight, withCors } from './cors';
import { loadAddedSkills, notUsed, parseAddedSkills, checkedPlugins, readPlugin, reportOf, withAddedSkills, type AddedSkills } from './added-skills';
import { askPluginSkills } from './plugin-skills';
import { parseSkills, SKILLS_MAX, skillsNeedOwnInformation, withSkills } from './skills';
import type { AppliedSkill } from './skills';
import { fromError, InferenceFailed, publicReasons } from './failure';
import { TRANSCRIBE_PATH, transcribe } from './transcribe';
import { boundMessages, MAX_MESSAGE_CHARS } from './limits';
import {
  chatAffinity,
  SUMMARY_REQUEST,
  deviceChars,
  longWindow,
  longPrompt,
  remembersWholeChat,
  withoutPersonalTurns,
} from './memory';
import { recordResponse } from './metrics';
import { countedTokens, countUsage, estimateTokens, exceeded, hasAllowance, readUsage, retryAfterSeconds, type Usage } from './allowance';
import { planOf, RECHECK_MS } from './plan';
import { missingFromProfile } from './profile';
import { serversApiReady } from './ready';
import { isSavedChatsPath, savedChats } from './saved-chats';

export { PersonUsage } from './allowance';
import { handleMcpCall, handleMcpList } from './mcp';
import { describeRepository, GITHUB_PATHS, githubAccount, isRepository, mayChoose, parseRepositories, REPOSITORIES_MAX, repositoryContext, usesAccount, type NotRead, type RepositoryContext } from './repositories';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

/**
 * The apps whose questions and answers are never kept here: our web chat, and asking from inside the Mukoko app.
 * The marker is the channel name, so SMS and USSD are not caught by it. Mukoko has a name of its own so that a later
 * change to what the web chat keeps (docs/saved-chats.md) can't change what Mukoko promised.
 */
const KEEPS_NO_CONTENT: readonly string[] = ['pwa', 'mukoko'];
const keepsNoContent = (req: Request): boolean => KEEPS_NO_CONTENT.includes(req.headers.get('X-Shamwari-Channel')?.toLowerCase() ?? '');

/** Factory / OpenCode traffic. People's code is not stored as a conversation (docs/factory.md). */
const isFactory = isFactoryChannel;

/** The citations a caller sees, in the shape every response uses. */
const citationsOf = (chunks: GroundChunk[]) =>
  chunks.map((c) => ({
    title: c.title,
    heading: c.heading,
    authority: c.authority,
    effective_from: c.effective_from,
    url: c.source_url,
  }));

/**
 * The one line a client renders when an answer was given without the person's own
 * information. Present on every chat and retrieval response, true or false, so a
 * client never has to guess from an absent field. `notice` is null when there is
 * nothing to say.
 */
function ownInformation(decision: ScopeResolution, g: GroundResult) {
  // Either side saying yes is enough, and neither can unsay the other: Core is
  // authoritative for what it returns, the gateway for what it saw first.
  // Only a Cloud answer can lack the person's information. On the Mind endpoint the
  // device holds it and uses it, so the notice there would be wrong.
  const without =
    decision.destination === 'cloud' && (decision.withoutOwnInformation || g.coreNeedsOwnInformation);
  return {
    answered_without_own_information: without,
    notice: without ? { code: OWN_INFORMATION_CODE, message: OWN_INFORMATION_NOTICE } : null,
  };
}

/**
 * Work that follows an answer already given: saving a record, counting it. Whatever way it fails, even at once,
 * the answer stands and the failure is logged.
 */
async function recordAfter(what: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (e) {
    console.error(`${what} failed`, String(e));
  }
}

function billingPeriod(d = new Date()): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function overQuota(env: Env, auth: AuthContext): Promise<boolean> {
  try {
    const total = await keyService(env).usageTotal(auth.ownerEntityId, billingPeriod());
    return total > auth.monthlyTokenCap;
  } catch (e) {
    // Fail open. A rollup outage must not stop a paying customer. But it also means the cap is
    // not enforced while it lasts, so say so (no identifier, no content in the line).
    console.warn('quota rollup failed, cap not enforced', String(e));
    return false;
  }
}

/**
 * The 429 for a signed-in person whose plan's allowance is used up, or null. It says which
 * window and when it starts again, so the app can tell the person and not only refuse them.
 * Fails open like the cap above: a counter that cannot be read must not stop anyone.
 */
async function overAllowance(env: Env, auth: AuthContext, signIn?: string): Promise<Response | null> {
  try {
    // Not known is not Free: a paying member must not be stopped at the Free amounts (plan.ts).
    const stopped = ({ plan, windows }: Usage) => (plan === null ? null : exceeded(windows));
    let usage = await readUsage(env, auth, signIn);
    // They may have just moved to a bigger plan: read it again before saying no.
    if (stopped(usage)) usage = await readUsage(env, auth, signIn, RECHECK_MS);
    const { plan } = usage;
    const over = stopped(usage);
    if (!over) return null;
    return json(
      { error: 'quota_exceeded', tier: auth.tier, plan, window: over.window, resets_at: over.resets_at },
      429,
      { 'Retry-After': String(retryAfterSeconds(over.resets_at)) },
    );
  } catch (e) {
    console.warn('usage counter failed, limits not enforced', String(e));
    return null;
  }
}

/**
 * Whether a stored conversation may ever reach the Mind training pipeline. Every term is a
 * way to say no; there is no way to say yes except being an open_weight answer to a caller
 * who was asked and said yes (`consented`). Storing a conversation is not consent to train
 * on it, so a caller with no recorded consent is not trainable, whatever kind of key it holds.
 * Channel traffic and signed-in people (WorkOS) stay excluded even with a flag, until the
 * owner decides how their consent is asked for.
 */
export function conversationTrainable(
  scope: string,
  licenseClass: string,
  viaChannel: boolean,
  keyType: string,
  /**
   * The system judged that the question needs the person's own information (#81). The text
   * they typed is then probably about them, and it was answered without it: it is exactly
   * the traffic that must not become Mind training material, whatever scope it travelled in.
   */
  looksPersonal = false,
  /** The caller's recorded consent to training. Only `true` counts; absent is no. */
  consented = false,
): boolean {
  return (
    consented === true &&
    scope !== 'personal' &&
    licenseClass === 'open_weight' &&
    !viaChannel &&
    keyType !== 'workos' &&
    !looksPersonal
  );
}

interface ChatBody {
  messages?: Message[];
  model?: string;
  scope?: string;
  /** `extractive` answers from Ground alone, with no inference call. */
  mode?: string;
  /** How the caller reaches Shamwari: r0 SMS/USSD, r1 chat app, r2 Lite PWA. */
  reach?: string;
  /** `compact` asks for the compact envelope (src/envelope.ts). */
  format?: string;
  /**
   * `true`: the request carries the person's own information (a personal-scope skill is on in the
   * Lite chat). It is treated as personal scope, exactly as a question personal.ts flags is.
   */
  own_information?: unknown;
  /** Platform-scope Agent Skills turned on for this conversation (src/skills.ts). */
  skills?: unknown;
  /** Skills of plugins the person added from GitHub: where each one is, never its text (src/added-skills.ts). For signed-in people. */
  added_skills?: unknown;
  /** `true` asks for an SSE token stream. Omitted or `false` is the JSON body this endpoint has always returned. */
  stream?: unknown;
  /**
   * `true` asks for a summary of the messages instead of an answer to them: how a device shortens a chat that has
   * outgrown the model (src/memory.ts). Only for a person whose plan remembers whole chats.
   */
  summarise?: unknown;
  /** OpenAI tools. Honoured only on the authorised factory / agentic path (src/agentic.ts). */
  tools?: unknown;
  tool_choice?: unknown;
  /** The GitHub repositories of the project this chat is in (src/repositories.ts). For signed-in people. */
  repositories?: unknown;
}

/** The response for a failed authentication, the same on every authenticated endpoint. */
function authFailure(authed: Exclude<AuthResult, { ok: true }>): Response {
  // 'unavailable' is a 503, not a 401: the caller's key may be fine, and a
  // client that drops a good key on a 401 would turn our outage into theirs.
  if (authed.reason === 'unavailable') {
    return json({ error: 'auth_unavailable' }, 503, { 'Retry-After': '5' });
  }
  // A real sign-in that is not provisioned for Shamwari. Not a 401: the client would send the
  // person back to sign in and hand them a new token with the same gap.
  if (authed.reason === 'forbidden') {
    return json({ error: 'not_provisioned', reason: authed.detail }, 403);
  }
  return json({ error: 'invalid_api_key' }, 401);
}

/**
 * Everything both endpoints do before they diverge: authenticate, meter,
 * parse, and gate on scope. The capability argument is what makes the gate
 * mean different things on the two endpoints — see scope.ts.
 */
async function admit(
  req: Request,
  env: Env,
  capability: Capability,
  deferQuota = false,
): Promise<
  | { ok: false; response: Response }
  | {
      ok: true;
      auth: AuthContext;
      body: ChatBody;
      messages: Message[];
      /** The conversation as sent, before `messages` was cut to the short window (memory.ts). */
      sent: Message[];
      decision: ScopeResolution;
      /** Valid skills from the body; null when `skills` was sent but malformed (the chat endpoint answers 400). */
      skills: AppliedSkill[] | null;
      /** Only meaningful with `deferQuota`: the 429, or null when there is quota left. */
      quota: () => Promise<Response | null>;
    }
> {
  const authed = await authenticate(req, env);
  if (!authed.ok) return { ok: false, response: authFailure(authed) };
  const auth = authed.auth;
  const quota = async (): Promise<Response | null> => {
    if (hasAllowance(env, auth)) return overAllowance(env, auth, personSessionToken(req, auth));
    return (await overQuota(env, auth))
      ? json(
          {
            error: 'quota_exceeded',
            tier: auth.tier,
            upgrade: 'https://platform.shamwari.ai/billing',
          },
          429,
        )
      : null;
  };
  // A retry of an answered request is replayed without a quota check, so the
  // chat endpoint defers it until it knows the request is new.
  if (!deferQuota) {
    const over = await quota();
    if (over) return { ok: false, response: over };
  }

  let body: ChatBody;
  try {
    body = await req.json();
  } catch {
    return { ok: false, response: json({ error: 'invalid_json' }, 400) };
  }

  const rawMessages = body.messages ?? [];
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return { ok: false, response: json({ error: 'messages_required' }, 400) };
  }
  const normalized = normalizeMessages(rawMessages);
  if (!normalized || normalized.length === 0) {
    return { ok: false, response: json({ error: 'invalid_messages' }, 400) };
  }
  const bounded = boundMessages(normalized);
  if (!bounded.ok) {
    if (bounded.error === 'message_too_large') {
      return {
        ok: false,
        response: json({ error: 'message_too_large', max: MAX_MESSAGE_CHARS }, 413),
      };
    }
    return { ok: false, response: json({ error: 'messages_required' }, 400) };
  }
  const messages = bounded.messages;

  // Scope gate, before anything expensive happens. The server decides the scope:
  // body.scope is read only to see whether the client explicitly asked for personal.
  try {
    // The sovereignty gate first, so an explicit personal request bound for Cloud is
    // still the 409 that says why. Then the key: a key may only hold the scopes it holds.
    // A personal-scope skill is never sent: the client says `own_information: true` instead. A skill
    // that was sent is checked with the same personal rules as the question (skills.ts).
    const skills = parseSkills(body.skills);
    const decision = resolveScope({
      messages,
      requested: body.scope,
      grants: permittedScopes(auth),
      env,
      capability,
      ownInformation: body.own_information === true || skillsNeedOwnInformation(skills ?? []),
    });
    if (!permittedScopes(auth).includes(decision.scope)) {
      return {
        ok: false,
        response: json(
          {
            error: 'scope_not_permitted_for_key',
            scope: decision.scope,
            permitted_scopes: permittedScopes(auth),
            hint: 'this key holds no community or platform scope',
          },
          403,
        ),
      };
    }
    return { ok: true, auth, body, messages, sent: normalized, decision, skills, quota };
  } catch (e) {
    if (e instanceof ScopeRefusal) return { ok: false, response: json(e.toPayload(), 409) };
    throw e;
  }
}

/**
 * Retrieval without generation. This is the endpoint Shamwari Mind calls.
 *
 * It is the only endpoint that may see personal scope, and it can only do
 * so because nothing here reaches a provider: ground() skips the edge
 * embedding for a `mind` destination, and infer() is never called. The
 * device gets the system prompt and the citations, and answers for itself.
 */
async function groundContext(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const a = await admit(req, env, 'retrieval_only');
  if (!a.ok) return a.response;
  const { auth, messages, decision } = a;

  const requestId = crypto.randomUUID();
  const started = Date.now();
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const language = lastUser ? detectLanguage(lastUser.content) : null;

  const g = await ground(env, messages, auth.ownerEntityId, decision, language, personSessionToken(req, auth));
  const latencyMs = Date.now() - started;

  // Metered, but no conversation document. The gateway never sees the
  // answer on this path, and a personal-scope exchange is not Mind training
  // data — see the trainingEligible note on the completion path.
  ctx.waitUntil(
    usageMeter(env).record({
      ownerEntityId: auth.ownerEntityId,
      apiKeyId: auth.apiKeyId,
      requestId,
      billingPeriod: billingPeriod(),
      // A label, not content: lets the metering side report spend by scope.
      scope: decision.scope,
      tier: 'retrieval',
      provider: null,
      model: null,
      licenseClass: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheHit: false,
      groundHit: g.hit,
      inferencePath: 'mind',
      edgeEmbedding: decision.destination === 'cloud',
      latencyMs,
      createdAt: new Date().toISOString(),
    }),
  );

  return json({
    id: requestId,
    system_prompt: g.systemPrompt,
    shamwari: {
      scope: decision.scope,
      destination: decision.destination,
      language,
      grounded: g.hit,
      ...ownInformation(decision, g),
      inference_path: 'mind',
      latency_ms: latencyMs,
      citations: citationsOf(g.chunks),
    },
  });
}

/** The part of an answer that says which chosen repositories and added skills it was written without. */
type Unread = (g: GroundResult) => { repositories?: { unread: RepositoryContext['unread'] }; added_skills?: ReturnType<typeof reportOf> };

/**
 * The extractive rung: the cited passage from Ground, with no generation.
 *
 * Reached two ways: the caller asks for it (`mode: "extractive"`, the cheap
 * path for narrow channels), or every inference path failed and Ground has
 * something to say (`degraded`). Either way the scope gate has already run in
 * admit(), and nothing here reaches a provider.
 *
 * It writes a usage event and NO conversation row. An extractive answer has no
 * teacher model, so there is no honest `licenseClass` to stamp, and the chunks
 * it quotes carry their own `mind_eligible` terms that are not visible here.
 * Storing it as a conversation would put text of unknown training status in
 * the corpus that rule 2 protects, so it is metered and nothing more.
 */
function extractiveResponse(
  ctx: ExecutionContext,
  env: Env,
  a: {
    auth: AuthContext;
    decision: ScopeResolution;
    g: GroundResult;
    language: string | null;
    requestId: string;
    started: number;
    degraded: boolean;
    reach: Reach | undefined;
    unread: Unread;
  },
): Response {
  const { auth, decision, g, language, requestId, started, degraded, reach, unread } = a;
  // r0 is SMS/USSD: typographic characters would force UCS-2 and turn three
  // segments into seven, so the text is plain there.
  const built = extractiveAnswer(
    g.chunks,
    reach ? policy.reach[reach].extractive_max_chars : undefined,
    { plainText: reach === 'r0' },
  );
  const text = built ? built.text : NO_SOURCE_MESSAGE;
  const used = built ? built.used : [];
  const latencyMs = Date.now() - started;

  ctx.waitUntil(
    usageMeter(env).record({
      ownerEntityId: auth.ownerEntityId,
      apiKeyId: auth.apiKeyId,
      requestId,
      billingPeriod: billingPeriod(),
      // A label, not content: lets the metering side report spend by scope.
      scope: decision.scope,
      tier: 'extractive',
      provider: null,
      model: null,
      licenseClass: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheHit: false,
      groundHit: g.hit,
      inferencePath: 'extractive',
      reach: reach ?? null,
      // No model tier is chosen on this rung, so there is nothing to clamp.
      reachClamped: false,
      degraded,
      latencyMs,
      createdAt: new Date().toISOString(),
    }),
  );

  return json({
    id: requestId,
    model: 'shamwari-extractive',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: text },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    shamwari: {
      tier: 'extractive',
      scope: decision.scope,
      language,
      grounded: g.hit,
      ...ownInformation(decision, g),
      cache_hit: false,
      inference_path: 'extractive',
      reach: reach ?? null,
      degraded,
      truncated: built?.truncated ?? false,
      latency_ms: latencyMs,
      citations: citationsOf(used),
      ...unread(g),
    },
  });
}

const worker = {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === '/health') {
      return json({
        ok: true,
        service: 'shamwari-gateway',
        version: '1.0.0',
        mind: env.MIND_AVAILABLE === 'true',
        // The commit this was built from (gateway/package.json, deploy). Null when it was deployed another way.
        commit: env.CF_VERSION_METADATA?.tag || null,
      });
    }
    // Whether the service that holds people's data answers too (src/ready.ts). Public, like /health: yes or no, nothing else.
    if (url.pathname === '/ready' && req.method === 'GET') {
      const ready = await serversApiReady(env);
      return json({ status: ready ? 'ready' : 'not_ready' }, ready ? 200 : 503, { 'Cache-Control': 'no-store' });
    }
    if (url.pathname === TRANSCRIBE_PATH && req.method === 'POST') {
      const authed = await authenticate(req, env);
      if (authed.ok) return transcribe(req, env, authed.auth);
      const denied = authFailure(authed);
      denied.headers.set('Cache-Control', 'private, no-store');
      return denied;
    }
    // The model ids a caller may name (src/models.ts). Authenticated like the rest
    // of /v1, but not metered and not quota-checked: listing costs nothing to serve.
    if (url.pathname === '/v1/models' && req.method === 'GET') {
      const authed = await authenticate(req, env);
      if (!authed.ok) return authFailure(authed);
      return json(modelList(env));
    }
    // What a signed-in person has used and what is left (src/allowance.ts). Reading it costs them nothing.
    if (url.pathname === '/v1/usage' && req.method === 'GET') {
      const authed = await authenticate(req, env);
      if (!authed.ok) return authFailure(authed);
      if (!hasAllowance(env, authed.auth)) return json({ error: 'usage_not_available' }, 404);
      try {
        return json(await readUsage(env, authed.auth, personSessionToken(req, authed.auth), RECHECK_MS), 200, { 'Cache-Control': 'private, no-store' });
      } catch (e) {
        console.error('usage counter failed', String(e));
        return json({ error: 'usage_unavailable' }, 503, { 'Retry-After': '5' });
      }
    }
    // Which details a signed-in person has still to give Mukoko (src/profile.ts): the names of the fields, never what is in them.
    if (url.pathname === '/v1/profile/missing' && req.method === 'GET') {
      const authed = await authenticate(req, env);
      return authed.ok ? missingFromProfile(env, personSessionToken(req, authed.auth)) : authFailure(authed);
    }
    if (isSavedChatsPath(url.pathname)) {
      const authed = await authenticate(req, env);
      return authed.ok ? savedChats(req, env, authed) : authFailure(authed);
    }
    // First-party MCP catalog and dispatch (src/mcp.ts). Authenticated, rate
    // limited, read-only for public and free sessions.
    if (url.pathname === '/v1/mcp' && (req.method === 'GET' || req.method === 'POST')) {
      const authed = await authenticate(req, env);
      if (!authed.ok) return authFailure(authed);
      return req.method === 'GET' ? handleMcpList(req, env, authed.auth) : handleMcpCall(req, env, authed.auth);
    }
    // What is in a plugin somebody else wrote, before a person adds it (src/added-skills.ts).
    if (url.pathname === '/v1/plugins/read' && req.method === 'POST') {
      const authed = await authenticate(req, env);
      return authed.ok ? readPlugin(req, env, authed.auth) : authFailure(authed);
    }
    if (url.pathname === '/v1/plugins/checked' && req.method === 'GET') {
      const authed = await authenticate(req, env);
      return authed.ok ? checkedPlugins(env, authed.auth) : authFailure(authed);
    }
    // Checks a GitHub repository before a project keeps it (src/repositories.ts).
    if (url.pathname === '/v1/projects/repositories' && req.method === 'POST') {
      const authed = await authenticate(req, env);
      return authed.ok ? describeRepository(req, env, authed.auth) : authFailure(authed);
    }
    // A person's own GitHub account, for private repositories (src/repositories.ts).
    if (GITHUB_PATHS.includes(url.pathname) && req.method === 'POST') {
      const authed = await authenticate(req, env);
      return authed.ok ? githubAccount(req, env, authed.auth, ctx, url.pathname) : authFailure(authed);
    }
    if (url.pathname === '/v1/ground/context' && req.method === 'POST') {
      return groundContext(req, env, ctx);
    }
    if (url.pathname === '/v1/channels/sms' && req.method === 'POST') {
      return handleChannel(sms, req, env, (r) => worker.fetch(r, env, ctx));
    }
    if (url.pathname === '/v1/channels/ussd' && req.method === 'POST') {
      return handleChannel(ussd, req, env, (r) => worker.fetch(r, env, ctx));
    }
    // Open Responses (src/responses.ts): a translator in front of the chat path below,
    // called in-process like the channels, so every rule here applies to it unchanged.
    if (url.pathname === '/v1/responses' && req.method === 'POST') {
      return handleResponses(req, env, (r) => worker.fetch(r, env, ctx));
    }
    if (url.pathname !== '/v1/chat/completions' || req.method !== 'POST') {
      return json({ error: 'not_found' }, 404);
    }

    const a = await admit(req, env, 'cloud_inference', true);
    if (!a.ok) return a.response;
    const { auth, body, messages, sent, decision, skills, quota } = a;

    // Skills and the own-information flag are read only here: /v1/ground/context generates nothing
    // and must not start refusing fields it has always ignored.
    if (skills === null) {
      return json({ error: 'invalid_skills', max: SKILLS_MAX, hint: 'skills is a list of {name, description, instructions}' }, 400);
    }
    if (body.own_information !== undefined && typeof body.own_information !== 'boolean') {
      return json({ error: 'invalid_own_information', allowed: [true, false] }, 400);
    }

    // Only this endpoint has modes. /v1/ground/context shares admit() and must
    // not start refusing a field it has always ignored.
    if (body.mode !== undefined && body.mode !== 'extractive') {
      return json({ error: 'invalid_mode', allowed: ['extractive'] }, 400);
    }

    if (body.reach !== undefined && !isReach(body.reach)) {
      return json({ error: 'invalid_reach', allowed: REACHES }, 400);
    }
    const reach: Reach | undefined = isReach(body.reach) ? body.reach : undefined;
    const limits = reach ? policy.reach[reach] : undefined;

    // A model chosen by name answers or nothing does (#486): one that is not offered, or not on this reach, is refused
    // here rather than swapped for another.
    const chosen = chatModel(body.model);
    if (isUnofferedModel(body.model) || (chosen && limits?.max_tier === 'economy')) {
      return json({ error: 'model_not_available', hint: 'GET /v1/models lists the models that can be chosen' }, 400);
    }

    if (body.format !== undefined && !isFormat(body.format)) {
      return json({ error: 'invalid_format', allowed: FORMATS }, 400);
    }
    const format: Format | undefined = isFormat(body.format) ? body.format : undefined;

    if (body.stream !== undefined && typeof body.stream !== 'boolean') {
      return json({ error: 'invalid_stream', allowed: [true, false] }, 400);
    }
    const wantStream = body.stream === true;

    if (body.summarise !== undefined && typeof body.summarise !== 'boolean') {
      return json({ error: 'invalid_summarise', allowed: [true, false] }, 400);
    }
    const summarise = body.summarise === true;

    // Public chat stays grounded: tools and a caller system prompt are factory /
    // build-mode only. The data-scope gate in admit() has already run.
    const agentic = agenticAllowed(req, auth, decision.scope);
    if (requestWantsTools(body, messages) && !agentic) {
      return json(
        {
          error: 'agentic_scope_required',
          hint: 'tools and tool_choice need X-Shamwari-Channel: factory or an API key with factory:run or agents:build',
        },
        403,
      );
    }
    const repositories = parseRepositories(body.repositories);
    if (!repositories) {
      return json({ error: 'invalid_repositories', max: REPOSITORIES_MAX, hint: 'repositories is a list of {repository, repository_id}' }, 400);
    }
    if (repositories.length && !mayChoose(auth)) return json({ error: 'sign_in_required' }, 403);
    // A repository's text is written by other people. It must never sit in a prompt that can call tools.
    if (repositories.length && agentic) return json({ error: 'repositories_not_with_tools' }, 400);

    const addedSkills = parseAddedSkills(body.added_skills, skills.length);
    if (!addedSkills) {
      return json({ error: 'invalid_added_skills', max: SKILLS_MAX, hint: 'added_skills is a list of {repository, commit, path, name}, and counts with skills' }, 400);
    }
    if (addedSkills.length && !mayChoose(auth)) return json({ error: 'sign_in_required' }, 403);
    // Nor may a skill somebody else wrote. It must not share a prompt with a private repository either: it could ask for the
    // repository's text to be put in a link. A summary is made without skills, and a compact answer could not say what was left out.
    const never = agentic ? 'tools' : repositories.some(usesAccount) ? 'private_repository' : summarise ? 'summary' : format === 'compact' ? 'compact' : null;
    if (addedSkills.length && never) return json({ error: 'added_skills_not_allowed', with: never }, 400);

    let inferOpts: InferOptions | undefined;
    if (agentic) {
      const parsed = parseTools(body.tools, body.tool_choice);
      if ('error' in parsed) return json({ error: parsed.error }, 400);
      inferOpts = {
        ...(parsed.tools.length ? { tools: parsed.tools } : {}),
        ...(parsed.tool_choice !== undefined ? { tool_choice: parsed.tool_choice } : {}),
      };
    }

    const rawKey = req.headers.get('Idempotency-Key');
    if (rawKey !== null && !idem.KEY_PATTERN.test(rawKey)) {
      return json({ error: 'invalid_idempotency_key', pattern: idem.KEY_PATTERN.source }, 400);
    }

    /** JSON assembled from a stream, for idempotent replay. Null when the answer is ordinary JSON. */
    let assembledStream: Promise<string> | null = null;

    const asWanted = async (res: Response): Promise<Response> => {
      if (!wantStream || res.status !== 200) return res;
      const text = await res.clone().text();
      assembledStream = Promise.resolve(text);
      return jsonCompletionResponseToSse(res);
    };

    const produce = async (): Promise<Response> => {
      const requestId = crypto.randomUUID();
      const started = Date.now();
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const language = lastUser ? detectLanguage(lastUser.content) : null;

      // The whole chat goes to the model only on a plan that includes it (memory.ts). The plan was read for the
      // limits a moment ago and is still in memory. Null: not a signed-in person, so there is nothing to tell them.
      const remembers =
        hasAllowance(env, auth) && !agentic
          ? remembersWholeChat(await planOf(env, auth, personSessionToken(req, auth)))
          : null;
      // Rule 1: a chat whose latest questions are personal is not summarised by a model either.
      if (summarise && (!remembers || decision.withoutOwnInformation)) return json({ error: 'summary_not_available' }, 403);

      const g: GroundResult = summarise
        ? { chunks: [], systemPrompt: BASE, sources: '', hit: false, unavailable: false, coreNeedsOwnInformation: false }
        : await ground(
            env,
            messages,
            auth.ownerEntityId,
            decision,
            language,
            personSessionToken(req, auth),
            body.mode === 'extractive',
            repositories.length ? (question, checked) => repositoryContext(env, auth, repositories, question, checked) : undefined,
          );
      // Never silent about a repository that was not read: the answer is then without it.
      // Nor about an added skill. Until they are loaded, which a personal question never does, none is used.
      let added: AddedSkills = { skills: [], unread: notUsed(addedSkills, body.mode === 'extractive' ? 'unavailable' : 'own_information') };
      const unread: Unread = ({ repositories: read }) => ({
        ...(addedSkills.length ? { added_skills: reportOf(added) } : {}),
        ...(repositories.length && !summarise
          ? { repositories: { unread: read?.unread ?? repositories.map((r) => ({ repository: r.repository, why: body.mode === 'extractive' ? 'unavailable' : 'own_information' })) } }
          : {}),
      });
      const rung = { auth, decision, g, language, requestId, started, reach, unread };
      if (body.mode === 'extractive') {
        // "Ground could not be asked" is not "Ground has nothing": only the
        // second may be said to a person as a fact about the corpus.
        if (g.unavailable) {
          return new Response(
            JSON.stringify(
              {
                error: 'ground_unavailable',
                retry: true,
                request_id: requestId,
                reasons: [{ step: 'core', message: 'Core could not be reached, so the cited passage could not be fetched' }],
              },
              null,
              2,
            ),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
            },
          );
        }
        return asWanted(extractiveResponse(ctx, env, { ...rung, degraded: false }));
      }

      // PERSONAL SCOPE, BY THE GATEWAY'S OWN RULES (owner decision, shamwari#291).
      //
      // A question that looks like it needs the person's own information is
      // treated as personal scope, not answered by a hosted model with a notice
      // attached. Every inference path is hosted by someone else (the AI Gateway
      // providers and the Workers AI fallback on Cloudflare), so none is called:
      // the answer is the cited Ground passage, with nothing generated, and no
      // conversation row is written (extractiveResponse). ground() already skipped
      // the edge embedding for the same reason. Core saying yes counts too.
      if (decision.withoutOwnInformation || g.coreNeedsOwnInformation) {
        if (g.unavailable) {
          return new Response(
            JSON.stringify({ error: 'ground_unavailable', retry: true }, null, 2),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
            },
          );
        }
        return asWanted(extractiveResponse(ctx, env, { ...rung, degraded: false }));
      }

      const routed = applyReach(route(messages, body.model, env), reach, env);
      const target = routed.target;
      const keptSystem = agentic ? callerSystemMessages(messages) : [];
      // A built-in plugin's skill for a question that fits one (plugin-skills.ts). Only here, after the personal
      // branch above has returned, so a personal question is never sent to it. The factory path keeps its own prompt.
      const [fitting, loaded] = await Promise.all([
        agentic || summarise ? [] : askPluginSkills(env, messages),
        loadAddedSkills(env, addedSkills),
      ]);
      const guided = [...skills, ...fitting];
      added = loaded;
      const shortMessages = [
        // Skills sit beside the constant prompt, never in place of it. Only reached when the
        // request is not personal scope (the branch above returned the cited passage).
        // The factory path keeps OpenCode's system prompt rather than Ground's.
        ...(keptSystem.length
          ? keptSystem
          : [{ role: 'system' as const, content: withAddedSkills(withSkills(g.systemPrompt, guided), added.skills) }]),
        // A factory thread is an agent's work, and its tool results answer calls made earlier in it.
        ...(agentic ? nonSystemMessages(messages) : withoutPersonalTurns(nonSystemMessages(messages))),
      ];
      let inferMessages = shortMessages;
      if (remembers) {
        const whole = boundMessages(withoutPersonalTurns(nonSystemMessages(sent)), longWindow(chosen?.contextTokens));
        if (whole.ok) {
          const history: Message[] = summarise ? [...whole.messages, { role: 'user', content: SUMMARY_REQUEST }] : whole.messages;
          inferMessages = longPrompt(withAddedSkills(withSkills(BASE, guided), added.skills), history, g.sources);
          inferOpts = {
            ...inferOpts,
            affinity: await chatAffinity(auth.ownerEntityId, history),
            // A summary of the short window would lose the rest of the chat: better none, and the device asks again.
            ...(summarise ? {} : { fallbackMessages: shortMessages }),
          };
        }
      }
      // A repository's text may be private and an added skill is a stranger's, so AI Gateway is told to keep nothing of the answer.
      if (repositories.length || addedSkills.length) inferOpts = { ...inferOpts, skipCache: true };
      // A summary is not an answer on a small screen, so the reach's length limit is not for it.
      const maxOutput = summarise ? undefined : limits?.max_output_tokens;
      const inferMeta = {
        tier: target.tier,
        scope: decision.scope,
        ownerEntityId: auth.ownerEntityId,
        surface: env.SURFACE,
        requestId,
      };
      let result: Awaited<ReturnType<typeof infer>>;
      let live: Awaited<ReturnType<typeof inferStream>> | null = null;
      try {
        if (wantStream) {
          live = await inferStream(env, target, inferMessages, inferMeta, maxOutput, inferOpts);
          result = {
            text: live.first,
            inputTokens: 0,
            outputTokens: 0,
            cacheHit: live.cacheHit,
            provider: live.provider,
            model: live.model,
            requestedProvider: live.requestedProvider,
            requestedModel: live.requestedModel,
            licenseClass: live.licenseClass,
            substituted: live.substituted,
            path: live.path,
            finishReason: 'stop',
          };
        } else {
          result = await infer(env, target, inferMessages, inferMeta, maxOutput, inferOpts);
        }
      } catch (e) {
        // Every inference path failed. With a Ground hit there is still a cited
        // answer to give; without one there is nothing honest to say, so the
        // failure stands, as a 503 the caller can retry (with when), not a 500:
        // nothing is wrong with the request, the models are just not answering.
        // A repository's text is not a vetted passage, so it is never given word for word as the answer.
        const vetted = g.chunks.filter((c) => !isRepository(c));
        if (!vetted.length) {
          // Say WHY, all the way to the app: each step's reason (cleaned, failure.ts) and the request id
          // that finds this in the logs. A bare "unavailable" hid an AI Gateway guardrail block for days.
          const reasons = publicReasons(e instanceof InferenceFailed ? e.failures : [fromError('worker', e)]);
          console.error('inference unavailable and no Ground passage to give', requestId, JSON.stringify(reasons));
          return new Response(
            JSON.stringify({ error: 'inference_unavailable', retry: true, request_id: requestId, reasons }, null, 2),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json', 'Retry-After': '15' },
            },
          );
        }
        console.error('inference unavailable, answering from Ground', String(e));
        // Written without any of them, so all of them are named.
        added = { skills: [], unread: notUsed(addedSkills, 'unavailable') };
        const none = repositories.map((r) => ({ repository: r.repository, why: 'unavailable' as NotRead }));
        return asWanted(extractiveResponse(ctx, env, { ...rung, g: { ...g, chunks: vetted, repositories: { chunks: [], unread: none } }, degraded: true }));
      }

      // Once per answer: a stopped stream is counted when it stops, and may still finish here afterwards.
      // A cached answer costs nothing, so it takes nothing from the person's allowance.
      let counted = false;
      const count = (served: { model: string; cacheHit: boolean }, tokens: number) => {
        if (counted) return;
        counted = true;
        if (!served.cacheHit) ctx.waitUntil(countUsage(env, auth, served.model, tokens, personSessionToken(req, auth)));
      };

      const finishGeneration = (served: typeof result) => {
        const latencyMs = Date.now() - started;
        count(
          served,
          countedTokens(served.inputTokens, served.outputTokens, served.cachedTokens) || estimateTokens(shortMessages, served.text),
        );

        const now = new Date().toISOString();
        const sink: SinkMessage[] = [
          {
            database: 'shamwari',
            collection: 'conversations',
            doc: {
              ownerEntityId: auth.ownerEntityId,
              ownerPersonId: auth.ownerPersonId,
              requestId,
              surfaceContext: env.SURFACE,
              scope: decision.scope,
              language,
              messages,
              response: served.text,
              citations: g.chunks.map((c) => ({
                title: c.title,
                heading: c.heading,
                authority: c.authority,
                url: c.source_url,
                effectiveFrom: c.effective_from,
              })),
              teacherModel: `${served.provider}/${served.model}`,
              // Resolved from the model that actually answered, not from the
              // tier that was asked for. A dynamic route can substitute the
              // model without a deploy, and the Workers AI fallback always
              // does. See provenance.ts.
              licenseClass: served.licenseClass,
              requestedModel: `${served.requestedProvider}/${served.requestedModel}`,
              modelSubstituted: served.substituted,
              tier: target.tier,
              reach: reach ?? null,
              grounded: g.hit,
              // Two independent gates, and a row needs both.
              //
              // licenseClass gates the teacher model's terms. This gates the
              // user's: a personal-scope exchange is the user's own pod data and
              // is never Mind training material, whatever licence the teacher
              // model carries. Core rejects that combination outright.
              //
              // The licenceClass half is here too because the pipeline reads
              // trainingEligible, and a restricted row that is merely *labelled*
              // restricted while still flagged eligible relies on every future
              // reader joining the two fields correctly.
              //
              // Channel traffic (SMS, USSD) is never trainable. It arrives from
              // people who have not been asked, in the channel where they are
              // most likely to type something personal, so it is metered and
              // nothing more until the owner decides on consent.
              //
              // And no caller is trainable without recorded consent: storing a
              // conversation is not consent to train on it. Core refuses a
              // trainable row that does not carry trainingConsent: true.
              trainingConsent: auth.trainingConsent === true,
              // Nor is an answer drawn from a repository, or shaped by an added skill: the text is somebody else's, under their own licence.
              trainingEligible:
                !repositories.length &&
                !addedSkills.length &&
                conversationTrainable(
                  decision.scope,
                  served.licenseClass,
                  req.headers.has('X-Shamwari-Channel'),
                  auth.keyType,
                  ownInformation(decision, g).answered_without_own_information,
                  auth.trainingConsent === true,
                ),
              promoted: false,
              lastMessageAt: now,
              createdAt: now,
            },
          },
          {
            database: 'platform',
            collection: 'usageEvents',
            doc: {
              // Required by the database's own rule for this collection, with the owner, key,
              // period and time below. A record without one is refused (test/store-rules.ts).
              _schemaVersion: STORE_SCHEMA_VERSION,
              endpoint: '/v1/chat/completions',
              requestCount: 1,
              responseStatus: 200,
              ownerEntityId: auth.ownerEntityId,
              apiKeyId: auth.apiKeyId,
              requestId,
              billingPeriod: billingPeriod(),
              // A label, not content: lets the metering side report spend by scope.
              scope: decision.scope,
              tier: target.tier,
              reach: reach ?? null,
              reachClamped: routed.clamped,
              routedTier: routed.routedTier,
              provider: served.provider,
              model: served.model,
              requestedProvider: served.requestedProvider,
              requestedModel: served.requestedModel,
              modelSubstituted: served.substituted,
              licenseClass: served.licenseClass,
              inputTokens: served.inputTokens,
              outputTokens: served.outputTokens,
              // An estimate from a versioned table, never billing-grade; null
              // when the model that served is not priced.
              costUsdEstimate: estimateCostUsd(
                `${served.provider}/${served.model}`,
                served.inputTokens,
                served.outputTokens,
              ),
              priceTableVersion: PRICE_TABLE_VERSION,
              cacheHit: served.cacheHit,
              groundHit: g.hit,
              inferencePath: served.path,
              latencyMs,
              createdAt: now,
            },
          },
        ];

        // The web chat (X-Shamwari-Channel: pwa), and asking from the Mukoko app (mukoko), keep no content on the server
        // (owner decision, 2026-10-31): no conversation document, so no message or
        // answer text is stored and nothing from it can become training material.
        // What remains is the usage event, which already carries the request id,
        // scope, model, token counts, path and time, and never any text.
        // Nor is an answer kept that was written with a repository or an added skill chosen, whoever asked: it may quote a
        // private repository, or a stranger's text.
        if (keepsNoContent(req) || isFactory(req) || summarise || repositories.length || addedSkills.length) {
          for (let i = sink.length - 1; i >= 0; i--) if (sink[i]?.collection === 'conversations') sink.splice(i, 1);
        }

        // Usage goes to the meter, which may be the Servers API; everything
        // else (conversations, messages) stays on the sink queue.
        const meter = usageMeter(env);
        // A queue refuses an empty batch, and the web chat keeps no conversation,
        // so there can be nothing left for the sink queue after the usage events.
        const queued = sink.filter((b) => b.collection !== 'usageEvents').map((b) => ({ body: b }));
        ctx.waitUntil(
          Promise.all([
            queued.length > 0
              ? recordAfter('sink enqueue', () => env.SINK.sendBatch(queued))
              : Promise.resolve(),
            ...sink
              .filter((b) => b.collection === 'usageEvents')
              .map((b) => recordAfter('usage event', () => meter.record(b.doc))),
          ]),
        );

        return {
          id: requestId,
          model: target.exact ? target.model : `shamwari-${target.tier}`,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: served.text,
                ...(served.toolCalls?.length ? { tool_calls: served.toolCalls } : {}),
              },
              finish_reason: served.finishReason,
            },
          ],
          usage: {
            prompt_tokens: served.inputTokens,
            completion_tokens: served.outputTokens,
            total_tokens: served.inputTokens + served.outputTokens,
          },
          shamwari: {
            tier: target.tier,
            reach: reach ?? null,
            reach_clamped: routed.clamped,
            truncated: served.finishReason === 'length',
            scope: decision.scope,
            language,
            grounded: g.hit,
            ...ownInformation(decision, g),
            cache_hit: served.cacheHit,
            inference_path: served.path,
            model_served: `${served.provider}/${served.model}`,
            // What a person calls it, when it is one we offer.
            ...(chatModel(served.model) ? { model_name: chatModel(served.model)!.name } : {}),
            // Surfaced rather than buried in the usage event: a dynamic route
            // substituting the model is otherwise invisible to the caller.
            model_substituted: served.substituted,
            latency_ms: latencyMs,
            // How much of this chat the device should send next time, in characters. Zero: the last few messages.
            ...(remembers === null ? {} : { memory_chars: remembers ? deviceChars(chosen?.contextTokens) : 0 }),
            citations: citationsOf(usedSources(served.text, g.chunks)),
            ...unread(g),
          },
        };
      };

      if (live) {
        const created = Math.floor(Date.now() / 1000);
        const model = target.exact ? target.model : `shamwari-${target.tier}`;
        let resolveAssembled: (body: string) => void = () => undefined;
        assembledStream = new Promise<string>((resolve) => {
          resolveAssembled = resolve;
        });
        // What has been sent so far, for an answer that is stopped or breaks off part way: the model
        // was still paid for it.
        let sentText = '';
        const countPartial = () => count(live!, estimateTokens(shortMessages, sentText));
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (chunk: unknown) => controller.enqueue(encodeSse(sseData(chunk)));
            send(chatChunk(requestId, model, created, { role: 'assistant', content: '' }, null));
            try {
              const served = await live.consume((piece) => {
                if (piece.tool_calls?.length) {
                  send(chatChunk(requestId, model, created, { tool_calls: piece.tool_calls }, null));
                }
                if (piece.text) {
                  sentText += piece.text;
                  send(chatChunk(requestId, model, created, { content: piece.text }, null));
                }
              });
              const payload = finishGeneration(served);
              send(
                chatChunk(requestId, model, created, {}, served.finishReason, {
                  usage: payload.usage,
                  shamwari: payload.shamwari,
                }),
              );
              controller.enqueue(encodeSse(SSE_DONE));
              resolveAssembled(JSON.stringify(payload, null, 2));
            } catch (e) {
              live.cancel();
              countPartial();
              console.error('chat stream failed', requestId, String(e));
              send({ error: { message: 'The answer stream ended before it finished.', type: 'server_error' } });
              controller.enqueue(encodeSse(SSE_DONE));
              resolveAssembled('');
            } finally {
              controller.close();
            }
          },
          cancel() {
            live.cancel();
            countPartial();
            resolveAssembled('');
          },
        });
        return sseResponse(stream);
      }

      return json(finishGeneration(result));
    };

    // Compact is a shape, applied last, so both rungs and the replay agree.
    const shaped = async (): Promise<Response> => {
      const res = await produce();
      if (format !== 'compact' || res.status !== 200) return res;
      // Compact is a JSON envelope for narrow channels. A stream stays SSE.
      if ((res.headers.get('Content-Type') ?? '').includes('text/event-stream')) return res;
      return new Response(JSON.stringify(toCompact(await res.json(), reach === 'r0')), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    // A degraded answer (every inference path failed, Ground answered) is real
    // but not final: the retry should get the chance of a proper one.
    const worthStoring = (text: string): boolean => {
      try {
        const o = JSON.parse(text);
        return !(o.degraded ?? o.shamwari?.degraded);
      } catch {
        return false;
      }
    };

    if (rawKey === null) return (await quota()) ?? shaped();

    // The key is scoped to the entity and to the whole request: the same key
    // with a different request is a mistake, not a retry.
    const k = await idem.storageKey(auth.ownerEntityId, rawKey);
    const fp = await idem.fingerprint({
      messages,
      model: body.model,
      scope: body.scope,
      mode: body.mode,
      reach: body.reach,
      format: body.format,
      ...(wantStream ? { stream: true } : {}),
      ...(summarise ? { summarise: true } : {}),
      ...(repositories.length ? { repositories } : {}),
      ...(addedSkills.length ? { added_skills: addedSkills } : {}),
      ...(agentic && body.tools !== undefined ? { tools: body.tools } : {}),
      ...(agentic && body.tool_choice !== undefined ? { tool_choice: body.tool_choice } : {}),
    });
    const begun = await idem.begin(env.AUTH_CACHE, k, fp);
    if (begun.state === 'conflict') {
      return json(
        { error: 'idempotency_key_reuse', message: 'This key was used for a different request.' },
        422,
      );
    }
    if (begun.state === 'in_progress') {
      return json({ error: 'request_in_progress', retry: true }, 409, { 'Retry-After': '2' });
    }
    if (begun.state === 'replay') {
      // No quota check, no Ground, no inference, no usage event: a replay is
      // free, is not stored again, and is an answer the caller already earned.
      const replay = new Response(begun.body, {
        status: begun.status,
        headers: { 'Content-Type': 'application/json', 'Idempotent-Replayed': 'true' },
      });
      return wantStream && begun.status === 200
        ? jsonCompletionResponseToSse(replay, { 'Idempotent-Replayed': 'true' })
        : replay;
    }

    try {
      const over = await quota();
      if (over) {
        ctx.waitUntil(idem.release(env.AUTH_CACHE, k));
        return over;
      }
      const res = await shaped();
      if (res.status === 200) {
        const store = (text: string) =>
          worthStoring(text)
            ? idem.complete(env.AUTH_CACHE, k, fp, { status: res.status, body: text }, decision.scope)
            : idem.release(env.AUTH_CACHE, k);
        // A stream is not consumed until the caller reads it, so its assembled
        // JSON is stored in waitUntil rather than awaited here (that would deadlock).
        if (wantStream) ctx.waitUntil((assembledStream ?? Promise.resolve('')).then(store));
        else {
          const text = await res.clone().text();
          ctx.waitUntil(store(text));
        }
      } else {
        ctx.waitUntil(idem.release(env.AUTH_CACHE, k));
      }
      return res;
    } catch (e) {
      ctx.waitUntil(idem.release(env.AUTH_CACHE, k));
      throw e;
    }
  },

  async queue(batch: MessageBatch<SinkMessage>, env: Env): Promise<void> {
    await drain(batch, env);
  },

  /**
   * Weekly degradation probe. See probe.ts for why this is a cron rather
   * than the manual monthly chore CLAUDE.md used to prescribe.
   *
   * It writes through the same queue as everything else, so a Core outage
   * delays the reading rather than losing it, and so the probe does not
   * become the one thing in the Worker that talks to a database directly.
   */
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const report = await probe(env);

    if (!report.allPathsHealthy) {
      // Loud in the Worker log as well as durable in Mongo. The fallback
      // paths existing is the whole basis of "Cloudflare is an enhancement,
      // never a dependency", so a rotted one should not be discoverable
      // only by remembering to query for it.
      console.error(
        'degradation probe: not all inference paths healthy',
        JSON.stringify(report.results),
      );
    }

    ctx.waitUntil(
      env.SINK.send(healthDoc(report)).catch((e) =>
        console.error('probe sink enqueue failed', String(e)),
      ),
    );
  },
} satisfies ExportedHandler<Env, SinkMessage>;

/**
 * CORS wraps the router from outside, so every response a browser can see from
 * the chat endpoint (a 401, a 409, a 429, and an unexpected 500) carries it. An
 * exception that escaped without it would reach the page as an opaque network
 * failure, which the chat app would show as "offline" and hide the real fault.
 */
export default {
  ...worker,
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const started = Date.now();
    const early = preflight(req, env);
    if (early) return early;
    let res: Response;
    try {
      res = await worker.fetch(req, env, ctx);
    } catch (e) {
      console.error('unhandled error', String(e));
      res = json({ error: 'internal_error', reasons: publicReasons([fromError('worker', e)]) }, 500);
    }
    const ttfbMs = Date.now() - started;
    const out = withCors(req, env, res);
    // Metrics never include prompt or answer text (metrics.ts). waitUntil so a
    // slow Analytics Engine write cannot delay the caller.
    ctx.waitUntil(recordResponse(env, new URL(req.url).pathname, out, started, ttfbMs));
    return out;
  },
} satisfies ExportedHandler<Env, SinkMessage>;
