/** Dedicated, consented cloud dictation. No retries, no alternate provider, no audio or transcript logging. */
export async function transcribeVoice(
  base: string, audio: Blob, signal: AbortSignal, getKey: () => Promise<string | undefined | null>,
): Promise<string> {
  if (signal.aborted) throw new Error('cancelled');
  const key = await getKey();
  if (!key || signal.aborted) throw new Error('unavailable');
  const timeout = new AbortController();
  const stop = () => timeout.abort();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  const timer = setTimeout(stop, 30_000);
  try {
    const res = await fetch(base.replace(/\/+$/, '') + '/v1/transcribe', {
      method: 'POST',
      signal: timeout.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'audio/wav',
        'X-Shamwari-Channel': 'pwa',
        'X-Shamwari-Audio-Scope': 'platform',
        'X-Shamwari-Audio-Consent': 'true',
      },
      body: audio,
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(res.status === 404 ? 'transcription_off' : 'transcription_failed');
    const body: unknown = await res.json();
    if (!body || typeof body !== 'object' || !('text' in body) || typeof body.text !== 'string') throw new Error('invalid_transcript');
    return body.text;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}
