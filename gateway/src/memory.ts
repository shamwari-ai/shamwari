import limits from '../usage-limits.json';
import { needsOwnInformation } from './personal';
import type { PlanName } from './plan';
import type { Message } from './types';
import { MAX_HISTORY_CHARS, MAX_MESSAGES, type Window } from './limits';

/**
 * How much of a chat goes back to the model with each question (docs/usage-limits.md, "Long chats").
 *
 * Everyone gets the short window (limits.ts). A plan named in usage-limits.json gets the whole chat, up to 400,000
 * tokens; past that the device asks for a summary (`summarise: true`) and sends it in place of the older part. The
 * chat and its summary stay on the person's device: the gateway keeps neither.
 */

/**
 * Characters to a token when deciding how much fits. English is nearer four and Shona and Ndebele nearer three, so
 * the lower figure keeps every language under the ceiling.
 */
const CHARS_PER_TOKEN = 3;

export const SHORT_WINDOW: Window = { messages: MAX_MESSAGES, chars: MAX_HISTORY_CHARS };

/** The most a long chat may send. */
export const LONG_WINDOW: Window = { messages: Infinity, chars: limits.memory.tokens * CHARS_PER_TOKEN };

/** The long window for a model that can read less than that. Room is left for the sources and the answer. */
export function longWindow(contextTokens = Infinity): Window {
  return { messages: Infinity, chars: Math.min(LONG_WINDOW.chars, (contextTokens - 40_000) * CHARS_PER_TOKEN) };
}

/** What a device is told to stay under: room is left for the sources, the question and the answer. */
export const deviceChars = (contextTokens?: number): number => Math.floor(longWindow(contextTokens).chars * 0.9);
export const DEVICE_CHARS = deviceChars();

/** Not known is no: unlike a limit, this gives something extra, and an unknown plan has not bought it. */
export function remembersWholeChat(plan: PlanName | null): boolean {
  return plan !== null && limits.memory.plans.includes(plan);
}

/**
 * RULE 1, FOR THE EARLIER PART OF A CHAT.
 *
 * resolveScope() looks at the latest two questions, and this conversation is only here because those two are clear.
 * An earlier one may still have held the person's own information (it was answered from cited sources, with no
 * model). It must not reach a model later as history, so it is left out, with its answer.
 */
export function withoutPersonalTurns(messages: Message[]): Message[] {
  let dropping = false;
  return messages.filter((m) => {
    if (m.role === 'user') dropping = needsOwnInformation(m.content);
    return m.role === 'system' || !dropping;
  });
}

/**
 * The prompt for a long chat, in the order that keeps it affordable. A provider charges about a fifth for the start
 * of a prompt it has just seen, so what does not change comes first (instructions, then the chat so far) and what
 * does comes last (this question's sources, then the question).
 */
export function longPrompt(instructions: string, history: Message[], sources: string): Message[] {
  const at = history.map((m) => m.role).lastIndexOf('user');
  const end = at < 0 ? history.length : at;
  return [
    { role: 'system', content: instructions },
    ...history.slice(0, end),
    ...(sources ? [{ role: 'system' as const, content: sources }] : []),
    ...history.slice(end),
  ];
}

/** Asked at the end of a chat that has grown too long. The answer takes the place of what it covers. */
export const SUMMARY_REQUEST =
  'This chat has grown long. Write a summary that can take the place of everything above, so that we can carry on ' +
  'without it. Keep: what I asked for and why, what I told you, what was decided, names, numbers and dates exactly ' +
  'as given, the sources that mattered, and anything still open. Leave out greetings and repetition. Write in the ' +
  'language we have mostly used. Give only the summary.';

/**
 * Sends one chat's questions to the same place, where the start of its prompt is still held. A one-way hash of the
 * person and how the chat began: it names neither, and it is the same for the whole chat.
 */
export async function chatAffinity(ownerEntityId: string, history: Message[]): Promise<string> {
  const first = history.find((m) => m.role === 'user')?.content ?? '';
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ownerEntityId}\n${first}`));
  return [...new Uint8Array(hash).slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
