import { describe, expect, it } from "vitest";
import {
  ArtifactsError,
  CloudflareArtifactsClient,
  MemoryArtifactsClient,
  UnconfiguredArtifactsClient,
  artifactsClientFromEnv,
  ownerRepoName,
  type ArtifactsBindingLike,
  type ArtifactsRepoLike,
} from "../src/artifacts";
import { handleFactoryCheckpoints } from "../src/artifacts-http";
import type { GitWriter } from "../src/artifacts-git";

const FILES = [
  { path: "src/index.ts", content: "export const n = 1;\n" },
  { path: "README.md", content: "# build\n" },
];

describe("memory checkpoints", () => {
  it("creates, lists and retrieves a Factory checkpoint with metadata", async () => {
    const client = new MemoryArtifactsClient(() => 1_800_000_000_000);
    const saved = await client.saveCheckpoint({
      owner: "user:alice",
      sessionId: "sess-1",
      projectId: "proj-1",
      step: "sleep",
      summary: "before sleep",
      files: FILES,
    });
    expect(saved.kind).toBe("factory-checkpoint");
    expect(saved.scope).toBe("platform");
    expect(saved.sessionId).toBe("sess-1");
    expect(saved.step).toBe("sleep");
    expect(saved.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(saved.snapshotRef).toContain(saved.commit);
    expect(saved.diff.every((d) => d.status === "added")).toBe(true);

    const listed = await client.listCheckpoints("user:alice", {
      sessionId: "sess-1",
    });
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe(saved.id);
    expect(listed[0]).not.toHaveProperty("snapshot");

    const got = await client.getCheckpoint("user:alice", saved.id);
    expect(got?.snapshot).toEqual(
      [...FILES].sort((a, b) => a.path.localeCompare(b.path)),
    );
    expect(await client.getCheckpoint("user:bob", saved.id)).toBeNull();
  });

  it("versions successive checkpoints and records a file diff", async () => {
    const client = new MemoryArtifactsClient();
    await client.saveCheckpoint({
      owner: "user:alice",
      summary: "first",
      files: FILES,
    });
    const second = await client.saveCheckpoint({
      owner: "user:alice",
      summary: "second",
      files: [
        { path: "src/index.ts", content: "export const n = 2;\n" },
        { path: "src/new.ts", content: "ok\n" },
      ],
    });
    expect(second.diff).toEqual([
      { path: "README.md", status: "deleted" },
      { path: "src/index.ts", status: "modified" },
      { path: "src/new.ts", status: "added" },
    ]);
    expect(await client.listCheckpoints("user:alice")).toHaveLength(2);
  });

  it("refuses personal-scope snapshots", async () => {
    const client = new MemoryArtifactsClient();
    await expect(
      client.saveCheckpoint({
        owner: "user:alice",
        summary: "nope",
        files: FILES,
        scope: "personal",
      }),
    ).rejects.toMatchObject({ code: "personal_scope" });
  });
});

describe("Ground corpus versioning", () => {
  it("saves, lists and retrieves a corpus revision", async () => {
    const client = new MemoryArtifactsClient(() => 1_800_000_000_000);
    const saved = await client.saveGroundRevision({
      summary: "constitution eval baseline",
      files: [
        {
          path: "eval/ground_questions.json",
          content: '{"corpus":"constitution-2013"}\n',
        },
      ],
    });
    expect(saved.kind).toBe("ground-revision");
    expect(saved.snapshotRef).toContain("ground-corpus@");
    const listed = await client.listGroundRevisions();
    expect(listed).toHaveLength(1);
    const got = await client.getGroundRevision(saved.id);
    expect(got?.snapshot[0]?.path).toBe("eval/ground_questions.json");
    const again = await client.saveGroundRevision({
      summary: "second revision",
      files: [
        {
          path: "eval/ground_questions.json",
          content: '{"corpus":"constitution-2013","n":2}\n',
        },
      ],
    });
    expect(again.id).not.toBe(saved.id);
    expect(await client.listGroundRevisions()).toHaveLength(2);
    expect((await client.getGroundRevision(saved.commit))?.id).toBe(saved.id);
  });
});

describe("unconfigured binding fallback", () => {
  it("lists empty and refuses writes without throwing at construction", async () => {
    const client = artifactsClientFromEnv({});
    expect(client).toBeInstanceOf(UnconfiguredArtifactsClient);
    expect(client.configured).toBe(false);
    expect(await client.listCheckpoints("user:alice")).toEqual([]);
    expect(await client.listGroundRevisions()).toEqual([]);
    expect(await client.getCheckpoint("user:alice", "ckpt_x")).toBeNull();
    await expect(
      client.saveCheckpoint({
        owner: "user:alice",
        summary: "x",
        files: FILES,
      }),
    ).rejects.toBeInstanceOf(ArtifactsError);
  });

  it("checkpoint routes answer 503 on write and empty list on read", async () => {
    const client = new UnconfiguredArtifactsClient();
    const list = await handleFactoryCheckpoints(
      new Request("https://factory.example.test/checkpoints"),
      client,
      "alice",
    );
    expect(list?.status).toBe(200);
    expect(await list!.json()).toMatchObject({
      configured: false,
      artifacts: [],
    });
    const write = await handleFactoryCheckpoints(
      new Request("https://factory.example.test/checkpoints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ summary: "x", files: FILES }),
      }),
      client,
      "alice",
    );
    expect(write?.status).toBe(503);
  });
});

