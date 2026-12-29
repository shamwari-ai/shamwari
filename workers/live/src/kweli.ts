import { asWritten, isZimbabwe } from './places';
import { topicOf, W } from './topic';
import type { Env, LiveService } from './types';
import { line } from './untrusted';

/**
 * Finding a place, from Mukoko Kweli's open search. It matches names, so the kind of place is sent as the word
 * most places of that kind carry. Nearly all places are unverified, and the answer has to say so.
 */

const KINDS: [string, string][] = [
  ['hospital', 'hospitals?|zvipatara|chipatara|izibhedlela|isibhedlela'],
  ['clinic', 'clinics?|makiriniki|kiriniki|imitholampilo|umtholampilo'],
  ['pharmacy', 'pharmac(?:y|ies)|chemists?'],
  ['school', '(?:(?:primary|secondary|high|junior|boarding|private) )?schools?|zvikoro|izikolo'],
  ['university', 'universit(?:y|ies)'],
  ['hotel', 'hotels?|places? to stay|somewhere to stay|accommodation'],
  ['lodge', 'lodges?|guest ?houses?'],
  ['bank', 'banks?'],
  ['police', 'police(?: stations?)?|mapurisa|amapholisa'],
  ['supermarket', 'supermarkets?|grocery (?:stores?|shops?)'],
  ['restaurant', 'restaurants?|places? to eat|somewhere to eat'],
  ['library', 'librar(?:y|ies)'],
  ['church', 'church(?:es)?'],
];
const ANY = KINDS.map(([, words]) => words).join('|');

/** "a clinic in", or a wish to find one before the word. */
const PLACES = W(
  [
    `(?:${ANY}) (?:in|near|around|at|close to|open)`,
    `(?:find|where|where's|nearest|closest|recommend|suggest|looking for|need|list|show me|any|kupi|iripi|ziripi|ndaida|ngaphi|ngidinga) (?:[\\p{L}-]+ ){0,4}(?:${ANY})`,
    `(?:${ANY}) (?:[\\p{L}]+ ){0,2}(?:kupi|iripi|ziripi|ngaphi)`,
  ].join('|'),
);
/** Facts about places, not where one is. */
const NOT_A_SEARCH = W(
  [
    'why|how|when|history|fees?|cost|price|salar(?:y|ies)|jobs?|vacanc(?:y|ies)|rates?|loans?|accounts?|exam|exams|results|statistics',
    'essay|story|poem|write|draft|email|translate|means?|meaning|definition|law|laws|act|register|start|open an?|build|own|policy',
    'code|javascript|python|api|app|website|food bank|blood bank|power bank|river bank|world bank|reserve bank|teachers?|nurses?',
    'arrested|reported|happened|closed down|strike',
  ].join('|'),
);

export function asksPlaces(text: string): boolean {
  return PLACES.test(text) && !NOT_A_SEARCH.test(text);
}

interface Found {
  name?: string;
  area?: string;
  areaDistanceKm?: number | null;
  tier?: number;
  tierName?: string;
  phone?: string;
  url?: string;
}

const MAX_FOUND = 5;

/** The tool's answer, whether it comes as plain JSON or as one server-sent event. */
function resultOf(body: string): Found[] {
  const data = body.trimStart().startsWith('{') ? body : body.match(/^data: ?(.+)$/m)?.[1];
  const reply = JSON.parse(data ?? '') as { result?: { isError?: boolean; structuredContent?: { items?: Found[] } } };
  const items = reply.result?.structuredContent?.items;
  if (reply.result?.isError || !Array.isArray(items)) throw new Error('kweli_shape');
  return items;
}

async function search(env: Env, kind: string, city: string, signal: AbortSignal): Promise<Found[]> {
  const res = await env.KWELI_MCP!.fetch('https://kweli.mukoko.com/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      // One more than shown, as some are dropped below. Twelve took twice as long (1.6 s against 0.8 s).
      params: { name: 'kweli_search_places', arguments: { query: kind, city, limit: MAX_FOUND + 1 } },
    }),
    signal,
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`kweli_http_${res.status}`);
  }
  const seen = new Set<string>();
  return resultOf(await res.text())
    .filter((p) => {
      const name = line(p?.name).toLowerCase();
      // "ZB Bank Sports Club" is not a bank, and the same place can be listed twice.
      if (!name || seen.has(name) || /sports? club/.test(name) || !/^https:\/\/kweli\.mukoko\.com\/[\w/-]+$/.test(p.url ?? '')) return false;
      seen.add(name);
      return true;
    })
    .slice(0, MAX_FOUND);
}

export const kweli: LiveService = {
  name: 'kweli',
  timeoutMs: 1600,
  unavailable:
    "Mukoko Kweli, our list of places, did not answer just now. Say it can't be checked at the moment and that it is at https://kweli.mukoko.com. Do not give an address or phone number from memory.",
  plan(q) {
    const topic = topicOf(q, asksPlaces, NOT_A_SEARCH);
    if (!topic) return null;
    const kind = KINDS.find(([, words]) => W(words).test(topic.subject))?.[0];
    if (!kind) return null;
    const towns = topic.places.filter((p) => !isZimbabwe(p)).map(asWritten);
    if (!towns.length) {
      return async () => ({ items: [], notes: ['The question is about finding a place but names no town. Ask which town they mean.'] });
    }
    return async (env, signal) => {
      const lists = await Promise.all(towns.map((t) => search(env, kind, t, signal)));
      const items = towns.flatMap((town, i) => {
        const found = lists[i]!;
        if (!found.length) return [];
        const content = found.map((p) => {
          const far = typeof p.areaDistanceKm === 'number' ? `about ${Math.round(p.areaDistanceKm)} km from the centre` : '';
          const phone = /^\+?[\d ()-]{6,20}$/.test(p.phone ?? '') ? `phone ${p.phone}` : '';
          return `- ${line(p.name)}: ${[far, phone, line(p.tierName, 30).toLowerCase() || 'unverified'].filter(Boolean).join(', ')}. ${p.url}`;
        });
        return [
          {
            service: 'kweli',
            title: `${kind[0]!.toUpperCase()}${kind.slice(1)}: places in ${line(town, 60)}`,
            content: [
              'Some of the places listed, not a ranking and not all there are. "Unverified" means nobody has confirmed the details yet: say so, and suggest calling or checking before going. Opening hours are not known.',
              ...content,
            ].join('\n'),
            authority: 'Mukoko Kweli',
            url: 'https://kweli.mukoko.com',
          },
        ];
      });
      const none = towns.filter((_, i) => !lists[i]!.length).map((t) => line(t, 60));
      return {
        items,
        notes: none.length
          ? [`Mukoko Kweli has no ${kind} listed in ${none.join(' or ')} yet. Say so. There may well be some: do not say there are none, and do not give an address or phone number from memory.`]
          : [],
      };
    };
  },
};
