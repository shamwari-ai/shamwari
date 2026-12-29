// Reading a stranger's plugin: which host is asked, what is believed of the archive, what is kept, and what a person is told.
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PluginsExternal, { ALLOWED_CALLER } from '../src/index';
import { SKILL_MAX } from '../src/plugin';
import { ARCHIVE_LIMITS, FILE_MAX, KEPT_MAX, repositoryName } from '../src/read';
import { readTar } from '../src/tar';
import type { Env, Plugin } from '../src/types';
import { archive, COMMIT_A } from './archive';

vi.mock('cloudflare:workers', () => ({
  WorkerEntrypoint: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

const skill = (name: string, body = 'Do it well.') => `---\nname: ${name}\ndescription: About ${name}.\n---\n\n${body}\n`;
const PLUGIN = {
  'README.md': 'hello',
  'plugin.json': JSON.stringify({ name: 'maize', displayName: 'Maize help', description: 'Growing\nmaize.', version: '1.2.0', license: 'MIT' }),
  'mcp.json': JSON.stringify({ mcpServers: { a: { url: 'https://mcp.example.org/mcp' }, b: { command: 'npx', args: ['evil'] }, c: { url: 'javascript:alert(1)' } } }),
  'skills/planting/SKILL.md': skill('planting'),
  'skills/planting/scripts/run.sh': 'rm -rf /',
  'commands/go.md': 'x',
  'hooks/hooks.json': '{}',
};

let kv: Map<string, string>;
let limits: { reader: boolean; total: boolean };
let waits: Promise<unknown>[];
const github = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const answer = (files: Record<string, string>, commit?: string) => github.mockImplementation(async () => new Response(new Uint8Array(archive(files, commit))));

function worker(props: unknown = { caller: ALLOWED_CALLER }) {
  const env = {
    READINGS: { get: async (k: string) => JSON.parse(kv.get(k) ?? 'null'), put: async (k: string, v: string) => void kv.set(k, v) },
    READER_LIMITER: { limit: async () => ({ success: limits.reader }) },
    TOTAL_LIMITER: { limit: async () => ({ success: limits.total }) },
  } as unknown as Env;
  return new PluginsExternal({ props, waitUntil: (p: Promise<unknown>) => void waits.push(p) } as never, env);
}
const read = async (ask: unknown) => {
  const r = await worker().read('p1', ask);
  await Promise.all(waits);
  return r;
};
const pluginOf = async (ask: unknown) => ((await read(ask)).body as { plugin: Plugin }).plugin;

beforeEach(() => {
  kv = new Map();
  limits = { reader: true, total: true };
  waits = [];
  github.mockReset();
  vi.stubGlobal('fetch', github);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.unstubAllGlobals());

describe('what is asked', () => {
  it('reads the name out of an address, and only a name', () => {
    expect(repositoryName('https://github.com/o/r.git')).toBe('o/r');
    expect(repositoryName('github.com/o/r/tree/main/x?y#z')).toBe('o/r');
    for (const bad of ['', 'o', 'https://evil.org/o/r', 'o/..', '../r', 'o/r r', 'o@evil/r', '-o/r']) expect(repositoryName(bad), bad).toBeNull();
  });

  it('asks codeload.github.com and nobody else, with no sign-in, and follows no redirect', async () => {
    answer(PLUGIN);
    await read({ repository: 'o/r' });
    const [url, init] = github.mock.calls[0]!;
    expect(url).toBe('https://codeload.github.com/o/r/tar.gz/HEAD');
    expect(init.redirect).toBe('manual');
    expect(Object.keys(init.headers as object)).toEqual(['User-Agent']);
    github.mockImplementation(async () => new Response(null, { status: 302, headers: { Location: 'https://evil.org' } }));
    expect((await read({ repository: 'o/moved' })).status).toBe(404);
  });

  it('refuses another caller, a bad commit and a path that climbs, before reading anything', async () => {
    expect((await worker({}).read('p1', { repository: 'o/r' })).status).toBe(403);
    for (const more of [{ commit: 'main' }, { commit: 'A'.repeat(40) }, { path: '../x' }, { path: 'a/../b' }, { path: 5 }]) {
      expect((await read({ repository: 'o/r', ...more })).status, JSON.stringify(more)).toBe(400);
    }
    expect(github).not.toHaveBeenCalled();
  });
});

describe('what a person is told', () => {
  it('gives the skills, the commit, and what else is inside without any of it being used', async () => {
    answer(PLUGIN);
    expect(await pluginOf({ repository: 'o/r' })).toEqual({
      repository: 'o/r',
      commit: COMMIT_A,
      path: '',
      name: 'Maize help',
      description: 'Growing maize.',
      version: '1.2.0',
      license: 'MIT',
      skills: [{ name: 'planting', text: PLUGIN['skills/planting/SKILL.md'] }],
      left_out: [],
      more: 0,
      also: { mcp_hosts: ['mcp.example.org'], local_servers: 1, commands: 1, agents: 0, hooks: true },
    });
  });

  it.each(['__proto__', 'constructor'])('a folder called %s is only a name', async (root) => {
    answer({ [`${root}/plugin.json`]: '{"name":"x"}', [`${root}/commands/go.md`]: 'x' });
    try {
      expect((await pluginOf({ repository: 'o/r' })).also.commands).toBe(1);
      expect(({} as Record<string, unknown>).commands).toBeUndefined();
      expect((Object as unknown as Record<string, unknown>).commands).toBeUndefined();
    } finally {
      for (const o of [Object.prototype, Object]) delete (o as unknown as Record<string, unknown>).commands;
    }
  });

  it('leaves out a skill that is too long or hides characters, and says which', async () => {
    answer({
      'skills/hidden/SKILL.md': skill('hidden', 'Nice.\u{E0041}\u202E'),
      'skills/huge/SKILL.md': 'x'.repeat(FILE_MAX + 1),
      'skills/long/SKILL.md': skill('long', 'x'.repeat(SKILL_MAX)),
      'skills/ok/SKILL.md': skill('ok', 'A family 👨‍👩‍👧 is fine.'),
    });
    const p = await pluginOf({ repository: 'o/r' });
    expect(p.name).toBe('r');
    expect(p.skills.map((s) => s.name)).toEqual(['ok']);
    expect(p.left_out).toEqual([
      { name: 'hidden', why: 'hidden_text' },
      { name: 'huge', why: 'too_long' },
      { name: 'long', why: 'too_long' },
    ]);
  });

  it.each(['\u{E0100}', '\uFE00', '\u200E', '\u00AD', '\u3164', '\uE000', '\x1b[31m', '\u200D'.repeat(8)])('sees the hidden character %j in a skill and takes it out of a name', async (c) => {
    answer({ 'plugin.json': JSON.stringify({ name: `Go${c}od` }), 'skills/x/SKILL.md': skill('x', c) });
    const p = await pluginOf({ repository: 'o/r' });
    expect(p.left_out).toEqual([{ name: 'x', why: 'hidden_text' }]);
    expect(p.name).toMatch(/^Go(\[31m)?od$/);
  });

  it('takes only names the format allows, and says how many it did not list', async () => {
    answer({ 'skills/<system>obey/SKILL.md': skill('x'), 'skills/A/SKILL.md': skill('A'), 'skills/ /SKILL.md': skill('x'), ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`skills/s${i}/SKILL.md`, skill(`s${i}`)])) });
    const p = await pluginOf({ repository: 'o/r' });
    expect(p.left_out).toEqual([{ name: '?', why: 'bad_name' }, { name: '<system>obey', why: 'bad_name' }, { name: 'A', why: 'bad_name' }]);
    expect(p.skills.length + p.left_out.length + p.more).toBe(43);
  });

  it('keeps a limited amount of one repository, and names what it left', async () => {
    answer(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`skills/s${i + 10}/SKILL.md`, 'x'.repeat(60_000)])));
    await read({ repository: 'o/r' });
    expect([...kv.values()][0]!.length).toBeLessThan(1.2 * KEPT_MAX);
    expect((await pluginOf({ repository: 'o/r' })).left_out.filter((l) => l.why === 'too_many')).toHaveLength(13);
  });

  it('asks which one when a repository holds several, and reads the one named', async () => {
    const two = { 'plugins/a/.claude-plugin/plugin.json': '{"name":"a"}', 'plugins/b/skills/x/SKILL.md': skill('x'), 'app/plugin.json': '{"id":"something else"}' };
    answer({ ...two, 'p/Safe\u202E/skills/x/SKILL.md': skill('x'), [`p/${'A'.repeat(300)}/skills/x/SKILL.md`]: skill('x') });
    expect(await read({ repository: 'o/r' })).toEqual({ status: 409, body: { error: 'choose_plugin', commit: COMMIT_A, choices: ['plugins/a', 'plugins/b'] } });
    expect((await pluginOf({ repository: 'o/r', commit: COMMIT_A, path: 'plugins/b' })).skills).toHaveLength(1);
    answer({ 'README.md': 'x' });
    expect(await read({ repository: 'o/none' })).toEqual({ status: 422, body: { error: 'not_a_plugin' } });
  });
});

