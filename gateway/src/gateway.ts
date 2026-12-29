import type { Env, Message, LicenseClass, Scope, Tier, ToolCall } from "./types";
import type { Target } from "./router";
import { DEFAULT_MAX_OUTPUT_TOKENS } from "./router";
import { resolveLicenseClass, WORKERS_AI_FALLBACK_MODEL } from "./provenance";
import { providerScope, ScopeRefusal } from "./scope";
import { fromBody, fromError, InferenceFailed, type StepFailure } from "./failure";
import { cachedTokensOf, deltasFromSse } from "./sse";
import { withTimeout } from "./timeout";

export interface InferenceResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** Part of `inputTokens` the provider had just seen, and charged about a fifth for. */
  cachedTokens?: number;
  cacheHit: boolean;
  /** The provider that actually served, per `cf-aig-provider` where present. */
  provider: string;
  /** The model that actually served, per `cf-aig-model` where present. */
  model: string;
  requestedProvider: string;
  requestedModel: string;
  /** Resolved from the served model, never from the requested tier. */
  licenseClass: LicenseClass;
  /** True when a dynamic route or a fallback answered with something else. */
  substituted: boolean;
  path: "gateway" | "workers-ai";
  /** The model's own stop reason: `length` means the output cap cut it off. */
  finishReason: string;
  /** Present when the model asked to call tools (factory / agentic path). */
  toolCalls?: ToolCall[];
}

/** Extra OpenAI fields forwarded only on the authorised factory / agentic path. */
export interface InferOptions {
  tools?: unknown[];
  tool_choice?: unknown;
  /** Keeps one chat's calls together, so that the provider still holds the start of its prompt (memory.ts). */
  affinity?: string;
  /**
   * What the last step sends instead, when the prompt is a long chat: the short window. That step has little time
   * left, and a long prompt may be what the first one ran out of time on.
   */
  fallbackMessages?: Message[];
  /** The prompt holds something only this person may see, so AI Gateway keeps no copy of the answer. */
  skipCache?: boolean;
}

/**
 * Context attached to the AI Gateway log entry, and available to Conditional
 * nodes inside a dynamic route.
 *
 * Nothing derived from message content belongs here. These values are stored
 * in Cloudflare's logs, so the rule is the same shape as rule 1's:
 * identifiers and routing dimensions only, never the user's words.
 *
 * `scope` can only ever be `community` or `platform` on this path — personal
 * scope is refused before `infer()` is reachable — but it is sent so a route
 * and its log can show that rather than assume it.
 */
export interface RequestMetadata {
  tier: Tier;
  scope: Scope;
  ownerEntityId: string;
  surface: string;
  requestId: string;
}

/**
 * AI Gateway accepts at most FIVE custom metadata entries per request and
 * silently ignores the rest — so a sixth would not error, it would quietly
 * stop reaching the dynamic route that branches on it. Values must be
 * string, number or boolean; objects are not supported. Keys beginning
 * `cf.` are reserved and are stripped by Cloudflare.
 *
 * `test/gateway.test.ts` pins the count at five, so adding a dimension is a
 * deliberate trade against an existing one rather than a silent loss.
 */
export const AIG_METADATA_MAX_ENTRIES = 5;

export function buildMetadata(meta: RequestMetadata): Record<string, string> {
  return {
    tier: meta.tier,
    scope: meta.scope,
    owner_entity_id: meta.ownerEntityId,
    surface: meta.surface,
    request_id: meta.requestId,
  };
}

/**
 * Headers every AI Gateway call sends. Logs stay on so fallback and upstream
 * failures are visible; payload storage stays off so prompts and completions
 * are not retained (#427). `cf-aig-collect-log: true` re-enables metadata
 * logs even while the gateway's dashboard `collect_logs` is false.
 */
