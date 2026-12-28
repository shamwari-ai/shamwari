/**
 * What the Devices page says about a browser that is signed in, worked out from its user agent: the browser, the system
 * and whether it is a phone. The user agent itself is never sent to the page, and an IP address is never read
 * (the same rule, and the same words, as Mukoko Weather's list of devices).
 */
export interface Device {
  /** The session's id: a handle for "sign this one out". It opens nothing. */
  id: string;
  browser: string | null;
  os: string | null;
  form: 'phone' | 'tablet' | 'desktop';
  /** The session that is asking. */
  current: boolean;
  /** When it last renewed its sign-in, ISO 8601. */
  lastActiveAt: string;
}

/** The parts of a WorkOS session this reads. */
export interface SignedInSession {
  id: string;
  userAgent: string | null;
  updatedAt: string;
}

const first = (ua: string, names: readonly (readonly [RegExp, string])[]): string | null => names.find(([re]) => re.test(ua))?.[1] ?? null;

// The order matters: Android also says Linux, and most browsers also say Chrome or Safari.
const SYSTEMS = [[/iPhone|iPad|iPod/i, 'iOS'], [/Android/i, 'Android'], [/CrOS/i, 'Chrome OS'], [/Windows/i, 'Windows'], [/Macintosh|Mac OS X/i, 'macOS'], [/Linux|X11/i, 'Linux']] as const;
const BROWSERS = [
  [/EdgA?\/|EdgiOS\//, 'Edge'], [/OPR\/|OPiOS\//, 'Opera'], [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'], [/Chrome\/|CriOS\//, 'Chrome'], [/Version\/.*Safari\//, 'Safari'],
] as const;

export function describe(session: SignedInSession, currentId: string): Device {
  const ua = (session.userAgent ?? '').slice(0, 512);
  const os = first(ua, SYSTEMS);
  const form = /iPad|Tablet/i.test(ua) ? 'tablet' : /iPhone|iPod/i.test(ua) ? 'phone' : os === 'Android' ? (/Mobile/i.test(ua) ? 'phone' : 'tablet') : 'desktop';
  return { id: session.id, browser: first(ua, BROWSERS), os, form, current: session.id === currentId, lastActiveAt: session.updatedAt };
}

/** This one first, then the most recently used. */
export const devicesOf = (sessions: readonly SignedInSession[], currentId: string): Device[] =>
  sessions.map((s) => describe(s, currentId)).sort((a, b) => Number(b.current) - Number(a.current) || b.lastActiveAt.localeCompare(a.lastActiveAt));