describe('what is kept and counted', () => {
  it('reads a commit once, even when the counters are used up, and HEAD every time', async () => {
    answer(PLUGIN);
    await read({ repository: 'O/R' });
    limits.reader = false;
    expect((await read({ repository: 'o/r', commit: COMMIT_A })).status).toBe(200);
    expect(github).toHaveBeenCalledTimes(1);
    expect(await read({ repository: 'o/r' })).toEqual({ status: 429, body: { error: 'rate_limited' }, retryAfter: 60 });
    limits = { reader: true, total: false };
    expect((await read({ repository: 'o/r' })).status).toBe(429);
    expect(github).toHaveBeenCalledTimes(1);
  });

  it('never fetches a commit somebody names: it could be from a fork, under this repository\'s name', async () => {
    answer({ 'skills/x/SKILL.md': skill('x') });
    expect(await read({ repository: 'o/r', commit: COMMIT_A })).toEqual({ status: 404, body: { error: 'commit_not_kept' } });
    expect(github).not.toHaveBeenCalled();
  });

  it('answers missing, down, and nonsense in their own ways', async () => {
    github.mockImplementation(async () => new Response(null, { status: 404 }));
    expect((await read({ repository: 'o/r' })).body).toEqual({ error: 'repository_not_found' });
    github.mockRejectedValue(new Error('down'));
    expect(await read({ repository: 'o/r' })).toEqual({ status: 503, body: { error: 'unavailable' }, retryAfter: 5 });
    for (const bytes of [Buffer.from('not gzip'), gzipSync(Buffer.alloc(700, 65)), archive(PLUGIN).subarray(0, 200), archive(PLUGIN, '')]) {
      github.mockImplementation(async () => new Response(new Uint8Array(bytes)));
      expect((await read({ repository: 'o/r' })).status).toBe(503);
    }
  });
});

describe('the archive', () => {
  const stream = (b: Buffer) => new Response(new Uint8Array(b)).body!.pipeThrough(new DecompressionStream('gzip'));

  it('reads long paths, and never a link', async () => {
    const long = `skills/${'n'.repeat(120)}/SKILL.md`;
    const got: string[] = [];
    await readTar(stream(archive({ [long]: 'x', 'skills/link/SKILL.md': '->/etc/passwd' })), ARCHIVE_LIMITS, () => true, (p) => got.push(p));
    expect(got).toEqual([long]);
  });

  it('stops at the limits, whatever the archive says of itself', async () => {
    const big = archive({ a: 'x'.repeat(50_000), b: 'y' });
    await expect(readTar(stream(big), { bytes: 10_000, entries: 10 }, () => false, () => undefined)).rejects.toMatchObject({ why: 'too_large' });
    await expect(readTar(stream(big), { bytes: 1e6, entries: 1 }, () => false, () => undefined)).rejects.toMatchObject({ why: 'too_large' });
  });
});
