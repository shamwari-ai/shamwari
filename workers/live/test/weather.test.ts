import { describe, expect, it, vi } from 'vitest';
import worker, { answer } from '../src/index';
import { placesIn } from '../src/places';
import type { Env, LiveAnswer, LiveService } from '../src/types';
import { ASK_WHICH_TOWN, weather, weatherPlaces } from '../src/weather';

const places = (question: string, previous?: string) => weatherPlaces({ question, ...(previous ? { previous } : {}) });

describe('which questions are about the weather, and where', () => {
  it.each([
    ["What's the weather in Harare tomorrow?", ['Harare']],
    ['will it rain in bulawayo this weekend', ['Bulawayo']],
    ['Harare weather', ['Harare']],
    ['Nairobi weather tomorrow', ['Nairobi']],
    ['how hot is Kariba', ['Kariba']],
    ['Is it going to rain in Vic Falls on Saturday?', ['Victoria Falls']],
    ['Weather for Cape Town this week', ['Cape Town']],
    ['weather in Lower Gweru', ['Lower Gweru']],
    ['Is it hotter in Harare or Bulawayo? What is the weather', ['Harare', 'Bulawayo']],
    ['How does the weather look in Gweru?', ['Gweru']],
    ['Mamiriro ekunze muHarare nhasi', ['Harare']],
    ['kuchanaya here mangwana kuMutare', ['Mutare']],
    ['mvura ichanaya here pamasvingo', ['Masvingo']],
    ['Izulu koBulawayo kusasa', ['Bulawayo']],
    ['Lizanetha yini eGweru', ['Gweru']],
    ['weather in Zimbabwe', ['Zimbabwe']],
  ])('%s', (q, want) => expect(places(q)).toEqual(want));

  it.each(['Will it rain tomorrow?', "What's the weather like today", 'is it cold outside', 'check weather', 'weather for the weekend', 'weather near me'])(
    'no place named: %s',
    (q) => expect(places(q)).toEqual([]),
  );

  it.each([
    'Why does it rain in summer?',
    'What is the average rainfall in Harare?',
    'When does the rainy season start in Zimbabwe?',
    'inflation forecast for Zimbabwe this week',
    'I feel under the weather today',
    'What oven temperature for bread now?',
    'Build me a weather app',
    'What was the weather in Harare yesterday',
    'How do I register a company in Harare?',
    'hot chips price in Harare today',
    'Tell me about Harare',
    'izulu',
    `weather ${'x '.repeat(200)}`,
  ])('not a forecast question: %s', (q) => expect(places(q)).toBeNull());

  it('keeps the place across a follow-up', () => {
    const before = 'Will it rain in Mutare today?';
    expect(places('and tomorrow?', before)).toEqual(['Mutare']);
    expect(places('What about Gweru?', before)).toEqual(['Gweru']);
    expect(places('will it be hot on Sunday', before)).toEqual(['Mutare']);
    expect(places('Thanks', before)).toBeNull();
    expect(places('What about company tax?', 'How do I register a company?')).toBeNull();
    expect(places('How do I register a company?', before)).toBeNull();
  });

  it('takes a town given on its own after being asked which one', () => {
    expect(places('Harare', 'Will it rain tomorrow?')).toEqual(['Harare']);
    expect(places('Lusaka.', 'Will it rain tomorrow?')).toEqual(['Lusaka']);
    expect(places('Thank you', 'Will it rain tomorrow?')).toBeNull();
  });

  it('does not read the start of a town as a prefix', () => {
    expect(placesIn('weather mutare')).toEqual(['Mutare']);
    expect(placesIn('kuLondon kuchanaya here')).toEqual(['London']);
  });
});

const forecast = {
  attribution: 'Weather data by Open-Meteo.com (CC BY 4.0).',
  data: [
    { date: '2026-12-29', description: 'Light drizzle', high: 23.3, low: 17, precipitation_probability: 48 },
    { date: '2026-12-30', description: 'Mainly clear', high: 31.4, low: 19.9, precipitation_probability: null },
  ],
  fetched_at: '2026-12-28T23:45:11Z',
  location: { lat: -17.83, lon: 31.05, name: 'Harare', slug: 'harare' },
};
const current = { time: '2026-12-29T01:45', temperature_2m: 19.8, apparent_temperature: 20.3, relative_humidity_2m: 85, wind_speed_10m: 13.7, precipitation: 0 };

function env(on: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const calls: string[] = [];
  const e = {
    WEATHER_API: {
      fetch: async (url: string, init?: RequestInit) => {
        calls.push(url);
        return on(new URL(url), init);
      },
    },
  } as unknown as Env;
  return { e, calls };
}
const good = (u: URL) =>
  u.pathname === '/v1/forecast' ? Response.json(forecast) : Response.json({ current }, { headers: { 'X-Weather-Provider': 'open-meteo:blend' } });
const ask = (question: string, e: Env, previous?: string) => answer({ question, ...(previous ? { previous } : {}) }, e);

