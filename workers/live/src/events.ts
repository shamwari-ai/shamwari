import { asWritten, isZimbabwe } from './places';
import { topicOf, W } from './topic';
import type { Env, LiveQuestion, LiveService } from './types';
import { line } from './untrusted';

/**
 * What's on, from Mukoko Events: the same public list its own site shows, read without a sign-in.
 *
 * Hosts write their own listings, so only short fields are used (name, venue, town, date, host) and each is cut to
 * one line. The description never reaches the model.
 */

const EVENTS = W(
  [
    "what'?s on|whats on|things to do|what to do (?:in|this|today|tonight|tomorrow)",
    '(?:any|upcoming|find|show me|which|what|list) (?:[\\p{L}-]+ )?(?:events?|concerts?|gigs?|festivals?|parties|exhibitions?|fireworks)',
    '(?:events?|concerts?|gigs?|festivals?|parties|exhibitions?|fireworks) (?:in|near|around|at|on|this|today|tonight|tomorrow|for)',
    // Shona and Ndebele: events. Not checked by a native speaker yet.
    'zviitiko|mitambo|imicimbi',
  ].join('|'),
);
/** Hosting, the past, news, or the word used for something else. */
const NOT_WHATS_ON = W(
  [
    'create|creating|host|hosting|organi[sz]e|organi[sz]ing|promote|sell|manage|plan (?:a|an|my)|budget|sponsor',
    'why|how (?:do|does|did|to|many)|histor(?:y|ical)|current events|past|yesterday|last (?:week|month|year|night)|happened|led to',
    'essay|poem|story|write|draft|email|translate|means?|meaning|definition|law|act|tax|licen[cs]e|permit',
    'code|javascript|typescript|python|react|api|app|website|political part(?:y|ies)|opposition parties|third parties',
  ].join('|'),
);

export function asksEvents(text: string): boolean {
  return EVENTS.test(text) && !NOT_WHATS_ON.test(text);
}

const KINDS: [RegExp, string][] = [
  [W('concerts?|gigs?|music|live bands?'), 'music'],
  [W('comedy|stand-?up'), 'comedy-humour'],
  [W('sports?|matches|races?|marathons?'), 'other-sports'],
  [W('business|networking'), 'business'],
  [W('tech|technology'), 'technology'],
  [W('church|gospel|faith'), 'faith'],
];

const DAY = 86_400_000;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** Zimbabwe keeps UTC+2 all year. */
export const HARARE = 2 * 3_600_000;

/** The time the question names, as [from, to) in ms; null when it names none. Days are Zimbabwe's. */
export function windowOf(text: string, now: number): [number, number] | null {
  const local = now + HARARE;
  const midnight = local - (local % DAY) - HARARE;
  const weekday = new Date(local).getUTCDay();
  const at = (from: number, days: number): [number, number] => [midnight + from * DAY, midnight + (from + days) * DAY];
  if (W("new year'?s? eve").test(text)) {
    const eve = Date.UTC(new Date(local).getUTCFullYear(), 11, 31) - HARARE;
    return [eve, eve + 2 * DAY];
  }
  if (W('today|tonight|now|nhasi|manheru|lamuhla|namuhla').test(text)) return at(0, 1);
  if (W('tomorrow|mangwana|kusasa').test(text)) return at(1, 1);
  // Monday starts the week. "Next" from Sunday is the day after.
  const toMonday = (8 - weekday) % 7 || 7;
  const next = W('next (?:week|weekend)').test(text);
  if (W('weekend').test(text)) {
    // Friday evening counts: Friday to Sunday.
    const friday = toMonday - 3 + (next ? 7 : 0);
    return friday < 0 ? at(0, toMonday) : at(friday, 3);
  }
  if (next) return at(toMonday, 7);
  if (W('this week|vhiki rino|svondo rino').test(text)) return at(0, toMonday);
  const named = WEEKDAYS.findIndex((d) => W(d).test(text));
  return named < 0 ? null : at((named - weekday + 7) % 7, 1);
}

interface Listed {
  slug?: string;
  name?: string;
  startDate?: string;
  endDate?: string;
  eventStatus?: string;
  isAccessibleForFree?: boolean;
  location?: { name?: string; timezone?: string; address?: { addressLocality?: string } };
  mukoko?: { timeTba?: boolean; locationTba?: boolean };
  host?: { name?: string };
}

