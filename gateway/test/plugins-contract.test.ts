// The gateway's half of the agreement with the plugin Workers, which are in a repository of their own
// (shamwari-ai/plugins). That repository runs the other half against the same file, contract/plugins.json. When this
// fails, the two sides no longer agree: change the file in both, and release the Workers first.
import { beforeEach, describe, expect, it } from 'vitest';
import { ADDED_SKILL_MAX, checkedPlugins, loadAddedSkills } from '../src/added-skills';
import { handleMcpCall, handleMcpList, PLUGINS_TIMEOUT_MS } from '../src/mcp';
import { askPluginLookup, PLUGIN_LOOKUP_MAX_CHARS, PLUGIN_LOOKUP_MAX_ITEMS, PLUGIN_LOOKUP_MAX_QUESTION, PLUGIN_LOOKUP_TIMEOUT_MS, resetPluginLookupBreaker } from '../src/plugin-lookup';
import { askPluginSkills, PLUGIN_SKILLS_MAX_QUESTION, resetPluginSkillsBreaker } from '../src/plugin-skills';
import type { AuthContext, Env, Message } from '../src/types';
import { WORKOS_KEY_TYPE } from '../src/workos';
import contract from './contract/plugins.json';
import raw from '../wrangler.jsonc?raw';

const { calls, limits } = contract;
const AUTH: AuthContext = { apiKeyId: 'p1', ownerEntityId: 'e1', ownerPersonId: null, keyType: 'standard', tier: 'community', monthlyTokenCap: 100_000 };

/** Workers that give the agreed answer and note what they were given. */
function agreed() {
  const seen: Partial<Record<keyof typeof calls, unknown[]>> = {};
  const worker = (name: string) =>
    Object.fromEntries(
      Object.entries(calls)
        .filter(([, c]) => c.worker === name)
        .map(([call, c]) => [call, async (...args: unknown[]) => ((seen[call as keyof typeof calls] = args), c.answer)]),
    );
  return { seen, env: { PLUGINS: worker('shamwari-plugins'), PLUGINS_EXTERNAL: worker('shamwari-plugins-external') } as unknown as Env };
}

const [asked] = calls.guidance.args;
const chat: Message[] = [
  { role: 'user', content: asked!.previous },
  { role: 'assistant', content: '45px.' },
  { role: 'user', content: asked!.question },
];
const request = (body?: unknown) => new Request('https://gw.example/v1/mcp', body ? { method: 'POST', body: JSON.stringify(body) } : {});

beforeEach(() => {
  resetPluginSkillsBreaker();
  resetPluginLookupBreaker();
});

describe('what the gateway sends, and what it makes of the answer', () => {
  it('list', async () => {
    const { env, seen } = agreed();
    const res = await handleMcpList(request(), env, AUTH);
    expect(seen.list).toEqual(calls.list.args);
    expect(await res.json()).toEqual(calls.list.answer.body);
  });

  it('call', async () => {
    const { env, seen } = agreed();
    const res = await handleMcpCall(request(calls.call.args[1]), env, AUTH);
    expect(seen.call).toEqual(calls.call.args);
    expect(await res.json()).toEqual(calls.call.answer.body);
  });

  it('guidance', async () => {
    const { env, seen } = agreed();
    const [skill] = await askPluginSkills(env, chat);
    expect(seen.guidance).toEqual(calls.guidance.args);
    const given = calls.guidance.answer.body.skills[0]!;
    expect(skill).toMatchObject({ name: given.label, description: given.description });
    expect(skill!.instructions).toContain(given.instructions);
  });

  it('lookup', async () => {
    const { env, seen } = agreed();
    const [source] = await askPluginLookup(env, chat);
    expect(seen.lookup).toEqual(calls.lookup.args);
    const given = calls.lookup.answer.body.items[0]!;
    expect(source).toMatchObject({ title: given.title, content: given.content, authority: given.authority, source_url: given.url });
  });

  it('read', async () => {
    const { env, seen } = agreed();
    const { repository, commit, path } = calls.read.args[1] as { repository: string; commit: string; path: string };
    const { name, text } = calls.read.answer.body.plugin.skills[0]!;
    expect(await loadAddedSkills(env, [{ repository, commit, path, name }])).toEqual({ skills: [{ repository, name, text }], unread: [] });
    expect(seen.read).toEqual(calls.read.args);
  });

  it('checked', async () => {
    const { env, seen } = agreed();
    const res = await checkedPlugins(env, { ...AUTH, keyType: WORKOS_KEY_TYPE });
    expect(seen.checked).toEqual(calls.checked.args);
    expect(await res.json()).toEqual(calls.checked.answer.body);
  });
});

it('keeps the limits both sides count on', () => {
  expect([PLUGIN_SKILLS_MAX_QUESTION, PLUGIN_LOOKUP_MAX_QUESTION]).toEqual([limits.questionChars, limits.questionChars]);
  expect(ADDED_SKILL_MAX).toBe(limits.addedSkillChars);
  expect(PLUGIN_LOOKUP_MAX_ITEMS).toBe(limits.lookupItems);
  expect(PLUGIN_LOOKUP_MAX_CHARS).toBe(limits.lookupItemChars);
  expect(PLUGIN_LOOKUP_TIMEOUT_MS).toBe(limits.lookupWaitMs);
  expect(PLUGINS_TIMEOUT_MS).toBe(limits.callWaitMs);
});

it('says who it is on both bindings', () => {
  for (const worker of new Set(Object.values(calls).map((c) => c.worker))) {
    expect(raw.replace(/\s+/g, '')).toContain(`"service":"${worker}","props":{"caller":"${contract.caller}"}`);
  }
});
