// The weekly read of the product loop (docs/product-signals.md): do people come back, does Shamwari help, where does it fail.
// Reads two Analytics Engine datasets and prints Markdown. It writes nothing.
//
//   CF_API_TOKEN=... node scripts/product-report.mjs [days]        (token: Account Analytics, Read; default 28 days)
//   node scripts/product-report.mjs --sql [days]                   (print the queries, to run them by hand)
const ACCOUNT = process.env.CF_ACCOUNT_ID ?? '125a2dfbc21f76a25c980609609e8218'; // an id, not a credential (gateway/wrangler.jsonc)
const args = process.argv.slice(2);
const days = Number(args.find((a) => /^\d+$/.test(a)) ?? 28);
if (days < 1 || days > 90) throw new Error('days must be 1 to 90: Analytics Engine keeps about three months');
const since = `timestamp >= NOW() - INTERVAL '${days}' DAY`;
const N = 'SUM(_sample_interval * double1)';

export const QUERIES = {
  back: `SELECT blob3 AS cohort, double2 AS week, blob1 AS kind, SUM(_sample_interval * double3) AS devices
FROM shamwari_product WHERE blob1 IN ('open', 'answered') AND timestamp >= NOW() - INTERVAL '90' DAY
GROUP BY cohort, week, kind ORDER BY cohort, week`,
  ratings: `SELECT blob4 AS language, double4 AS grounded, blob2 AS detail, ${N} AS n
FROM shamwari_product WHERE blob1 = 'rating' AND ${since} GROUP BY language, grounded, detail ORDER BY n DESC`,
  reasons: `SELECT blob2 AS detail, blob4 AS language, ${N} AS n
FROM shamwari_product WHERE blob1 = 'reason' AND ${since} GROUP BY detail, language ORDER BY n DESC`,
  failed: `SELECT blob2 AS detail, ${N} AS n
FROM shamwari_product WHERE blob1 = 'failed' AND ${since} GROUP BY detail ORDER BY n DESC`,
  answers: `SELECT blob4 AS status, blob8 AS ground, SUM(_sample_interval) AS n, SUM(_sample_interval * double1) / SUM(_sample_interval) AS ms
FROM shamwari_gateway WHERE blob1 = '/v1/chat/completions' AND ${since} GROUP BY status, ground ORDER BY n DESC`,
};

async function query(sql) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/analytics_engine/sql`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CF_API_TOKEN}` },
    body: `${sql}\nFORMAT JSON`,
  });
  const text = await res.text();
  // The dataset does not exist until the first count is written.
  if (!res.ok && /shamwari_product/.test(text) && /(not exist|unknown|unable to find)/i.test(text)) return [];
  if (!res.ok) throw new Error(`Analytics Engine ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text).data;
}

const sum = (rows) => rows.reduce((n, r) => n + Number(r.n), 0);
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}% (${a} of ${b})` : 'none yet');
const WEEK = 7 * 86_400_000;
/** How many of a week's new devices came back `week` weeks later; a week that has not arrived is not a zero. */
const cameBack = (cohort, week, back, first) => (Date.now() < Date.parse(cohort) + week * WEEK ? 'too early' : pct(back, first));
const table = (head, rows) => (rows.length ? [`| ${head.join(' | ')} |`, `|${head.map(() => ' --- ').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n') : 'Nothing counted yet.');

export function report({ back, ratings, reasons, failed, answers }) {
  const cohorts = [...new Set(back.map((r) => r.cohort))];
  const at = (cohort, week, kind) => Number(back.find((r) => r.cohort === cohort && Number(r.week) === week && r.kind === kind)?.devices ?? 0);
  const up = sum(ratings.filter((r) => r.detail === 'up'));
  const bad = answers.filter((r) => Number(r.status) >= 400);
  return `# Shamwari: is it helping?

## Do people come back?

By the week a device first opened the chat. A person on two devices counts twice.

${table(['First week', 'New', 'Got an answer', 'Back 1 week later', 'Back 4 weeks later'], cohorts.map((c) => [c, at(c, 0, 'open'), pct(at(c, 0, 'answered'), at(c, 0, 'open')), cameBack(c, 1, at(c, 1, 'open'), at(c, 0, 'open')), cameBack(c, 4, at(c, 4, 'open'), at(c, 0, 'open'))]))}

## Did it help? (last ${days} days)

Rated helpful: ${pct(up, sum(ratings))}

${table(['What was wrong', 'Language', 'Times'], reasons.filter((r) => Number(r.n) > 0).map((r) => [r.detail, r.language, r.n]))}

## Where did it fail? (last ${days} days)

Requests refused or broken: ${pct(sum(bad), sum(answers))}

${table(['What the person saw', 'Questions'], failed.map((r) => [r.detail, r.n]))}
`;
}

if (args.includes('--sql')) {
  for (const [name, sql] of Object.entries(QUERIES)) console.log(`-- ${name}\n${sql};\n`);
} else {
  if (!process.env.CF_API_TOKEN) throw new Error('set CF_API_TOKEN, or pass --sql to print the queries');
  const names = Object.keys(QUERIES);
  const rows = await Promise.all(names.map((n) => query(QUERIES[n])));
  console.log(report(Object.fromEntries(names.map((n, i) => [n, rows[i]]))));
}
