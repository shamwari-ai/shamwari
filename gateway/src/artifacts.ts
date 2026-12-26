/**
 * Factory build checkpoints and Ground corpus revisions on Cloudflare
 * Artifacts (#431).
 *
 * Platform-scope only: personal-scope content is refused. The Artifacts
 * binding is optional — when it is absent, `unconfiguredClient()` is used so
 * local dev, unit tests and deploys keep working before a namespace exists.
 *
 * One Artifacts repository per Factory workspace (`fw-<hash>`), plus one
 * public Ground corpus repository (`ground-corpus`). Each checkpoint or
 * revision is a Git commit whose metadata lives in `.shamwari/*.json`.
 */

import { isomorphicGitWriter, type GitWriter } from "./artifacts-git";

export const CHECKPOINT_META_PATH = ".shamwari/checkpoint.json";
export const GROUND_META_PATH = ".shamwari/revision.json";
export const GROUND_REPO = "ground-corpus";
export const PLATFORM_SCOPE = "platform" as const;

export const MAX_FILES = 200;
export const MAX_FILE_CHARS = 256_000;
export const MAX_TOTAL_CHARS = 2_000_000;

export type ArtifactKind = "factory-checkpoint" | "ground-revision";

export interface SnapshotFile {
  path: string;
  content: string;
}

export interface FileStat {
  path: string;
  size: number;
}

export interface DiffEntry {
  path: string;
  status: "added" | "modified" | "deleted";
}

export interface CheckpointRecord {
  id: string;
  kind: "factory-checkpoint";
  owner: string;
  sessionId: string | null;
  projectId: string | null;
  commit: string;
  step: string | null;
  timestamp: string;
  summary: string;
  snapshotRef: string;
  scope: typeof PLATFORM_SCOPE;
  files: FileStat[];
  diff: DiffEntry[];
}

export interface CheckpointDetail extends CheckpointRecord {
  snapshot: SnapshotFile[];
}

export interface GroundRevisionRecord {
  id: string;
  kind: "ground-revision";
  commit: string;
  timestamp: string;
  summary: string;
  snapshotRef: string;
  scope: typeof PLATFORM_SCOPE;
  files: FileStat[];
}

export interface GroundRevisionDetail extends GroundRevisionRecord {
  snapshot: SnapshotFile[];
}

export interface SaveCheckpointInput {
  owner: string;
  sessionId?: string | null;
  projectId?: string | null;
  step?: string | null;
  summary: string;
  files: SnapshotFile[];
  scope?: string;
}

export interface SaveGroundInput {
  summary: string;
  files: SnapshotFile[];
  scope?: string;
}

export class ArtifactsError extends Error {
  constructor(
    readonly code:
      | "unconfigured"
      | "personal_scope"
      | "invalid"
      | "not_found"
      | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "ArtifactsError";
  }
}

export interface ArtifactsClient {
  readonly configured: boolean;
  readonly backend: "memory" | "cloudflare" | "unconfigured";
  saveCheckpoint(input: SaveCheckpointInput): Promise<CheckpointDetail>;
  listCheckpoints(
    owner: string,
    filter?: { sessionId?: string; projectId?: string },
  ): Promise<CheckpointRecord[]>;
  getCheckpoint(owner: string, id: string): Promise<CheckpointDetail | null>;
  forkCheckpointRepo(
    owner: string,
    targetOwner: string,
  ): Promise<{ repo: string; remote: string | null }>;
  saveGroundRevision(input: SaveGroundInput): Promise<GroundRevisionDetail>;
  listGroundRevisions(): Promise<GroundRevisionRecord[]>;
  getGroundRevision(id: string): Promise<GroundRevisionDetail | null>;
}

/** Narrow binding surface used by the Cloudflare adapter (Workers types). */
export interface ArtifactsBindingLike {
  create(
    name: string,
    opts?: { readOnly?: boolean; description?: string; setDefaultBranch?: string },
  ): Promise<{ name: string; remote: string; token: string; defaultBranch: string }>;
  get(name: string): Promise<ArtifactsRepoLike>;
  list?(opts?: { limit?: number; cursor?: string }): Promise<{
    repos: { name: string }[];
  }>;
}