export function aigRequestHeaders(
  token: string,
  meta: RequestMetadata,
  skipCache = false,
): Record<string, string> {
  return {
    "cf-aig-authorization": `Bearer ${token}`,
    "cf-aig-metadata": JSON.stringify(buildMetadata(meta)),
    "cf-aig-collect-log": "true",
    "cf-aig-collect-log-payload": "false",
    ...(skipCache ? { "cf-aig-skip-cache": "true" } : {}),
  };
}

export { DEFAULT_MAX_OUTPUT_TOKENS };

/** Thinking budget for the reasoning models: low, so the token limit goes to the answer, not the reasoning. */
export const REASONING_EFFORT = 'low';

/**
 * How long the Worker waits for AI Gateway. The chat client gives up at 45 s
 * (`site/src/chat/client.ts`), and Ground may already have used 4 s, so this
 * plus the Workers AI fallback has to finish inside what remains.
 *
 * The dynamic route's own node timeouts (10 s + 7 s + 5 s, no retries) sum to
 * 22 s; this bound sits just above that so the route can finish its chain,
 * and still leaves room for the Workers AI fallback before the client times out.
 *
 * Streaming uses the same bound to *open* the stream (headers and the first
 * content token). Once tokens are flowing the abort is released, so a long
 * answer is not cut off mid-stream. The client's idle timeout covers a stall
 * after that.
 */
export const GATEWAY_TIMEOUT_MS = 24_000;

/** Workers AI binding, after AI Gateway has already failed or timed out. */
export const WORKERS_AI_TIMEOUT_MS = 10_000;

/** A model chosen by name is asked for itself. Everything else goes to the route, which decides. */
const gatewayModel = (env: Env, target: Target): string =>
  target.exact ? `${target.provider}/${target.model}` : `dynamic/${env.CF_ROUTE_NAME}`;

/** The last step's model: the same one again when it was chosen by name. */
const lastResort = (target: Target): string => (target.exact ? target.model : WORKERS_AI_FALLBACK_MODEL);

async function post(
  url: string,
  headers: Record<string, string>,
  model: string,
  messages: Message[],
  maxTokens: number,
  stream = false,
  signal?: AbortSignal,
  options?: InferOptions,
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers, ...(options?.affinity ? { "x-session-affinity": options.affinity } : {}) },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.3,
      max_tokens: maxTokens,
      // The route's models (GLM-5.3; GLM-5.3-Flash until its 2026-11-20 retirement) are reasoning models that cannot switch thinking off. At the default
      // effort a real question spent all 2048 tokens thinking and came back with no text (checked live,
      // 2026-11-12); at "low" it answers in about 300 tokens. The weather Worker does the same.
      reasoning_effort: REASONING_EFFORT,
      ...(stream ? { stream: true } : {}),
      ...(options?.tools?.length ? { tools: options.tools } : {}),
      ...(options?.tool_choice !== undefined ? { tool_choice: options.tool_choice } : {}),
    }),
    signal: signal ?? AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
  });
}

function toolCallsOf(raw: unknown): ToolCall[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw as ToolCall[];
}

function hasAnswer(text: string, toolCalls?: ToolCall[]): boolean {
  return Boolean(text.trim()) || Boolean(toolCalls?.length);
}

/** How long reading the AI Gateway token may take before the step is given up. */
const TOKEN_TIMEOUT_MS = 2000;

/** The read has no abort signal, so without a limit one that hangs would hold the answer and never degrade. */
const gatewayToken = (env: Env): Promise<string> =>
  withTimeout(env.CF_AIG_TOKEN.get(), TOKEN_TIMEOUT_MS, "ai gateway token");

/**
 * Step 1 of the degradation chain: the AI Gateway's dynamic route.
 *
 * The route (`dynamic/<CF_ROUTE_NAME>`) holds the spend cap, the tier branch
 * and its own fallbacks, all on Workers AI and billed through Cloudflare, so
 * no provider key is sent: `cf-aig-authorization` is the only credential.
 * Caching, spend limits and observability come with it.
 *
 * Returns null rather than throwing when the step is unavailable, so the
 * caller decides whether to degrade or to report. `skipCache` exists for the
 * probe: its prompt is constant, so a cached HIT would report a healthy
 * gateway while the route behind it was failing.
 */
