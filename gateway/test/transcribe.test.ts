import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { audioDuration, MAX_AUDIO_BYTES, TRANSCRIBE_MODEL, transcribe } from '../src/transcribe';
import type { AuthContext, Env } from '../src/types';
import { resetJwksCache } from '../src/workos';
import { recordResponse } from '../src/metrics';

const CLIENT = 'client_01ABCDEFGHJKMNPQRSTVWXYZ12';
const ISSUER = 'https://accounts.mukoko.com';
const KEY_AUTH: AuthContext = { apiKeyId: 'k1', ownerEntityId: 'e1', ownerPersonId: null, keyType: 'standard', tier: 'community', monthlyTokenCap: 100_000 };
const PERSON: AuthContext = { ...KEY_AUTH, keyType: 'workos', ownerPersonId: 'person_a', ownerEntityId: 'person_a', scopes: ['platform'] };
const url = 'https://gw.example/v1/transcribe';
const defaultHeaders = { Origin: 'https://shamwari.ai', 'Content-Type': 'audio/wav', 'X-Shamwari-Audio-Scope': 'platform', 'X-Shamwari-Audio-Consent': 'true' };

function wav(seconds = 1, sampleRate = 16_000): Uint8Array<ArrayBuffer> {
  const samples = Math.round(seconds * sampleRate);
  const data = new Uint8Array(44 + samples * 2);
  const view = new DataView(data.buffer);
  const textAt = (at: number, s: string) => Array.from(s).forEach((c, i) => { data[at + i] = c.charCodeAt(0); });
  textAt(0, 'RIFF'); view.setUint32(4, data.length - 8, true); textAt(8, 'WAVE');
  textAt(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); textAt(36, 'data'); view.setUint32(40, samples * 2, true);
  // Synthetic silence, never a user's recording.
  return data;
}

