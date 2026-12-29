export interface Env {
  /** What was read from a repository at one commit. Public text only, and it can always be read again. */
  READINGS: KVNamespace;
  /** Reads of GitHub, by one person (`READER_LIMITER`) and by everybody (`TOTAL_LIMITER`). */
  READER_LIMITER: RateLimit;
  TOTAL_LIMITER: RateLimit;
}

/** What this Worker answers: plain data, for the gateway to turn into its HTTP answer. */
export interface Result {
  status: number;
  body: unknown;
  retryAfter?: number;
}

/** What is kept of a repository at one commit. */
export interface Reading {
  commit: string;
  /** Manifests, MCP settings and SKILL.md files, by path. */
  files: Record<string, string>;
  /** SKILL.md files that cannot be used, by path. Their text is not kept. */
  leftOut: Record<string, LeftOut>;
  /** What a plugin's folder holds that Shamwari never runs or uses, counted, so that a person can be told. */
  others: Record<string, { commands: number; agents: number; hooks: number }>;
}

/** `too_many`: the repository holds more than is kept of any one. */
export type LeftOut = 'too_long' | 'hidden_text' | 'bad_name' | 'too_many';

export interface PluginSkill {
  /** The folder's name, which the Agent Skills format makes the skill's name. */
  name: string;
  /** The SKILL.md as it is in the repository. Written by a stranger. */
  text: string;
}

export interface Plugin {
  repository: string;
  commit: string;
  /** The plugin's folder in the repository; empty at its root. */
  path: string;
  name: string;
  description: string;
  version: string;
  license: string;
  skills: PluginSkill[];
  /** Skills that cannot be used, and why. */
  left_out: { name: string; why: LeftOut }[];
  /** How many skills there are beyond the ones named here. */
  more: number;
  /** What else it holds. None of it is used or run. */
  also: { mcp_hosts: string[]; local_servers: number; commands: number; agents: number; hooks: boolean };
}
