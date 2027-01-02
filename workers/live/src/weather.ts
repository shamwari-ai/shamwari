import { isZimbabwe, townsIn } from './places';
import { TIME, topicOf, W } from './topic';
import type { Env, LiveAnswer, LiveItem, LiveQuestion, LiveService } from './types';

/**
 * Weather, from Mukoko Weather (mukoko-weather-api).
 *
 * Whether a question is about the weather is decided by the plain rules below, with no model. They ask for a
 * forecast or present conditions, not weather as a subject ("why does it rain", "average rainfall"). The Shona and
 * Ndebele words have not been checked by a native speaker yet.
 */

/** Enough on its own. */
const WEATHER = W(
  [
    "weather|what'?s it like outside",
    '(?:will|is|going to|gonna|does|chances? of|expect(?:ing)?)[^.?!]{0,25} (?:rain|raining|storm|storms|hail|snow)',
    // Shona: weather; it will rain; it is raining.
    'mamiriro ekunze|(?:ku|i|dzi)chanaya|(?:iri|kuri) kunaya',
    // Ndebele: it will rain; it is raining.
    'li(?:za|ya)netha|li(?:zo|zaku|ya)na',
  ].join('|'),
);
/** Enough with a time or one of our towns beside it. */
const MAYBE = W(
  [
    'forecast|temperatures?|rain(?:y|ing|fall)?|storms?|thunderstorms?|hail|frost|sunny|cloudy|windy|humid|humidity|hot|cold|warm|chilly|umbrella',
    'kunaya|kunonaya|inonaya|kunopisa|kuchapisa|kuri kupisa|kunotonhora|kuchatonhora|kuri kutonhora|tembiricha',
    'izulu|kuyatshisa|kuzatshisa|kuyaqanda|kuzaqanda|kuyabanda|kuzabanda',
  ].join('|'),
);
/** Weather as a subject, the past, or the word used for something else. */
const NOT_A_FORECAST = W(
  [
    'why|causes?|caused|explain|histor(?:y|ical)|average|climate|seasons?|insurance|essay|poem|story|song|translate|means?|meaning|definition',
    'how (?:do|does|did)(?! (?:the )?(?:weather|forecast|it look))',
    'yesterday|last (?:week|month|year|night)|(?:api|app|code|website|station|stations)',
    'under the weather|weather the|weathered|oven|fridge|fever|bake|cook|recipe|food|drink|water|tea|coffee',
    'inflation|budget|gdp|econom(?:y|ic)|sales|revenue|exchange|prices?|election|market',
  ].join('|'),
);
export function asksWeather(text: string): boolean {
  if (NOT_A_FORECAST.test(text)) return false;
  return WEATHER.test(text) || (MAYBE.test(text) && (TIME.test(text) || townsIn(text).length > 0));
}

/** The places to look up; an empty list when it is a weather question with no place; null when it is not one. */
export const weatherPlaces = (q: LiveQuestion): string[] | null => topicOf(q, asksWeather, NOT_A_FORECAST)?.places ?? null;

interface Forecast {
  attribution?: string;
  fetched_at?: string;
  location?: { lat?: number; lon?: number; name?: string | null; slug?: string };
  data?: { date?: string; description?: string; high?: number; low?: number; precipitation_probability?: number | null }[];
}

interface Current {
  time?: string;
  temperature_2m?: number;
  apparent_temperature?: number;
  relative_humidity_2m?: number;
  wind_speed_10m?: number;
  precipitation?: number;
}

const BASE = 'https://weather-api.mukoko.com/v1';
const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const deg = (n: number) => `${Math.round(n)}°C`;

