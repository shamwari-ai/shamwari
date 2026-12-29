import { serversPost } from './servers-api';
import type { Env, SinkMessage } from './types';

/**
 * Queue consumer. Batches up to 100 and hands them to the Servers API, which
 * owns the database, over its service binding (servers-api.ts). Without the
 * binding they go to Core.
 *
 * The Atlas Data API was removed in September 2025 and the native driver is
 * not production-hardened in Workers, so the Worker never talks to Mongo.
 * An outage there produces a queue backlog, not a failed user request.
 *
 * Two kinds of failure, treated differently:
 *
 *  - Transient (a 5xx, 429, a refused credential, a missing route, or no answer at
 *    all): throw. The queue retries whatever has not been acknowledged, five times,
 *    then the DLQ. Nothing is lost, and an outage becomes a backlog.
 *  - Permanent (400, 409, 413, 422: a poison or conflicting document): retrying cannot
 *    help, and sending the whole batch of up to 100 to the DLQ would park 99 good
 *    documents with it. The batch is split in half until the bad document is alone;
 *    the good ones are stored and acknowledged, and the bad one is acknowledged too,
 *    after logging its identifiers. There is no queue binding to park it elsewhere, so
 *    it is dropped and the log line is the record.
 *  - If EVERY document in a batch of more than one is refused, that is a fault (an
 *    API mismatch), not poison. Nothing is dropped: it throws, so the batch is
 *    retried and then reaches the DLQ as it always did.
 */

/** Statuses that mean "this document is wrong", not "the service is down". */
const PERMANENT = new Set([400, 409, 413, 422]);

type Msg = Message<SinkMessage>;
type Entry = { msg: Msg; collection: string; doc: Record<string, unknown> };

/** Only a plain identifier is ever logged; anything else (content, a hostile id) is not. */
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const safe = (v: unknown): string => (typeof v === 'string' && SAFE_ID.test(v) ? v : 'unknown');

/** The Servers API's RFC 9457 `error` member; Core relays it as `detail.error`. */
function errorCode(text: string): string {
  try {
    const body = JSON.parse(text) as { error?: unknown; detail?: { error?: unknown } };
    return safe(body?.detail?.error ?? body?.error);
  } catch {
    return 'unknown';
  }
}

export async function drain(batch: MessageBatch<SinkMessage>, env: Env): Promise<void> {
  const byDb: Record<string, Entry[]> = {};
  for (const msg of batch.messages) {
    const { database, collection, doc } = msg.body;
    (byDb[database] ??= []).push({ msg, collection, doc });
  }

  // One database refusing its records must not hold back another's: each is tried, then the
  // first failure is thrown, so only what was not acknowledged is retried.
  let failure: unknown;
  for (const [database, entries] of Object.entries(byDb)) {
    try {
      await drainDatabase(database, entries, env);
    } catch (e) {
      failure ??= e;
    }
  }
  if (failure !== undefined) throw failure;
}

async function drainDatabase(database: string, entries: Entry[], env: Env): Promise<void> {
  // Core refuses these itself; the Servers API does not look at consent, so ask here.
  const parked: Parked[] = env.SERVERS_API ? entries.filter(lacksConsent).map(noConsent) : [];
  const allowed = parked.length > 0 ? entries.filter((e) => !lacksConsent(e)) : entries;
  await send(database, allowed, env, parked);
  if (parked.length === 0) return;
  if (parked.length === entries.length && entries.length > 1) {
    throw new Error(`sink ${parked[0]!.status}: every document in the batch was refused`);
  }
  for (const p of parked) {
    // Identifiers only: never the document, a message body or the response text.
    console.error(
      `sink parked a document: status=${p.status} error=${p.error} collection=${safe(p.entry.collection)} requestId=${safe(p.entry.doc.requestId)}`,
    );
    p.entry.msg.ack();
  }
}

type Parked = { entry: Entry; status: number; error: string };

/**
 * Storing a conversation is not consent to train on it. A row marked trainable must itself
 * say that the person agreed; anything but an explicit true is no. This is the second check,
 * after the one that wrote the row (index.ts), and works from the stored record alone.
 */
const lacksConsent = ({ doc }: Entry): boolean =>
  doc.trainingEligible === true && doc.trainingConsent !== true;
const noConsent = (entry: Entry): Parked => ({ entry, status: 400, error: 'missing_training_consent' });

/** Stores what it can, acknowledging as it goes; collects permanently refused documents. */
/** How long one write may take before the batch is given back to the queue. */
export const SINK_TIMEOUT_MS = 15_000;

async function send(database: string, entries: Entry[], env: Env, parked: Parked[]): Promise<void> {
  if (entries.length === 0) return;
  const collections: Record<string, Record<string, unknown>[]> = {};
  for (const e of entries) (collections[e.collection] ??= []).push(e.doc);

  // An API that accepts the connection and never answers must not hold the queue consumer: cut
  // off, the batch throws and the queue tries it again later, as for a 5xx.
  const res = env.SERVERS_API
    ? await serversPost(env.SERVERS_API, '/v1/shamwari/sink', { database, collections }, SINK_TIMEOUT_MS)
    : await fetch(`${env.CORE_URL}/sink/bulk`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.SHAMWARI_CORE_TOKEN}`,
        },
        body: JSON.stringify({ database, collections }),
        signal: AbortSignal.timeout(SINK_TIMEOUT_MS),
      });

  if (res.ok) {
    for (const e of entries) e.msg.ack();
    return;
  }

  const text = await res.text();
  if (!PERMANENT.has(res.status)) {
    // Throwing retries every message not yet acknowledged. Five attempts, then the DLQ.
    throw new Error(`sink ${res.status}: ${text}`);
  }

  if (entries.length === 1) {
    parked.push({ entry: entries[0] as Entry, status: res.status, error: errorCode(text) });
    return;
  }

  const mid = Math.ceil(entries.length / 2);
  await send(database, entries.slice(0, mid), env, parked);
  await send(database, entries.slice(mid), env, parked);
}
