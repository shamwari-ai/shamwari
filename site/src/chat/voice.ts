/// <reference types="vite/client" />

import type { Strings } from './strings';
import { setBusy } from './busy';
import voiceCss from './voice.css?url';

/** Voice capture and independent Whisper chunks. Only explicit cloud dictation sends audio; a voice note is still local. */
export interface VoiceOptions {
  strings: () => Strings;
  say: (message: string) => void;
  context: () => string;
  cloudAllowed: () => boolean;
  transcribe: (audio: Blob, signal: AbortSignal) => Promise<string>;
  keep: (audio: Blob, duration: number) => void;
  keepAllowed: () => boolean;
  submit: () => void;
}

const CHUNK_SECONDS = 12; // At most six independent calls/minute, including a short final section.
const MAX_RECORD_MS = 5 * 60_000;
const MAX_QUEUED = 2;
const LEVELS = 28;
const RMS_FLOOR = 0.008;

/** Independent mono PCM16 WAV, not a MediaRecorder container fragment. Average source samples when downsampling. */
export function wav(samples: Float32Array, rate: number): Blob {
  const target = 16_000;
  const count = Math.floor(samples.length * target / rate);
  const data = new ArrayBuffer(44 + count * 2);
  const view = new DataView(data);
  const label = (at: number, str: string) => [...str].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  label(0, 'RIFF');
  view.setUint32(4, 36 + count * 2, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, target, true);
  view.setUint32(28, target * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * rate / target);
    const end = Math.max(start + 1, Math.floor((i + 1) * rate / target));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j] ?? 0;
    const v = Math.max(-1, Math.min(1, sum / (end - start)));
    view.setInt16(44 + i * 2, v < 0 ? v * 32768 : v * 32767, true);
  }
  return new Blob([data], { type: 'audio/wav' });
}

/** The displayed level is rooted in the actual input energy. Silence draws dots. */
export function voiceLevel(samples: Float32Array): number {
  if (!samples.length) return 0;
  const rms = Math.sqrt(samples.reduce((sum, n) => sum + n * n, 0) / samples.length);
  return rms <= RMS_FLOOR ? 0 : Math.min(1, (rms - RMS_FLOOR) * 5);
}

interface Session {
  context: string;
  cloud: boolean;
  abort: AbortController;
  stream?: MediaStream;
  audio?: AudioContext;
  source?: MediaStreamAudioSourceNode;
  analyser?: AnalyserNode;
  processor?: ScriptProcessorNode;
  muted?: GainNode;
  recorder?: MediaRecorder;
  chunks: Blob[];
  pcm?: Float32Array;
  size: number;
  peak: number;
  queue: Blob[];
  pending?: Promise<void>;
  transcript: string[];
  started: number;
  timer?: ReturnType<typeof setTimeout>;
  meter?: ReturnType<typeof setInterval>;
  recording: boolean;
  stopping: boolean;
  failed: boolean;
  unavailable?: boolean;
  send: boolean;
}

