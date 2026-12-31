export interface Env {
  AI: Ai;
  /** Non-personal cloud transcription: off unless enabled for explicit pilot/person digests or everyone. */
  VOICE_TRANSCRIPTION?: string;
  AUTH_CACHE: KVNamespace;
  SINK: Queue<SinkMessage>;
  /**
   * Workers Analytics Engine dataset for privacy-safe request metrics (#427).
   * Optional: absent in local tests and when the dataset is not bound.
   */
  METRICS?: AnalyticsEngineDataset;
  /** How often each plan limit is reached (src/allowance.ts): a plan and a window, no ids. Optional, like METRICS. */
  LIMITS?: AnalyticsEngineDataset;
  /** One counter per signed-in person (src/allowance.ts). Absent in local tests: people then keep the monthly cap. */
  PERSON_USAGE?: DurableObjectNamespace;
  /**
   * Retrieval-only AI Search over public Shamwari docs (#428). Optional until
   * the `shamwari-docs` instance exists and is bound. Never used for generation.
   */
  SHAMWARI_DOCS?: AiSearchInstance;
  /** Retrieval-only AI Search over public Bundu docs. Optional, same rules. */
  BUNDU_DOCS?: AiSearchInstance;

  CF_ACCOUNT_ID: string;
  /** Secrets Store binding: the AI Gateway authentication token. Read with `.get()`. */
  CF_AIG_TOKEN: SecretsStoreSecret;
  CF_GATEWAY_ID: string;
  /** The dynamic route on that gateway, called as `dynamic/<name>`. */
  CF_ROUTE_NAME: string;

  CORE_URL: string;
  SHAMWARI_CORE_TOKEN: string;
  /** "on": our own sites are read live beside Ground (own-sites.ts). */
  OWN_SITES?: string;
  /**
   * "on": retrieval-only AI Search over public docs (ai-search.ts). Off unless
   * the owner has provisioned the instance and bound it. Never indexes personal text.
   */
  AI_SEARCH?: string;
  /** Ground in Mongo through the Nyuchi API (ground-store.ts), called with the signed-in person's own session. */
  NYUCHI_API_URL?: string;

  /** Service binding to `shamwari-live` (workers/live): weather and our other services. Optional: chat works without it. */
  LIVE?: Fetcher;

  /** Service binding to the Servers API's edge Worker (servers-api.ts). The sink queue writes over it. */
  SERVERS_API?: Fetcher;
  /** "true" moves key verification and metering to the Servers API. Off by default. */
  SERVERS_API_ENABLED?: string;
  SERVERS_API_URL?: string;
  /** Secret. */
  SERVERS_API_TOKEN?: string;
  /** Secret, for key verification and metering only (keys.ts). The sink needs no key. */
  SERVERS_API_INTERNAL_KEY?: string;

  /**
   * WorkOS sign-in for people (docs/chat-signin.md). Off unless WORKOS_CLIENT_ID is
   * set; once it is, a missing or malformed value denies (503), it never relaxes a check.
   * None of these is a secret: they identify the app and the token's issuer.
   */
  /** One client id, or several comma separated (every AuthKit application whose tokens are accepted). */
  WORKOS_CLIENT_ID?: string;
  /** The `iss` WorkOS puts in access tokens for this app. Exact match. */
  WORKOS_ISSUER?: string;
  /**
   * The `aud` the JWT template sets. Optional: when set it is required and must match exactly
   * (a token without it is refused); when unset the `aud` claim is not checked. Set to nothing
   * (blank) is a configuration error, not "unset".
   */
  WORKOS_AUDIENCE?: string;
  /** Defaults to https://api.workos.com/sso/jwks/{the first id in WORKOS_CLIENT_ID}. HTTPS only. */
  WORKOS_JWKS_URL?: string;
  /** Monthly token cap per person, used only where PERSON_USAGE is not bound. A positive integer. */
  WORKOS_MONTHLY_TOKEN_CAP?: string;
  /** Longest a token may have been valid, in seconds, whatever its `exp`. Default 3600. */
  WORKOS_MAX_TOKEN_AGE_SECONDS?: string;

  /**
   * Browser origins allowed to call the chat endpoint, comma separated, exact
   * match (src/cors.ts). Absent means https://shamwari.ai (the app origin; the marketing site on www makes no API calls).
   */
  CORS_ORIGINS?: string;

  /**
   * Whether a signed-in person may keep chats in their account (src/saved-chats.ts). "on" for everyone, or
   * a comma-separated list of `sha256:` of person ids to try it with. Anything else is off.
   */
  SAVED_CHATS?: string;
  /** The Worker that keeps them (workers/chats/). Bound once that Worker is live. */
  CHATS?: Fetcher;

  EMBEDDING_MODEL: string;
  GROUND_TOP_K: string;
  AUTH_CACHE_TTL: string;
  ECONOMY_MODEL: string;
  STANDARD_MODEL: string;
  SURFACE: string;
  MIND_AVAILABLE: string;
  /** Which version is running; its tag is the commit (wrangler.jsonc). Absent in tests. */
  CF_VERSION_METADATA?: WorkerVersionMetadata;

  /**
   * Channels (SMS, USSD). Both are secrets set by the owner; a channel with
   * either missing answers 503 and nothing else. The key is an ordinary
   * customer-style API key for the channel's owning entity, so the channel
   * is metered and gated like any other caller.
   */
  CHANNEL_WEBHOOK_SECRET?: string;
  CHANNEL_API_KEY?: string;

  /**
   * The plugins module (src/mcp.ts, shamwari-ai/plugins): a service binding with typed calls. Optional: without it,
   * `/v1/mcp` answers 503 and everything else carries on.
   */
  PLUGINS?: unknown;
  /** Reads plugins other people wrote (`shamwari-plugins-external`), through src/added-skills.ts. */
  PLUGINS_EXTERNAL?: unknown;
  /** Each person's reads of GitHub repositories (repositories.ts). Without it nothing is read. */
  REPOSITORY_LIMITER?: RateLimit;
  REPOSITORY_TOTAL_LIMITER?: RateLimit;
  /** Service binding to `shamwari-projects` (workers/projects). Optional: chat works without it. */
  PROJECTS?: Fetcher;
}

