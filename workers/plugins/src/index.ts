import { WorkerEntrypoint } from 'cloudflare:workers';
import { lookupFor } from './lookup';
import { callPlugin, listPlugins, type PluginResult } from './plugins';
import { guidanceFor, parseAsk, PLUGIN_SKILLS_VERSION } from './skills';
import type { Caller, Env } from './types';

/** The one Worker allowed to call this one. It says so in the `props` of its service binding. */
export const ALLOWED_CALLER = 'shamwari-gateway';

const REFUSED: PluginResult = { status: 403, body: { error: 'caller_not_allowed' } };

/**
 * No public address: the only way in is a service binding from a Worker in this Cloudflare account. `props` are
 * set in that Worker's configuration, so only somebody who can deploy to the account can choose them, and no key
 * is needed.
 */
export default class Plugins extends WorkerEntrypoint<Env> {
  private allowed(): boolean {
    return (this.ctx.props as { caller?: unknown } | undefined)?.caller === ALLOWED_CALLER;
  }

  async list(caller: Caller): Promise<PluginResult> {
    return this.allowed() ? listPlugins(this.env, caller) : REFUSED;
  }

  async call(caller: Caller, envelope: unknown): Promise<PluginResult> {
    return this.allowed() ? callPlugin(this.env, caller, envelope) : REFUSED;
  }

  /**
   * The built-in plugin skill that fits a question, if any (skills.ts). `ask` is `{ question, previous? }`. It reads
   * nothing about the caller and calls no server, so it is not counted against the caller's plugin calls.
   */
  async guidance(ask: unknown): Promise<PluginResult> {
    if (!this.allowed()) return REFUSED;
    const q = parseAsk(ask);
    if (!q) return { status: 400, body: { error: 'invalid_request' } };
    return { status: 200, body: { version: PLUGIN_SKILLS_VERSION, skills: guidanceFor(q.question, q.previous) } };
  }

  /**
   * What the Mzizi server says about a question that one of its skills fits (lookup.ts): short passages for chat to
   * cite. `ask` is `{ question, previous? }`. Nothing about the caller is read or sent. It makes one call to the
   * server at most, and none for any other question; chat's own limits count it.
   */
  async lookup(ask: unknown): Promise<PluginResult> {
    if (!this.allowed()) return REFUSED;
    const q = parseAsk(ask);
    if (!q) return { status: 400, body: { error: 'invalid_request' } };
    return lookupFor(this.env, q);
  }

  /** Nothing is answered over HTTP. Cloudflare refuses to deploy a Worker with no handler at all (code 10068). */
  override async fetch(): Promise<Response> {
    return new Response(null, { status: 404 });
  }
}
