import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdown, plainText, safeHref } from '../src/chat/markdown';

describe('safeHref', () => {
  it('allows http(s) and mailto, and refuses javascript and relative addresses', () => {
    expect(safeHref('https://example.com/a')).toBe('https://example.com/a');
    expect(safeHref('http://example.com/a')).toBe('http://example.com/a');
    expect(safeHref('mailto:ask@example.com')).toBe('mailto:ask@example.com');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('/local')).toBeNull();
  });
});

describe('parseMarkdown', () => {
  it('reads bold, italic, code and a safe link', () => {
    const [p] = parseMarkdown('See **section 56** and *care*, `s 56`, [Act](https://example.com/act).');
    expect(p?.t).toBe('p');
    if (p?.t !== 'p') return;
    expect(p.kids.some((k) => k.t === 'strong')).toBe(true);
    expect(p.kids.some((k) => k.t === 'em')).toBe(true);
    expect(p.kids.some((k) => k.t === 'code')).toBe(true);
    const link = p.kids.find((k) => k.t === 'a');
    expect(link && link.t === 'a' && link.href).toBe('https://example.com/act');
  });

  it('shows a javascript: link as its label, never as an address', () => {
    const kids = parseInline('[tap](javascript:alert(1))');
    expect(kids).toEqual([{ t: 'text', v: 'tap' }]);
  });

  it('treats HTML as the characters it is', () => {
    const [p] = parseMarkdown('<script>alert(1)</script>');
    expect(p).toEqual({ t: 'p', kids: [{ t: 'text', v: '<script>alert(1)</script>' }] });
  });

  it('reads headings, lists, quotes, fences and rules', () => {
    const blocks = parseMarkdown('# Title\n\n- one\n- two\n\n> quoted\n\n```\ncode\n```\n\n---');
    expect(blocks.map((b) => b.t)).toEqual(['h', 'ul', 'quote', 'pre', 'hr']);
  });

  it('leaves snake_case and 2*3 as typed', () => {
    expect(parseInline('snake_case and 2*3')).toEqual([{ t: 'text', v: 'snake_case and 2*3' }]);
  });
});

describe('plainText', () => {
  it('strips marks and keeps a link address for Copy and Share', () => {
    expect(plainText('See **section 56** in [the Act](https://example.com/act).')).toBe(
      'See section 56 in the Act (https://example.com/act).',
    );
  });
});
