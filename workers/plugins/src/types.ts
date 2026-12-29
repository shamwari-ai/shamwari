/**
 * Who is calling, as the gateway worked it out. `token` is the signed-in person's own Mukoko token, present only
 * when `signedIn` is true; it is passed on to a server that needs it and is never stored or logged.
 */
export interface Caller {
  /** Stable id for the rate limit: the person's id when signed in, the key's id otherwise. */
  id: string;
  signedIn: boolean;
  token?: string;
}

export interface Env {
  KWELI_MCP?: Fetcher;
  NEWS_MCP?: Fetcher;
  EVENTS_MCP?: Fetcher;
  MZIZI_MCP?: Fetcher;
  /** 30 calls a minute for each caller (wrangler.jsonc `ratelimits`). */
  MCP_LIMITER: RateLimit;
}
