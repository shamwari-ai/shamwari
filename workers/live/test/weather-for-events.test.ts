import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { events } from '../src/events';
import { answer } from '../src/index';
import type { Env } from '../src/types';
import { ASK_WHICH_TOWN } from '../src/weather';
import { MENTION_THE_WEATHER, weatherForEvents } from '../src/weather-for-events';

// Tuesday 29 December 2026, 10:00 in Harare.
const NOW = Date.parse('2026-12-29T08:00:00Z');
beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const market = {
  slug: 'craft-market-1',
  name: 'Saturday craft market',
  startDate: '2027-01-02T07:00:00.000Z',
  location: { name: 'The green', timezone: 'Africa/Harare', address: { addressLocality: 'Harare' } },
};
const week = ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'];
const forecast = (place: string) =>
  Response.json({
    attribution: 'Weather data by Open-Meteo.com (CC BY 4.0).',
    location: { lat: -17.8, lon: 31, name: place, slug: place.toLowerCase() },
    data: week.map((date, i) => ({ date, description: i === 4 ? 'Thunderstorm' : 'Mainly clear', high: 27, low: 17, precipitation_probability: i === 4 ? 80 : 5 })),
  });

function env(over: { events?: () => Response | Promise<Response>; weather?: (u: URL) => Response | Promise<Response> } = {}) {
  const asked: URL[] = [];
  const e = {
    EVENTS_GATEWAY: { fetch: async () => (over.events ?? (() => Response.json({ events: [market] })))() },
    WEATHER_API: {
      fetch: async (url: string) => {
        const u = new URL(url);
        asked.push(u);
        return (over.weather ?? ((w: URL) => forecast(w.searchParams.get('location') ?? '')))(u);
      },
    },
  } as unknown as Env;
  return { e, asked };
}

describe('the weather comes with what is on', () => {
  it('adds the forecast for the day and town asked about, as a source of its own', async () => {
    const { e, asked } = env();
    const a = await answer({ question: "What's on in Harare on Saturday?" }, e);
    expect(a.items.map((i) => i.authority)).toEqual(['Mukoko Events', 'Mukoko Weather']);
    expect(a.items[1]).toMatchObject({ service: 'weather', title: 'Weather in Harare', url: 'https://weather.mukoko.com/harare' });
    expect(a.items[1]!.content).toBe(
      'Sat 2 Jan 2027: Thunderstorm, 17°C to 27°C, 80% chance of rain.\nWeather data by Open-Meteo.com (CC BY 4.0).',
    );
    expect(a.notes).toEqual([MENTION_THE_WEATHER]);
    // The town's name and nothing else, and no second call for the weather now.
    expect(asked).toHaveLength(1);
    expect(Object.fromEntries(asked[0]!.searchParams)).toEqual({ location: 'Harare', days: '7' });
  });

  it('covers every day of a weekend, for both towns', async () => {
    const { e } = env();
    const a = await answer({ question: 'any events in Harare or Bulawayo this weekend?' }, e);
    const weather = a.items.filter((i) => i.service === 'weather');
    expect(weather.map((i) => i.title)).toEqual(['Weather in Harare', 'Weather in Bulawayo']);
    for (const i of weather) expect(i.content.match(/Jan 2027/g)).toHaveLength(3);
  });

  it('follows the town and the day over a follow-up', async () => {
    const { e } = env();
    const a = await answer({ question: 'What about Gweru?', previous: "What's on in Harare on Saturday?" }, e);
    expect(a.items.find((i) => i.service === 'weather')?.title).toBe('Weather in Gweru');
  });
});

describe('it stays out of the way', () => {
  it.each([
    ['no town', "What's on this weekend?"],
    ['only the country', 'events in Zimbabwe tomorrow'],
    ['no time', 'events in Harare'],
    ['not about events', 'How do I register a company in Harare tomorrow?'],
  ])('asks nothing with %s', (_, question) => expect(weatherForEvents.plan({ question })).toBeNull());

  it('asks nothing for days past the forecast', () => {
    expect(weatherForEvents.plan({ question: 'events in Harare next weekend' })).toBeNull();
  });

  it('leaves a question about both to the weather service, and adds no second copy', async () => {
    const question = 'Will it rain at the events in Harare on Saturday?';
    expect(weatherForEvents.plan({ question })).toBeNull();
    const a = await answer({ question }, env().e);
    expect(a.items.filter((i) => i.service === 'weather')).toHaveLength(1);
    expect(a.notes).not.toContain(ASK_WHICH_TOWN);
  });

  it.each([
    ['is down', () => new Response('no', { status: 503 })],
    ['does not know the town', () => new Response('{}', { status: 404 })],
    ['answers nonsense', () => Response.json({ data: [] })],
  ])('gives the events alone when Weather %s', async (_, weather) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = await answer({ question: "What's on in Harare on Saturday?" }, env({ weather }).e);
    expect(a.items.map((i) => i.service)).toEqual(['events']);
    expect(a.notes).toEqual([]);
  });

  it('waits less for the forecast than for the events, and says nothing when it is late', () => {
    expect(weatherForEvents.timeoutMs).toBeLessThan(events.timeoutMs);
    expect(weatherForEvents.unavailable).toBe('');
  });

  it('says nothing about the weather when nothing is on', async () => {
    const a = await answer({ question: "What's on in Harare on Saturday?" }, env({ events: () => Response.json({ events: [] }) }).e);
    expect(a.items).toEqual([]);
    expect(a.notes).toHaveLength(1);
    expect(a.notes[0]).toContain('lists nothing in Harare');
  });
});
