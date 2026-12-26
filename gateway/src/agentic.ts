/**
 * The factory / agentic inference path (shamwari#429).
 *
 * Public `/v1/chat/completions` stays a grounded chat: Ground sets the system
 * prompt, caller system turns are dropped, and tools are refused. Tools,
 * `tool_choice` and a caller system prompt are honoured only when the caller
 * is authorised for build-mode work:
 *
 *   - `X-Shamwari-Channel: factory` (the Factory Worker stamps this; the
 *     container cannot choose it), or
 *   - an API key that holds `factory:run` or `agents:build`.
 *
 * The data-scope gate still runs first. Personal scope and a question that
 * needs the person's own information never reach a model on this path, so
 * tools cannot be used to pull personal-layer content through Cloud.
 */
import type { AuthContext, Message, Scope, ToolCall } from './types';

export const FACTORY_CHANNEL = 'factory';
export const AGENTIC_CAPABILITIES = ['factory:run', 'agents:build'] as const;
export type AgenticCapability = (typeof AGENTIC_CAPABILITIES)[number];

export const TOOLS_MAX = 128;
export const TOOL_NAME_MAX = 64;

export function isFactoryChannel(req: Request): boolean {
  return req.headers.get('X-Shamwari-Channel')?.toLowerCase() === FACTORY_CHANNEL;
}

export function hasAgenticCapability(auth: AuthContext): boolean {
  const caps = auth.capabilities ?? [];
  return AGENTIC_CAPABILITIES.some((c) => caps.includes(c));
}

/**
 * Whether this caller may use the agentic path. Data scope must already be
 * `platform`: community-only keys stay on the public chat path.
 */
export function agenticAllowed(req: Request, auth: AuthContext, scope: Scope): boolean {
  if (scope !== 'platform') return false;
  return isFactoryChannel(req) || hasAgenticCapability(auth);
}

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Coerce a caller message into the shape the rest of the gateway reads. */
export function normalizeMessage(raw: unknown): Message | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const role = m.role;
  if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool') return null;
  const out: Message = { role, content: textOf(m.content) };
  if (typeof m.name === 'string') out.name = m.name;
  if (typeof m.tool_call_id === 'string') out.tool_call_id = m.tool_call_id;
  if (Array.isArray(m.tool_calls)) out.tool_calls = m.tool_calls as ToolCall[];
  return out;
}

export function normalizeMessages(raw: unknown): Message[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Message[] = [];
  for (const item of raw) {
    const m = normalizeMessage(item);
    if (!m) return null;
    out.push(m);
  }
  return out;
}

export function requestWantsTools(body: { tools?: unknown; tool_choice?: unknown }, messages: Message[]): boolean {
  if (Array.isArray(body.tools) && body.tools.length > 0) return true;
  if (body.tools !== undefined && !Array.isArray(body.tools)) return true;
  if (body.tool_choice !== undefined && body.tool_choice !== 'none' && body.tool_choice !== 'auto') return true;
  return messages.some((m) => m.role === 'tool' || (m.tool_calls && m.tool_calls.length > 0));
}

export interface ParsedTools {
  tools: unknown[];
  tool_choice: unknown;
}

/**
 * `tools` / `tool_choice` for an authorised caller. Absent tools is fine
 * (the model may still see a caller system prompt). Malformed is a string
 * error code the handler turns into 400.
 */
export function parseTools(tools: unknown, toolChoice: unknown): ParsedTools | { error: string } {
  if (tools === undefined || tools === null) {
    if (toolChoice !== undefined && toolChoice !== 'none' && toolChoice !== 'auto') {
      return { error: 'invalid_tool_choice' };
    }
    return { tools: [], tool_choice: toolChoice };
  }
  if (!Array.isArray(tools) || tools.length > TOOLS_MAX) return { error: 'invalid_tools' };
  for (const t of tools) {
    if (!t || typeof t !== 'object') return { error: 'invalid_tools' };
    const o = t as Record<string, unknown>;
    if (o.type !== undefined && o.type !== 'function') return { error: 'invalid_tools' };
    const fn = o.function;
    if (!fn || typeof fn !== 'object') return { error: 'invalid_tools' };
    const name = (fn as { name?: unknown }).name;
    if (typeof name !== 'string' || !name.trim() || name.length > TOOL_NAME_MAX) return { error: 'invalid_tools' };
  }
  if (toolChoice !== undefined && !validToolChoice(toolChoice)) return { error: 'invalid_tool_choice' };
  return { tools, tool_choice: toolChoice };
}

function validToolChoice(v: unknown): boolean {
  if (v === 'none' || v === 'auto' || v === 'required') return true;
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (o.type !== 'function') return false;
  const fn = o.function;
  if (fn && typeof fn === 'object' && typeof (fn as { name?: unknown }).name === 'string') return true;
  return typeof o.name === 'string';
}

/** Caller system turns, kept only on the agentic path. */
export function callerSystemMessages(messages: Message[]): Message[] {
  return messages.filter((m) => m.role === 'system' && m.content.trim());
}

export function nonSystemMessages(messages: Message[]): Message[] {
  return messages.filter((m) => m.role !== 'system');
}
