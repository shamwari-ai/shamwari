// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isBusy, resetBusy, setBusy, whenIdle } from '../../src/chat/busy';
import { RELOAD_GUARD_MS, RELOAD_KEY, UPDATE_CHECK_EVERY_MS, checkForUpdate, reloadOnTakeover, settled, startUpdateChecks } from '../../src/chat/update-reload';

const store = (initial: Record<string, string> = {}) => {
  const m = new Map(Object.entries(initial));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe('forced update: the page reloads once when a new worker takes over', () => {
  beforeEach(() => resetBusy());

  const make = (over: Partial<Parameters<typeof reloadOnTakeover>[1]> = {}, hadController = true) => {
    const reload = vi.fn();
    const storage = store();
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const handler = reloadOnTakeover(hadController, { reload, now: () => 1_000_000, storage, whenIdle, setTimeout: (fn, ms) => void timers.push({ fn, ms }), ...over });
    return { reload, storage, handler, timers };
  };

  it('reloads on a takeover when the page already had a worker', () => {
    const { reload, handler } = make();
    handler();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload on the very first install (the worker only claimed a page that had none)', () => {
    const { reload, handler } = make({}, false);
    handler();
    expect(reload).not.toHaveBeenCalled();
  });

  it('but a page first claimed by the first install does reload for the NEXT release (it has a worker by then)', () => {
    const { reload, handler } = make({}, false);
    handler(); // the first install claims the page
    handler(); // a later release takes over
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('an app that is only just opening moves to the new release at once, without asking', () => {
    const onReady = vi.fn();
    const { reload, handler } = make({ onReady, visible: () => true, onHidden: vi.fn(), opening: () => true });
    handler();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onReady).not.toHaveBeenCalled();
  });

  it('LOOP GUARD: it asks instead when it has only just reloaded for a release', () => {
    const onReady = vi.fn();
    const storage = store({ [RELOAD_KEY]: String(1_000_000 - 1000) });
    const { reload, handler } = make({ storage, onReady, visible: () => true, onHidden: vi.fn(), opening: () => true });
    handler();
    expect(reload).not.toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('reloads once per page even if controllerchange fires again', () => {
    const { reload, handler } = make();
    handler();
    handler();
    handler();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('LOOP GUARD: a takeover shortly after an update reload does not reload at once; it waits out the rest of the window, then reloads', () => {
    const storage = store({ [RELOAD_KEY]: String(1_000_000 - 20_000) });
    const { reload, handler, timers } = make({ storage });
    handler();
    expect(reload).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(RELOAD_GUARD_MS - 20_000);
    timers[0]!.fn();
    expect(reload).toHaveBeenCalledTimes(1); // one reload, after the window: a hotfix still arrives, a flapping worker cannot spin
  });

  it('LOOP GUARD: repeated takeovers inside the window schedule ONE reload', () => {
    const storage = store({ [RELOAD_KEY]: String(1_000_000 - 1000) });
    const { reload, handler, timers } = make({ storage });
    handler();
    handler();
    handler();
    expect(timers).toHaveLength(1);
    timers[0]!.fn();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('LOOP GUARD: a clock set back never waits longer than the guard', () => {
    const storage = store({ [RELOAD_KEY]: String(1_000_000 + 5_000_000) });
    const { handler, timers } = make({ storage });
    handler();
    expect(timers[0]!.ms).toBe(RELOAD_GUARD_MS);
  });

  it('LOOP GUARD: once the guard time has passed, the next release reloads at once', () => {
    const storage = store({ [RELOAD_KEY]: String(1_000_000 - RELOAD_GUARD_MS) });
    const { reload, handler, timers } = make({ storage });
    handler();
    expect(timers).toHaveLength(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('writes the time of the reload before reloading, so the next page load knows', () => {
    const { storage, handler, reload } = make();
    reload.mockImplementation(() => expect(storage.m.get(RELOAD_KEY)).toBe('1000000'));
    handler();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('still reloads once when storage is blocked', () => {
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    const reload = vi.fn();
    const handler = reloadOnTakeover(true, { reload, now: () => 1_000_000, storage: throwing, whenIdle, setTimeout: () => {} });
    handler();
    handler();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('NEVER MID-SEND: while a question is on its way the reload waits, and happens right after it settles', () => {
    const { reload, handler } = make();
    setBusy('send', true);
    handler();
    expect(reload).not.toHaveBeenCalled();
    setBusy('send', false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('NEVER MID-DRAFT: text in the question box holds the reload until it is sent or cleared', () => {
    const { reload, handler } = make();
    setBusy('draft', true);
    handler();
    expect(reload).not.toHaveBeenCalled();
    setBusy('draft', false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits for every reason, not just the first to clear', () => {
    const { reload, handler } = make();
    setBusy('send', true);
    setBusy('draft', true);
    handler();
    setBusy('send', false);
    expect(reload).not.toHaveBeenCalled();
    expect(isBusy()).toBe(true);
    setBusy('draft', false);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('forced update: the page asks for a newer worker', () => {
  it('checks on load, whenever the tab becomes visible again, and every hour', () => {
    const update = vi.fn(() => Promise.resolve());
    let onVisible: (() => void) | undefined;
    const doc = { visibilityState: 'hidden' as DocumentVisibilityState, addEventListener: (_: string, fn: () => void) => void (onVisible = fn) } as unknown as Document;
    const timers: Array<{ fn: () => void; ms: number }> = [];
    startUpdateChecks({ update }, { document: doc, setInterval: (fn, ms) => void timers.push({ fn, ms }) });
    expect(update).toHaveBeenCalledTimes(1); // on load
    onVisible!(); // still hidden: no check
    expect(update).toHaveBeenCalledTimes(1);
    (doc as { visibilityState: string }).visibilityState = 'visible';
    onVisible!();
    expect(update).toHaveBeenCalledTimes(2);
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(UPDATE_CHECK_EVERY_MS);
    expect(UPDATE_CHECK_EVERY_MS).toBe(120_000);
    timers[0]!.fn();
    expect(update).toHaveBeenCalledTimes(3);
  });

  it('a failed check (offline, signed out) is swallowed', async () => {
    const update = vi.fn(() => Promise.reject(new Error('offline')));
    const doc = { visibilityState: 'visible', addEventListener: () => {} } as unknown as Document;
    expect(() => startUpdateChecks({ update }, { document: doc, setInterval: () => {} })).not.toThrow();
    await Promise.resolve();
  });
});

describe('the person can see an update coming and ask for one', () => {
  beforeEach(() => resetBusy());

  it('says a new version is ready as soon as it takes over, even while a draft holds the reload back', () => {
    const reload = vi.fn();
    const onReady = vi.fn();
    const handler = reloadOnTakeover(true, { reload, now: () => 1_000_000, storage: store(), whenIdle, setTimeout: () => undefined, onReady });
    setBusy('draft', true);
    handler();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled(); // the draft is not thrown away behind the person's back
    setBusy('draft', false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('"Check for updates": latest when nothing new was found, updating when a newer worker is installing or waiting, failed offline', async () => {
    const reg = (found: 'none' | 'installing' | 'waiting', fails = false) => ({
      installing: null as unknown,
      waiting: null as unknown,
      update() {
        if (fails) return Promise.reject(new TypeError('offline'));
        if (found !== 'none') this[found] = {};
        return Promise.resolve();
      },
    });
    expect(await checkForUpdate(reg('none') as never)).toBe('latest');
    expect(await checkForUpdate(reg('installing') as never)).toBe('updating');
    expect(await checkForUpdate(reg('waiting') as never)).toBe('updating');
    expect(await checkForUpdate(reg('none', true) as never)).toBe('failed');
  });
});

describe('in view, the update waits for the person; in the background it applies by itself', () => {
  beforeEach(() => resetBusy());

  it('shows the popup and does not reload while the page is in view, then reloads when it goes to the background', () => {
    const reload = vi.fn();
    const onReady = vi.fn();
    let hidden: (() => void) | undefined;
    const handler = reloadOnTakeover(true, {
      reload, now: () => 1_000_000, storage: store(), whenIdle, setTimeout: () => undefined, onReady,
      visible: () => true,
      onHidden: (fn) => void (hidden = fn),
    });
    handler();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    hidden!();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('in the background already: reloads at once', () => {
    const reload = vi.fn();
    const handler = reloadOnTakeover(true, { reload, now: () => 1_000_000, storage: store(), whenIdle, setTimeout: () => undefined, visible: () => false, onHidden: () => undefined });
    handler();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('how an installation ended', () => {
  const worker = (state: string) => Object.assign(new EventTarget(), { state });

  it('says so when the browser threw the new worker away, and when it took over', async () => {
    for (const [end, said] of [['redundant', 'failed'], ['activated', 'active']] as const) {
      const w = worker('installing');
      const done = settled(w as never);
      w.state = 'installed';
      w.dispatchEvent(new Event('statechange'));
      w.state = end;
      w.dispatchEvent(new Event('statechange'));
      expect(await done).toBe(said);
    }
  });

  it('answers at once for one that already ended, or is no longer listed because it is in charge', async () => {
    expect(await settled(worker('redundant') as never)).toBe('failed');
    expect(await settled(null)).toBe('active');
  });
});