describe("Cloudflare adapter", () => {
  it("creates a repo, pushes a checkpoint, then lists and reads it", async () => {
    const store = new Map<
      string,
      { files: Map<string, string>; commits: { hash: string; message: string }[] }
    >();
    const binding: ArtifactsBindingLike = {
      async create(name) {
        store.set(name, { files: new Map(), commits: [] });
        return {
          name,
          remote: `https://artifacts.example/${name}.git`,
          token: "tok?expires=1",
          defaultBranch: "main",
        };
      },
      async get(name) {
        const repo = store.get(name);
        if (!repo) {
          const err = new Error("missing") as Error & { code: string };
          err.code = "NOT_FOUND";
          throw err;
        }
        const handle: ArtifactsRepoLike = {
          async info() {
            return {
              name,
              remote: `https://artifacts.example/${name}.git`,
              defaultBranch: "main",
            };
          },
          async createToken() {
            return { plaintext: "tok?expires=1" };
          },
          async log() {
            return repo.commits.map((c) => ({
              hash: c.hash,
              message: c.message,
              committedAt: 1,
              parents: [],
            }));
          },
          async readFile({ path }) {
            const content = repo.files.get(path);
            return content === undefined ? null : new Blob([content]);
          },
        };
        return handle;
      },
    };
    const git: GitWriter = {
      async commitAndPush(input) {
        const name = new URL(input.remote).pathname
          .replace(/^\//, "")
          .replace(/\.git$/, "");
        const repo = store.get(name)!;
        repo.files = new Map(Object.entries(input.files));
        const hash = "a".repeat(40);
        repo.commits.unshift({ hash, message: input.message });
        return { commit: hash };
      },
    };
    const client = new CloudflareArtifactsClient(binding, git, () => 1);
    const saved = await client.saveCheckpoint({
      owner: "user:alice",
      sessionId: "s1",
      summary: "cf checkpoint",
      files: FILES,
    });
    expect(saved.commit).toBe("a".repeat(40));
    const listed = await client.listCheckpoints("user:alice", {
      sessionId: "s1",
    });
    expect(listed).toHaveLength(1);
    const got = await client.getCheckpoint("user:alice", saved.id);
    expect(got?.snapshot.find((f) => f.path === "README.md")?.content).toBe(
      "# build\n",
    );
    expect(await ownerRepoName("user:alice")).toMatch(/^fw-[0-9a-f]{40}$/);
  });
});

describe("HTTP checkpoint API", () => {
  it("saves, lists and fetches through /checkpoints", async () => {
    const client = new MemoryArtifactsClient();
    const created = await handleFactoryCheckpoints(
      new Request("https://factory.example.test/checkpoints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: "sess-9",
          step: "mode-switch",
          summary: "chat to build",
          files: FILES,
        }),
      }),
      client,
      "alice",
    );
    expect(created?.status).toBe(201);
    const body = (await created!.json()) as { id: string };
    const list = await handleFactoryCheckpoints(
      new Request(
        "https://factory.example.test/checkpoints?session=sess-9",
      ),
      client,
      "alice",
    );
    expect(((await list!.json()) as { artifacts: unknown[] }).artifacts).toHaveLength(
      1,
    );
    const got = await handleFactoryCheckpoints(
      new Request(`https://factory.example.test/checkpoints/${body.id}`),
      client,
      "alice",
    );
    expect(got?.status).toBe(200);
    const other = await handleFactoryCheckpoints(
      new Request(`https://factory.example.test/checkpoints/${body.id}`),
      client,
      "bob",
    );
    expect(other?.status).toBe(404);
  });
});
