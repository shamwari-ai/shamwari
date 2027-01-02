import { eventsTopic, eventTowns, HARARE, windowOf } from './events';
import type { LiveAnswer, LiveService } from './types';
import { asItem, dayLine, forecastFor, weather } from './weather';

/**
 * The forecast for the days and towns a question about events names, so "what's on in Harare on Saturday?" can also
 * say that it will rain.
 *
 * It runs beside the events, never after them, so a slow forecast can't hold them up. It is an extra: when it has
 * nothing to add, or Weather doesn't answer, it says nothing.
 */

/** As far ahead as Mukoko Weather's forecast goes. */
const DAYS_AHEAD = 7;
const DAY = 86_400_000;

export const MENTION_THE_WEATHER =
  'The forecast is there for the days asked about. Mention it in one sentence, and only if it could change what someone does, such as rain, storms or great heat. Never say that an event is outdoors or indoors unless its listing says so.';

export const weatherForEvents: LiveService = {
  name: 'weather for events',
  // Shorter than the others: the answer is whole without it, so it may not hold one up for long.
  timeoutMs: 1000,
  unavailable: '',
  onlyWith: 'events',
  plan(q) {
    const topic = eventsTopic(q);
    // A question that is also about the weather gets the whole forecast from the weather service.
    if (!topic || weather.plan(q)) return null;
    const towns = eventTowns(topic.places);
    const range = windowOf(topic.when, Date.now());
    if (!towns.length || !range || range[0] >= Date.now() + DAYS_AHEAD * DAY) return null;
    // The range is in Zimbabwe's days, and a forecast is a list of dates.
    const asked = (date: string) => {
      const start = Date.parse(`${date}T00:00:00Z`) - HARARE;
      return start >= range[0] && start < range[1];
    };
    return async (env, signal): Promise<LiveAnswer> => {
      const got = await Promise.allSettled(towns.map((t) => forecastFor(env, t, signal)));
      const items = got.flatMap((g, i) => {
        if (g.status === 'rejected' || g.value === 'unknown') return [];
        const days = g.value.days.filter((d) => asked(d.date));
        return days.length ? [asItem(g.value.forecast, towns[i]!, days.map(dayLine))] : [];
      });
      const failed = got.find((g) => g.status === 'rejected');
      if (failed) console.warn('live service failed', 'weather for events', failed.reason instanceof Error ? failed.reason.message : 'error');
      return { items, notes: items.length ? [MENTION_THE_WEATHER] : [] };
    };
  },
};
