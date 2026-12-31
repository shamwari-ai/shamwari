import { permittedScopes } from './keys';
import { decideDestination, parseScope, providerScope, resolveScope, ScopeRefusal } from './scope';
import { withTimeout } from './timeout';
import type { AuthContext, Env } from './types';
import { WORKOS_KEY_TYPE } from './workos';

/** Short, independently decodable, non-personal speech chunks only. No chat, storage, sink or training path. */
export const TRANSCRIBE_PATH = '/v1/transcribe';
export const TRANSCRIBE_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const MAX_AUDIO_SECONDS = 15;
export const MAX_AUDIO_BYTES = 44 + MAX_AUDIO_SECONDS * 48_000 * 2;
const MAX_TEXT = 8_000;
const BODY_TIMEOUT_MS = 15_000;
const MODEL_TIMEOUT_MS = 30_000;
const cancelled = () => json({ error: 'transcription_cancelled' }, 408);

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', ...headers } });
}

/** The switch is off by default. Use a person-id digest allowlist for a pilot, not a caller-supplied ID. */
export async function transcriptionEnabled(env: Pick<Env, 'VOICE_TRANSCRIPTION'>, person: string): Promise<boolean> {
  const setting = env.VOICE_TRANSCRIPTION?.trim() ?? '';
  if (setting === 'on') return true;
  if (!setting.includes('sha256:')) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(person));
  const hash = [...new Uint8Array(digest)].map((n) => n.toString(16).padStart(2, '0')).join('');
  return setting.split(',').some((v) => v.trim() === `sha256:${hash}`);
}

type AudioResult =
  | { ok: true; data: Uint8Array<ArrayBuffer> }
  | { ok: false; reason: 'audio_too_large' | 'invalid_audio' | 'transcription_cancelled' };

/** Do not rely on Content-Length: actual stream bytes are capped before allocating the full input. */
async function readAudio(req: Request): Promise<AudioResult> {
  const length = req.headers.get('Content-Length');
  if (length !== null && (!/^\d{1,10}$/.test(length) || Number(length) > MAX_AUDIO_BYTES)) {
    return { ok: false, reason: 'audio_too_large' };
  }
  if (!req.body) return { ok: false, reason: 'invalid_audio' };
  const reader = req.body.getReader();
  let total = 0;
  const chunks: Uint8Array[] = [];
  const pause = () => { void reader.cancel().catch(() => {}); };
  req.signal.addEventListener('abort', pause, { once: true });
  const read = async (): Promise<AudioResult> => {
    while (true) {
      if (req.signal.aborted) return { ok: false, reason: 'transcription_cancelled' };
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_AUDIO_BYTES) return { ok: false, reason: 'audio_too_large' };
      chunks.push(value);
    }
    if (req.signal.aborted) return { ok: false, reason: 'transcription_cancelled' };
    const data = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
    if (length !== null && total !== Number(length)) return { ok: false, reason: 'invalid_audio' };
    return { ok: true, data };
  };
  try {
    return await withTimeout(read(), BODY_TIMEOUT_MS, 'audio body');
  } catch {
    return { ok: false, reason: req.signal.aborted ? 'transcription_cancelled' : 'invalid_audio' };
  } finally {
    req.signal.removeEventListener('abort', pause);
    pause();
  }
}

/** Canonical RIFF PCM, mono signed int16, only one data chunk. No metadata, compression or trailing data;
 * duration comes from bytes actually provided, not a client assertion. */
export function audioDuration(data: Uint8Array): number | null {
  if (data.length < 46 || data.length > MAX_AUDIO_BYTES) return null;
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (at: number, value: string) => [...value].every((c, i) => data[at + i] === c.charCodeAt(0));
  if (!tag(0, 'RIFF') || d.getUint32(4, true) !== data.length - 8 || !tag(8, 'WAVE') || !tag(12, 'fmt ') ||
      d.getUint32(16, true) !== 16 || d.getUint16(20, true) !== 1 || d.getUint16(22, true) !== 1 ||
      d.getUint16(32, true) !== 2 || d.getUint16(34, true) !== 16 || !tag(36, 'data')) return null;
  const rate = d.getUint32(24, true);
  const bytes = d.getUint32(40, true);
  if (rate < 8_000 || rate > 48_000 || d.getUint32(28, true) !== rate * 2 || bytes % 2 !== 0 ||
      bytes !== data.length - 44 || bytes === 0) return null;
  return bytes / (rate * 2);
}

