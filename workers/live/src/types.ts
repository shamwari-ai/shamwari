export interface Env {
  /** mukoko-weather-api, the public weather API of Mukoko Weather. */
  WEATHER_API?: Fetcher;
  /** mukoko-events-gateway. Only its public lists are read, and no sign-in is ever sent. */
  EVENTS_GATEWAY?: Fetcher;
  /** kweli-mcp. Only its open place search is called, and no sign-in is ever sent. */
  KWELI_MCP?: Fetcher;
  /** mukoko-news-gateway. Only its open story search is called, by the schedule, and no sign-in is ever sent. */
  NEWS_GATEWAY?: Fetcher;
  /** The collected headlines. Public news only: nothing about a person or a question is written here. */
  HEADLINES?: KVNamespace;
}

/** What the gateway sends. Never a person's id, sign-in or saved chat. */
export interface LiveQuestion {
  question: string;
  /** The question before this one, so "and tomorrow?" keeps its place. */
  previous?: string;
}

/** One fact to answer from, with where it came from. */
export interface LiveItem {
  service: string;
  title: string;
  content: string;
  /** The service's name, shown as the source. */
  authority: string;
  url: string;
}

export interface LiveAnswer {
  items: LiveItem[];
  /** What to tell the model when a service was needed but could not answer, for example "ask which town". */
  notes: string[];
}

export interface LiveService {
  name: string;
  timeoutMs: number;
  /** Null when the question is not for this service: no call is made. */
  plan(q: LiveQuestion): ((env: Env, signal: AbortSignal) => Promise<LiveAnswer>) | null;
  /** Said to the model when the service was needed and failed or was too slow. Empty when the answer is whole without it. */
  unavailable: string;
  /** Extra to another service: kept only when that one found something. */
  onlyWith?: string;
}