function when(e: Listed): string {
  const show = (options: Intl.DateTimeFormatOptions, date: string) => {
    try {
      return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: e.location?.timezone || 'Africa/Harare' }).format(new Date(date));
    } catch {
      return new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'Africa/Harare' }).format(new Date(date));
    }
  };
  const day: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
  const start = show(day, e.startDate!).replace(',', '');
  const time = e.mukoko?.timeTba ? 'time not announced' : show({ hour: '2-digit', minute: '2-digit' }, e.startDate!);
  // A run of days, not a night that ends after midnight.
  const long = e.endDate && Date.parse(e.endDate) - Date.parse(e.startDate!) > DAY;
  return `${start}, ${time}${long ? `, until ${show(day, e.endDate!).replace(',', '')}` : ''}`;
}

/** What an events question is about, and null when it isn't one. */
export const eventsTopic = (q: LiveQuestion) => topicOf(q, asksEvents, NOT_WHATS_ON);

/** The towns an events question names. Empty when it names none, or only the country. */
export const eventTowns = (places: string[]) => places.filter((p) => !isZimbabwe(p)).map(asWritten);

export const MAX_EVENTS = 6;
/** With no town named: Zimbabwe's towns with the most listings. The whole list is too slow to read and sort. */
const DEFAULT_TOWNS = ['Harare', 'Bulawayo', 'Victoria Falls'];

async function listed(env: Env, city: string, range: [number, number] | null, kind: string | undefined, signal: AbortSignal): Promise<Listed[]> {
  const q = new URLSearchParams({ city, limit: String(MAX_EVENTS) });
  if (range) {
    q.set('from', new Date(range[0]).toISOString());
    q.set('to', new Date(range[1]).toISOString());
  }
  if (kind) q.set('category', kind);
  const res = await env.EVENTS_GATEWAY!.fetch(`https://mukoko-events-gateway/v1/events/discover?${q}`, { signal });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`events_http_${res.status}`);
  }
  const body = (await res.json()) as { events?: Listed[] };
  if (!Array.isArray(body.events)) throw new Error('events_shape');
  return body.events.filter(
    (e) => line(e?.name) && /^[\w-]+$/.test(e.slug ?? '') && !Number.isNaN(Date.parse(e.startDate ?? '')) && !/Cancelled/i.test(e.eventStatus ?? ''),
  );
}

export const events: LiveService = {
  name: 'events',
  timeoutMs: 1500,
  unavailable:
    "Mukoko Events did not answer just now. Say the events list can't be checked at the moment and that it is at https://events.mukoko.com. Do not name any event.",
  plan(q) {
    const topic = eventsTopic(q);
    if (!topic) return null;
    const named = eventTowns(topic.places);
    const towns = named.length ? named : DEFAULT_TOWNS;
    const range = windowOf(topic.when, Date.now());
    const kind = KINDS.find(([r]) => r.test(topic.subject))?.[1];
    return async (env, signal) => {
      const lists = await Promise.all(towns.map((t) => listed(env, t, range, kind, signal)));
      const found = lists
        .flat()
        .sort((a, b) => Date.parse(a.startDate!) - Date.parse(b.startDate!))
        .slice(0, MAX_EVENTS);
      const where = new Intl.ListFormat('en-GB').format(towns);
      if (!found.length) {
        return {
          items: [],
          notes: [
            `Mukoko Events lists nothing in ${line(where, 130)} for what was asked. Say so, say there may be events it doesn't list, and link https://events.mukoko.com. Do not name any event.`,
          ],
        };
      }
      const content = found.map((e) => {
        const venue = e.mukoko?.locationTba ? 'venue not announced' : line(e.location?.name);
        const bits = [when(e), venue, line(e.location?.address?.addressLocality, 60), e.isAccessibleForFree ? 'free' : '', e.host?.name ? `by ${line(e.host.name, 80)}` : ''];
        return `- ${line(e.name)}: ${bits.filter(Boolean).join(', ')}. https://events.mukoko.com/events/${e.slug}`;
      });
      return {
        items: [
          {
            service: 'events',
            title: `Events in ${line(where, 130)}`,
            content: ['Listings written by event hosts. Dates and times are local to each event.', ...content].join('\n'),
            authority: 'Mukoko Events',
            url: 'https://events.mukoko.com',
          },
        ],
        notes: [],
      };
    };
  },
};
