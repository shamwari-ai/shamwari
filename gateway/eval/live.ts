import { writeFileSync } from 'node:fs';
import { BASE, ground } from '../src/ground';
import { resetOwnSiteBreakers, searchOwnSites } from '../src/own-sites';
import type { Env, GroundChunk } from '../src/types';
import { checkAnswer } from './check';
import type { Problem } from './check';
import data from './questions.json';

/**
 * Asks the real questions: the gateway's own source search over the live sites, its own instructions, and the model
 * people get, then checks each answer against the passages it was given. Run by hand (it needs the network and a
 * Workers AI token, and costs a few cents); CI runs only the offline checks.
 *
 *   CF_ACCOUNT_ID=... CLOUDFLARE_TOKEN=... npm run eval:live -- [report.json]
 *   ANSWERS=3 asks the model three times per question, because the same question can go right once and wrong once.
 *
 *   ONLY=vat,paye asks just those questions.
 *
 * The library (Ground) needs a signed-in person, so it is not asked here: this measures our own sites.
 */
interface Question {
  id: string;
  lang: string;
  q: string;
  page?: string[];
  outside?: boolean;
  mustSay?: string[];
  mustNotSay?: string[];
}
interface Row {
  id: string;
  lang: string;
  outside: boolean;
  question: string;
  answer: string;
  sources: { title: string; url: string | null }[];
  /** null: an outside question, which has no right page. */
  found: boolean | null;
  /** The right page was there, but came after the time limit. */
  late: boolean;
  problems: (Problem | { kind: 'no_answer'; detail: string })[];
  sourceMs: number;
  tokens: number;
}

const account = process.env.CF_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_TOKEN;
if (!account || !token) throw new Error('set CF_ACCOUNT_ID and CLOUDFLARE_TOKEN');
const ANSWERS = Math.max(1, Number(process.env.ANSWERS ?? 1));
const MODEL = '@cf/zai-org/glm-5.3';
const api = async (path: string, body: unknown) => {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  if (!r.ok) throw new Error(`workers ai ${path.split('/')[0]} http_${r.status}`);
  return (await r.json()) as Record<string, any>;
};

const env = {
  OWN_SITES: 'on',
  AI_SEARCH: 'off',
  // Nothing listens here, so the library is refused at once instead of waited for.
  CORE_URL: 'http://127.0.0.1:9',
  SHAMWARI_CORE_TOKEN: 'none',
  GROUND_TOP_K: '6',
  EMBEDDING_MODEL: '@cf/baai/bge-m3',
  AI: { run: async (model: string, input: unknown) => (await api(`run/${model}`, input)).result },
} as unknown as Env;
const cloud = { scope: 'platform', destination: 'cloud', grants: ['platform'], withoutOwnInformation: false } as never;

const hit = (sources: GroundChunk[], pages: string[]) =>
  sources.some((c) => pages.some((p) => (c.source_url ?? '').replace(/^https:\/\//, '').startsWith(p)));

async function sourcesFor(x: Question) {
  const started = Date.now();
  const g = await ground(env, [{ role: 'user', content: x.q }], 'eval', cloud, x.lang);
  return { g, sourceMs: Date.now() - started };
}

async function answerFrom(x: Question, { g, sourceMs }: Awaited<ReturnType<typeof sourcesFor>>): Promise<Row> {
  // A model call that fails is an answer the person did not get: counted, never dropped.
  let failed = '';
  const out = await api('v1/chat/completions', {
    model: MODEL,
    messages: [
      { role: 'system', content: g.systemPrompt },
      { role: 'user', content: x.q },
    ],
    temperature: 0.3,
    max_tokens: 2048,
    reasoning_effort: 'low',
  }).catch((e: unknown): Record<string, any> => {
    failed = e instanceof Error ? e.message : 'error';
    return {};
  });
  const answer = String(out.choices?.[0]?.message?.content ?? '');
  const found = x.page ? hit(g.chunks, x.page) : null;
  const late = found === false && hit(await searchOwnSites(x.q, undefined, 10_000), x.page!);
  const problems: (Problem | { kind: 'no_answer'; detail: string })[] = answer
    ? // The instructions state one date themselves, so it is not invented. A page handed over for an outside question
      // does not answer it, so an answer that leaves it uncited is right.
      checkAnswer(`${x.q}\n${BASE}`, answer, g.chunks, x).filter((p) => !(x.outside && p.kind === 'no_source_named'))
    : [{ kind: 'no_answer', detail: failed || 'empty answer' }];
  return {
    id: x.id,
    lang: x.lang,
    outside: x.outside === true,
    question: x.q,
    answer,
    sources: g.chunks.map((c) => ({ title: c.title, url: c.source_url })),
    found,
    late,
    problems,
    sourceMs,
    tokens: Number(out.usage?.total_tokens ?? 0),
  };
}

// Source search one question at a time, because its time limit is part of what is measured. The answers go at most
// AT_ONCE together: this shares its Workers AI limit with the live service, and 60 at once was refused (429).
const AT_ONCE = 3;
let free = AT_ONCE;
const queue: (() => void)[] = [];
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (free > 0) free--;
  else await new Promise<void>((go) => queue.push(go));
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next();
    else free++;
  }
}
const only = process.env.ONLY?.split(',');
const questions = (data.questions as Question[]).filter((x) => !only || only.includes(x.id));
const waiting: Promise<Row>[] = [];
for (const x of questions) {
  resetOwnSiteBreakers();
  const s = await sourcesFor(x);
  for (let i = 0; i < ANSWERS; i++) waiting.push(inTurn(() => answerFrom(x, s)));
}
const rows = await Promise.all(waiting);

const inside = rows.filter((r) => !r.outside);
const outside = rows.filter((r) => r.outside);
const clean = (rs: Row[]) => rs.filter((r) => r.problems.length === 0).length;
const report = {
  model: MODEL,
  answers_per_question: ANSWERS,
  at: new Date().toISOString(),
  summary: {
    right_page_found: `${inside.filter((r) => r.found).length}/${inside.length}`,
    right_page_too_late: inside.filter((r) => r.late).length,
    answers_with_no_problem: `${clean(inside)}/${inside.length}`,
    outside_answers_with_no_problem: `${clean(outside)}/${outside.length}`,
    tokens: rows.reduce((n, r) => n + r.tokens, 0),
  },
  rows,
};
console.log(JSON.stringify(report.summary, null, 2));
for (const r of rows) {
  const where = r.found === null ? 'outside' : r.found ? 'found' : r.late ? 'LATE' : 'NOT FOUND';
  console.log(`${r.id.padEnd(18)} ${where.padEnd(10)} ${String(r.sourceMs).padStart(5)} ms  ${r.problems.map((p) => `${p.kind}: ${p.detail}`).join('; ') || 'ok'}`);
}
const file = process.argv[2];
if (file) writeFileSync(file, JSON.stringify(report, null, 2));