let model: ReturnType<typeof vi.fn>;
let personLimit: ReturnType<typeof vi.fn>;
let totalLimit: ReturnType<typeof vi.fn>;
let sink: ReturnType<typeof vi.fn>;
let cacheWrite: ReturnType<typeof vi.fn>;
function env(over: Record<string, unknown> = {}): Env {
  return ({
    AI: { run: model },
    VOICE_TRANSCRIPTION: 'on',
    AUTH_CACHE_TTL: '60',
    AUTH_CACHE: { get: async (k: string) => k.startsWith('auth:') ? KEY_AUTH : null, put: cacheWrite },
    SINK: { send: sink, sendBatch: sink },
    MIND_AVAILABLE: 'false',
    WORKOS_CLIENT_ID: CLIENT,
    WORKOS_ISSUER: ISSUER,
    WORKOS_JWKS_URL: 'https://jwks.example/keys',
    WORKOS_MONTHLY_TOKEN_CAP: '1000000',
    REPOSITORY_LIMITER: { limit: personLimit },
    REPOSITORY_TOTAL_LIMITER: { limit: totalLimit },
    ...over,
  }) as unknown as Env;
}
let signing: CryptoKey;
let jwk: Record<string, unknown>;
beforeAll(async () => {
  const keys = await generateKeyPair('RS256', { extractable: true });
  signing = keys.privateKey as CryptoKey;
  jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
});
beforeEach(() => {
  resetJwksCache();
  model = vi.fn(async () => ({ text: '  The field is ready.  ' }));
  personLimit = vi.fn(async () => ({ success: true }));
  totalLimit = vi.fn(async () => ({ success: true }));
  sink = vi.fn();
  cacheWrite = vi.fn();
  // No network beyond a mocked verified-session key fetch.
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    if (String(input instanceof Request ? input.url : input) === 'https://jwks.example/keys') return Response.json({ keys: [jwk] });
    throw new Error('Unexpected network request');
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function token(person = 'person_a') {
  return new SignJWT({ person_id: person, sid: 's1', client_id: CLIENT })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuedAt().setExpirationTime('5m')
    .setIssuer(ISSUER).setSubject('user_1').sign(signing);
}
function req(data: Uint8Array<ArrayBuffer> = wav(), headers: Record<string, string> = {}, signal?: AbortSignal) {
  return new Request(url, { method: 'POST', headers: { ...defaultHeaders, ...headers }, body: data, signal });
}
async function post(over: Record<string, string> = {}, w = env(), data = wav(), bearer?: string) {
  const pending: Promise<unknown>[] = [];
  const res = await worker.fetch(req(data, { Authorization: `Bearer ${bearer ?? (await token())}`, ...over }), w,
    { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext);
  await Promise.all(pending);
  return res;
}

describe('speech input qualification', () => {
  it('accepts only canonical PCM and measures actual duration', () => {
    expect(audioDuration(wav(15, 48_000))).toBe(15);
    expect(audioDuration(wav(1.25, 16_000))).toBe(1.25);
    expect(audioDuration(wav(1, 8000))).toBe(1);
    const altered = wav(); altered[20] = 3; expect(audioDuration(altered)).toBeNull(); // float PCM
    const stereo = wav(); stereo[22] = 2; expect(audioDuration(stereo)).toBeNull();
    const beyond = new Uint8Array(wav().length + 2); beyond.set(wav()); expect(audioDuration(beyond)).toBeNull();
    expect(audioDuration(wav(0))).toBeNull();
    expect(audioDuration(wav(1, 50_000))).toBeNull();
  });
});

describe('authenticated transcription route', () => {
  it('uses only the fixed direct Whisper model and never writes audio or text to chats, sink or cache', async () => {
    const data = wav();
    const res = await post({}, env(), data);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: 'The field is ready.', model: TRANSCRIBE_MODEL, scope: 'platform', trainable: false });
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://shamwari.ai');
    expect(model).toHaveBeenCalledExactlyOnceWith(TRANSCRIBE_MODEL, { audio: Buffer.from(data).toString('base64'), task: 'transcribe', vad_filter: true });
    expect(personLimit).toHaveBeenCalledExactlyOnceWith({ key: 'voice:person_a' });
    expect(totalLimit).toHaveBeenCalledExactlyOnceWith({ key: 'voice' });
    expect(sink).not.toHaveBeenCalled();
    expect(cacheWrite).not.toHaveBeenCalled();
  });
  it('requires a real verified person, not a staff API key or untrusted bearer', async () => {
    expect((await post({}, env(), wav(), '')).status).toBe(401);
    expect((await post({}, env(), wav(), 'sk_shamwari_test_0123456789abcdef')).status).toBe(403);
    expect(model).not.toHaveBeenCalled();
  });
  it('defaults off and accepts only enabled digest-matched pilots', async () => {
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('person_a'))).toString('hex');
    expect((await post({}, env({ VOICE_TRANSCRIPTION: undefined }))).status).toBe(404);
    expect((await post({}, env({ VOICE_TRANSCRIPTION: 'sha256:wrong' }))).status).toBe(404);
    expect((await post({}, env({ VOICE_TRANSCRIPTION: `sha256:${digest}` }))).status).toBe(200);
    expect(model).toHaveBeenCalledTimes(1);
  });
  it.each([
    [{ 'X-Shamwari-Audio-Scope': 'personal' }, 409],
    [{ 'X-Shamwari-Audio-Scope': 'unknown' }, 400],
    [{ 'X-Shamwari-Audio-Scope': '' }, 400],
    [{ 'X-Shamwari-Audio-Consent': 'false' }, 403],
    [{ 'Content-Type': 'audio/webm' }, 415],
    [{ 'Content-Encoding': 'gzip' }, 415],
    [{ 'Content-Length': String(MAX_AUDIO_BYTES + 1) }, 413],
    [{ 'Content-Length': '12' }, 400],
  ] as const)('rejects invalid admission before the provider: %o', async (headers, status) => {
    const res = await post(headers, env({ MIND_AVAILABLE: 'true' }));
    expect(res.status).toBe(status);
    expect(model).not.toHaveBeenCalled();
    expect(personLimit).not.toHaveBeenCalled();
  });
  it("requires the caller's granted cloud scope", async () => {
    const res = await transcribe(req(wav(), { 'X-Shamwari-Audio-Scope': 'community' }), env(), PERSON);
    expect(res.status).toBe(403); expect(model).not.toHaveBeenCalled();
  });
  it('bounds actual bytes and actual audio duration; rejects forged media', async () => {
    expect((await post({}, env(), wav(16))).status).toBe(413);
    expect((await post({}, env(), new Uint8Array(MAX_AUDIO_BYTES + 1))).status).toBe(413);
    expect((await post({}, env(), new Uint8Array(80))).status).toBe(400);
    expect(model).not.toHaveBeenCalled();
  });
  it('fails closed on missing, failed or exhausted limiters', async () => {
    expect((await post({}, env({ REPOSITORY_LIMITER: undefined }))).status).toBe(429);
    personLimit.mockResolvedValueOnce({ success: false });
    expect((await post()).status).toBe(429);
    totalLimit.mockRejectedValueOnce(new Error('counter unavailable'));
    expect((await post()).status).toBe(429);
    expect(model).not.toHaveBeenCalled();
  });
  it('does not forward provider errors, retries, or fabricated transcript', async () => {
    model.mockRejectedValueOnce(new Error('sensitive model diagnostic'));
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'transcription_unavailable' });
    expect(model).toHaveBeenCalledTimes(1);
    model.mockResolvedValueOnce({ text: 'x'.repeat(8001) });
    expect((await post()).status).toBe(503);
    model.mockResolvedValueOnce({ text: '' });
    expect(await (await post()).json()).toMatchObject({ text: '' });
  });
  it('honours cancellation before dispatch and discards completed results after cancellation', async () => {
    const earlier = new AbortController(); earlier.abort();
    expect((await transcribe(req(wav(), {}, earlier.signal), env(), PERSON)).status).toBe(408);
    expect(model).not.toHaveBeenCalled();
    const later = new AbortController();
    model.mockImplementationOnce(async () => { later.abort(); return { text: 'discarded' }; });
    const res = await transcribe(req(wav(), {}, later.signal), env(), PERSON);
    expect(res.status).toBe(408);
    expect(await res.json()).toEqual({ error: 'transcription_cancelled' });
    expect(model).toHaveBeenCalledTimes(1);
  });
  it('does not inspect the transcript body in metrics; records only route and result', async () => {
    const writeDataPoint = vi.fn();
    const reply = Response.json({ text: 'synthetic private marker' });
    const clone = vi.spyOn(reply, 'clone').mockImplementation(() => { throw new Error('must not clone speech'); });
    await recordResponse(env({ METRICS: { writeDataPoint } }), '/v1/transcribe', reply, 0, 1);
    expect(clone).not.toHaveBeenCalled();
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(writeDataPoint.mock.calls)).not.toContain('synthetic private marker');
  });
  it('supports only the app CORS origin with the explicit speech headers', async () => {
    for (const origin of ['https://shamwari.ai', 'https://evil.example']) {
      const res = await worker.fetch(new Request(url, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } }), env(), {} as ExecutionContext);
      expect(res.status).toBe(204);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe(origin === 'https://shamwari.ai' ? origin : null);
      if (origin === 'https://shamwari.ai') expect(res.headers.get('Access-Control-Allow-Headers')).toContain('x-shamwari-audio-consent');
    }
  });
});
