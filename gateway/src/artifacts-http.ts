import type { AuthContext } from './types';
import {
  ArtifactsError,
  artifactsClientFromEnv,
  artifactsStatus,
  type ArtifactsClient,
  type SnapshotFile,
} from './artifacts';
import type { Env } from './types';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function ownerOf(auth: AuthContext): string {
  return auth.ownerPersonId ?? auth.ownerEntityId;
}

function errorResponse(err: unknown): Response {
  if (err instanceof ArtifactsError) {
    const status =
      err.code === 'unconfigured'
        ? 503
        : err.code === 'personal_scope'
          ? 409
          : err.code === 'not_found'
            ? 404
            : err.code === 'conflict'
              ? 409
              : 400;
    return json({ error: err.code, message: err.message }, status);
  }
  throw err;
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await req.json()) as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ArtifactsError('invalid', 'JSON object required');
    }
    return body as Record<string, unknown>;
  } catch (err) {
    if (err instanceof ArtifactsError) throw err;
    throw new ArtifactsError('invalid', 'invalid JSON');
  }
}

function clientOf(env: Env): ArtifactsClient {
  return artifactsClientFromEnv(env);
}

/**
 * Session artifacts for the Chat ↔ Build Artifacts tab, and Ground corpus
 * revisions. Authenticated like the rest of /v1. Platform-scope only.
 *
 *   GET  /v1/artifacts
 *   POST /v1/artifacts/checkpoints
 *   GET  /v1/artifacts/:id
 *   GET  /v1/ground/revisions
 *   POST /v1/ground/revisions
 *   GET  /v1/ground/revisions/:id
 */
export async function handleArtifacts(
  req: Request,
  env: Env,
  auth: AuthContext,
): Promise<Response> {
  const url = new URL(req.url);
  const client = clientOf(env);
  const owner = ownerOf(auth);

  try {
    if (url.pathname === '/v1/artifacts' && req.method === 'GET') {
      const sessionId = url.searchParams.get('session') ?? undefined;
      const projectId = url.searchParams.get('project') ?? undefined;
      const artifacts = await client.listCheckpoints(owner, { sessionId, projectId });
      return json({ ...artifactsStatus(client), artifacts });
    }

    if (url.pathname === '/v1/artifacts/checkpoints' && req.method === 'POST') {
      const body = await readBody(req);
      const saved = await client.saveCheckpoint({
        owner,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
        projectId: typeof body.projectId === 'string' ? body.projectId : null,
        step: typeof body.step === 'string' ? body.step : null,
        summary: typeof body.summary === 'string' ? body.summary : '',
        files: body.files as SnapshotFile[],
        scope: typeof body.scope === 'string' ? body.scope : undefined,
      });
      return json(saved, 201);
    }

    const artifact = /^\/v1\/artifacts\/([^/]+)$/.exec(url.pathname);
    if (artifact && req.method === 'GET') {
      const id = decodeURIComponent(artifact[1]!);
      if (id === 'checkpoints') return json({ error: 'not_found' }, 404);
      const hit = await client.getCheckpoint(owner, id);
      if (!hit) return json({ error: 'not_found' }, 404);
      return json(hit);
    }

    if (url.pathname === '/v1/ground/revisions' && req.method === 'GET') {
      const revisions = await client.listGroundRevisions();
      return json({ ...artifactsStatus(client), revisions });
    }

    if (url.pathname === '/v1/ground/revisions' && req.method === 'POST') {
      const body = await readBody(req);
      const saved = await client.saveGroundRevision({
        summary: typeof body.summary === 'string' ? body.summary : '',
        files: body.files as SnapshotFile[],
        scope: typeof body.scope === 'string' ? body.scope : undefined,
      });
      return json(saved, 201);
    }

    const revision = /^\/v1\/ground\/revisions\/([^/]+)$/.exec(url.pathname);
    if (revision && req.method === 'GET') {
      const hit = await client.getGroundRevision(decodeURIComponent(revision[1]!));
      if (!hit) return json({ error: 'not_found' }, 404);
      return json(hit);
    }

    return json({ error: 'not_found' }, 404);
  } catch (err) {
    return errorResponse(err);
  }
}

export function isArtifactsPath(pathname: string): boolean {
  return (
    pathname === '/v1/artifacts' ||
    pathname.startsWith('/v1/artifacts/') ||
    pathname === '/v1/ground/revisions' ||
    pathname.startsWith('/v1/ground/revisions/')
  );
}