export async function viaGateway(
  env: Env,
  target: Target,
  messages: Message[],
  meta: RequestMetadata,
  skipCache = false,
  maxTokens = DEFAULT_MAX_OUTPUT_TOKENS,
  /** Where the reason goes when this step fails, so it can reach the app (failure.ts). */
  failures?: StepFailure[],
  options?: InferOptions,
): Promise<InferenceResult | null> {
  // RULE 1, where the call is made. Outside the try: a refusal is a bug in a
  // caller, and must not be swallowed as "the gateway is unavailable".
  providerScope({ scope: meta.scope, destination: "cloud" });
  try {
    // A Secrets Store binding, so the token is read at request time and never
    // sits in the Worker's own secrets. If the read fails the step is
    // unavailable and the caller degrades, like any other gateway failure.
    const aigToken = await gatewayToken(env);
    const res = await post(
      `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.CF_GATEWAY_ID}/compat/chat/completions`,
      aigRequestHeaders(aigToken, meta, skipCache),
      gatewayModel(env, target),
      messages,
      Math.min(maxTokens, DEFAULT_MAX_OUTPUT_TOKENS),
      false,
      undefined,
      options,
    );
    if (res.ok) {
      const out = await parse(
        res,
        target,
        res.headers.get("cf-aig-cache-status") === "HIT",
        "gateway",
      );
      // A 200 with no text is not an answer, unless the model asked to call a
      // tool (factory path). Treated as a failure so the next rung engages,
      // and so a blank is never stored as a teacher output.
      if (hasAnswer(out.text, out.toolCalls)) return out;
      console.warn("gateway returned no text");
      failures?.push({ step: "ai-gateway", status: res.status, message: "the model returned no text" });
    } else {
      // Keep what AI Gateway said, not just its status: "424" alone hid a guardrail block for days.
      const why = fromBody("ai-gateway", res.status, await res.text().catch(() => ""));
      console.warn("gateway", res.status, why.code ?? "", why.message);
      failures?.push(why);
    }
  } catch (e) {
    console.warn("gateway threw", String(e));
    failures?.push(fromError("ai-gateway", e));
  }
  return null;
}

