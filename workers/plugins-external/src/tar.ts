/**
 * Reads the files of a `git archive` tar (what codeload.github.com sends) as they arrive, keeping only those asked for.
 * The archive was made by GitHub out of a stranger's files, so every size in it is checked before it is believed.
 */
const BLOCK = 512;
const PAX_MAX = 64 * 1024;

export class Unreadable extends Error {
  constructor(readonly why: 'too_large' | 'not_an_archive') {
    super(why);
  }
}

export interface Entry {
  /** The path inside the repository. */
  path: string;
  size: number;
}

export interface Limits {
  /** The whole archive, unpacked. */
  bytes: number;
  entries: number;
}

const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const field = (b: Uint8Array, at: number, length: number): string => {
  const f = b.subarray(at, at + length);
  const end = f.indexOf(0);
  return text(end < 0 ? f : f.subarray(0, end));
};
const octal = (b: Uint8Array, at: number, length: number): number => {
  const v = field(b, at, length).trim();
  // Only a file over 8 GB needs the other way of writing a size.
  if (!/^[0-7]*$/.test(v)) throw new Unreadable('not_an_archive');
  return v ? parseInt(v, 8) : 0;
};

/** `<length> <key>=<value>\n`, over and over. */
function pax(b: Uint8Array): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  let at = 0;
  while (at < b.length) {
    const space = b.indexOf(32, at);
    const length = space < 0 ? NaN : Number(text(b.subarray(at, space)));
    if (!Number.isInteger(length) || length <= space - at + 1 || at + length > b.length) throw new Unreadable('not_an_archive');
    const record = text(b.subarray(space + 1, at + length - 1));
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
}

/** The bytes of a stream, taken in the amounts asked for. */
class Taker {
  private chunk: Uint8Array = new Uint8Array(0);
  private seen = 0;
  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
    private readonly max: number,
  ) {}

  private async more(): Promise<boolean> {
    const { done, value } = await this.reader.read();
    if (done) return false;
    this.seen += value.length;
    if (this.seen > this.max) throw new Unreadable('too_large');
    this.chunk = value;
    return true;
  }

  /** The next `n` bytes, or null when the stream has ended before any of them. */
  async take(n: number): Promise<Uint8Array | null> {
    const out = new Uint8Array(n);
    let have = 0;
    while (have < n) {
      if (!this.chunk.length && !(await this.more())) {
        if (!have) return null;
        throw new Unreadable('not_an_archive');
      }
      const part = this.chunk.subarray(0, n - have);
      out.set(part, have);
      have += part.length;
      this.chunk = this.chunk.subarray(part.length);
    }
    return out;
  }

  async body(n: number): Promise<Uint8Array> {
    const b = await this.take(n);
    if (!b) throw new Unreadable('not_an_archive');
    return b;
  }

  async skip(n: number): Promise<void> {
    let left = n;
    while (left > 0) {
      if (!this.chunk.length && !(await this.more())) throw new Unreadable('not_an_archive');
      const part = Math.min(left, this.chunk.length);
      this.chunk = this.chunk.subarray(part);
      left -= part;
    }
  }
}

/**
 * Calls `want` for each file; when it says yes, `keep` gets the text. Gives the commit the archive was made from, which
 * git writes at its start. Links are never followed: they are left out like anything else that is not a plain file.
 */
export async function readTar(tar: ReadableStream<Uint8Array>, limits: Limits, want: (e: Entry) => boolean, keep: (path: string, text: string) => void): Promise<string> {
  const reader = tar.getReader();
  const t = new Taker(reader, limits.bytes);
  let commit = '';
  let longPath = '';
  let entries = 0;
  try {
    for (;;) {
      const head = await t.take(BLOCK);
      // It ends in empty blocks. One that stops anywhere else was cut short.
      if (!head) throw new Unreadable('not_an_archive');
      if (head[0] === 0) break;
      if (field(head, 257, 5) !== 'ustar') throw new Unreadable('not_an_archive');
      if (++entries > limits.entries) throw new Unreadable('too_large');
      const size = octal(head, 124, 12);
      const padding = (BLOCK - (size % BLOCK)) % BLOCK;
      const type = String.fromCharCode(head[156]!);
      if (type === 'g' || type === 'x') {
        if (size > PAX_MAX) throw new Unreadable('not_an_archive');
        const records = pax(await t.body(size));
        // Another size than the header's: git writes one only for a file over 8 GB.
        if (records.size !== undefined) throw new Unreadable('not_an_archive');
        await t.skip(padding);
        if (type === 'g') commit ||= records.comment ?? '';
        else longPath = records.path ?? '';
        continue;
      }
      const prefix = field(head, 345, 155);
      const full = longPath || (prefix ? `${prefix}/` : '') + field(head, 0, 100);
      longPath = '';
      // Everything is in one folder named after the repository.
      const path = full.slice(full.indexOf('/') + 1);
      if ((type === '0' || type === '\0') && path && want({ path, size })) {
        keep(path, text(await t.body(size)));
        await t.skip(padding);
      } else await t.skip(size + padding);
    }
  } finally {
    // Stops the download when the reading stops early.
    void reader.cancel().catch(() => undefined);
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Unreadable('not_an_archive');
  return commit;
}
