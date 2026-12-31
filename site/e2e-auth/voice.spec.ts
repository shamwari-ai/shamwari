import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
const STUB = 'http://127.0.0.1:4323/__stub/auth';
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, x-shamwari-channel, x-shamwari-audio-scope, x-shamwari-audio-consent', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const token = 'eyJhbGciOiJSUzI1NiJ9.valid-secret-payload.sig';

/** Real WebAudio graph and synthetic oscillator (no real microphone, no personal audio). */
async function setup(page: Page) {
  await page.addInitScript(() => {
    const voice = { calls: 0, stopped: 0, gain: null as GainNode | null };
    Object.assign(window, { voice });
    navigator.mediaDevices.getUserMedia = async () => {
      voice.calls++;
      const audio = new AudioContext();
      const signal = audio.createOscillator();
      const gain = audio.createGain();
      gain.gain.value = 0;
      const destination = audio.createMediaStreamDestination();
      signal.connect(gain).connect(destination);
      signal.start();
      voice.gain = gain;
      const track = destination.stream.getAudioTracks()[0]!;
      const stop = track.stop.bind(track);
      track.stop = () => { voice.stopped++; stop(); signal.stop(); void audio.close(); };
      await audio.resume();
      return destination.stream;
    };
  });
  await page.request.post(STUB, { data: { session: true, tokens: [token] } });
  await page.goto('/chat/');
  await page.waitForSelector('html[data-auth-ready="true"]');
}
const amplitude = (page: Page, value: number) => page.evaluate((v) => { (window as unknown as { voice: { gain: GainNode } }).voice.gain.gain.value = v; }, value);
const called = (page: Page) => page.evaluate(() => (window as unknown as { voice: { calls: number; stopped: number } }).voice.calls);
const stopped = (page: Page) => page.evaluate(() => (window as unknown as { voice: { stopped: number } }).voice.stopped);
async function choose(page: Page) {
  await page.locator('#mic').click();
  await expect(page.getByText('Use cloud transcription for general')).toBeVisible();
  expect(await called(page)).toBe(0);
  await page.getByRole('button', { name: 'Transcribe with Shamwari Cloud' }).click();
  await expect(page.locator('#voice-stop')).toBeEnabled();
}
test('live waveform reflects real energy, cancel stops the stream and preserves typed draft with no request', async ({ page }) => {
  test.setTimeout(25_000);
  await setup(page);
  let requests = 0;
  await page.route('**/v1/transcribe', (r) => { requests++; return r.fulfill({ headers: cors, json: { text: 'not expected' } }); });
  await page.locator('#q').fill('My existing draft');
  await choose(page);
  const meter = page.locator('.voice-meter span');
  await expect(meter.last()).toHaveCSS('transform', 'matrix(1, 0, 0, 0.15, 0, 0)');
  await amplitude(page, 0.55);
  await expect.poll(async () => meter.last().evaluate((node: HTMLElement) => Number(node.style.getPropertyValue('--level')))).toBeGreaterThan(0.3);
  expect((await new AxeBuilder({ page }).include('#voice-composer').analyze()).violations).toEqual([]);
  await page.locator('#voice-cancel').click();
  await expect(page.locator('#voice-composer')).toBeHidden();
  await expect(page.locator('#q')).toHaveValue('My existing draft');
  expect(await stopped(page)).toBe(1);
  expect(requests).toBe(0);
});

