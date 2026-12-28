import { refusal } from './rules';
import type { Env, SinkMessage } from './types';

/**
 * Saves a batch of records, and acknowledges each one that is saved.
 *
 *  - A fault that may pass (a 5xx, a 429, a refused caller, no answer): throw. The queue tries whatever was
 *    not acknowledged again, then parks it in the dead-letter queue. An outage becomes a backlog.
 *  - A record that can never be saved (refused by rules.ts, or a 400, 409, 413 or 422): the rest of the
 *    batch is saved, and that record is dropped with a log line naming it.
 *  - Every record of a batch of more than one refused: that is a fault on our side, not bad records.
 *    Nothing is dropped; it throws.
 */
export const SAVE_TIMEOUT_MS = 15_000;

/** Statuses that mean "this record is wrong", not "the service is down". */
const PERMANENT = new Set([400, 409, 413, 422]);

type Msg = Message<SinkMessage>;
type Refused = { msg: Msg; why: string };

/** Only a plain identifier is ever logged; anything else (content, a hostile id) is not. */
const safe = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(v) ? v : 'unknown');

export async function save(batch: MessageBatch<SinkMessage>, env: Env): Promise<void> {
  const byDatabase = new Map<string, Msg[]>();
  const refused: Refused[] = [];
  for (const msg of batch.messages) {
    const why = refusal(msg.body);
    if (why !== null) refused.push({ msg, why });
    else byDatabase.set(msg.body.database, [...(byDatabase.get(msg.body.database) ?? []), msg]);
  }

  // One database being down must not keep the other's records waiting.
  const results = await Promise.allSettled([...byDatabase].map(([db, msgs]) => send(db, msgs, env, refused)));

  if (refused.length === batch.messages.length && refused.length > 1) {
    throw new Error(`every record in the batch was refused: ${refused[0]!.why}`);
  }
  for (const { msg, why } of refused) {
    const { collection, doc } = msg.body;
    console.error(`record refused: why=${why} collection=${safe(collection)} requestId=${safe(doc?.requestId)}`);
    msg.ack();
  }
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

async function send(database: string, msgs: Msg[], env: Env, refused: Refused[]): Promise<void> {
  const collections: Record<string, Record<string, unknown>[]> = {};
  for (const { body } of msgs) (collections[body.collection] ??= []).push(body.doc);

  // The host is ignored by a service binding; `.internal` resolves nowhere.
  const res = await env.SERVERS_API.fetch('https://servers-api.internal/v1/shamwari/sink', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ database, collections }),
    signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
  });
  if (res.ok) {
    for (const m of msgs) m.ack();
    return;
  }
  // The status only: a body could echo what was sent.
  if (!PERMANENT.has(res.status)) throw new Error(`servers api ${res.status}`);
  if (msgs.length === 1) {
    refused.push({ msg: msgs[0]!, why: `status_${res.status}` });
    return;
  }
  const mid = Math.ceil(msgs.length / 2);
  await send(database, msgs.slice(0, mid), env, refused);
  await send(database, msgs.slice(mid), env, refused);
}
