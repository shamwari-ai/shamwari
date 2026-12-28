import type { Answer, ChatRequest, Result } from './types';
import { charsOf, firstSent, memoryChars, summarised, turnsOf, type Thread } from './store';

/** The newest turns stay word for word: they are what the next question is most likely about. */
export const KEEP_TURNS = 10;

/**
 * When a chat on a plan that remembers whole chats outgrows the model (400,000 tokens), its older part is replaced, for
 * the model only, by a summary. The person still sees every message, and the summary is kept on this device with them.
 *
 * Asking for one sends most of the chat again and counts towards the person's limits, so it is asked for only by the
 * answer that filled the chat up, and once. If it fails, the oldest half is left out instead (`firstSent`), and the next
 * one is asked for when the chat has filled up again.
 *
 * Returns whether there is a new summary to save.
 */
export async function shorten(
  th: Thread,
  ask: (req: ChatRequest) => Promise<Result<Answer>>,
): Promise<boolean> {
  const most = memoryChars(th.messages);
  if (!most) return false;
  const all = turnsOf(th.messages);
  const turns = summarised(all, th.summary);
  const summary = turns !== all ? [turns.shift()!] : [];
  const room = most - charsOf(summary.flatMap((t) => t.messages));
  const from = firstSent(turns.slice(0, -1), room);
  if (firstSent(turns, room) === from) return false;
  // What the last question took with it, so that the model has already seen nearly all of it.
  const older = turns.slice(from, -KEEP_TURNS);
  if (!older.length) return false;
  const res = await ask({ messages: [...summary, ...older].flatMap((t) => t.messages), scope: 'platform', summarise: true });
  // A summary cut off part way would lose what it had not reached.
  if (!res.ok || res.value.truncated || res.value.inferencePath === 'extractive') return false;
  th.summary = { text: res.value.text, through: older.at(-1)!.id };
  return true;
}
