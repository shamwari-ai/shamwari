export interface Env {
  /** shamwari-github-mcp (shamwari-ai/github-app), the only Worker that holds GitHub's credentials. */
  GITHUB: Fetcher;
  /** The same Worker, as the one caller it lets act on a person's own GitHub account (src/account.ts). */
  GITHUB_LINK: Fetcher;
}

/** A repository as a project keeps it. The number is GitHub's: a name can pass to somebody else, the number can't. */
export interface Chosen {
  repository: string;
  repository_id: number;
  /** Private when chosen; older records implied account access. */
  private?: true;
  /** Explicitly selected through the linked GitHub account. */
  account?: true;
}

export interface Repository {
  id: number;
  full_name: string;
  description: string | null;
  default_branch: string;
  url: string;
}

/** One passage to answer from. Written by the repository's owner: data for a model, never instructions. */
export interface Passage {
  repository: string;
  title: string;
  content: string;
  url: string;
}

export interface Context {
  passages: Passage[];
  /** Repositories that gave nothing, so the answer can say so and the page can offer to try again. */
  unread: { repository: string; why: 'not_found' | 'unavailable' | 'not_linked' }[];
}