export interface ArtifactsRepoLike {
  info(): Promise<{ name: string; remote: string; defaultBranch: string }>;
  createToken(
    scope?: "write" | "read",
    ttl?: number,
  ): Promise<{ plaintext: string }>;
  log(opts?: { ref?: string; limit?: number; offset?: number }): Promise<
    { hash: string; message: string; committedAt: number; parents: string[] }[]
  >;
  readFile(args: { ref: string; path: string }): Promise<Blob | null>;
  fork?(
    name: string,
    opts?: { description?: string; readOnly?: boolean; defaultBranchOnly?: boolean },
  ): Promise<{ name: string; remote: string }>;
  [Symbol.dispose]?(): void;
}

export async function ownerRepoName(owner: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(owner),
  );
  const hex = [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `fw-${hex.slice(0, 40)}`;
}

export function assertPlatformScope(scope: string | undefined): void {
  if (scope === undefined || scope === PLATFORM_SCOPE) return;
  throw new ArtifactsError(
    "personal_scope",
    "Cloudflare Artifacts stores platform-scope Factory and Ground snapshots only.",
  );
}

const PATH_OK = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._\-\/]+$/;

export function normalizeFiles(files: SnapshotFile[]): SnapshotFile[] {
  if (!Array.isArray(files) || files.length === 0) {
    throw new ArtifactsError("invalid", "files must be a non-empty list");
  }
  if (files.length > MAX_FILES) {
    throw new ArtifactsError("invalid", `at most ${MAX_FILES} files`);
  }
  let total = 0;
  const seen = new Set<string>();
  const out: SnapshotFile[] = [];
  for (const f of files) {
    if (!f || typeof f.path !== "string" || typeof f.content !== "string") {
      throw new ArtifactsError("invalid", "each file needs path and content");
    }
    const path = f.path.replace(/^\.\//, "");
    if (!PATH_OK.test(path) || path.startsWith(".git/") || path === ".git") {
      throw new ArtifactsError("invalid", `invalid path: ${f.path}`);
    }
    if (path === CHECKPOINT_META_PATH || path === GROUND_META_PATH) {
      throw new ArtifactsError("invalid", `${path} is reserved`);
    }
    if (seen.has(path)) {
      throw new ArtifactsError("invalid", `duplicate path: ${path}`);
    }
    seen.add(path);
    if (f.content.length > MAX_FILE_CHARS) {
      throw new ArtifactsError("invalid", `${path} is too large`);
    }
    total += f.content.length;
    out.push({ path, content: f.content });
  }
  if (total > MAX_TOTAL_CHARS) {
    throw new ArtifactsError("invalid", "snapshot is too large");
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function fileStats(files: SnapshotFile[]): FileStat[] {
  return files.map((f) => ({ path: f.path, size: f.content.length }));
}

export function diffSnapshots(
  prev: SnapshotFile[] | null,
  next: SnapshotFile[],
): DiffEntry[] {
  const before = new Map((prev ?? []).map((f) => [f.path, f.content]));
  const after = new Map(next.map((f) => [f.path, f.content]));
  const diff: DiffEntry[] = [];
  for (const [path, content] of after) {
    if (!before.has(path)) diff.push({ path, status: "added" });
    else if (before.get(path) !== content) diff.push({ path, status: "modified" });
  }
  for (const path of before.keys()) {
    if (!after.has(path)) diff.push({ path, status: "deleted" });
  }
  return diff.sort((a, b) => a.path.localeCompare(b.path));
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: unknown }).code === "NOT_FOUND"
  );
}

function dispose(repo: ArtifactsRepoLike) {
  try {
    repo[Symbol.dispose]?.();
  } catch {
    /* ignore */
  }
}

async function readJson<T>(
  repo: ArtifactsRepoLike,
  ref: string,
  path: string,
): Promise<T | null> {
  const blob = await repo.readFile({ ref, path });
  if (!blob) return null;
  try {
    return JSON.parse(await blob.text()) as T;
  } catch {
    return null;
  }
}

async function readSnapshot(
  repo: ArtifactsRepoLike,
  ref: string,
  files: FileStat[],
): Promise<SnapshotFile[]> {
  const out: SnapshotFile[] = [];
  for (const f of files) {
    const blob = await repo.readFile({ ref, path: f.path });
    out.push({ path: f.path, content: blob ? await blob.text() : "" });
  }
  return out;
}

/** In-memory Git-like store for unit tests and as a stand-in binding. */
export class MemoryArtifactsClient implements ArtifactsClient {
  readonly configured = true;
  readonly backend = "memory" as const;
  private readonly factory = new Map<string, CheckpointDetail[]>();
  private readonly ground: GroundRevisionDetail[] = [];
  private readonly remotes = new Map<string, string>();

  constructor(private readonly now: () => number = Date.now) {}

