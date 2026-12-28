import { BUDGET, byteLength } from '../lib/budget';
import type { ChatMessage } from '../lib/types';
import type { Item } from './controller';

const bytesOf = (msgs: ChatMessage[]): number => msgs.reduce((n, m) => n + byteLength(m.content), 0);

/**
 * Drop oldest turns until the window fits the message-count and byte budgets.
 * The current question is always kept: a cut question is a different question.
 * `whole`, in characters, is what the person's plan sends instead: the chat, not the last few messages. When that is
 * full the oldest half goes at once, so that the start stays the same for many questions: the model charges about a
 * fifth for a start it has just seen, and that is what counts towards the person's limits.
 */
export function boundContext(messages: ChatMessage[], whole = 0): ChatMessage[] {
  if (whole > 0) {
    let from = 0;
    let sent = 0;
    // All but the question being asked, which always goes.
    messages.slice(0, -1).forEach((m, i) => {
      sent += m.content.length;
      if (sent > whole) while (from <= i && sent > whole / 2) sent -= messages[from++]!.content.length;
    });
    // An answer with no question in front of it is not useful context.
    if (messages[from]!.role === 'assistant') from++;
    return messages.slice(from);
  }
  let out = messages.slice(-BUDGET.maxContextMessages);
  while (out.length > 1 && bytesOf(out) > BUDGET.maxContextBytes) {
    out = out.slice(1);
    // An assistant turn with no question in front of it is not useful context.
    if (out[0]?.role === 'assistant') out = out.slice(1);
  }
  if (out.length > 1 && bytesOf(out) > BUDGET.maxContextBytes) {
    const last = out[out.length - 1]!;
    return last.role === 'user' ? [last] : out.slice(-1);
  }
  return out;
}

/**
 * Prior answered turns plus the question being sent. Unanswered questions,
 * notes and later queued questions are left out: they are not part of the
 * conversation the model is being asked to continue.
 */
export function contextFor(items: Item[], askId: string, question: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  let whole = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!;
    if (it.kind === 'q' && it.id === askId) break;
    if (it.kind === 'a') whole = it.answer.memoryChars ?? whole;
    if (it.kind !== 'q' || it.ownInformation) continue;
    const next = items[i + 1];
    // The answer's scope comes from the gateway, not the scope requested.
    if (next?.kind === 'a' && !next.answer.withoutOwnInformation && (next.answer.scope === 'platform' || next.answer.scope === 'community')) {
      out.push({ role: 'user', content: it.text });
      out.push({ role: 'assistant', content: next.answer.text });
    }
  }
  out.push({ role: 'user', content: question });
  return boundContext(out, whole);
}
