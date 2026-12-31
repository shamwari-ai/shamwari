/**
 * The wire contract of the Shamwari gateway (`gateway/src/index.ts`) as the
 * chat app sees it. Nothing here is invented: every field is one the gateway
 * sends today. Keep it small — this file is part of the first-load JS budget
 * and is meant to be shared with the native app (docs/app-plan.md).
 */

export type Scope = 'personal' | 'community' | 'platform';
export type Language = 'en' | 'sn' | 'nd';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  scope?: Scope;
  model?: string; // exact ID returned by the authenticated models catalog
  /** r1 = chat app, r2 = Lite PWA (docs/tiered-access-design.md). */
  reach?: 'r1' | 'r2';
  /** A personal-scope skill is on: the gateway treats the question as personal scope (gateway/src/skills.ts). */
  own_information?: boolean;
  /** Ask for a summary of these messages, not an answer to them (chat/memory.ts). */
  summarise?: true;
  /** Platform-scope skills on in this chat. Never a personal-scope one: those stay on the device. */
  skills?: { name: string; description: string; instructions: string }[];
  /** Skills of plugins the person added from GitHub: where each is, never its text (gateway/src/added-skills.ts). Signed-in people only. */
  added_skills?: { repository: string; commit: string; path: string; name: string }[];
  /** The GitHub repositories of the project this chat is in (gateway/src/repositories.ts). Signed-in people only. */
  repositories?: { repository: string; repository_id: number; private?: true; account?: true }[];
}

/** One Ground source behind an answer (gateway `citationsOf`). */
export interface Citation {
  /** The instrument, e.g. "Constitution of Zimbabwe Amendment (No. 20) Act 2013". */
  title: string;
  /** The section within it, e.g. "Section 56 — Equality and non-discrimination". */
  heading: string | null;
  /** Who published it, e.g. "Parliament of Zimbabwe". */
  authority: string;
  /** ISO date the text took effect, when known. */
  effective_from: string | null;
  /** Link-out to the source, when there is one. */
  url: string | null;
}

/** The part of the gateway's response body the app reads. */
export interface ChatResponse {
  id: string;
  choices: { message: ChatMessage; finish_reason: string }[];
  shamwari: {
    tier: string;
    scope: Scope;
    language: string | null;
    grounded: boolean;
    truncated: boolean;
    inference_path: string;
    model_served?: string;
    model_name?: string;
    model_substituted?: boolean;
    degraded?: boolean;
    /** Signed-in people only (gateway/src/memory.ts). */
    memory_chars?: number;
    answered_without_own_information?: boolean;
    citations: Citation[];
  };
}

/** What the UI renders for one answer. */
export interface Answer {
  id: string;
  text: string;
  scope: Scope;
  language: string | null;
  grounded: boolean;
  truncated: boolean;
  /** `gateway` | `workers-ai` | `extractive` — how it was answered. */
  inferencePath: string;
  /** True when Ground answered alone because inference was unavailable. */
  degraded: boolean;
  modelServed: string | null;
  /** What a person calls that model, when the gateway says. */
  modelName?: string;
  citations: Citation[];
  /** How much of the chat the person's plan sends with the next question, in characters. 0: the last few messages. */
  memoryChars?: number;
  /** The question needed the person's own information, so it is never sent again as context (Rule 1). */
  withoutOwnInformation?: true;
  /** Repositories of the project, and skills added from GitHub, that it was written without. */
  repositoriesUnread?: string[];
  /** A skill added from GitHub helped to write it, or an earlier answer in its chat. A stranger's words could put a link in it, so its links are shown as plain words. */
  addedSkills?: true;
}

/**
 * Every way an ask can fail, as a kind the UI can say something kind about.
 * `scope_requires_local_inference` is deliberately its own kind and never
 * folded into a generic error: it is the product working, not breaking.
 */
export type AskErrorKind =
  | 'scope_requires_local_inference' // 409: personal data stays on the device
  | 'unauthorized' // 401: no key, or a bad one
  | 'payment_required' // 402: the plan or credit is used up
  | 'forbidden_scope' // 403: this key does not hold the scope it asked for
  | 'setting_up' // 403 not_provisioned: a new person whose account is still being made
  | 'rate_limited' // 429: quota_exceeded or too many requests
  | 'unavailable' // 5xx: gateway, Core or auth backend down
  | 'busy' // 409 request_in_progress: the same ask is still being answered
  | 'offline' // no network, or the request never got an answer
  | 'bad_request' // 400
  | 'model_unavailable' // 400 model_not_available: the chosen model is no longer offered
  | 'unknown';

/** The windows a plan's allowance is counted in (gateway/src/allowance.ts). */
export type UsageWindow = 'seven_hours' | 'week' | 'month';
export interface UsageLimit {
  window: UsageWindow;
  /** ISO time. */
  resetsAt: string;
}

/** One step's reason for failing, as the gateway reports it (gateway/src/failure.ts), cleaned there and again here. */
export interface FailureReason {
  /** ai-gateway, workers-ai, core or worker: which step said it. */
  step: string;
  status: number | null;
  code: string | null;
  message: string;
}

export interface AskError {
  kind: AskErrorKind;
  status: number | null;
  retryAfterSec: number | null;
  upgradeUrl: string | null;
  /** Which of the plan's limits is used up, and when it starts again. Only on a signed-in person's 429. */
  limit?: UsageLimit;
  /** Why, from the gateway: shown in the app so a failure is never only "having trouble". Empty when it gave none. */
  reasons?: FailureReason[];
  /** The gateway's id for this request: what finds it in the logs. */
  requestId?: string | null;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AskError };
