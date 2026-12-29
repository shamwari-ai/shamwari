import { WorkerEntrypoint } from 'cloudflare:workers';
import { callPlugin, listPlugins, type PluginResult } from './plugins';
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

  /** Nothing is answered over HTTP. Cloudflare refuses to deploy a Worker with no handler at all (code 10068). */
  override async fetch(): Promise<Response> {
    return new Response(null, { status: 404 });
  }
}