export function initVoice(root: Document, o: VoiceOptions) {
  // Fetch the recording stylesheet only when the attachment controls are used; keep the 50KB first-load budget.
  const style = root.createElement('link');
  style.rel = 'stylesheet';
  style.href = voiceCss;
  root.head.append(style);
  const q = root.querySelector<HTMLTextAreaElement>('#q')!;
  const form = root.querySelector<HTMLFormElement>('#composer')!;
  const mic = root.querySelector<HTMLButtonElement>('#mic')!;
  const bar = form.querySelector<HTMLElement>('.composer-bar')!;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string) => {
    const e = root.createElement(tag);
    if (className) e.className = className;
    return e;
  };
  const panel = make('section', 'voice-composer');
  panel.id = 'voice-composer';
  panel.setAttribute('aria-label', 'Voice recording');
  panel.hidden = true;
  const choice = make('div', 'voice-choice');
  const choiceText = make('p');
  choiceText.textContent = 'Use cloud transcription for general (not personal or confidential) speech only. Audio will be sent in short sections to Shamwari Cloud. Or keep a voice note on this device.';
  const cloud = make('button', 'voice-cloud-choice');
  cloud.type = 'button';
  cloud.textContent = 'Transcribe with Shamwari Cloud';
  const local = make('button', 'voice-local-choice');
  local.type = 'button';
  local.textContent = 'Keep a voice note on this device';
  const choiceCancel = make('button', 'voice-local-choice');
  choiceCancel.type = 'button';
  choiceCancel.textContent = 'Cancel';
  const blocked = make('p', 'voice-status');
  blocked.textContent = 'Cloud dictation is unavailable while offline, signed out or a skill is selected.';
  blocked.hidden = true;
  choice.append(choiceText, blocked, cloud, local, choiceCancel);
  const transcript = make('div', 'voice-transcript');
  transcript.id = 'voice-transcript';
  transcript.role = 'log';
  transcript.setAttribute('aria-label', 'Draft transcript');
  transcript.setAttribute('aria-live', 'polite');
  transcript.hidden = true;
  const status = make('p', 'voice-status');
  status.id = 'voice-status';
  status.role = 'status';
  const row = make('div', 'voice-row');
  const icon = (id: string, from: string, primary = false) => {
    const b = make('button', primary ? 'send-round voice-send' : 'bar-icon voice-control');
    b.id = id;
    b.type = 'button';
    const svg = root.querySelector(`${from} svg`);
    if (svg) b.append(svg.cloneNode(true));
    return b;
  };
  const cancel = icon('voice-cancel', '#plus-close');
  const stop = icon('voice-stop', '#stop-current');
  const send = icon('voice-send', '#send', true);
  const meter = make('div', 'voice-meter');
  meter.setAttribute('aria-hidden', 'true');
  const dots = Array.from({ length: LEVELS }, () => make('span'));
  meter.append(...dots);
  row.append(cancel, meter, stop, send);
  panel.append(choice, transcript, status, row);
  bar.before(panel);
  let session: Session | null = null;
  let active = false;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const levels = Array<number>(LEVELS).fill(0);

  const applyLevel = (v: number) => {
    levels.shift();
    levels.push(v);
    dots.forEach((d, i) => {
      // A quiet dot is the same height as its width; speech makes a rounded bar. Reduced motion keeps the row still.
      d.style.setProperty('--level', String(0.15 + 0.85 * (reduce.matches ? 0 : levels[i]!)));
    });
  };
  const current = (s: Session) => session === s && !s.abort.signal.aborted && s.context === o.context();
  const eligible = (s: Session) => current(s) && o.cloudAllowed();
  const show = () => {
    active = true;
    panel.hidden = false;
    q.readOnly = true;
    form.setAttribute('data-voice', '');
    bar.hidden = true;
    setBusy('voice', true);
    choice.hidden = false;
    blocked.hidden = o.cloudAllowed();
    cloud.disabled = !o.cloudAllowed();
    local.disabled = !o.keepAllowed();
    row.hidden = status.hidden = transcript.hidden = true;
    choiceCancel.textContent = o.strings().close;
    cloud.disabled ? (local.disabled ? choiceCancel.focus() : local.focus()) : cloud.focus();
  };
  const close = (focus: boolean) => {
    active = false;
    panel.hidden = true;
    q.readOnly = false;
    form.removeAttribute('data-voice');
    bar.hidden = false;
    transcript.replaceChildren();
    setBusy('voice', false);
    mic.setAttribute('aria-pressed', 'false');
    mic.setAttribute('aria-label', o.strings().recordVoice);
    if (focus) mic.focus({ preventScroll: true });
  };
  const release = (s: Session) => {
    clearTimeout(s.timer);
    clearInterval(s.meter);
    s.recording = false;
    if (s.processor) s.processor.onaudioprocess = null;
    s.processor?.disconnect();
    s.muted?.disconnect();
    s.source?.disconnect();
    s.analyser?.disconnect();
    s.stream?.getTracks().forEach((track) => track.stop());
    s.stream = undefined;
    s.processor = s.muted = s.source = s.analyser = undefined;
    const audio = s.audio;
    s.audio = undefined;
    if (audio && audio.state !== 'closed') void audio.close().catch(() => undefined);
  };
  const discard = (focus = false) => {
    const s = session;
    session = null;
    if (s) {
      s.abort.abort();
      s.queue.length = s.chunks.length = 0;
      if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
      release(s);
    }
    close(focus);
  };
  const insert = (s: Session) => {
    if (!current(s)) return;
    const text = s.transcript.join(' ').trim();
    const failed = s.failed;
    const shouldSend = s.send && !failed && !!text && eligible(s);
    // Existing typed text is never replaced, and the interim transcript is never committed upon cancellation.
    if (text) {
      q.value = q.value.trimEnd() ? q.value.trimEnd() + '\n' + text : text;
      q.dispatchEvent(new Event('input', { bubbles: true }));
    }
    discard(false);
    if (failed) o.say(s.unavailable ? 'Cloud transcription is unavailable. Any recognised text is in your draft; audio was not retried.' : 'Transcription stopped. Any recognised text is in your draft; audio was not retried.');
    else if (!text && s.cloud) o.say('No speech was transcribed. Your draft is unchanged.');
    if (shouldSend) o.submit();
    else q.focus({ preventScroll: true });
  };
  const stopInput = (s: Session, sendAfter = false) => {
    if (!current(s) || s.stopping) return;
    s.stopping = true;
    s.send = sendAfter;
    stop.disabled = send.disabled = true;
    status.textContent = s.cloud ? 'Finishing transcription…' : o.strings().stopRecording;
    if (s.cloud) {
      // Process the final independent partial section only if it contains enough real signal.
      if (!s.failed && s.pcm && s.size >= 800 && s.peak > 0) enqueue(s, s.pcm.slice(0, s.size));
      release(s);
      if (!s.pending && !s.queue.length) insert(s);
    } else {
      if (s.recorder?.state !== 'inactive') s.recorder?.stop();
      else release(s);
    }
  };
  const failCloud = (s: Session) => {
    if (!current(s)) return;
    s.failed = true;
    s.send = false;
    s.queue.length = 0;
    if (!s.stopping) stopInput(s);
    else if (!s.pending) insert(s);
  };
  const drain = (s: Session) => {
    if (s.pending || !eligible(s) || s.failed) return;
    const next = s.queue.shift();
    if (!next) {
      if (s.stopping) insert(s);
      return;
    }
    s.pending = o.transcribe(next, s.abort.signal).then((text) => {
      if (!eligible(s)) return;
      const clean = text.trim();
      if (clean) {
        s.transcript.push(clean);
        transcript.hidden = false;
        const entry = make('span');
        entry.textContent = clean + ' ';
        transcript.append(entry);
        transcript.scrollTop = transcript.scrollHeight;
      }
    }).catch((error: unknown) => {
      if (current(s)) {
        s.unavailable = error instanceof Error && error.message === 'transcription_off';
        failCloud(s);
      }
    }).finally(() => {
      s.pending = undefined;
      if (!current(s)) return;
      if (!eligible(s)) { s.failed = true; insert(s); return; }
      if (s.failed) insert(s);
      else drain(s);
    });
  };
  function enqueue(s: Session, pcm: Float32Array) {
    if (!eligible(s)) { if (current(s)) { s.failed = true; insert(s); } else if (session === s) discard(false); return; }
    if (s.queue.length >= MAX_QUEUED) { failCloud(s); return; }
    if (s.audio) s.queue.push(wav(pcm, s.audio.sampleRate));
    drain(s);
  }
  const sample = (s: Session, data: Float32Array) => {
    if (!eligible(s)) { if (current(s)) { s.failed = true; insert(s); } else if (session === s) discard(false); return; }
    if (!s.recording || !s.pcm || s.stopping) return;
    let at = 0;
    while (at < data.length && current(s) && !s.stopping) {
      const n = Math.min(data.length - at, s.pcm.length - s.size);
      const part = data.subarray(at, at + n);
      s.peak = Math.max(s.peak, voiceLevel(part));
      s.pcm.set(part, s.size);
      s.size += n;
      at += n;
      if (s.size === s.pcm.length) {
        if (s.peak > 0) enqueue(s, s.pcm);
        s.size = s.peak = 0;
      }
    }
  };
  const start = async (useCloud: boolean) => {
    if (!active || session || (useCloud ? !o.cloudAllowed() : !o.keepAllowed())) return;
    const s: Session = {
      context: o.context(), cloud: useCloud, abort: new AbortController(), chunks: [], size: 0, peak: 0,
      queue: [], transcript: [], started: Date.now(), recording: false, stopping: false, failed: false, send: false,
    };
    session = s;
    choice.hidden = true;
    row.hidden = status.hidden = false;
    status.textContent = 'Waiting for microphone permission…';
    stop.disabled = send.disabled = true;
    send.hidden = !useCloud;
    cancel.setAttribute('aria-label', o.strings().discard);
    stop.setAttribute('aria-label', o.strings().stopRecording);
    send.setAttribute('aria-label', o.strings().send);
    cancel.focus({ preventScroll: true });
    levels.fill(0);
    applyLevel(0);
    try {
      // Create the AudioContext within the explicit user gesture (iOS); resume after permission if necessary.
      try { s.audio = new AudioContext(); void s.audio.resume().catch(() => undefined); } catch { if (useCloud) throw new Error('audio unavailable'); }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!current(s) || (useCloud && !eligible(s))) {
        stream.getTracks().forEach((t) => t.stop());
        if (session === s) discard(false);
        return;
      }
      s.stream = stream;
      s.started = Date.now();
      if (s.audio) {
        s.source = s.audio.createMediaStreamSource(stream);
        s.analyser = s.audio.createAnalyser();
        s.analyser.fftSize = 512;
        s.source.connect(s.analyser);
        s.muted = s.audio.createGain();
        s.muted.gain.value = 0;
        s.analyser.connect(s.muted);
        s.muted.connect(s.audio.destination);
        if (useCloud) {
          s.pcm = new Float32Array(Math.round(s.audio.sampleRate * CHUNK_SECONDS));
          // PCM capture is independent of the local compressed MediaRecorder. No microphone audio is played.
          s.processor = s.audio.createScriptProcessor(4096, 1, 1);
          s.source.connect(s.processor);
          s.processor.connect(s.muted);
          s.processor.onaudioprocess = (e) => sample(s, e.inputBuffer.getChannelData(0));
        }
        void s.audio.resume().catch(() => undefined);
      }
      if (!useCloud) {
        const rec = new MediaRecorder(stream);
        s.recorder = rec;
        rec.ondataavailable = (e) => { if (current(s) && e.data.size) s.chunks.push(e.data); };
        rec.onstop = () => {
          release(s);
          if (!current(s)) return;
          if (s.chunks.length) o.keep(new Blob(s.chunks, { type: rec.mimeType || s.chunks[0]!.type || 'audio/webm' }), Date.now() - s.started);
          discard(false);
          q.focus({ preventScroll: true });
        };
        rec.onerror = () => { if (current(s)) { discard(false); o.say(o.strings().micDenied); } };
        rec.start();
      }
      s.recording = true;
      status.textContent = useCloud ? 'Listening… Text appears as each section is transcribed.' : o.strings().recordingNow;
      stop.disabled = send.disabled = false;
      mic.setAttribute('aria-pressed', 'true');
      mic.setAttribute('aria-label', o.strings().stopRecording);
      const input = new Float32Array(512);
      s.meter = setInterval(() => {
        if (!current(s) || (useCloud && !eligible(s))) { if (current(s)) { s.failed = true; insert(s); } else if (session === s) discard(false); return; }
        s.analyser?.getFloatTimeDomainData(input);
        applyLevel(voiceLevel(input));
      }, 75);
      s.timer = setTimeout(() => stopInput(s), MAX_RECORD_MS);
      stream.getAudioTracks().forEach((track) => track.addEventListener('ended', () => { if (current(s) && !s.stopping) stopInput(s); }));
    } catch {
      if (session === s) { discard(false); o.say(o.strings().micDenied); }
      else release(s);
    }
  };
  cloud.addEventListener('click', () => void start(true));
  local.addEventListener('click', () => void start(false));
  choiceCancel.addEventListener('click', () => discard(true));
  cancel.addEventListener('click', () => discard(true));
  stop.addEventListener('click', () => { if (session) stopInput(session); });
  send.addEventListener('click', () => { if (session?.cloud) stopInput(session, true); });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); discard(true); } });
  // A hidden chat must not keep listening. No late transcript can enter a different account's draft.
  const state = new MutationObserver(() => {
    if (active && (root.documentElement.dataset.view !== 'app' || !!form.closest('[data-panel][hidden]'))) discard(false);
    else if (session?.cloud && !eligible(session)) { if (current(session)) { session.failed = true; insert(session); } else discard(false); }
  });
  state.observe(root.documentElement, { attributes: true, attributeFilter: ['data-view', 'data-offline-mode'] });
  const chatPanel = form.closest('[data-panel]');
  if (chatPanel) state.observe(chatPanel, { attributes: true, attributeFilter: ['hidden'] });
  addEventListener('pagehide', () => { if (active) discard(false); });
  root.addEventListener('visibilitychange', () => { if (active && root.visibilityState === 'hidden') discard(false); });
  return { open: show, cancel: discard, active: () => active, refresh: () => {
    if (session && session.cloud && !eligible(session)) { if (current(session)) { session.failed = true; insert(session); } else discard(false); }
    if (active && !session) {
      blocked.hidden = o.cloudAllowed();
      cloud.disabled = !o.cloudAllowed();
      local.disabled = !o.keepAllowed();
    }
  } };
}
