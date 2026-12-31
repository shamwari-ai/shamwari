import { WorkOS } from '@workos-inc/node';
import { jwtClaims, type AuthKitPort, type CheckResult, type RefreshResult } from './session';

/**
 * The only file that talks to the WorkOS SDK. Every WorkOS-specific decision is
 * here, so session.ts can be tested against a fake and this can be checked
 * against the SDK's types.
 *
 * Bindings, all by NAME. None of them is a secret except the two named below,
 * and those arrive as Secrets Store bindings (an object with get()) or, for
 * local development only, as plain strings from .dev.vars:
 *   WORKOS_CLIENT_ID      public: the AuthKit application's client id
 *   WORKOS_REDIRECT_URI   public: exactly https://shamwari.ai/callback
 *   WORKOS_API_KEY        SECRET: the environment's API key (confidential client)
 *   COOKIE_PASSWORD       SECRET: seals the session cookie; at least 32 characters
 */
export type SecretBinding = string | { get(): Promise<string> } | undefined;

export interface WorkerEnv {
  WORKOS_CLIENT_ID?: string;
  WORKOS_REDIRECT_URI?: string;
  WORKOS_API_KEY?: SecretBinding;
  COOKIE_PASSWORD?: SecretBinding;
  SESSION_REFRESH?: DurableObjectNamespaceLike;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(req: Request): Promise<Response> };
}

export async function secret(b: SecretBinding): Promise<string | undefined> {
  if (typeof b === 'string') return b || undefined;
  if (b && typeof b.get === 'function') return (await b.get()) || undefined;
  return undefined;
}

/** Fixed SDK/OAuth diagnostic vocabulary. Never log provider-controlled descriptions, messages,
 * arbitrary names/codes, identifiers, or error objects (which can contain credentials). */
const errorNames = new Set([
  'Error', 'TypeError', 'AbortError', 'TimeoutError', 'OauthException', 'AuthenticationException',
  'BadRequestException', 'UnauthorizedException', 'RateLimitExceededException', 'GenericServerException',
  'NotFoundException', 'ConflictException', 'UnprocessableEntityException',
]);
const errorCodes = new Set([
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type',
  'invalid_scope', 'access_denied', 'server_error', 'temporarily_unavailable', 'invalid_session_cookie',
  'no_session_cookie_provided', 'mfa_enrollment', 'sso_required', 'rate_limit_exceeded', 'timeout', 'network_error',
]);
function safeCode(code: unknown): string {
  return typeof code === 'string' && errorCodes.has(code) ? code : 'unknown';
}
export function reason(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown error';
  const e = err as Error & { status?: unknown; code?: unknown; error?: unknown };
  return [
    errorNames.has(e.name) ? e.name : 'Error',
    typeof e.status === 'number' && Number.isInteger(e.status) && e.status >= 100 && e.status <= 599
      ? `status ${e.status}` : '',
    e.code !== undefined ? `code ${safeCode(e.code)}` : '',
    e.error !== undefined ? `error ${safeCode(e.error)}` : '',
  ].filter(Boolean).join(' | ');
}

export type Port = AuthKitPort & {
  refresh(sealed: string): Promise<RefreshResult>;
};

