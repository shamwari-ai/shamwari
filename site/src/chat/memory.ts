import type { Answer, ChatRequest, Result } from './types';
import { charsOf, memoryChars, summarised, turnsOf, type Thread } from './store';

/** The newest turns stay word for word: they are what the next question is most likely about. */
export const KEEP_TURNS = 10;

/**
 * When a chat on a plan that remembers whole chats outgrows the model (400,000 tokens), its older part is replaced, for
 * the model only, by a summary. The person still sees every message, and the summary is kept on this device with them.
 *
 * Returns whether there is a new summary to save. Without one the oldest turns are left out instead (`contextFor`), and
 * this is tried again after the next answer.
 */
export async function shorten(
  th: Thread,
  ask: (req: ChatRequest) => Promise<Result<Answer>>,
): Promise<boolean> {
  const most = memoryChars(th.messages);
  if (!most) return false;
  const turns = summarised(turnsOf(th.messages), th.summary);
  if (turns.reduce((n, t) => n + charsOf(t.messages), 0) < most) return false;
  const older = turns.slice(0, -KEEP_TURNS);
  if (!older.length) return false;
  const res = await ask({ messages: older.flatMap((t) => t.messages), scope: 'platform', summarise: true });
  // A summary cut off part way would lose what it had not reached.
  if (!res.ok || res.value.truncated || res.value.inferencePath === 'extractive') return false;
  th.summary = { text: res.value.text, through: older.at(-1)!.id };
  return true;
}
