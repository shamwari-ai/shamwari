import css from './usage.css?inline';
import { h, resetTime } from './render';
import type { Language, UsageWindow } from './types';

/**
 * "Your usage": what a signed-in person has used of their plan, what is left and when each
 * limit starts again (gateway `GET /v1/usage`, docs/usage-limits.md). Fetched on first use, so
 * its words and its styles live here and not in strings.ts and chat.css.
 */
export interface UsageHost {
  apiBase: string;
  ensureKey(): Promise<string | null>;
  online(): boolean;
  lang: Language;
}

interface UsageWindowReport {
  window: UsageWindow;
  used: number;
  limit: number;
  resets_at: string | null;
}
export interface UsageReport {
  /** Null when the gateway cannot tell yet: the amounts are then Free's and stop no one. */
  plan: string | null;
  windows: UsageWindowReport[];
  models: { model: string; answers: number; tokens: number }[];
}

/** What a full answer with sources takes, question and all: measured, and only used to say "about". */
const TOKENS_PER_ANSWER = 4_000;
const TIMEOUT_MS = 15_000;

// Shona and Ndebele are drafts, like the rest of the app's (strings.ts `needsNativeReview`).
const WORDS = {
  en: {
    plan: 'Your plan',
    planUnknown: 'These are the amounts in the Free plan. Plus and Pro include more. Nothing stops yet if you go past them.',
    limits: 'What you have left',
    windows: { seven_hours: 'These 7 hours', week: 'This week', month: 'This month' },
    used: 'used',
    left: (n: string) => `About ${n} full answers left`,
    none: 'Nothing left for now',
    resets: 'Starts again',
    unopened: 'Starts with your next question',
    models: 'This month, by model',
    noModels: 'No answers yet this month.',
    answers: 'Answers',
    note: 'Long questions and long answers use more. Weeks start on Monday and months on the 1st, at midnight in Harare. We count amounts only, never what you asked.',
    loading: 'Getting your usage…',
    offline: 'You are offline, so your usage cannot be shown. Your limits have not changed.',
    signIn: 'Sign in with Mukoko to see your usage.',
    failed: 'Your usage could not be read just now. You can keep asking.',
    retry: 'Try again',
  },
  sn: {
    plan: 'Chirongwa chenyu',
    planUnknown: 'Uhu ndihwo huwandu hwechirongwa cheFree. Plus nePro zvine hwakawanda. Hapana chinomira parizvino kana mapfuura.',
    limits: 'Zvasara',
    windows: { seven_hours: 'Maawa 7 aya', week: 'Vhiki rino', month: 'Mwedzi uno' },
    used: 'zvashandiswa',
    left: (n: string) => `Kwasara mhinduro dzakazara dzinenge ${n}`,
    none: 'Hapana chasara parizvino',
    resets: 'Uchatanga zvakare',
    unopened: 'Unotanga nemubvunzo wenyu unotevera',
    models: 'Mwedzi uno, nemodel',
    noModels: 'Hapana mhinduro mwedzi uno.',
    answers: 'Mhinduro',
    note: 'Mibvunzo nemhinduro refu zvinoshandisa zvakawanda. Vhiki rinotanga neMuvhuro, mwedzi nemusi wa1, pakati peusiku muHarare. Tinoverenga huwandu chete, kwete zvamabvunza.',
    loading: 'Tiri kutora mashandisiro enyu…',
    offline: 'Hamuna internet, saka mashandisiro enyu haagoni kuratidzwa. Miganhu yenyu haina kuchinja.',
    signIn: 'Pindai neMukoko kuti muone mashandisiro enyu.',
    failed: 'Mashandisiro enyu haana kukwanisa kuverengwa parizvino. Munogona kuramba muchibvunza.',
    retry: 'Edza zvakare',
  },
  nd: {
    plan: 'Uhlelo lwakho',
    planUnknown: 'La ngamanani ohlelo lweFree. I-Plus lePro zilokunengi. Akulalutho olumayo okwamanje nxa usudlulile.',
    limits: 'Okuseleyo',
    windows: { seven_hours: 'Lawa mahola angu-7', week: 'Leli viki', month: 'Le nyanga' },
    used: 'kusetshenzisiwe',
    left: (n: string) => `Kusele izimpendulo ezigcweleyo ezingaba ngu-${n}`,
    none: 'Akuselalutho okwamanje',
    resets: 'Uzaqala futhi',
    unopened: 'Uqala ngombuzo wakho olandelayo',
    models: 'Le nyanga, nge-model',
    noModels: 'Azikho izimpendulo kule nyanga.',
    answers: 'Izimpendulo',
    note: 'Imibuzo lezimpendulo ezinde kusebenzisa okunengi. Iviki liqala ngoMvulo, inyanga ngomhlaka-1, phakathi kobusuku eHarare. Sibala inani kuphela, hatshi okubuzileyo.',
    loading: 'Sithatha ukusetshenziswa kwakho…',
    offline: 'Awukho ku-internet, ngakho ukusetshenziswa kwakho akutshengiswa. Imikhawulo yakho kayitshintshanga.',
    signIn: 'Ngena ngeMukoko ukuze ubone ukusetshenziswa kwakho.',
    failed: 'Ukusetshenziswa kwakho akufundekanga khathesi. Ungaqhubeka ubuza.',
    retry: 'Zama futhi',
  },
} satisfies Record<Language, unknown>;