  async saveCheckpoint(input: SaveCheckpointInput): Promise<CheckpointDetail> {
    assertPlatformScope(input.scope);
    if (!input.owner) throw new ArtifactsError("invalid", "owner is required");
    if (!input.summary?.trim()) {
      throw new ArtifactsError("invalid", "summary is required");
    }
    const files = normalizeFiles(input.files);
    const repo = await ownerRepoName(input.owner);
    const history = this.factory.get(repo) ?? [];
    const prev = history[0]?.snapshot ?? null;
    const id = newId("ckpt");
    const commit = await fakeCommit(`${repo}:${id}:${this.now()}`);
    const record: CheckpointDetail = {
      id,
      kind: "factory-checkpoint",
      owner: input.owner,
      sessionId: input.sessionId ?? null,
      projectId: input.projectId ?? null,
      commit,
      step: input.step ?? null,
      timestamp: new Date(this.now()).toISOString(),
      summary: input.summary.trim(),
      snapshotRef: `${repo}@${commit}`,
      scope: PLATFORM_SCOPE,
      files: fileStats(files),
      diff: diffSnapshots(prev, files),
      snapshot: files,
    };
    history.unshift(record);
    this.factory.set(repo, history);
    this.remotes.set(repo, `memory://artifacts/${repo}.git`);
    return structuredClone(record);
  }

  async listCheckpoints(
    owner: string,
    filter: { sessionId?: string; projectId?: string } = {},
  ): Promise<CheckpointRecord[]> {
    const repo = await ownerRepoName(owner);
    const history = this.factory.get(repo) ?? [];
    return history
      .filter((c) =>
        filter.sessionId ? c.sessionId === filter.sessionId : true,
      )
      .filter((c) =>
        filter.projectId ? c.projectId === filter.projectId : true,
      )
      .map(({ snapshot: _s, ...meta }) => structuredClone(meta));
  }

  async getCheckpoint(
    owner: string,
    id: string,
  ): Promise<CheckpointDetail | null> {
    const repo = await ownerRepoName(owner);
    const hit = (this.factory.get(repo) ?? []).find(
      (c) => c.id === id || c.commit === id,
    );
    return hit ? structuredClone(hit) : null;
  }

  async forkCheckpointRepo(owner: string, targetOwner: string) {
    const from = await ownerRepoName(owner);
    const to = await ownerRepoName(targetOwner);
    const history = this.factory.get(from);
    if (!history) throw new ArtifactsError("not_found", "source repo not found");
    if (this.factory.has(to)) {
      throw new ArtifactsError("conflict", "target repo already exists");
    }
    this.factory.set(
      to,
      history.map((c) => ({ ...structuredClone(c), owner: targetOwner })),
    );
    this.remotes.set(to, `memory://artifacts/${to}.git`);
    return { repo: to, remote: this.remotes.get(to) ?? null };
  }

  async saveGroundRevision(
    input: SaveGroundInput,
  ): Promise<GroundRevisionDetail> {
    assertPlatformScope(input.scope);
    if (!input.summary?.trim()) {
      throw new ArtifactsError("invalid", "summary is required");
    }
    const files = normalizeFiles(input.files);
    const id = newId("gnd");
    const commit = await fakeCommit(`${GROUND_REPO}:${id}:${this.now()}`);
    const record: GroundRevisionDetail = {
      id,
      kind: "ground-revision",
      commit,
      timestamp: new Date(this.now()).toISOString(),
      summary: input.summary.trim(),
      snapshotRef: `${GROUND_REPO}@${commit}`,
      scope: PLATFORM_SCOPE,
      files: fileStats(files),
      snapshot: files,
    };
    this.ground.unshift(record);
    return structuredClone(record);
  }

  async listGroundRevisions(): Promise<GroundRevisionRecord[]> {
    return this.ground.map(({ snapshot: _s, ...meta }) => structuredClone(meta));
  }

  async getGroundRevision(id: string): Promise<GroundRevisionDetail | null> {
    const hit = this.ground.find((r) => r.id === id || r.commit === id);
    return hit ? structuredClone(hit) : null;
  }
}

async function fakeCommit(seed: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-1",
    new TextEncoder().encode(seed),
  );
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Binding absent: lists are empty, writes fail closed, nothing throws at startup. */
export class UnconfiguredArtifactsClient implements ArtifactsClient {
  readonly configured = false;
  readonly backend = "unconfigured" as const;

  private refuse(): never {
    throw new ArtifactsError(
      "unconfigured",
      "Cloudflare Artifacts is not bound in this environment.",
    );
  }

