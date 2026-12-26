import {
  ArtifactsError,
  artifactsStatus,
  type ArtifactsClient,
  type SnapshotFile,
} from "./artifacts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

function errorResponse(err: unknown): Response {
  if (err instanceof ArtifactsError) {
    const status =
      err.code === "unconfigured"
        ? 503
        : err.code === "personal_scope"
          ? 409
          : err.code === "not_found"
            ? 404
            : err.code === "conflict"
              ? 409
              : 400;
    return json({ error: err.code, message: err.message }, status);
  }
  throw err;
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await req.json()) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ArtifactsError("invalid", "JSON object required");
    }
    return body as Record<string, unknown>;
  } catch (err) {
    if (err instanceof ArtifactsError) throw err;
    throw new ArtifactsError("invalid", "invalid JSON");
  }
}

function filesOf(body: Record<string, unknown>): SnapshotFile[] {
  return body.files as SnapshotFile[];
}

/**
 * Checkpoint routes for one Factory workspace. The owner is the verified
 * user id from the gate, never a path or body field.
 */
export async function handleFactoryCheckpoints(
  req: Request,
  client: ArtifactsClient,
  owner: string,
): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path !== "/checkpoints" && !path.startsWith("/checkpoints/")) return null;

  try {
    if (path === "/checkpoints" && req.method === "GET") {
      const sessionId = url.searchParams.get("session") ?? undefined;
      const projectId = url.searchParams.get("project") ?? undefined;
      const artifacts = await client.listCheckpoints(owner, {
        sessionId,
        projectId,
      });
      return json({ ...artifactsStatus(client), artifacts });
    }

    if (path === "/checkpoints" && req.method === "POST") {
      const body = await readBody(req);
      const saved = await client.saveCheckpoint({
        owner,
        sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
        projectId: typeof body.projectId === "string" ? body.projectId : null,
        step: typeof body.step === "string" ? body.step : null,
        summary: typeof body.summary === "string" ? body.summary : "",
        files: filesOf(body),
        scope: typeof body.scope === "string" ? body.scope : undefined,
      });
      return json(saved, 201);
    }

    if (path === "/checkpoints/fork" && req.method === "POST") {
      const body = await readBody(req);
      if (typeof body.targetOwner !== "string" || !body.targetOwner) {
        throw new ArtifactsError("invalid", "targetOwner is required");
      }
      const forked = await client.forkCheckpointRepo(owner, body.targetOwner);
      return json(forked, 201);
    }

    const one = /^\/checkpoints\/([^/]+)$/.exec(path);
    if (one && req.method === "GET") {
      const id = decodeURIComponent(one[1]!);
      const hit = await client.getCheckpoint(owner, id);
      if (!hit) return json({ error: "not_found" }, 404);
      return json(hit);
    }

    return json({ error: "method_not_allowed" }, 405);
  } catch (err) {
    return errorResponse(err);
  }
}