describe('the answer', () => {
  it('gives now, today and tomorrow with a link and the attribution', async () => {
    const { e } = env(good);
    const a = await ask('weather in Harare', e);
    expect(a.notes).toEqual([]);
    expect(a.items).toEqual([
      {
        service: 'weather',
        title: 'Weather in Harare',
        authority: 'Mukoko Weather',
        url: 'https://weather.mukoko.com/harare',
        content: [
          'Now (01:45 local time): 20°C, feels like 20°C, no rain, humidity 85%, wind 14 km/h.',
          'Today, Tue 29 Dec 2026: Light drizzle, 17°C to 23°C, 48% chance of rain.',
          'Tomorrow, Wed 30 Dec 2026: Mainly clear, 20°C to 31°C.',
          'Weather data by Open-Meteo.com (CC BY 4.0).',
        ].join('\n'),
      },
    ]);
  });

  it('makes no call for any other question', async () => {
    const { e, calls } = env(good);
    expect(await ask('How do I register a company in Harare?', e)).toEqual({ items: [], notes: [] });
    expect(calls).toEqual([]);
  });

  it('asks which town, without a call, when there is none or only the country', async () => {
    const { e, calls } = env(good);
    for (const q of ['Will it rain tomorrow?', 'weather in Zimbabwe']) expect((await ask(q, e)).notes).toEqual([ASK_WHICH_TOWN]);
    expect(calls).toEqual([]);
  });

  it('sends the place and nothing else from the question', async () => {
    const { e, calls } = env(good);
    await ask('Tendai is getting married, will it rain in Harare on Saturday?', e);
    expect(calls[0]).toBe('https://weather-api.mukoko.com/v1/forecast?location=Harare&days=7');
    expect(calls.join()).not.toContain('Tendai');
  });

  it('leaves out a seasonal estimate and a failed reading', async () => {
    for (const now of [Response.json({ current }, { headers: { 'X-Weather-Provider': 'fallback' } }), new Response('no', { status: 503 })]) {
      const { e } = env((u) => (u.pathname === '/v1/forecast' ? Response.json(forecast) : now));
      const a = await ask('weather in Harare', e);
      expect(a.items[0]!.content).not.toContain('Now');
      expect(a.items[0]!.content).toContain('Today, Tue 29 Dec 2026');
    }
  });

  it('drops a day that has passed at the place', async () => {
    const { e } = env((u) => (u.pathname === '/v1/forecast' ? Response.json(forecast) : Response.json({ current: { ...current, time: '2026-12-30T00:10' } })));
    const { content } = (await ask('weather in Harare', e)).items[0]!;
    expect(content).not.toContain('29 Dec');
    expect(content).toContain('Today, Wed 30 Dec 2026');
  });

  it('says so when the place is not known, and still answers for the other one', async () => {
    const { e } = env((u) => (u.searchParams.get('location') === 'Gweru' ? new Response('{}', { status: 404 }) : good(u)));
    const a = await ask('weather in Harare and Gweru', e);
    expect(a.items).toHaveLength(1);
    expect(a.notes[0]).toContain('"Gweru"');
  });

  it('never guesses when the service fails, is empty or is not bound', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const on of [() => new Response('no', { status: 503 }), () => Response.json({ data: [] }), () => Promise.reject(new Error('down'))]) {
      expect(await ask('weather in Harare', env(on).e)).toEqual({ items: [], notes: [weather.unavailable] });
    }
    expect((await ask('weather in Harare', {})).notes).toEqual([weather.unavailable]);
    expect(quiet.mock.calls.flat().join(' ')).not.toContain('Harare');
    quiet.mockRestore();
  });

  it('a service that hangs is dropped at its limit and does not hold up another', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stuck: LiveService = { name: 'stuck', timeoutMs: 30, unavailable: 'stuck', plan: () => () => new Promise<LiveAnswer>(() => {}) };
    const a = await answer({ question: 'weather in Harare' }, env(good).e, [stuck, weather]);
    expect(a.items).toHaveLength(1);
    expect(a.notes).toEqual(['stuck']);
    quiet.mockRestore();
  });
});

describe('the route', () => {
  const post = (body: string) => worker.fetch(new Request('https://live/v1/live', { method: 'POST', body }), env(good).e);

  it('answers a question', async () => {
    const res = await post(JSON.stringify({ question: 'weather in Harare' }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as LiveAnswer).items).toHaveLength(1);
  });

  it('refuses anything that is not a question', async () => {
    for (const b of ['', 'null', '{}', '{"question":" "}', '{"question":"a","previous":1}', JSON.stringify({ question: 'x'.repeat(20_000) })]) {
      expect((await post(b)).status).toBe(400);
    }
    expect((await worker.fetch(new Request('https://live/v1/live'), {})).status).toBe(405);
    expect((await worker.fetch(new Request('https://live/other'), {})).status).toBe(404);
  });
});
