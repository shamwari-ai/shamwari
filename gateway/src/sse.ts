/**
 * Server-sent events for `/v1/chat/completions` and `/v1/responses`.
 *
 * Framing is the OpenAI / Open Responses contract: each event is
 * `data: <json>\n\n` (Responses also names the event), and a stream ends with
 * `data: [DONE]\n\n`. Non-streaming callers never touch this file.
 */

export const SSE_DONE = 'data: [DONE]\n\n';

export const SSE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
};

const encoder = new TextEncoder();

/** One `data:` event. A string payload is written as-is (used for `[DONE]`). */
export function sseData(payload: unknown): string {
  return `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
}

/** A named event whose `event:` line matches `type` in the body, as Open Responses requires. */
export function sseEvent(type: string, payload: unknown): string {
  return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
}

export function encodeSse(chunk: string): Uint8Array {
  return encoder.encode(chunk);
}

/**
 * Split a growing buffer into complete SSE events (blank-line delimited).
 * `\r\n` is accepted so a proxy that rewrites line endings still parses.
 */
export function takeSseEvents(buf: string): { events: string[]; rest: string } {
  const normalised = buf.replace(/\r\n/g, '\n');
  const events: string[] = [];
  let rest = normalised;
  for (;;) {
    const i = rest.indexOf('\n\n');
    if (i < 0) break;
    events.push(rest.slice(0, i));
    rest = rest.slice(i + 2);
  }
  return { events, rest };
}

/** The `data:` payload of one event, with multi-line data joined by newlines. */
export function sseDataLines(event: string): string {
  return event
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).replace(/^ /, ''))
    .join('\n');
}

/** `prompt_tokens_details.cached_tokens`, or 0 when the provider does not say. */
export function cachedTokensOf(usage: unknown): number {
  const n = (usage as { prompt_tokens_details?: { cached_tokens?: unknown } } | null | undefined)?.prompt_tokens_details
    ?.cached_tokens;
  return typeof n === 'number' && n > 0 ? n : 0;
}

export interface UpstreamDelta {
  text: string;
  finishReason: string | null;
  inputTokens?: number;
  outputTokens?: number;
  /** How much of the input the provider had already seen, when it says. */
  cachedTokens?: number;
  /** OpenAI streamed tool-call fragments, forwarded on the factory path. */
  toolCalls?: unknown[];
  role?: string;
}

/**
 * One upstream SSE payload as a content delta.
 *
 * Handles OpenAI chat chunks (`choices[0].delta.content`), Workers AI's
 * `{ response }` tokens, and the `[DONE]` sentinel. Reasoning tokens are
 * ignored: the non-streaming path reads `message.content` only.
 */
export function parseUpstreamDelta(data: string): UpstreamDelta | 'done' | null {
  if (!data) return null;
  if (data === '[DONE]') return 'done';
  try {
    const j = JSON.parse(data) as Record<string, unknown>;
    if (typeof j.response === 'string') {
      // Workers AI ends a direct stream with an empty one of these that holds the totals. The chunks before it count
      // piece by piece and finish on zero, so without this the answer would look unmeasured.
      const u = j.usage && typeof j.usage === 'object' ? (j.usage as Record<string, unknown>) : null;
      const cached = cachedTokensOf(u);
      return {
        text: j.response,
        finishReason: typeof j.finish_reason === 'string' ? j.finish_reason : null,
        ...(typeof u?.prompt_tokens === 'number' ? { inputTokens: u.prompt_tokens } : {}),
        ...(typeof u?.completion_tokens === 'number' ? { outputTokens: u.completion_tokens } : {}),
        ...(cached ? { cachedTokens: cached } : {}),
      };
    }
    const choice = Array.isArray(j.choices) ? (j.choices[0] as Record<string, unknown> | undefined) : undefined;
    const delta =
      choice && typeof choice.delta === 'object' && choice.delta ? (choice.delta as Record<string, unknown>) : null;
    const message =
      choice && typeof choice.message === 'object' && choice.message
        ? (choice.message as Record<string, unknown>)
        : null;
    const text =
      typeof delta?.content === 'string'
        ? delta.content
        : typeof message?.content === 'string'
          ? message.content
          : '';
    const rawCalls = Array.isArray(delta?.tool_calls)
      ? delta.tool_calls
      : Array.isArray(message?.tool_calls)
        ? message.tool_calls
        : undefined;
    const toolCalls = rawCalls && rawCalls.length ? rawCalls : undefined;
    const role = typeof delta?.role === 'string' ? delta.role : typeof message?.role === 'string' ? message.role : undefined;
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
    const usage = j.usage && typeof j.usage === 'object' ? (j.usage as Record<string, unknown>) : null;
    const inputTokens = typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : undefined;
    const outputTokens = typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : undefined;
    const cachedTokens = cachedTokensOf(usage);
    return { text, finishReason, inputTokens, outputTokens, ...(cachedTokens ? { cachedTokens } : {}), toolCalls, role };
  } catch {
    return null;
  }
}

/** Read an SSE body as upstream deltas. Stops at `[DONE]` or the end of the body. */
export async function* deltasFromSse(body: ReadableStream<Uint8Array>): AsyncGenerator<UpstreamDelta> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        buf += dec.decode();
        break;
      }
      buf += dec.decode(value, { stream: true });
      const taken = takeSseEvents(buf);
      buf = taken.rest;
      for (const ev of taken.events) {
        const parsed = parseUpstreamDelta(sseDataLines(ev));
        if (parsed === 'done') return;
        if (parsed) yield parsed;
      }
    }
    if (buf.trim()) {
      const parsed = parseUpstreamDelta(sseDataLines(buf));
      if (parsed && parsed !== 'done') yield parsed;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
}

export interface ChatChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: {
    index: number;
    delta: { role?: 'assistant'; content?: string; tool_calls?: unknown[] };
    finish_reason: string | null;
  }[];
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  shamwari?: unknown;
}

export function chatChunk(
  id: string,
  model: string,
  created: number,
  delta: { role?: 'assistant'; content?: string; tool_calls?: unknown[] },
  finish: string | null,
  extra: { usage?: ChatChunk['usage']; shamwari?: unknown } = {},
): ChatChunk {
  return {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...extra,
  };
}

/**
 * A finished chat completion JSON body as the SSE a `stream: true` caller
 * would have received: role, one content delta, a finish chunk with
 * `shamwari`, then `[DONE]`. Used for extractive answers, idempotent
 * replays, and an upstream that ignored `stream` and returned JSON.
 */
export function completionJsonToSse(body: {
  id: string;
  model: string;
  choices: { message?: { content?: string; tool_calls?: unknown[] }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  shamwari?: unknown;
}): string {
  const created = Math.floor(Date.now() / 1000);
  const text = body.choices[0]?.message?.content ?? '';
  const toolCalls = body.choices[0]?.message?.tool_calls;
  const finish = body.choices[0]?.finish_reason ?? (toolCalls?.length ? 'tool_calls' : 'stop');
  const input = body.usage?.prompt_tokens ?? 0;
  const output = body.usage?.completion_tokens ?? 0;
  return (
    sseData(chatChunk(body.id, body.model, created, { role: 'assistant', content: '' }, null)) +
    (text ? sseData(chatChunk(body.id, body.model, created, { content: text }, null)) : '') +
    (toolCalls?.length ? sseData(chatChunk(body.id, body.model, created, { tool_calls: toolCalls }, null)) : '') +
    sseData(
      chatChunk(body.id, body.model, created, {}, finish, {
        usage: {
          prompt_tokens: input,
          completion_tokens: output,
          total_tokens: body.usage?.total_tokens ?? input + output,
        },
        shamwari: body.shamwari,
      }),
    ) +
    SSE_DONE
  );
}

export function sseResponse(body: string | ReadableStream<Uint8Array>, extra: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers: { ...SSE_HEADERS, ...extra } });
}

/** Turn a 200 JSON completion into an SSE response. Errors stay JSON. */
export async function jsonCompletionResponseToSse(res: Response, extra: Record<string, string> = {}): Promise<Response> {
  if (res.status !== 200) return res;
  const body = (await res.json()) as Parameters<typeof completionJsonToSse>[0];
  return sseResponse(completionJsonToSse(body), extra);
}
