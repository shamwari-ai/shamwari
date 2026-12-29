// The production vars live in wrangler.jsonc because `wrangler deploy` replaces dashboard
// vars. These fail on the mistakes that would silently break or weaken sign-in at deploy time.
import { describe, expect, it } from 'vitest';
import raw from '../wrangler.jsonc?raw';
import { REPOSITORY_RATE_LIMIT, REPOSITORY_RATE_WINDOW_SEC, REPOSITORY_TOTAL_LIMIT } from '../src/repositories';

// jsonc: drop // line comments (none of our values contain "//" outside a URL's "://"), trailing commas.
const config = JSON.parse(
  raw
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,(\s*[}\]])/g, '$1'),
) as {
  vars: Record<string, string>;
  durable_objects?: { bindings: { name: string; class_name: string }[] };
  migrations?: { tag: string; new_sqlite_classes?: string[] }[];
  routes?: { pattern: string; custom_domain?: boolean }[];
  analytics_engine_datasets?: { binding: string; dataset: string }[];
  services?: { binding: string; service: string; props?: Record<string, unknown> }[];
  ai_search?: { binding: string; instance_name: string }[];
  ratelimits?: { name: string; namespace_id: string; simple: { limit: number; period: number } }[];
};

describe('wrangler.jsonc production vars', () => {
  const v = config.vars;

  it('enables WorkOS with a complete, well-formed configuration', () => {
    const ids = (v.WORKOS_CLIENT_ID ?? '').split(',');
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(id).toMatch(/^client_[0-9A-Z]{26}$/);
    for (const iss of (v.WORKOS_ISSUER ?? '').split(',')) expect(iss).toMatch(/^https:\/\/(accounts|auth)\.mukoko\.com(\/\S+)?$/);
    expect(Number.isInteger(Number(v.WORKOS_MONTHLY_TOKEN_CAP))).toBe(true);
    expect(Number(v.WORKOS_MONTHLY_TOKEN_CAP)).toBeGreaterThan(0);
  });

  it('leaves the audience unset rather than blank (blank is a configuration error)', () => {
    expect('WORKOS_AUDIENCE' in v ? v.WORKOS_AUDIENCE.trim() : 'unset').not.toBe('');
  });

  it('never sets a secret as a plain var', () => {
    for (const name of Object.keys(v)) {
      expect(name).not.toMatch(/TOKEN$|SECRET|PASSWORD|KEY$/);
    }
  });

  it('binds the per-person usage counter, on SQLite storage', () => {
    expect(config.durable_objects?.bindings).toContainEqual({ name: 'PERSON_USAGE', class_name: 'PersonUsage' });
    expect(config.migrations?.flatMap((m) => m.new_sqlite_classes ?? [])).toContain('PersonUsage');
  });

  it('keeps Mind off and Core on https', () => {
    expect(v.MIND_AVAILABLE).toBe('false');
    expect(v.CORE_URL).toMatch(/^https:\/\//);
  });

  it('puts the gateway on api.shamwari.ai as a custom domain', () => {
    expect(config.routes).toContainEqual({ pattern: 'api.shamwari.ai', custom_domain: true });
  });

  it('binds the privacy-safe Analytics Engine dataset', () => {
    expect(config.analytics_engine_datasets).toContainEqual({
      binding: 'METRICS',
      dataset: 'shamwari_gateway',
    });
  });

  it('leaves AI Search off and unbound until the public-docs instance exists', () => {
    expect(config.vars.AI_SEARCH).toBe('off');
    expect(config.ai_search ?? []).toEqual([]);
  });

  it('reaches plugins only through the plugins Worker, naming itself, and never D1', () => {
    expect(config.services).toContainEqual({ binding: 'PLUGINS', service: 'shamwari-plugins', props: { caller: 'shamwari-gateway' } });
    // The MCP servers and the limiter belong to shamwari-ai/plugins now. Bound here as well, they would be a second way in.
    expect((config.services ?? []).filter((x) => x.binding.endsWith('_MCP'))).toEqual([]);
    expect((config.ratelimits ?? []).filter((x) => x.name.startsWith('MCP'))).toEqual([]);
    expect(JSON.stringify(config)).not.toMatch(/d1_databases|"d1"/i);
  });

  it("reads other people's plugins through their own Worker, naming itself", () => {
    expect(config.services).toContainEqual({ binding: 'PLUGINS_EXTERNAL', service: 'shamwari-plugins-external', props: { caller: 'shamwari-gateway' } });
  });

  it('reads repositories through the Projects module', () => {
    expect(config.services).toContainEqual({ binding: 'PROJECTS', service: 'shamwari-projects' });
  });

  it('has one services list: a second one in the file would silently replace the first', () => {
    expect(raw.match(/^\s*"services"\s*:/gm)?.length).toBe(1);
  });

  it('counts repository reads with the Rate Limiting binding, at the limits the code names', () => {
    expect(config.ratelimits).toEqual([
      { name: 'REPOSITORY_LIMITER', namespace_id: '457003', simple: { limit: REPOSITORY_RATE_LIMIT, period: REPOSITORY_RATE_WINDOW_SEC } },
      { name: 'REPOSITORY_TOTAL_LIMITER', namespace_id: '457004', simple: { limit: REPOSITORY_TOTAL_LIMIT, period: REPOSITORY_RATE_WINDOW_SEC } },
    ]);
  });
});

describe('the Servers API binding', () => {
  it('names this gateway, which is all that lets it call without a key', () => {
    expect(config.services).toContainEqual({
      binding: 'SERVERS_API',
      service: 'nyuchi-servers-api-edge',
      props: { caller: 'shamwari-gateway' },
    });
  });
});

describe('the live services binding', () => {
  it('points at the private Worker for weather, events and places', () => {
    expect(config.services).toContainEqual({ binding: 'LIVE', service: 'shamwari-live' });
  });
});

describe('saved chats', () => {
  it('are on for named accounts only, given as hashes, until the owner says everyone', () => {
    expect(config.services).toContainEqual({ binding: 'CHATS', service: 'shamwari-chats' });
    expect(config.vars.SAVED_CHATS).toMatch(/^(off|sha256:[0-9a-f]{64}(,\s*sha256:[0-9a-f]{64})*)$/);
  });
});