/** Chunk bounds also cap the cost per request. Separate keys in the existing person/global edge
 * limiters avoid interfering with GitHub counters; no KV read/modify/write race. Fail closed. */
async function takeSlot(env: Env, auth: AuthContext): Promise<boolean> {
  try {
    return Boolean(
      (await env.REPOSITORY_LIMITER?.limit({ key: `voice:${auth.ownerPersonId}` }))?.success &&
      (await env.REPOSITORY_TOTAL_LIMITER?.limit({ key: 'voice' }))?.success,
    );
  } catch { return false; }
}

/** Authenticated with the same verified WorkOS session as chat. The scope gate runs before reading
 * audio, and again immediately at the provider boundary. We cannot classify speech before inference:
 * unknown scope and personal audio are not eligible; a person must explicitly choose non-personal
 * audio and give recording-specific consent at the device. */
export async function transcribe(req: Request, env: Env, auth: AuthContext): Promise<Response> {
  if (auth.keyType !== WORKOS_KEY_TYPE || !auth.ownerPersonId) return json({ error: 'sign_in_required' }, 403);
  if (!(await transcriptionEnabled(env, auth.ownerPersonId))) return json({ error: 'transcription_off' }, 404);
  const rawScope = req.headers.get('X-Shamwari-Audio-Scope');
  if (rawScope !== 'community' && rawScope !== 'platform' && rawScope !== 'personal') return json({ error: 'audio_scope_required' }, 400);
  if (req.headers.get('X-Shamwari-Audio-Consent') !== 'true') return json({ error: 'audio_consent_required' }, 403);
  const scope = parseScope(rawScope);
  const grants = permittedScopes(auth);
  const decision = (() => {
    try {
      decideDestination(scope, env, 'cloud_inference'); // explicit personal always refused
      return resolveScope({ messages: [], requested: rawScope, grants, env, capability: 'cloud_inference' });
    }
    catch (e) { if (e instanceof ScopeRefusal) return e; throw e; }
  })();
  if (decision instanceof ScopeRefusal) return json(decision.toPayload(), 409);
  if (!grants.includes(scope) || !grants.includes(decision.scope)) return json({ error: 'scope_not_permitted_for_key' }, 403);
  if (req.signal.aborted) return cancelled();
  if (req.headers.get('Content-Type')?.trim().toLowerCase() !== 'audio/wav' ||
      (req.headers.has('Content-Encoding') && req.headers.get('Content-Encoding') !== 'identity')) {
    return json({ error: 'unsupported_audio_type', allowed: 'audio/wav' }, 415);
  }
  const audio = await readAudio(req);
  if (!audio.ok) {
    if (audio.reason === 'transcription_cancelled') return cancelled();
    return json({ error: audio.reason }, audio.reason === 'audio_too_large' ? 413 : 400);
  }
  const duration = audioDuration(audio.data);
  if (duration === null) return json({ error: 'invalid_audio' }, 400);
  if (duration > MAX_AUDIO_SECONDS) return json({ error: 'audio_too_long', max_seconds: MAX_AUDIO_SECONDS }, 413);
  if (req.signal.aborted) return cancelled();
  if (!(await takeSlot(env, auth))) return json({ error: 'rate_limited' }, 429, { 'Retry-After': '60' });
  if (req.signal.aborted) return cancelled();
  try {
    providerScope(decision);
    // Direct Workers AI binding, not AI Gateway prompt logging, no fallback or automatic retry.
    // Fixed model, fixed task; user cannot inject instructions, switch provider or enable retention.
    let binary = '';
    for (let n = 0; n < audio.data.length; n += 8192) binary += String.fromCharCode(...audio.data.subarray(n, n + 8192));
    const result = await withTimeout(env.AI.run(TRANSCRIBE_MODEL, { audio: btoa(binary), task: 'transcribe', vad_filter: true }), MODEL_TIMEOUT_MS, 'speech model');
    if (req.signal.aborted) return cancelled();
    const text = (result as { text?: unknown } | null)?.text;
    if (typeof text !== 'string' || text.length > MAX_TEXT) return json({ error: 'transcription_unavailable' }, 503);
    return json({ text: text.trim(), model: TRANSCRIBE_MODEL, scope: decision.scope, trainable: false });
  } catch {
    // Provider error messages can carry audio or transcript. Never log or relay them.
    return json({ error: 'transcription_unavailable' }, 503);
  }
}
