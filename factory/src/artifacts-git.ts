import git from "isomorphic-git";
import http from "isomorphic-git/http/web";
import { MemoryFS } from "./memory-fs";

/**
 * Git writer used by the Cloudflare Artifacts adapter. The Workers binding
 * creates repos and reads files; isomorphic-git commits and pushes.
 *
 * Artifacts tokens look like `art_v2_<route>_<secret>?expires=<unix>`. Git
 * Basic auth wants only the secret as the password, username `x`.
 */

export interface GitCommitInput {
  remote: string;
  token: string;
  branch: string;
  message: string;
  files: Record<string, string>;
}

export interface GitWriter {
  commitAndPush(input: GitCommitInput): Promise<{ commit: string }>;
}

export function tokenSecret(token: string): string {
  return token.split("?expires=")[0] ?? token;
}

const AUTHOR = { name: "Shamwari Factory", email: "factory@shamwari.ai" };

async function ensureDir(fs: MemoryFS, dir: string, filepath: string) {
  const parts = filepath.split("/").filter(Boolean);
  parts.pop();
  let cur = dir;
  for (const p of parts) {
    cur = `${cur}/${p}`;
    await fs.promises.mkdir(cur, { recursive: true });
  }
}

export const isomorphicGitWriter: GitWriter = {
  async commitAndPush(input) {
    const fs = new MemoryFS();
    const dir = "/workspace";
    const auth = {
      username: "x",
      password: tokenSecret(input.token),
    };
    let cloned = false;
    try {
      await git.clone({
        fs,
        http,
        dir,
        url: input.remote,
        ref: input.branch,
        singleBranch: true,
        depth: 1,
        onAuth: () => auth,
      });
      cloned = true;
    } catch {
      await git.init({ fs, dir, defaultBranch: input.branch });
    }

    const existing = cloned
      ? await listFiles(fs, dir)
      : [];
    const wanted = new Set(Object.keys(input.files));
    for (const path of existing) {
      if (path.startsWith(".git/") || path === ".git") continue;
      if (!wanted.has(path)) {
        await fs.promises.unlink(`${dir}/${path}`);
        await git.remove({ fs, dir, filepath: path });
      }
    }
    for (const [path, content] of Object.entries(input.files)) {
      await ensureDir(fs, dir, path);
      await fs.promises.writeFile(`${dir}/${path}`, content);
      await git.add({ fs, dir, filepath: path });
    }
    const commit = await git.commit({
      fs,
      dir,
      message: input.message,
      author: AUTHOR,
    });
    await git.push({
      fs,
      http,
      dir,
      url: input.remote,
      ref: input.branch,
      onAuth: () => auth,
    });
    return { commit };
  },
};

async function listFiles(fs: MemoryFS, dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  const here = prefix ? `${dir}/${prefix}` : dir;
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(here);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name === ".git") continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    const st = await fs.promises.stat(`${dir}/${rel}`);
    if (st.isDirectory()) out.push(...(await listFiles(fs, dir, rel)));
    else out.push(rel);
  }
  return out;
}