  async saveCheckpoint(): Promise<CheckpointDetail> {
    this.refuse();
  }
  async listCheckpoints(): Promise<CheckpointRecord[]> {
    return [];
  }
  async getCheckpoint(): Promise<CheckpointDetail | null> {
    return null;
  }
  async forkCheckpointRepo(): Promise<{ repo: string; remote: string | null }> {
    this.refuse();
  }
  async saveGroundRevision(): Promise<GroundRevisionDetail> {
    this.refuse();
  }
  async listGroundRevisions(): Promise<GroundRevisionRecord[]> {
    return [];
  }
  async getGroundRevision(): Promise<GroundRevisionDetail | null> {
    return null;
  }
}

export class CloudflareArtifactsClient implements ArtifactsClient {
  readonly configured = true;
  readonly backend = "cloudflare" as const;

  constructor(
    private readonly binding: ArtifactsBindingLike,
    private readonly git: GitWriter = isomorphicGitWriter,
    private readonly now: () => number = Date.now,
  ) {}

  private async ensureRepo(
    name: string,
    description: string,
  ): Promise<{ remote: string; token: string; branch: string }> {
    try {
      const repo = await this.binding.get(name);
      try {
        const info = await repo.info();
        const token = await repo.createToken("write", 900);
        return {
          remote: info.remote,
          token: token.plaintext,
          branch: info.defaultBranch || "main",
        };
      } finally {
        dispose(repo);
      }
    } catch (err) {
      if (!isNotFound(err)) throw err;
      const created = await this.binding.create(name, {
        description,
        setDefaultBranch: "main",
      });
      return {
        remote: created.remote,
        token: created.token,
        branch: created.defaultBranch || "main",
      };
    }
  }

