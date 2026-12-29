import type { Message } from './types';

/**
 * Conversation and embedding bounds (#420).
 *
 * The web and mobile chats already send a short window (six earlier messages).
 * An API caller can send an unbounded thread, which overflows the model context
 * and the embedding model. These caps are the gateway's own: oldest turns are
 * dropped first, the latest user turn is always kept, and a single latest user
 * turn that is itself too large is refused rather than silently cut.
 *
 * Embedding is capped separately: bge-m3 accepts a long passage, but a question
 * longer than this adds latency without helping retrieval. Core still receives
 * the (windowed) question text for lexical search.
 */

/** At most this many messages travel to Ground and the model, including the latest user turn. */
export const MAX_MESSAGES = 24;

/** Combined character budget for the kept window. Oldest turns go first. */
export const MAX_HISTORY_CHARS = 24_000;

/**
 * A single latest user turn larger than this is refused with 413. Cutting the
 * question would answer a different question.
 */
export const MAX_MESSAGE_CHARS = 8_000;

/** Characters of the question sent to the embedding model. */
export const MAX_EMBEDDING_CHARS = 2_000;

/** How much of a conversation is kept. */
export interface Window {
  messages: number;
  chars: number;
}

export type BoundResult =
  | { ok: true; messages: Message[] }
  | { ok: false; error: 'message_too_large'; max: number };

const charsOf = (messages: Message[]): number =>
  messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0);

const isMessage = (m: unknown): m is Message =>
  !!m &&
  typeof m === 'object' &&
  typeof (m as Message).content === 'string' &&
  ((m as Message).role === 'system' ||
    (m as Message).role === 'user' ||
    (m as Message).role === 'assistant' ||
    (m as Message).role === 'tool');

/**
 * Keep system messages and the latest user turn; drop oldest other turns until
 * the window fits. The short window is everyone's; memory.ts has the long one.
 */
export function boundMessages(
  raw: unknown,
  max: Window = { messages: MAX_MESSAGES, chars: MAX_HISTORY_CHARS },
): BoundResult | { ok: false; error: 'messages_required' } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: 'messages_required' };
  const messages = raw.filter(isMessage);
  if (messages.length === 0) return { ok: false, error: 'messages_required' };

  const lastUserIdx = [...messages].map((m, i) => (m.role === 'user' ? i : -1)).filter((i) => i >= 0).pop();
  if (lastUserIdx !== undefined && messages[lastUserIdx]!.content.length > MAX_MESSAGE_CHARS) {
    return { ok: false, error: 'message_too_large', max: MAX_MESSAGE_CHARS };
  }

  const systems = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');
  const lastUser = lastUserIdx !== undefined ? messages[lastUserIdx]! : rest[rest.length - 1];

  let kept = rest.slice();
  const fits = (window: Message[]) =>
    systems.length + window.length <= max.messages && charsOf([...systems, ...window]) <= max.chars;

  while (kept.length > 1 && !fits(kept)) {
    // Drop the oldest non-latest-user turn. Never drop the latest user message.
    const dropAt = kept.findIndex((m) => m !== lastUser);
    if (dropAt < 0) break;
    kept = kept.filter((_, i) => i !== dropAt);
    // An assistant turn with no question in front of it is not useful context.
    if (kept[0]?.role === 'assistant' && kept[0] !== lastUser) kept = kept.slice(1);
  }

  return { ok: true, messages: [...systems, ...kept] };
}

/** Slice text for the embedding model without splitting a caller-visible question. */
export function capEmbeddingText(text: string, max = MAX_EMBEDDING_CHARS): string {
  return text.length <= max ? text : text.slice(0, max);
}
