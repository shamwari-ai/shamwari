// The Mzizi plugin's skills: pinned text, which one fits a question, and who may ask.
import { describe, expect, it, vi } from 'vitest';
import bundle from '../src/mzizi-skills.json';
import { GUIDANCE_MAX_CHARS, GUIDANCE_MAX_QUESTION, PLUGIN_SKILLS, fits, guidanceFor, parseAsk, partsFor } from '../src/skills';

vi.mock('cloudflare:workers', () => ({
  WorkerEntrypoint: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

const names = (q: string, previous?: string) => guidanceFor(q, previous).map((s) => s.name);

describe('the bundled skills', () => {
  it('are the seven skills of the Mzizi plugin, each held to the hash it was copied with', async () => {
    expect(bundle.plugin).toBe('mzizi');
    expect(bundle.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(bundle.skills.map((s) => s.name).sort()).toEqual(
      ['discoverability', 'mukoko-design', 'mzizi-architecture', 'mzizi-backend', 'mzizi-design', 'mzizi-language', 'mzizi-roots'],
    );
    for (const s of bundle.skills) {
      expect(await sha256(s.instructions), s.name).toBe(s.sha256);
      expect(s.description.trim(), s.name).not.toBe('');
    }
  });

  it('gives every one a label and words that fit it', () => {
    expect(PLUGIN_SKILLS).toHaveLength(bundle.skills.length);
    for (const s of PLUGIN_SKILLS) expect(s.label.trim() && s.when.trim(), s.name).toBeTruthy();
  });
});

describe('which skill fits a question', () => {
  it('picks the narrow skill before Mzizi design, and Mzizi design for anything else about Mzizi', () => {
    expect(names('How do I add a Mzizi component to my Astro site?')).toEqual(['mzizi-roots']);
    expect(names('What does mz check report for a .mz file?')).toEqual(['mzizi-language']);
    expect(names('Which shell does a Mzizi app mount first?')).toEqual(['mzizi-architecture']);
    expect(names('How is the Mzizi MCP deployed?')).toEqual(['mzizi-backend']);
    expect(names('Can I recolour the Mukoko logo?')).toEqual(['mukoko-design']);
    expect(names('Why does my link preview show no image?')).toEqual(['discoverability']);
    expect(names('What is the smallest touch target in Mzizi?')).toEqual(['mzizi-design']);
  });

  it('never gives more than one, and none for a question that is not about these', () => {
    expect(names('Mzizi component colours and the Mzizi helix')).toHaveLength(1);
    expect(names('What is the VAT rate in Zimbabwe?')).toEqual([]);
    expect(names('Ndingaita sei kuti ndiwane basa?')).toEqual([]);
    // Whole words: "mzizi" inside another word is not Mzizi.
    expect(fits('the emzizini road', 'mzizi')).toBe(false);
  });

  it('reads a short follow-up as part of the question before it, and a long one on its own', () => {
    expect(names('And on a desktop?', 'What is the smallest touch target in Mzizi?')).toEqual(['mzizi-design']);
    expect(names('Thanks. Now tell me how value added tax works for a small shop', 'What is the smallest touch target in Mzizi?')).toEqual([]);
  });

  it('returns a small skill as it was copied, without the words used to pick it', () => {
    const [s] = guidanceFor('How do I use the Mukoko logo?');
    expect(s).toEqual({
      plugin: 'mzizi',
      name: 'mukoko-design',
      label: 'Mukoko brand files',
      description: bundle.skills.find((x) => x.name === 'mukoko-design')!.description,
      instructions: bundle.skills.find((x) => x.name === 'mukoko-design')!.instructions,
    });
  });
});

describe('a short question after one about Mzizi', () => {
  const before = 'What is the smallest touch target in Mzizi?';

  it.each(['And on a desktop?', 'why is it 45px?', 'What about buttons?', 'Is that the same on iPad?', 'ok and tablets?'])('"%s" leans on it, and gets the skill', (q) => {
    expect(names(q, before)).toEqual(['mzizi-design']);
  });

  it.each(['What is the capital of Zambia?', 'Weather in Harare today?', 'Thanks!', 'Translate hello into Shona'])('"%s" stands alone, and gets none', (q) => {
    expect(names(q, before)).toEqual([]);
  });
});

describe('how much of a skill goes with a question', () => {
  const full = (name: string) => bundle.skills.find((x) => x.name === name)!.instructions;

  it('never more than the allowance, whichever skill and whatever is asked', () => {
    for (const s of PLUGIN_SKILLS) {
      for (const q of ['mzizi', 'What is the smallest touch target?', 'x'.repeat(500)]) {
        expect(partsFor(s.instructions, q).length, `${s.name}: ${q.slice(0, 20)}`).toBeLessThanOrEqual(GUIDANCE_MAX_CHARS);
      }
    }
    for (const q of ['What is the smallest touch target in Mzizi?', 'How do I add a Mzizi component?', 'mzizi language contract']) {
      expect(guidanceFor(q)[0]!.instructions.length, q).toBeLessThanOrEqual(GUIDANCE_MAX_CHARS);
    }
  });

  it('keeps the parts that share words with the question, in the order of the skill', () => {
    const got = partsFor(full('mzizi-design'), 'What is the smallest touch target in Mzizi?');
    expect(got).toContain('45px hit region on touch, 24px on a desktop');
    expect(got.startsWith(full('mzizi-design').slice(0, 100))).toBe(true);
    const contract = partsFor(full('mzizi-language'), 'How do I write a contract in the Mzizi language?');
    expect(contract).toContain('## Contracts');
    const order = (contract.match(/^#{2,3} .*/gm) ?? []).map((h) => full('mzizi-language').indexOf(h.replace(' (continued)', '')));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('adds nothing of its own except a heading on a part that was split, and never cuts a code block open', () => {
    for (const s of PLUGIN_SKILLS) {
      const got = partsFor(s.instructions, 'install component token colour contract');
      for (const line of got.split('\n')) {
        if (line.trim()) expect(s.instructions.includes(line.replace(/ \(continued\)$/, '')), `${s.name}: ${line.slice(0, 60)}`).toBe(true);
      }
      expect((got.match(/^\s*```/gm) ?? []).length % 2, s.name).toBe(0);
    }
  });

  it('for a short follow-up, looks for the words of both questions', () => {
    const [s] = guidanceFor('and on a desktop?', 'What is the smallest touch target in Mzizi?');
    expect(s!.name).toBe('mzizi-design');
    expect(s!.instructions).toContain('45px hit region on touch');
  });
});

describe('what the gateway may send', () => {
  it('takes a question and the one before it, and nothing malformed or pasted', () => {
    expect(parseAsk({ question: 'mzizi' })).toEqual({ question: 'mzizi' });
    expect(parseAsk({ question: 'and?', previous: 'mzizi' })).toEqual({ question: 'and?', previous: 'mzizi' });
    expect(parseAsk({ question: 'and?', previous: 'x'.repeat(GUIDANCE_MAX_QUESTION + 1) })).toEqual({ question: 'and?' });
    for (const bad of [null, 'mzizi', {}, { question: '' }, { question: 7 }, { question: 'q', previous: 7 }, { question: 'x'.repeat(GUIDANCE_MAX_QUESTION + 1) }]) {
      expect(parseAsk(bad)).toBeNull();
    }
  });

  it('answers only the gateway, and never reads who is asking', async () => {
    const { default: Plugins, ALLOWED_CALLER } = await import('../src/index');
    const make = (props: unknown) => new (Plugins as unknown as new (ctx: unknown, env: unknown) => InstanceType<typeof Plugins>)({ props }, {});
    expect(await make({}).guidance({ question: 'mzizi' })).toEqual({ status: 403, body: { error: 'caller_not_allowed' } });
    expect((await make({ caller: 'someone-else' }).guidance({ question: 'mzizi' })).status).toBe(403);
    expect((await make({ caller: ALLOWED_CALLER }).guidance({})).status).toBe(400);
    const ok = await make({ caller: ALLOWED_CALLER }).guidance({ question: 'What are the Mzizi design tokens?' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ version: bundle.version, skills: [{ name: 'mzizi-design' }] });
    expect((await make({ caller: ALLOWED_CALLER }).guidance({ question: 'What is the VAT rate?' })).body).toEqual({ version: bundle.version, skills: [] });
  });
});