/** Misconfiguration is an error to the caller (a 500), never a silent "signed out". */
export async function makePort(env: WorkerEnv, workosOverride?: WorkOS): Promise<Port> {
  const clientId = env.WORKOS_CLIENT_ID;
  const redirectUri = env.WORKOS_REDIRECT_URI;
  const apiKey = await secret(env.WORKOS_API_KEY);
  const cookiePassword = await secret(env.COOKIE_PASSWORD);
  if (!clientId || !redirectUri || !apiKey || !cookiePassword) throw new Error('session worker is not configured');
  if (cookiePassword.length < 32) throw new Error('COOKIE_PASSWORD must be at least 32 characters');

  const workos = workosOverride ?? new WorkOS(apiKey, { clientId });
  const um = workos.userManagement;
  const load = (sealed: string) => um.loadSealedSession({ sessionData: sealed, cookiePassword });

  /** `sid` from a token the SDK has already read out of our own sealed cookie. */
  const sidOf = (accessToken: string): string | null => {
    const sid = jwtClaims(accessToken)?.sid;
    return typeof sid === 'string' && sid ? sid : null;
  };
  /** The session id from the sealed cookie, whether or not its access token has expired. */
  const sidFromSealed = async (sealed: string): Promise<string | null> => {
    const data = await um.getSessionFromCookie({ sessionData: sealed, cookiePassword });
    return data ? sidOf(data.accessToken) : null;
  };

  return {
    authorizationUrl: (state) =>
      um.getAuthorizationUrl({
        provider: 'authkit',
        clientId,
        redirectUri,
        state,
      }),

    async exchangeCode(code) {
      try {
        const r = await um.authenticateWithCode({
          clientId,
          code,
          session: { sealSession: true, cookiePassword },
        });
        if (!r.sealedSession) {
          console.warn('workos code exchange failed:', 'missing_sealed_session');
          return null;
        }
        return { sealed: r.sealedSession };
      } catch (err) {
        console.error('workos code exchange failed:', reason(err));
        return null;
      }
    },

    async check(sealed): Promise<CheckResult> {
      try {
        const a = await load(sealed).authenticate();
        if (a.authenticated) return { status: 'valid', accessToken: a.accessToken, sid: a.sessionId };
        // An expired access token fails verification as invalid_jwt. That is the ordinary
        // "time to refresh" case; anything else (no cookie, unreadable cookie) is not a session.
        if (a.reason === 'invalid_jwt') {
          const sid = await sidFromSealed(sealed);
          return sid ? { status: 'expired', sid } : { status: 'invalid' };
        }
        return { status: 'invalid' };
      } catch {
        // The SDK reports a cookie it cannot read (wrong password, tampering) as a result, not a
        // throw. A throw is something unexpected, and an unexpected fault must never be a sign-out.
        return { status: 'unavailable' };
      }
    },

    async refresh(sealed): Promise<RefreshResult> {
      try {
        const r = await load(sealed).refresh({ cookiePassword });
        if (r.authenticated) {
          if (!r.sealedSession || !r.session?.accessToken) return { status: 'retry' };
          return {
            status: 'ok',
            sealed: r.sealedSession,
            accessToken: r.session.accessToken,
          };
        }
        console.error('workos refresh refused:', safeCode(r.reason), r.retryable ? '(retryable)' : '(terminal)');
        return r.retryable ? { status: 'retry', retryAfter: r.retryAfter } : { status: 'denied' };
      } catch (err) {
        console.error('workos refresh failed:', reason(err));
        return { status: 'retry' };
      }
    },

    async person(sealed) {
      try {
        const user = (await um.getSessionFromCookie({ sessionData: sealed, cookiePassword }))?.user;
        if (!user) return null;
        const name = [user.firstName, user.lastName].map((part) => part?.trim()).filter(Boolean).join(' ');
        return { name: name || null, email: user.email || null };
      } catch {
        return null;
      }
    },

    async account(sealed) {
      const user = (await um.getSessionFromCookie({ sessionData: sealed, cookiePassword }))?.user;
      return user ? { id: user.id, email: user.email, first_name: user.firstName, last_name: user.lastName } : null;
    },

    async sessions(userId) {
      try {
        const all = await (await um.listSessions(userId, { limit: 100 })).autoPagination();
        return all
          .filter((s) => s.status === 'active' && s.expiresAt.getTime() > Date.now())
          .map((s) => ({ id: s.id, userAgent: s.userAgent, updatedAt: s.updatedAt.toISOString() }));
      } catch (err) {
        console.error('workos session list failed:', reason(err));
        throw err;
      }
    },

    async endSession(id) {
      try {
        await um.revokeSession({ sessionId: id });
      } catch (err) {
        console.error('workos session end failed:', reason(err));
        throw err;
      }
    },

    async revoke(sealed) {
      // Not authenticate(): that fails for an expired access token, which is the usual state of a
      // cookie when someone comes back and signs out, and the WorkOS session would stay alive.
      const sid = await sidFromSealed(sealed);
      if (sid) await um.revokeSession({ sessionId: sid });
    },
  };
}