export type Tier = 'economy' | 'standard' | 'premium';

/**
 * Shamwari's three layers of intelligence. These are data scopes, not
 * deployment tiers.
 *
 *   personal   the user's own pod data      — never leaves the device
 *   community  anonymised platform data     — may reach Cloud
 *   platform   base Mukoko knowledge        — may reach Cloud
 */
export type Scope = 'personal' | 'community' | 'platform';

/** Gates Mind training eligibility. Stamped at generation, never inferred. */
export type LicenseClass = 'open_weight' | 'restricted';

/** One function call the model asked for, or a streamed piece of one. */
export interface ToolCall {
  id?: string;
  index?: number;
  type?: 'function';
  function?: { name?: string; arguments?: string };
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** Empty when an assistant turn is only tool calls. */
  content: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface GroundChunk {
  content: string;
  heading: string | null;
  title: string;
  authority: string;
  resource_type: string;
  source_url: string | null;
  effective_from: string | null;
  scope: string;
}

export interface AuthContext {
  apiKeyId: string;
  ownerEntityId: string;
  ownerPersonId: string | null;
  keyType: string;
  tier: string;
  monthlyTokenCap: number;
  /**
   * What this key may ask for. Absent (an older cached context, or the Core
   * path, which carries none) means community and platform only: personal is
   * never implied. It can only narrow a request, never widen what the scope
   * gate allows.
   */
  scopes?: Scope[];
  /**
   * Capability grants for the factory / agentic path (`factory:run`,
   * `agents:build`). Absent means none: tools, tool_choice and a caller
   * system prompt stay off. Distinct from data `scopes`.
   */
  capabilities?: string[];
  /**
   * The caller agreed that their conversations may become Shamwari Mind training
   * material. Only an explicit `true` counts: absent means nobody asked, and storing
   * a conversation is not consent to train on it. Nothing sets this yet; how consent
   * is asked for and recorded is the owner's decision.
   */
  trainingConsent?: boolean;
}

/** The database's records all carry it, and it takes no other value. */
export const STORE_SCHEMA_VERSION = 'v3.1';

export type SinkMessage = {
  database: 'shamwari' | 'platform';
  collection: string;
  doc: Record<string, unknown>;
};
