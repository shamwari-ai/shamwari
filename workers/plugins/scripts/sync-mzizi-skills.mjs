#!/usr/bin/env node
/**
 * Copies the Mzizi plugin's skills into this Worker, at the version the Mzizi server serves today.
 *
 *   node scripts/sync-mzizi-skills.mjs          write src/mzizi-skills.json
 *   node scripts/sync-mzizi-skills.mjs --check  say whether Mzizi has a newer version (changes nothing)
 *
 * Chat puts a skill's text in front of a model as guidance. So the text is never fetched while a question is being
 * answered: it is copied here by a person, read in a pull request, and pinned by a SHA-256 that a test holds it to.
 * A changed Mzizi server cannot change what Shamwari tells a model.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const SERVER = 'https://mcp.mzizi.dev/mcp';
const OUT = new URL('../src/mzizi-skills.json', import.meta.url);
/** The Mzizi plugin's own skills, in the order chat prefers them. Its five skills for people who work on Mzizi itself are left out. */
const NAMES = ['mzizi-design', 'mzizi-roots', 'mzizi-architecture', 'mzizi-backend', 'mzizi-language', 'mukoko-design', 'discoverability'];

async function rpc(method, params) {
  const res = await fetch(SERVER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${method}: http ${res.status}`);
  const text = await res.text();
  const data = text.trimStart().startsWith('{') ? text : (text.match(/^data: (.*)$/m)?.[1] ?? '');
  const answer = JSON.parse(data);
  if (answer.error) throw new Error(`${method}: ${answer.error.message}`);
  return answer.result;
}

const listed = JSON.parse((await rpc('tools/call', { name: 'mzizi_execute', arguments: { operation: 'get_skills' } })).content[0].text);

if (process.argv.includes('--check')) {
  const have = JSON.parse(readFileSync(OUT, 'utf8')).version;
  console.log(have === listed.version ? `up to date (${have})` : `Mzizi serves ${listed.version}; this Worker has ${have}`);
  process.exit(have === listed.version ? 0 : 1);
}

const skills = [];
for (const name of NAMES) {
  const meta = listed.skills.find((s) => s.name === name);
  if (!meta) throw new Error(`Mzizi no longer lists ${name}`);
  const instructions = (await rpc('resources/read', { uri: `mzizi://skills/${name}` })).contents[0].text;
  if (typeof instructions !== 'string' || !instructions.trim()) throw new Error(`${name}: empty`);
  skills.push({ name, description: meta.description, sha256: createHash('sha256').update(instructions).digest('hex'), instructions });
}
writeFileSync(OUT, `${JSON.stringify({ plugin: 'mzizi', source: 'mzizi-dev/agent-tools mzizi-skills/skills', version: listed.version, skills }, null, 2)}\n`);
console.log(`wrote ${skills.length} skills at ${listed.version}`);