/** "2026-12-29" to "Tue 29 Dec 2026". The date is the place's own, so it is formatted without any time zone. */
function day(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`))
    .replace(',', '');
}

async function currentAt(env: Env, lat: number, lon: number, signal: AbortSignal): Promise<Current | null> {
  try {
    const res = await env.WEATHER_API!.fetch(`${BASE}/weather?lat=${lat}&lon=${lon}`, { signal });
    // "fallback" is the service's seasonal estimate for when no provider answers. It is not an observation.
    if (!res.ok || res.headers.get('X-Weather-Provider') === 'fallback') {
      await res.body?.cancel();
      return null;
    }
    return ((await res.json()) as { current?: Current }).current ?? null;
  } catch {
    // The forecast alone still answers.
    return null;
  }
}

/** Present conditions get this long after the forecast is in hand; the answer does not wait for more. */
export const CURRENT_TIMEOUT_MS = 500;

interface Day {
  date: string;
  description?: string;
  high: number;
  low: number;
  precipitation_probability?: number | null;
}

/** The next seven days for a place, soonest first, or "unknown" when the service has no such place. */
export async function forecastFor(env: Env, place: string, signal: AbortSignal): Promise<{ forecast: Forecast; days: Day[] } | 'unknown'> {
  const res = await env.WEATHER_API!.fetch(`${BASE}/forecast?location=${encodeURIComponent(place)}&days=7`, { signal });
  if (res.status === 404) {
    await res.body?.cancel();
    return 'unknown';
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`weather_http_${res.status}`);
  }
  const forecast = (await res.json()) as Forecast;
  const days = (forecast.data ?? []).filter((d): d is Day => /^\d{4}-\d\d-\d\d$/.test(d.date ?? '') && num(d.high) && num(d.low));
  if (!days.length) throw new Error('weather_empty');
  return { forecast, days };
}

/** "Tue 29 Dec 2026: Light rain, 17°C to 27°C, 60% chance of rain." */
export function dayLine(d: Day): string {
  const rain = num(d.precipitation_probability) ? `, ${Math.round(d.precipitation_probability)}% chance of rain` : '';
  return `${day(d.date)}: ${d.description ?? 'Forecast'}, ${deg(d.low)} to ${deg(d.high)}${rain}.`;
}

/** The forecast as a source: its page, and the credit its licence asks for on the last line. */
export const asItem = (f: Forecast, place: string, lines: string[]): LiveItem => ({
  service: 'weather',
  title: `Weather in ${f.location?.name || place}`,
  content: [...lines, f.attribution ?? 'Weather data by Open-Meteo.com (CC BY 4.0).'].join('\n'),
  authority: 'Mukoko Weather',
  url: `https://weather.mukoko.com/${encodeURIComponent(f.location?.slug ?? '')}`,
});

async function lookUp(env: Env, place: string, signal: AbortSignal): Promise<LiveItem | 'unknown'> {
  const got = await forecastFor(env, place, signal);
  if (got === 'unknown') return got;
  const { forecast: f, days } = got;
  const { lat, lon } = f.location ?? {};
  const now =
    num(lat) && num(lon) ? await currentAt(env, lat, lon, AbortSignal.any([signal, AbortSignal.timeout(CURRENT_TIMEOUT_MS)])) : null;
  const lines: string[] = [];
  const localTime = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/.exec(now?.time ?? '');
  if (now && num(now.temperature_2m)) {
    const bits = [deg(now.temperature_2m)];
    if (num(now.apparent_temperature)) bits.push(`feels like ${deg(now.apparent_temperature)}`);
    if (num(now.precipitation)) bits.push(now.precipitation > 0 ? `${now.precipitation} mm of rain` : 'no rain');
    if (num(now.relative_humidity_2m)) bits.push(`humidity ${Math.round(now.relative_humidity_2m)}%`);
    if (num(now.wind_speed_10m)) bits.push(`wind ${Math.round(now.wind_speed_10m)} km/h`);
    lines.push(`Now${localTime ? ` (${localTime[2]} local time)` : ''}: ${bits.join(', ')}.`);
  }
  // The service's first day is the place's own today, unless the reading's local date says a kept copy is a day old.
  const today = localTime?.[1] ?? days[0]!.date;
  const from = days.filter((d) => d.date >= today);
  if (!from.length) throw new Error('weather_stale');
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  for (const d of from) {
    const label = d.date === today ? 'Today, ' : d.date === tomorrow ? 'Tomorrow, ' : '';
    lines.push(`${label}${dayLine(d)}`);
  }
  return asItem(f, place, lines);
}

export const ASK_WHICH_TOWN =
  'This is a weather question with no town in it. Ask the person which town they mean. Do not guess the weather.';

export const weather: LiveService = {
  name: 'weather',
  timeoutMs: 1500,
  unavailable:
    'The weather service did not answer just now. Say the weather cannot be checked at the moment and that it is at https://weather.mukoko.com. Do not guess the weather.',
  plan(q) {
    const places = weatherPlaces(q);
    if (!places) return null;
    const named = places.filter((p) => !isZimbabwe(p));
    if (!named.length) return async () => ({ items: [], notes: [ASK_WHICH_TOWN] });
    return async (env, signal): Promise<LiveAnswer> => {
      const got = await Promise.allSettled(named.map((p) => lookUp(env, p, signal)));
      const items: LiveItem[] = [];
      const notes: string[] = [];
      got.forEach((g, i) => {
        if (g.status === 'rejected') notes.push(weather.unavailable);
        else if (g.value === 'unknown')
          notes.push(`There is no forecast for a place called "${named[i]}". Say so and ask for the nearest town. Do not guess the weather.`);
        else items.push(g.value);
      });
      const failed = got.find((g) => g.status === 'rejected');
      if (failed) console.warn('live service failed', 'weather', failed.reason instanceof Error ? failed.reason.message : 'error');
      return { items, notes: [...new Set(notes)] };
    };
  },
};
