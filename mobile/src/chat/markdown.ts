/**
 * A small, safe markdown parser for ASSISTANT answers (nothing a person types
 * goes through it). The output is a tree of blocks and inline marks; the view
 * turns that into React Native Text. There is no HTML pass-through: a
 * "<script>" in an answer is shown as the characters it is. Links are allowed
 * only for http:, https: and mailto:.
 *
 * Linear in the size of the answer: no lookbehind, nesting stops at MAX_INLINE,
 * and an answer over MAX_CHARS is shown as one plain paragraph.
 *
 * Supported: **bold**, *italic*, ~~struck~~, `code`, fenced code, # headings,
 * - and 1. lists, > quotes, --- rules, [links](https://...), bare https://
 * addresses and | tables | (drawn as rows of cells).
 */

const MAX_CHARS = 60_000;
const MAX_INLINE = 5;

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'strong' | 'em' | 'del' | 'code'; kids: Inline[] }
  | { t: 'a'; href: string; kids: Inline[] };

export type Block =
  | { t: 'p' | 'quote'; kids: Inline[] }
  | { t: 'h'; level: number; kids: Inline[] }
  | { t: 'ul' | 'ol'; items: Inline[][] }
  | { t: 'pre'; v: string }
  | { t: 'hr' }
  | { t: 'table'; rows: Inline[][][] };

/** An address a person may be sent to: http(s) and mailto only. */
export function safeHref(u: string): string | null {
  try {
    const x = new URL(u);
    return x.protocol === 'http:' || x.protocol === 'https:' || x.protocol === 'mailto:' ? x.href : null;
  } catch {
    return null;
  }
}

const isAlnum = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

function takeUntil(s: string, i: number, close: string): number {
  const at = s.indexOf(close, i);
  return at === -1 ? -1 : at;
}

