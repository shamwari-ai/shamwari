/**
 * GitHub sends the browser back to /chat/github/ with a code, once a person has agreed there (github-account-ui.ts). It is taken out
 * of the address before anything else runs, so it is not kept in the history or copied with a link. The code is useless without the
 * secret half and the person's own sign-in, and works once.
 */
export const GITHUB_RETURN = '/chat/github/';
/** The project the person left from: an id made on this device, for this tab only. */
export const GITHUB_FROM = 'shamwari.github.from';

let back: { code: string; state: string } | 'refused' | null = null;

/** Called first when the page starts. */
export function takeGithubReturn(): void {
  if (location.pathname !== GITHUB_RETURN) return;
  const q = new URLSearchParams(location.search);
  const code = q.get('code');
  const state = q.get('state');
  // GitHub also comes back here when a person has only changed what Shamwari may see (`setup_action`). Nothing is left to finish then.
  back = code && state ? { code, state } : q.has('setup_action') ? null : 'refused';
  let from: string | null | undefined;
  try {
    from = sessionStorage.getItem(GITHUB_FROM);
    sessionStorage.removeItem(GITHUB_FROM);
  } catch {
    /* no session storage: the list of projects opens */
  }
  history.replaceState(null, '', `/chat/#projects${from ? `/${encodeURIComponent(from)}` : ''}`);
}

/** What GitHub sent, once: whoever asks first acts on it. */
export function githubReturn(): typeof back {
  const b = back;
  back = null;
  return b;
}