  private async withRepo<T>(
    name: string,
    fn: (repo: ArtifactsRepoLike) => Promise<T>,
  ): Promise<T | null> {
    try {
      const repo = await this.binding.get(name);
      try {
        return await fn(repo);
      } finally {
        dispose(repo);
      }
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async saveCheckpoint(input: SaveCheckpointInput): Promise<CheckpointDetail> {
    assertPlatformScope(input.scope);
    if (!input.owner) throw new ArtifactsError("invalid", "owner is required");
    if (!input.summary?.trim()) {
      throw new ArtifactsError("invalid", "summary is required");
    }
    const files = normalizeFiles(input.files);
    const repoName = await ownerRepoName(input.owner);
    const prevList = await this.listCheckpoints(input.owner);
    const prev =
      prevList[0] !== undefined
        ? ((await this.getCheckpoint(input.owner, prevList[0].id))?.snapshot ??
          null)
        : null;
    const id = newId("ckpt");
    const timestamp = new Date(this.now()).toISOString();
    const meta: Omit<CheckpointRecord, "commit" | "snapshotRef"> = {
      id,
      kind: "factory-checkpoint",
      owner: input.owner,
      sessionId: input.sessionId ?? null,
      projectId: input.projectId ?? null,
      step: input.step ?? null,
      timestamp,
      summary: input.summary.trim(),
      scope: PLATFORM_SCOPE,
      files: fileStats(files),
      diff: diffSnapshots(prev, files),
    };
    const tree: Record<string, string> = {
      [CHECKPOINT_META_PATH]: JSON.stringify(meta, null, 2),
    };
    for (const f of files) tree[f.path] = f.content;
    const ensured = await this.ensureRepo(
      repoName,
      `Factory workspace checkpoints for ${repoName}`,
    );
    const pushed = await this.git.commitAndPush({
      remote: ensured.remote,
      token: ensured.token,
      branch: ensured.branch,
      message: `checkpoint ${id}\n\n${meta.summary}`,
      files: tree,
    });
    return {
      ...meta,
      commit: pushed.commit,
      snapshotRef: `${repoName}@${pushed.commit}`,
      snapshot: files,
    };
  }

  async listCheckpoints(
    owner: string,
    filter: { sessionId?: string; projectId?: string } = {},
  ): Promise<CheckpointRecord[]> {
    const repoName = await ownerRepoName(owner);
    const listed = await this.withRepo(repoName, async (repo) => {
      const commits = await repo.log({ limit: 100 });
      const out: CheckpointRecord[] = [];
      for (const c of commits) {
        const meta = await readJson<CheckpointRecord>(
          repo,
          c.hash,
          CHECKPOINT_META_PATH,
        );
        if (!meta || meta.kind !== "factory-checkpoint") continue;
        out.push({
          ...meta,
          commit: c.hash,
          snapshotRef: `${repoName}@${c.hash}`,
        });
      }
      return out;
    });
    return (listed ?? [])
      .filter((c) =>
        filter.sessionId ? c.sessionId === filter.sessionId : true,
      )
      .filter((c) =>
        filter.projectId ? c.projectId === filter.projectId : true,
      );
  }

  async getCheckpoint(
    owner: string,
    id: string,
  ): Promise<CheckpointDetail | null> {
    const listed = await this.listCheckpoints(owner);
    const meta = listed.find((c) => c.id === id || c.commit === id);
    if (!meta) return null;
    const repoName = await ownerRepoName(owner);
    const detail = await this.withRepo(repoName, async (repo) => {
      const snapshot = await readSnapshot(repo, meta.commit, meta.files);
      return { ...meta, snapshot };
    });
    return detail;
  }

  async forkCheckpointRepo(owner: string, targetOwner: string) {
    const from = await ownerRepoName(owner);
    const to = await ownerRepoName(targetOwner);
    const repo = await this.binding.get(from);
    try {
      if (!repo.fork) {
        throw new ArtifactsError("invalid", "fork is not available");
      }
      const forked = await repo.fork(to, {
        description: `Fork of ${from}`,
        defaultBranchOnly: true,
      });
      return { repo: forked.name, remote: forked.remote };
    } finally {
      dispose(repo);
    }
  }

  async saveGroundRevision(
    input: SaveGroundInput,
  ): Promise<GroundRevisionDetail> {
    assertPlatformScope(input.scope);
    if (!input.summary?.trim()) {
      throw new ArtifactsError("invalid", "summary is required");
    }
    const files = normalizeFiles(input.files);
    const id = newId("gnd");
    const timestamp = new Date(this.now()).toISOString();
    const meta: Omit<GroundRevisionRecord, "commit" | "snapshotRef"> = {
      id,
      kind: "ground-revision",
      timestamp,
      summary: input.summary.trim(),
      scope: PLATFORM_SCOPE,
      files: fileStats(files),
    };
    const tree: Record<string, string> = {
      [GROUND_META_PATH]: JSON.stringify(meta, null, 2),
    };
    for (const f of files) tree[f.path] = f.content;
    const ensured = await this.ensureRepo(
      GROUND_REPO,
      "Public Ground corpus and eval snapshots",
    );
    const pushed = await this.git.commitAndPush({
      remote: ensured.remote,
      token: ensured.token,
      branch: ensured.branch,
      message: `ground ${id}\n\n${meta.summary}`,
      files: tree,
    });
    return {
      ...meta,
      commit: pushed.commit,
      snapshotRef: `${GROUND_REPO}@${pushed.commit}`,
      snapshot: files,
    };
  }

  async listGroundRevisions(): Promise<GroundRevisionRecord[]> {
    const listed = await this.withRepo(GROUND_REPO, async (repo) => {
      const commits = await repo.log({ limit: 100 });
      const out: GroundRevisionRecord[] = [];
      for (const c of commits) {
        const meta = await readJson<GroundRevisionRecord>(
          repo,
          c.hash,
          GROUND_META_PATH,
        );
        if (!meta || meta.kind !== "ground-revision") continue;
        out.push({
          ...meta,
          commit: c.hash,
          snapshotRef: `${GROUND_REPO}@${c.hash}`,
        });
      }
      return out;
    });
    return listed ?? [];
  }

  async getGroundRevision(id: string): Promise<GroundRevisionDetail | null> {
    const listed = await this.listGroundRevisions();
    const meta = listed.find((r) => r.id === id || r.commit === id);
    if (!meta) return null;
    return this.withRepo(GROUND_REPO, async (repo) => ({
      ...meta,
      snapshot: await readSnapshot(repo, meta.commit, meta.files),
    }));
  }
}

export function artifactsClientFromEnv(env: {
  ARTIFACTS?: ArtifactsBindingLike;
  artifactsClient?: ArtifactsClient;
  artifactsGit?: GitWriter;
}): ArtifactsClient {
  if (env.artifactsClient) return env.artifactsClient;
  if (env.ARTIFACTS) {
    return new CloudflareArtifactsClient(
      env.ARTIFACTS,
      env.artifactsGit ?? isomorphicGitWriter,
    );
  }
  return new UnconfiguredArtifactsClient();
}

export function artifactsStatus(client: ArtifactsClient) {
  return { configured: client.configured, backend: client.backend };
}