const WINDOWS: readonly string[] = ['seven_hours', 'week', 'month'];
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The gateway's report, or null if it is not one: a half-read limit is worse than none. */
export function parseUsage(body: unknown): UsageReport | null {
  const b = body as Partial<UsageReport> | null;
  if (!b || (b.plan !== null && typeof b.plan !== 'string') || !Array.isArray(b.windows) || !Array.isArray(b.models)) return null;
  const good =
    b.windows.length > 0 &&
    b.windows.every(
      (w) =>
        WINDOWS.includes(w?.window) && amount(w.used) && amount(w.limit) && w.limit > 0 &&
        (w.resets_at === null || Number.isFinite(Date.parse(w.resets_at))),
    ) &&
    b.models.every((m) => typeof m?.model === 'string' && amount(m.answers));
  return good ? (b as UsageReport) : null;
}

/** Rounded down, so it never reads as used up while something is left, nor promises an answer there is no room for. */
export const percentUsed = (w: { used: number; limit: number }): number => Math.min(100, Math.floor((w.used / w.limit) * 100));
export const answersLeft = (w: { used: number; limit: number }): number =>
  Math.max(0, Math.floor((w.limit - w.used) / TOKENS_PER_ANSWER));

/** "@cf/zai-org/glm-5.3" is an address; "glm-5.3" is the name. */
export const modelName = (id: string): string => id.slice(id.lastIndexOf('/') + 1) || id;

const planName = (plan: string): string => `Mukoko ${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;

let sheet: CSSStyleSheet | null = null;
function addStyles(): void {
  if (sheet) return;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

type Fetched = { ok: true; report: UsageReport } | { ok: false; why: 'offline' | 'signIn' | 'failed' };

async function load(host: UsageHost): Promise<Fetched> {
  if (!host.online()) return { ok: false, why: 'offline' };
  try {
    const key = await host.ensureKey();
    if (!key) return { ok: false, why: 'signIn' };
    const res = await fetch(`${host.apiBase.replace(/\/+$/, '')}/v1/usage`, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // 404: signed in with a key and not as a person, so there is no plan to show.
    if (res.status === 401 || res.status === 404) return { ok: false, why: 'signIn' };
    const report = res.ok ? parseUsage(await res.json()) : null;
    return report ? { ok: true, report } : { ok: false, why: 'failed' };
  } catch {
    return { ok: false, why: 'failed' };
  }
}

const group = (title: string, ...rows: HTMLElement[]): HTMLElement =>
  h(
    'section',
    { 'data-slot': 'mzizi-settings-group', 'aria-label': title },
    h('h2', { 'data-slot': 'settings-group-title' }, title),
    h('div', { 'data-slot': 'settings-group-card', 'data-rows': '' }, ...rows),
  );
const row = (...children: (HTMLElement | null)[]): HTMLElement =>
  h('div', { 'data-slot': 'mzizi-settings-row' }, h('div', { class: 'usage-row' }, ...children));

function view(r: UsageReport, lang: Language): HTMLElement[] {
  const t = WORDS[lang];
  const number = new Intl.NumberFormat(lang);
  const limits = r.windows.map((w) => {
    const pct = percentUsed(w);
    const left = w.used >= w.limit ? (r.plan ? t.none : '') : t.left(number.format(answersLeft(w)));
    return row(
      h('p', { class: 'usage-line' }, h('span', {}, t.windows[w.window]), h('span', {}, `${pct}% ${t.used}`)),
      h('progress', { class: 'usage-bar', max: '100', value: String(pct), 'aria-label': `${t.windows[w.window]}, ${t.used}` }),
      h(
        'p',
        { class: 'usage-line usage-meta' },
        h('span', {}, left),
        h('span', {}, w.resets_at ? `${t.resets} ${resetTime(w.resets_at, lang)}` : t.unopened),
      ),
    );
  });
  const models = r.models.map((m) =>
    row(h('p', { class: 'usage-line' }, h('span', {}, modelName(m.model)), h('span', {}, `${t.answers}: ${number.format(m.answers)}`))),
  );
  return [
    r.plan ? h('p', { class: 'usage-plan' }, `${t.plan}: ${planName(r.plan)}`) : h('p', {}, t.planUnknown),
    group(t.limits, ...limits),
    group(t.models, ...(models.length ? models : [row(h('p', {}, t.noModels))])),
    h('p', { class: 'usage-meta' }, t.note),
  ];
}

/** Which call last drew into an element, so a slow answer never overwrites a newer one. */
const latest = new WeakMap<HTMLElement, symbol>();

/** Draws the page into `el`, which is cleared first. Called each time the page is shown. */
export async function showUsage(el: HTMLElement, host: UsageHost): Promise<void> {
  const turn = Symbol();
  latest.set(el, turn);
  addStyles();
  const t = WORDS[host.lang];
  const box = h('div', { class: 'usage' }, h('p', { role: 'status' }, t.loading));
  el.replaceChildren(box);
  const got = await load(host);
  if (latest.get(el) !== turn) return;
  if (got.ok) {
    box.replaceChildren(...view(got.report, host.lang));
    return;
  }
  box.replaceChildren(h('p', { role: 'status' }, t[got.why]));
  if (got.why !== 'signIn') {
    const again = h('button', { type: 'button', class: 'btn' }, t.retry);
    again.addEventListener('click', () => void showUsage(el, host));
    box.append(again);
  }
}
