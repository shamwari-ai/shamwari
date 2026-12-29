import { gzipSync } from 'node:zlib';

export const COMMIT_A = 'a'.repeat(40);

const block = (n: number) => Buffer.alloc(n);
function header(path: string, size: number, type: string): Buffer {
  const b = block(512);
  b.write(path.slice(0, 100), 0);
  b.write('0000644\0', 100);
  b.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  b.write(type, 156);
  b.write('ustar\x0000', 257);
  return b;
}
const body = (text: string | Buffer) => {
  const b = Buffer.from(text);
  return Buffer.concat([b, block((512 - (b.length % 512)) % 512)]);
};
export const record = (key: string, value: string): string => {
  const rest = ` ${key}=${value}\n`;
  let n = Buffer.byteLength(rest) + 1;
  while (String(n).length + Buffer.byteLength(rest) !== n) n = String(n).length + Buffer.byteLength(rest);
  return `${n}${rest}`;
};
const special = (type: 'g' | 'x', text: string) => Buffer.concat([header('pax', Buffer.byteLength(text), type), body(text)]);

/** An archive as GitHub sends it: the commit first, then every file in one folder. A `->` value is a link. */
export function archive(files: Record<string, string>, commit = COMMIT_A): Buffer {
  const parts = commit ? [special('g', record('comment', commit))] : [];
  for (const [path, text] of Object.entries(files)) {
    const full = `repo-HEAD/${path}`;
    if (full.length > 100) parts.push(special('x', record('path', full)));
    if (text.startsWith('->')) parts.push(header(full, 0, '2'));
    else parts.push(header(full, Buffer.byteLength(text), '0'), body(text));
  }
  return gzipSync(Buffer.concat([...parts, block(1024)]));
}
