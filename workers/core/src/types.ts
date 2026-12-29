/** One record the gateway puts on the queue: where it goes, and the record itself. */
export interface SinkMessage {
  database: string;
  collection: string;
  doc: Record<string, unknown>;
}

export interface Env {
  /** The Servers API's edge Worker, which owns the database. */
  SERVERS_API: Fetcher;
}