/** What `env.AI.run` answers with: the older `{ response }` or the OpenAI-style `{ choices }`. */
type WorkersAiOutput = {
  response?: unknown;
  choices?: { message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

/** The model's text from either shape; empty when there is none (a reasoning-only reply has no content). */
export function workersAiText(out: WorkersAiOutput): string {
  if (typeof out.response === "string") return out.response;
  const content = out.choices?.[0]?.message?.content;
  return typeof content === "string" ? content : "";
}

function workersAiToolCalls(out: WorkersAiOutput): ToolCall[] | undefined {
  return toolCallsOf(out.choices?.[0]?.message?.tool_calls);
}

/**
 * Step 2. Last resort: the Workers AI binding with no AI Gateway in the path.
 * Lower quality, still answers.
 *
 * A general model, not the coder variant: this answers Shona and Ndebele
 * questions about law and tax when both providers are unreachable.
 */
export async function viaWorkersAI(
  env: Env,
  target: Target,
  messages: Message[],
  scope: Scope,
  maxTokens = DEFAULT_MAX_OUTPUT_TOKENS,
  options?: InferOptions,
): Promise<InferenceResult> {
  providerScope({ scope, destination: "cloud" });
  const model = lastResort(target);
  const fb = (await withTimeout(
    env.AI.run(
      model as never,
      {
        messages,
        reasoning_effort: REASONING_EFFORT,
        // Only when a reach asks for less. A request with no reach is sent exactly
        // as it was before, so this fallback step is not exposed to a parameter it
        // has never been called with.
        ...(maxTokens < DEFAULT_MAX_OUTPUT_TOKENS
          ? { max_tokens: maxTokens }
          : {}),
        ...(options?.tools?.length ? { tools: options.tools } : {}),
        ...(options?.tool_choice !== undefined ? { tool_choice: options.tool_choice } : {}),
      } as never,
    ) as Promise<WorkersAiOutput>,
    WORKERS_AI_TIMEOUT_MS,
    "workers ai",
  )) as WorkersAiOutput;

  // Two shapes come back from Workers AI: the older `{ response }` and the OpenAI-style
  // `{ choices: [{ message: { content } }] }` that the GLM models use. Reading only the first made
  // every answer from the fallback model look empty (production, 2026-11-12: "workers ai returned
  // no text" on a request the model had answered).
  const text = workersAiText(fb);
  const toolCalls = workersAiToolCalls(fb);

  // No text is a failure, not an answer. This used to substitute a canned
  // apology, which then travelled as the model's output: stored as a
  // conversation under an open-weight teacher label and flagged trainable.
  // Throwing lets the extractive rung engage and the probe see the failure.
  // A tool-call reply has no text and is still an answer on the factory path.
  if (!hasAnswer(text, toolCalls)) throw new Error("workers ai returned no text");

  return {
    text,
    inputTokens: fb.usage?.prompt_tokens ?? 0,
    outputTokens: fb.usage?.completion_tokens ?? 0,
    cacheHit: false,
    provider: "workers-ai",
    model,
    requestedProvider: target.provider,
    requestedModel: target.model,
    licenseClass: resolveLicenseClass("workers-ai", model),
    substituted: !target.exact,
    path: "workers-ai",
    finishReason: fb.choices?.[0]?.finish_reason ?? (toolCalls?.length ? "tool_calls" : "stop"),
    ...(toolCalls ? { toolCalls } : {}),
  };
}

/**
 * Two-step degradation:
 *   1. AI Gateway   dynamic route: caching, spend limits, observability,
 *                   tier branch and its own fallbacks
 *   2. Workers AI   the binding directly, no AI Gateway in the path
 *
 * Everything runs on Cloudflare (no third-party provider, no provider key),
 * so Cloudflare is the dependency; the second step only removes the AI
 * Gateway from the path. The steps are separate exported functions so that
 * `probe.ts` can exercise each one **on its own**: in one composed function
 * the second step is only reachable when the first fails, which is exactly
 * why fallbacks rot. See docs/degradation-probe.md.
 */
export async function infer(
  env: Env,
  target: Target,
  messages: Message[],
  meta: RequestMetadata,
  maxTokens = DEFAULT_MAX_OUTPUT_TOKENS,
  options?: InferOptions,
): Promise<InferenceResult> {
  const failures: StepFailure[] = [];
  const first = await viaGateway(env, target, messages, meta, options?.skipCache, maxTokens, failures, options);
  if (first) return first;
  try {
    return await viaWorkersAI(env, target, options?.fallbackMessages ?? messages, meta.scope, maxTokens, options);
  } catch (e) {
    // A Rule 1 refusal is a bug in a caller and must surface as itself, never as "unavailable".
    if (e instanceof ScopeRefusal) throw e;
    failures.push(fromError("workers-ai", e));
    throw new InferenceFailed(failures);
  }
}

async function parse(
  res: Response,
  target: Target,
  cacheHit: boolean,
  path: InferenceResult["path"],
): Promise<InferenceResult> {
  const j = (await res.json()) as {
    choices?: { message?: { content?: string; tool_calls?: unknown }; finish_reason?: string }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  // A dynamic route reports what it chose in these headers. When they are
  // absent, what was asked for is taken to be what served.
  const provider =
    res.headers.get("cf-aig-provider")?.trim() || target.provider;
  const model = res.headers.get("cf-aig-model")?.trim() || target.model;

  const toolCalls = toolCallsOf(j.choices?.[0]?.message?.tool_calls);
  return {
    text: j.choices?.[0]?.message?.content ?? "",
    finishReason: j.choices?.[0]?.finish_reason ?? (toolCalls?.length ? "tool_calls" : "stop"),
    inputTokens: j.usage?.prompt_tokens ?? 0,
    outputTokens: j.usage?.completion_tokens ?? 0,
    cachedTokens: cachedTokensOf(j.usage),
    cacheHit,
    provider,
    model,
    requestedProvider: target.provider,
    requestedModel: target.model,
    licenseClass: resolveLicenseClass(provider, model),
    substituted: provider !== target.provider || model !== target.model,
    path,
    ...(toolCalls ? { toolCalls } : {}),
  };
}

/**
 * An open token stream from one inference step. `consume` yields every content
 * delta after the first (already peeked so a blank stream can degrade) and
 * resolves to the same `InferenceResult` the non-streaming path would have
 * returned, so sink, provenance and metering stay one shape.
 */
export interface StreamDelta {
  text?: string;
  tool_calls?: unknown[];
}

export interface InferenceStream {
  first: string;
  path: InferenceResult["path"];
  provider: string;
  model: string;
  requestedProvider: string;
  requestedModel: string;
  licenseClass: LicenseClass;
  substituted: boolean;
  cacheHit: boolean;
  consume: (onDelta: (piece: StreamDelta) => void) => Promise<InferenceResult>;
  cancel: () => void;
}

function servedOf(
  res: Response | null,
  target: Target,
): Pick<InferenceResult, "provider" | "model" | "requestedProvider" | "requestedModel" | "licenseClass" | "substituted"> {
  const provider = res?.headers.get("cf-aig-provider")?.trim() || target.provider;
  const model = res?.headers.get("cf-aig-model")?.trim() || target.model;
  return {
    provider,
    model,
    requestedProvider: target.provider,
    requestedModel: target.model,
    licenseClass: resolveLicenseClass(provider, model),
    substituted: provider !== target.provider || model !== target.model,
  };
}

function resultOf(
  text: string,
  finishReason: string,
  inputTokens: number,
  outputTokens: number,
  cacheHit: boolean,
  path: InferenceResult["path"],
  served: ReturnType<typeof servedOf>,
  toolCalls?: ToolCall[],
): InferenceResult {
  return { text, finishReason, inputTokens, outputTokens, cacheHit, path, ...served, ...(toolCalls?.length ? { toolCalls } : {}) };
}

/** A finished answer as a one-delta stream, for JSON upstreams and extractive text. */
export function streamFromResult(out: InferenceResult): InferenceStream {
  return {
    first: out.text,
    path: out.path,
    provider: out.provider,
    model: out.model,
    requestedProvider: out.requestedProvider,
    requestedModel: out.requestedModel,
    licenseClass: out.licenseClass,
    substituted: out.substituted,
    cacheHit: out.cacheHit,
    consume: async (onDelta) => {
      if (out.text) onDelta({ text: out.text });
      if (out.toolCalls?.length) onDelta({ tool_calls: out.toolCalls });
      return out;
    },
    cancel: () => undefined,
  };
}

async function streamFromBody(
  body: ReadableStream<Uint8Array>,
  cacheHit: boolean,
  path: InferenceResult["path"],
  served: ReturnType<typeof servedOf>,
): Promise<InferenceStream | null> {
  const gen = deltasFromSse(body);
  let first = "";
  let finishReason = "stop";
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;
  const pending: StreamDelta[] = [];
  const collectedCalls: ToolCall[] = [];

  // Blank text is not a start: some models (Qwen) open with empty lines, which are left out.
  while (!first && collectedCalls.length === 0) {
    const n = await gen.next();
    if (n.done) break;
    if (n.value.finishReason) finishReason = n.value.finishReason;
    if (n.value.inputTokens !== undefined) inputTokens = n.value.inputTokens;
    if (n.value.outputTokens !== undefined) outputTokens = n.value.outputTokens;
    if (n.value.cachedTokens !== undefined) cachedTokens = n.value.cachedTokens;
    if (n.value.toolCalls?.length) {
      collectedCalls.push(...(n.value.toolCalls as ToolCall[]));
      pending.push({ tool_calls: n.value.toolCalls });
    }
    const text = n.value.text.trimStart();
    if (text) {
      first = text;
      pending.push({ text });
    }
  }
  if (!first.trim() && collectedCalls.length === 0) {
    await gen.return(undefined);
    return null;
  }

  let cancelled = false;
  return {
    first,
    path,
    provider: served.provider,
    model: served.model,
    requestedProvider: served.requestedProvider,
    requestedModel: served.requestedModel,
    licenseClass: served.licenseClass,
    substituted: served.substituted,
    cacheHit,
    consume: async (onDelta) => {
      let text = "";
      for (const piece of pending) {
        if (piece.text) text += piece.text;
        onDelta(piece);
      }
      pending.length = 0;
      while (!cancelled) {
        const n = await gen.next();
        if (n.done) break;
        if (n.value.finishReason) finishReason = n.value.finishReason;
        if (n.value.inputTokens !== undefined) inputTokens = n.value.inputTokens;
        if (n.value.outputTokens !== undefined) outputTokens = n.value.outputTokens;
        if (n.value.cachedTokens !== undefined) cachedTokens = n.value.cachedTokens;
        if (n.value.toolCalls?.length) {
          collectedCalls.push(...(n.value.toolCalls as ToolCall[]));
          onDelta({ tool_calls: n.value.toolCalls });
        }
        if (n.value.text) {
          text += n.value.text;
          onDelta({ text: n.value.text });
        }
      }
      if (!finishReason || finishReason === "stop") {
        if (collectedCalls.length && !text.trim()) finishReason = "tool_calls";
      }
      return { ...resultOf(text, finishReason, inputTokens, outputTokens, cacheHit, path, served, collectedCalls), cachedTokens };
    },
    cancel: () => {
      cancelled = true;
      void gen.return(undefined);
    },
  };
}

async function viaGatewayStream(
  env: Env,
  target: Target,
  messages: Message[],
  meta: RequestMetadata,
  maxTokens: number,
  failures?: StepFailure[],
  options?: InferOptions,
): Promise<InferenceStream | null> {
  providerScope({ scope: meta.scope, destination: "cloud" });
  // Bound opening the stream, then release: AbortSignal.timeout on the fetch
  // would otherwise kill a healthy SSE body once GATEWAY_TIMEOUT_MS elapsed.
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), GATEWAY_TIMEOUT_MS);
  let openedOk = false;
  try {
    const aigToken = await gatewayToken(env);
    const res = await post(
      `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.CF_GATEWAY_ID}/compat/chat/completions`,
      aigRequestHeaders(aigToken, meta, options?.skipCache),
      gatewayModel(env, target),
      messages,
      Math.min(maxTokens, DEFAULT_MAX_OUTPUT_TOKENS),
      true,
      ac.signal,
      options,
    );
    if (!res.ok) {
      const why = fromBody("ai-gateway", res.status, await res.text().catch(() => ""));
      console.warn("gateway", res.status, why.code ?? "", why.message);
      failures?.push(why);
      return null;
    }
    const cacheHit = res.headers.get("cf-aig-cache-status") === "HIT";
    const served = servedOf(res, target);
    const ctype = res.headers.get("Content-Type") ?? "";
    // An upstream that ignored `stream` and answered JSON is still an answer:
    // turn it into a one-delta stream rather than failing the request.
    if (ctype.includes("application/json") || !res.body) {
      const out = await parse(res, target, cacheHit, "gateway");
      if (hasAnswer(out.text, out.toolCalls)) {
        openedOk = true;
        return streamFromResult(out);
      }
      console.warn("gateway returned no text");
      failures?.push({ step: "ai-gateway", status: res.status, message: "the model returned no text" });
      return null;
    }
    const opened = await streamFromBody(res.body, cacheHit, "gateway", served);
    if (opened) {
      openedOk = true;
      return opened;
    }
    console.warn("gateway returned no text");
    failures?.push({ step: "ai-gateway", status: res.status, message: "the model returned no text" });
  } catch (e) {
    console.warn("gateway threw", String(e));
    failures?.push(fromError("ai-gateway", e));
  } finally {
    clearTimeout(timer);
    // A stream that opened keeps the body; anything else must not leave a
    // hung fetch running after we have moved on to the next rung.
    if (!openedOk) ac.abort();
  }
  return null;
}

async function viaWorkersAIStream(
  env: Env,
  target: Target,
  messages: Message[],
  scope: Scope,
  maxTokens: number,
  options?: InferOptions,
): Promise<InferenceStream> {
  providerScope({ scope, destination: "cloud" });
  const model = lastResort(target);
  const served = {
    provider: "workers-ai",
    model,
    requestedProvider: target.provider,
    requestedModel: target.model,
    licenseClass: resolveLicenseClass("workers-ai", model),
    substituted: !target.exact,
  };
  const input = {
    messages,
    reasoning_effort: REASONING_EFFORT,
    stream: true,
    ...(maxTokens < DEFAULT_MAX_OUTPUT_TOKENS ? { max_tokens: maxTokens } : {}),
    ...(options?.tools?.length ? { tools: options.tools } : {}),
    ...(options?.tool_choice !== undefined ? { tool_choice: options.tool_choice } : {}),
  };
  const fb = (await withTimeout(
    env.AI.run(model as never, input as never) as Promise<
      ReadableStream<Uint8Array> | WorkersAiOutput
    >,
    WORKERS_AI_TIMEOUT_MS,
    "workers ai",
  )) as ReadableStream<Uint8Array> | WorkersAiOutput;

  if (fb && typeof fb === 'object' && 'getReader' in fb) {
    const opened = await withTimeout(
      streamFromBody(fb as ReadableStream<Uint8Array>, false, "workers-ai", served),
      WORKERS_AI_TIMEOUT_MS,
      "workers ai",
    );
    if (!opened) throw new Error("workers ai returned no text");
    return opened;
  }

  const out = fb as WorkersAiOutput;
  const text = workersAiText(out);
  const toolCalls = workersAiToolCalls(out);
  if (!hasAnswer(text, toolCalls)) throw new Error("workers ai returned no text");
  return streamFromResult(
    resultOf(
      text,
      out.choices?.[0]?.finish_reason ?? (toolCalls?.length ? "tool_calls" : "stop"),
      out.usage?.prompt_tokens ?? 0,
      out.usage?.completion_tokens ?? 0,
      false,
      "workers-ai",
      served,
      toolCalls,
    ),
  );
}

/**
 * Streaming counterpart of `infer()`: same two-step degradation, same Rule 1
 * check, same "no text is a failure". The first content delta is peeked
 * before the stream is returned so a blank gateway answer still falls
 * through to Workers AI.
 */
export async function inferStream(
  env: Env,
  target: Target,
  messages: Message[],
  meta: RequestMetadata,
  maxTokens = DEFAULT_MAX_OUTPUT_TOKENS,
  options?: InferOptions,
): Promise<InferenceStream> {
  const failures: StepFailure[] = [];
  const first = await viaGatewayStream(env, target, messages, meta, maxTokens, failures, options);
  if (first) return first;
  try {
    return await viaWorkersAIStream(env, target, options?.fallbackMessages ?? messages, meta.scope, maxTokens, options);
  } catch (e) {
    if (e instanceof ScopeRefusal) throw e;
    failures.push(fromError("workers-ai", e));
    throw new InferenceFailed(failures);
  }
}