/** The marks inside one run of text. */
export function parseInline(s: string, depth = 0): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  let i = 0;
  const flush = () => {
    if (buf) {
      out.push({ t: 'text', v: buf });
      buf = '';
    }
  };
  const wrap = (t: 'strong' | 'em' | 'del' | 'code', inner: string, next: number) => {
    flush();
    out.push({ t, kids: t === 'code' || depth >= MAX_INLINE ? [{ t: 'text', v: inner }] : parseInline(inner, depth + 1) });
    i = next;
  };

  while (i < s.length) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < s.length) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '\n') {
      flush();
      out.push({ t: 'br' });
      i++;
      continue;
    }
    if (c === '`') {
      const end = takeUntil(s, i + 1, '`');
      if (end !== -1) {
        wrap('code', s.slice(i + 1, end), end + 1);
        continue;
      }
    }
    if ((c === '*' || c === '_') && s[i + 1] === c) {
      const mark = c + c;
      const end = s.indexOf(mark, i + 2);
      if (end !== -1 && end > i + 2) {
        wrap('strong', s.slice(i + 2, end), end + 2);
        continue;
      }
    }
    if (c === '~' && s[i + 1] === '~') {
      const end = s.indexOf('~~', i + 2);
      if (end !== -1 && end > i + 2) {
        wrap('del', s.slice(i + 2, end), end + 2);
        continue;
      }
    }
    if ((c === '*' || c === '_') && s[i + 1] !== c) {
      // Emphasis opens at a word edge so snake_case and 2*3 stay as typed.
      const prev = s[i - 1];
      if (!isAlnum(prev)) {
        const end = s.indexOf(c, i + 1);
        if (end !== -1 && end > i + 1 && !isAlnum(s[end + 1])) {
          wrap('em', s.slice(i + 1, end), end + 1);
          continue;
        }
      }
    }
    if (c === '[') {
      const close = s.indexOf(']', i + 1);
      if (close !== -1 && s[close + 1] === '(') {
        // Nested parentheses are part of the address (`javascript:alert(1)`), so scan to the matching close.
        let depthParen = 1;
        let end = close + 2;
        while (end < s.length && depthParen) {
          if (s[end] === '(') depthParen++;
          else if (s[end] === ')') depthParen--;
          if (depthParen) end++;
        }
        if (depthParen === 0) {
          const label = s.slice(i + 1, close);
          const href = safeHref(s.slice(close + 2, end).trim());
          flush();
          if (href) out.push({ t: 'a', href, kids: depth >= MAX_INLINE ? [{ t: 'text', v: label }] : parseInline(label, depth + 1) });
          else out.push({ t: 'text', v: label || s.slice(close + 2, end) });
          i = end + 1;
          continue;
        }
      }
    }
    if ((c === 'h' && s.startsWith('https://', i)) || (c === 'h' && s.startsWith('http://', i))) {
      let end = i;
      while (end < s.length && !/[\s<>"']/.test(s[end]!)) end++;
      const raw = s.slice(i, end).replace(/[),.;:]+$/, '');
      const href = safeHref(raw);
      if (href) {
        flush();
        out.push({ t: 'a', href, kids: [{ t: 'text', v: raw }] });
        i += raw.length;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

const heading = /^(#{1,6})\s+(.*)$/;
const ulItem = /^[-*+]\s+(.*)$/;
const olItem = /^(\d+)[.)]\s+(.*)$/;
const quote = /^>\s?(.*)$/;
const fence = /^```/;
const rule = /^(?:[-*_]\s*){3,}$/;
const tableSep = /^\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/;
const tableRow = /^\|(.+)\|?\s*$/;

function cells(line: string): string[] {
  const inner = line.replace(/^\|/, '').replace(/\|$/, '');
  return inner.split('|').map((c) => c.trim());
}

/** Parse an answer into blocks the view can draw. */
export function parseMarkdown(raw: string): Block[] {
  const src = raw.replace(/\r\n?/g, '\n');
  if (src.length > MAX_CHARS) return [{ t: 'p', kids: [{ t: 'text', v: src }] }];
  const lines = src.split('\n');
  const blocks: Block[] = [];
  let i = 0;

  const flushPara = (buf: string[]) => {
    if (!buf.length) return;
    blocks.push({ t: 'p', kids: parseInline(buf.join('\n')) });
    buf.length = 0;
  };

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (fence.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !fence.test(lines[i]!)) {
        body.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // closing fence, if there is one
      blocks.push({ t: 'pre', v: body.join('\n') });
      continue;
    }
    if (rule.test(line.trim())) {
      blocks.push({ t: 'hr' });
      i++;
      continue;
    }
    const h = heading.exec(line);
    if (h) {
      blocks.push({ t: 'h', level: h[1]!.length, kids: parseInline(h[2]!) });
      i++;
      continue;
    }
    if (quote.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && quote.test(lines[i]!)) {
        buf.push(quote.exec(lines[i]!)![1]!);
        i++;
      }
      blocks.push({ t: 'quote', kids: parseInline(buf.join('\n')) });
      continue;
    }
    if (ulItem.test(line)) {
      const items: Inline[][] = [];
      while (i < lines.length && ulItem.test(lines[i]!)) {
        items.push(parseInline(ulItem.exec(lines[i]!)![1]!));
        i++;
      }
      blocks.push({ t: 'ul', items });
      continue;
    }
    if (olItem.test(line)) {
      const items: Inline[][] = [];
      while (i < lines.length && olItem.test(lines[i]!)) {
        items.push(parseInline(olItem.exec(lines[i]!)![2]!));
        i++;
      }
      blocks.push({ t: 'ol', items });
      continue;
    }
    if (tableRow.test(line) && i + 1 < lines.length && tableSep.test(lines[i + 1]!)) {
      const rows: Inline[][][] = [cells(line).map((c) => parseInline(c))];
      i += 2;
      while (i < lines.length && tableRow.test(lines[i]!)) {
        rows.push(cells(lines[i]!).map((c) => parseInline(c)));
        i++;
      }
      blocks.push({ t: 'table', rows });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !fence.test(lines[i]!) && !heading.test(lines[i]!) && !ulItem.test(lines[i]!) && !olItem.test(lines[i]!) && !quote.test(lines[i]!) && !rule.test(lines[i]!.trim())) {
      para.push(lines[i]!);
      i++;
    }
    flushPara(para);
  }
  return blocks.length ? blocks : [{ t: 'p', kids: [{ t: 'text', v: src }] }];
}

const flatten = (kids: Inline[]): string =>
  kids
    .map((k) => {
      if (k.t === 'text') return k.v;
      if (k.t === 'br') return '\n';
      if (k.t === 'a') {
        const label = flatten(k.kids);
        return label && label !== k.href ? `${label} (${k.href})` : k.href;
      }
      return flatten(k.kids);
    })
    .join('');

/** The answer as plain words, for Copy and Share. Marks are stripped; link addresses stay. */
export function plainText(raw: string): string {
  return parseMarkdown(raw)
    .map((b) => {
      if (b.t === 'p' || b.t === 'quote' || b.t === 'h') return flatten(b.kids);
      if (b.t === 'ul') return b.items.map((it) => `- ${flatten(it)}`).join('\n');
      if (b.t === 'ol') return b.items.map((it, n) => `${n + 1}. ${flatten(it)}`).join('\n');
      if (b.t === 'pre') return b.v;
      if (b.t === 'table') return b.rows.map((r) => r.map(flatten).join(' · ')).join('\n');
      return '';
    })
    .filter(Boolean)
    .join('\n\n')
    .trim();
}
