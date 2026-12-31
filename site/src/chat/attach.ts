import type { Strings } from './strings';
import { sizeLabel } from './render';
import { setBusy } from './busy';
import { showMenuBeside } from './place-menu';
import { initVoice, type VoiceOptions } from './voice';

/**
 * Files and local voice notes are kept ON THIS DEVICE and go nowhere:
 * the file is read with the browser's own picker, a recording is made with MediaRecorder, and both stay in memory until the
 * question is sent, when the app stores them in IndexedDB (store.ts) next to the question, labelled "not sent". The text of
 * the question is all that is ever sent. Separate, explicitly chosen cloud dictation uses the voice controller.
 */
export interface Pending {
  id: string;
  kind: 'file' | 'voice';
  name: string;
  type: string;
  size: number;
  blob: Blob;
}

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 4;

const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`;

interface Options {
  strings: () => Strings;
  /** A short message for the person (the page's status line). */
  say: (text: string) => void;
  newId: () => string;
  /** The Plugins row of the sheet: open the "/" list. */
  pick: () => void;
  /** The pending list changed (the composer may need to resize). */
  changed?: () => void;
  voice: Pick<VoiceOptions, 'context' | 'cloudAllowed' | 'transcribe' | 'submit'>;
}

export interface Attach {
  /** What is waiting to be sent with the next question; emptied. */
  take(): Pending[];
  /** Forget what is waiting. */
  clear(): void;
  count(): number;
  /** Words changed (a language switch): redraw the chips. */
  refresh(): void;
  voiceActive(): boolean;
}

export function initAttach(root: Document, o: Options): Attach {
  const $ = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const list = $('#attach-list');
  const menu = $('#plus-menu') as HTMLElement & { showPopover(): void; hidePopover(): void };
  const plus = $('#plus');
  const mic = $('#mic');
  const fileInput = $<HTMLInputElement>('#file-input');
  const pending: Pending[] = [];
  const draw = () => {
    const s = o.strings();
    list.hidden = pending.length === 0;
    setBusy('attachments', !list.hidden);
    list.replaceChildren(
      ...pending.map((p) => {
        const li = root.createElement('li');
        li.className = 'attach-chip';
        const name = root.createElement('span');
        name.className = 'attach-name';
        name.textContent = p.name;
        const meta = root.createElement('span');
        meta.className = 'attach-meta';
        meta.textContent = `${sizeLabel(p.size)} · ${s.attachKept} ${s.attachLocalOnly}`;
        const rm = root.createElement('button');
        rm.type = 'button';
        rm.className = 'attach-remove';
        rm.setAttribute('aria-label', `${s.removeAttachment}: ${p.name}`);
        rm.textContent = '×';
        rm.addEventListener('click', () => {
          pending.splice(pending.indexOf(p), 1);
          draw();
          o.changed?.();
          $('#q').focus();
        });
        li.append(name, meta, rm);
        return li;
      }),
    );
  };

  const add = (p: Pending): boolean => {
    if (pending.length >= MAX_FILES) {
      o.say(o.strings().tooManyFiles);
      return false;
    }
    if (p.size > MAX_BYTES) {
      o.say(o.strings().fileTooBig);
      return false;
    }
    pending.push(p);
    return true;
  };

  // ---- "Add context": a sheet from the bottom of a phone, a menu over the box anywhere wider.
  const phone = matchMedia('(max-width: 39.999rem)');
  plus.addEventListener('click', () => {
    if (menu.matches(':popover-open')) return;
    if (phone.matches) {
      menu.style.left = menu.style.top = ''; // the stylesheet places it
      menu.showPopover();
      menu.focus(); // the sheet itself, so no row looks chosen already
    } else {
      showMenuBeside(menu, $('#composer'), 'above');
      $('#plus-upload').focus();
    }
    plus.setAttribute('aria-expanded', 'true');
  });
  window.visualViewport?.addEventListener('resize', () => { if (menu.matches(':popover-open')) menu.hidePopover(); });
  menu.addEventListener('toggle', (e) => {
    if ((e as Event & { newState?: string }).newState === 'closed') plus.setAttribute('aria-expanded', 'false');
  });
  $('#plus-close').addEventListener('click', () => {
    menu.hidePopover();
    plus.focus();
  });
  $('#plus-upload').addEventListener('click', () => {
    menu.hidePopover();
    fileInput.click();
  });
  $('#plus-pick').addEventListener('click', () => {
    menu.hidePopover();
    o.pick();
  });
  fileInput.addEventListener('change', () => {
    for (const f of [...(fileInput.files ?? [])]) {
      if (!add({ id: o.newId(), kind: 'file', name: f.name || 'file', type: f.type || 'application/octet-stream', size: f.size, blob: f })) break;
    }
    fileInput.value = ''; // the same file can be chosen again
    draw();
    o.changed?.();
    $('#q').focus();
  });

  // Both modes are deliberate: local recording sends nothing, while cloud dictation requires a non-personal opt-in.
  mic.hidden = !(typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia);
  const voice = initVoice(root, {
    ...o.voice,
    strings: o.strings,
    say: o.say,
    keepAllowed: () => pending.length < MAX_FILES,
    keep(audio, duration) {
      add({ id: o.newId(), kind: 'voice', name: `${o.strings().voiceNote} ${clock(duration)}`, type: audio.type, size: audio.size, blob: audio });
      draw();
      o.changed?.();
    },
  });
  mic.addEventListener('click', () => {
    if (!voice.active()) voice.open();
  });

  return {
    take: () => {
      const out = pending.splice(0);
      draw();
      return out;
    },
    clear: () => {
      pending.length = 0;
      if (voice.active()) voice.cancel();
      draw();
    },
    count: () => pending.length,
    refresh: () => { draw(); voice.refresh(); },
    voiceActive: voice.active,
  };
}
