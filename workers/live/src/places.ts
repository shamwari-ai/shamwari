/**
 * Finding the town in a question.
 *
 * Zimbabwean towns are listed here so they are found anywhere in a question, in any case, and with a Shona or
 * Ndebele prefix joined on (muHarare, kuMutare, eBulawayo, koBulawayo). The list is the weather service's own
 * Zimbabwean towns (GET /v1/locations, 2026-12-28), less mines and parks. Any other place is taken from the
 * words after "in", "for", "at" and so on, and the service decides whether it knows it.
 */
const TOWNS = (
  'Harare, Bulawayo, Mutare, Gweru, Masvingo, Kwekwe, Kadoma, Marondera, Chinhoyi, Victoria Falls, Chitungwiza, Bindura, ' +
  'Zvishavane, Kariba, Hwange, Chiredzi, Chipinge, Rusape, Beitbridge, Plumtree, Norton, Ruwa, Epworth, Redcliff, ' +
  'Shurugwi, Chegutu, Mazowe, Shamva, Concession, Headlands, Odzi, Penhalonga, Nyanga, Chimanimani, Triangle, ' +
  'Hippo Valley, Selous, Mvurwi, Glendale, Centenary, Banket, Karoi, Guruve, Muzarabani, Mount Darwin, Lupane, Gokwe, ' +
  'Nkayi, Gutu, Zaka, Bikita, Mberengwa, Kamativi, Mutorashanga, Mashava, Marange, Matopos, Great Zimbabwe, Mana Pools, ' +
  'Gonarezhou, Matusadona, Chizarira, Zvimba, Lower Gweru, Gokomere, Kutama, Driefontein, Dadaya, Chirundu, Nyamapanda, ' +
  'Kazungula, Kanyemba, Chivhu, Mvuma, Ngundu, West Nicholson, Gwanda, Filabusi, Makuti'
).split(', ');

const ALIASES: Record<string, string> = { 'vic falls': 'Victoria Falls', byo: 'Bulawayo', 'mt darwin': 'Mount Darwin' };

const byName = new Map<string, string>([...TOWNS.map((t) => [t.toLowerCase(), t] as const), ...Object.entries(ALIASES)]);
/** Longest first, so "Lower Gweru" is not read as "Gweru". */
const names = [...byName.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/ /g, '\\s+'));
/** Shona and Ndebele "in", "to", "at", "of". */
const PREFIX = 'ku|kwa|kwe|ko|mu|pa|e|o|ye|re|we|ne';
const TOWN = new RegExp(`(?<![\\p{L}\\p{N}])(?:${PREFIX})?(${names.join('|')})(?![\\p{L}\\p{N}])`, 'giu');

/** Words that end a place name, or are never one. */
const NOT_A_PLACE = new Set(
  (
    'a an the this that these those my your our me us it is are was be will would can could should do does did has have ' +
    'and or but if so then than with without about on in at for from to of near around over by like please thanks ' +
    'today tonight tomorrow now currently later soon weekend week weekday month year day days night morning afternoon ' +
    'evening midday noon midnight next last coming rest hour hours minutes monday tuesday wednesday thursday friday ' +
    'saturday sunday january february march april may june july august september october november december christmas ' +
    'what whats when where which who how check show give get tell see know find current latest local good bad hot cold ' +
    'weather forecast forecasts temperature temperatures rain raining sunny windy general total degrees celsius ' +
    'fahrenheit area town city village home outside here there going work school farm fields ' +
    'nhasi mangwana manheru masikati mangwanani zvino lamuhla kusasa manje ntambama'
  ).split(' '),
);

const words = (s: string) => s.match(/[\p{L}][\p{L}'’.-]*/gu) ?? [];
const isPlaceWord = (w: string) => !NOT_A_PLACE.has(w.toLowerCase().replace(/['’](s|re)$/, '').replace(/[.'’-]+$/, ''));

/** Up to four words from the start of `s` that could be a place name. */
function leading(s: string): string | null {
  const out: string[] = [];
  // A name does not run past punctuation.
  for (const w of words(s.split(/[,;:?!()\n]|\.\s/)[0]!)) {
    // "Cape Town", "Quezon City": part of the name when written with a capital after another word of it.
    const partOfName = out.length > 0 && /^(?:Town|City|Village)$/.test(w);
    if ((!isPlaceWord(w) && !partOfName) || out.length === 4) break;
    out.push(w);
  }
  const name = out.join(' ').replace(/[.'’-]+$/, '');
  return name.length >= 2 && name.length <= 60 ? name : null;
}

/** Zimbabwean towns named in the text, in order, each once. */
export function townsIn(text: string): string[] {
  const found = [...text.matchAll(TOWN)].map((m) => byName.get(m[1]!.toLowerCase().replace(/\s+/g, ' '))!);
  return [...new Set(found)];
}

/** The places a question names: our towns first, then a name after "in", "for" or before "weather". */
export function placesIn(text: string): string[] {
  const towns = townsIn(text);
  if (towns.length) return towns;
  for (const m of text.matchAll(/(?<![\p{L}])(?:in|at|for|around|near|over|about)\s+/giu)) {
    const name = leading(text.slice(m.index + m[0].length));
    if (name) return [name];
  }
  // kuLondon, muLusaka, eGoli: a prefix joined to a capital letter.
  const glued = /(?<![\p{L}])(?:ku|mu|pa|e|ko)(\p{Lu}\p{Ll}{2,30})(?![\p{L}])/u.exec(text);
  if (glued) return [glued[1]!];
  const before = /^(.{1,60}?)\s+(?:weather|forecast)(?![\p{L}])/iu.exec(text)?.[1];
  if (before) {
    const tail: string[] = [];
    for (const w of words(before).reverse()) {
      if (!isPlaceWord(w) || tail.length === 3) break;
      tail.unshift(w.replace(/['’]s$/, ''));
    }
    if (tail.length) return [tail.join(' ')];
  }
  return [];
}

/** A whole country: a forecast needs a town. */
export const isZimbabwe = (place: string) => /^(?:zimbabwe|zim)$/i.test(place);

/** "harare" is not the town a service knows; "Harare" is. */
export const asWritten = (p: string) => townsIn(p)[0] ?? p.replace(/(?<![\p{L}'’])\p{Ll}/gu, (c) => c.toUpperCase());