test('stop transcribes independent WAV with consent and adds editable text without sending the chat', async ({ page }) => {
  await setup(page);
  const posts: Buffer[] = [];
  let chats = 0;
  page.on('request', (req) => { if (req.url().endsWith('/v1/chat/completions') && req.method() === 'POST') chats++; });
  await page.route('**/v1/transcribe', async (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ headers: cors });
    const h = r.request().headers();
    expect(h.authorization).toBe('Bearer ' + token);
    expect(h['content-type']).toBe('audio/wav');
    expect(h['x-shamwari-audio-scope']).toBe('platform');
    expect(h['x-shamwari-audio-consent']).toBe('true');
    const data = r.request().postDataBuffer()!;
    expect(data.toString('ascii', 0, 4)).toBe('RIFF');
    expect(data.readUInt32LE(24)).toBe(16000);
    posts.push(data);
    return r.fulfill({ headers: cors, json: { text: 'Synthetic transcript', model: '@cf/openai/whisper-large-v3-turbo' } });
  });
  await page.locator('#q').fill('My existing draft');
  await choose(page);
  await amplitude(page, 0.4);
  await page.waitForTimeout(650);
  await page.locator('#voice-stop').click();
  await expect(page.locator('#q')).toHaveValue('My existing draft\nSynthetic transcript');
  expect(posts).toHaveLength(1);
  expect(chats).toBe(0);
  expect(await stopped(page)).toBe(1);
  await expect(page.locator('#voice-composer')).toBeHidden();
});

test('explicit send waits for final transcript, sends text only; failed cloud response preserves original draft', async ({ page }) => {
  await setup(page);
  let fail = false;
  let asks = 0;
  page.on('request', (req) => { if (req.url().endsWith('/v1/chat/completions') && req.method() === 'POST') asks++; });
  await page.route('**/v1/transcribe', (r) => r.request().method() === 'OPTIONS' ? r.fulfill({ headers: cors }) : r.fulfill(fail ? { status: 404, headers: cors, json: { error: 'transcription_off' } } : { headers: cors, json: { text: 'What is the weather?' } }));
  await choose(page);
  await amplitude(page, 0.5);
  await page.waitForTimeout(650);
  await page.locator('#voice-send').click();
  await expect(page.locator('article.msg.user')).toContainText('What is the weather?');
  expect(asks).toBe(1);
  fail = true;
  await page.locator('#q').fill('Keep this');
  // The permission mock records every getUserMedia, so do not use the zero-call helper a second time.
  await page.locator('#mic').click();
  await page.getByRole('button', { name: 'Transcribe with Shamwari Cloud' }).click();
  await expect(page.locator('#voice-stop')).toBeEnabled();
  await amplitude(page, 0.5);
  await page.waitForTimeout(650);
  await page.locator('#voice-send').click();
  await expect(page.locator('#toast')).toContainText('Cloud transcription is unavailable');
  await expect(page.locator('#q')).toHaveValue('Keep this');
  expect(asks).toBe(1);
});

test('first cloud section appears while recording; cancellation still discards it', async ({ page }) => {
  test.setTimeout(40_000);
  await setup(page);
  let posts = 0;
  await page.route('**/v1/transcribe', (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ headers: cors });
    posts++;
    return r.fulfill({ headers: cors, json: { text: 'I am describing a general weather forecast.' } });
  });
  await page.locator('#q').fill('My existing draft');
  await choose(page);
  await amplitude(page, 0.42);
  await expect(page.locator('#voice-transcript')).toContainText('I am describing a general weather forecast.', { timeout: 20_000 });
  await expect(page.locator('#voice-stop')).toBeEnabled();
  await expect(page.locator('#q')).toHaveValue('My existing draft');
  if (process.env.VOICE_PREVIEW) {
    // Controlled, varying speech-like energy for the visual proof; no real microphone.
    for (const v of [0, 0.25, 0.55, 0.1, 0.3, 0, 0.4, 0.12, 0.2, 0]) {
      await amplitude(page, v);
      await page.waitForTimeout(180);
    }
    await page.locator('#composer').screenshot({ path: process.env.VOICE_PREVIEW + '-' + page.viewportSize()?.width + '.png' });
  }
  expect(posts).toBe(1);
  await page.locator('#voice-cancel').click();
  await expect(page.locator('#q')).toHaveValue('My existing draft');
  expect(await stopped(page)).toBe(1);
});
