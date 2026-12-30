// The canonical "where things actually stand" list. /project/ renders all
// of it; the homepage renders the `highlight`-ed subset. One list so the
// two pages can't quietly drift apart on the same underlying facts —
// see site/README.md's "Keeping this honest".
import { REPO } from '../lib/site';

/** Public availability is established by release evidence, not inferred from code or a historical corpus scan. */

export type Status = 'live' | 'building' | 'planned';

export interface StatusItem {
  state: Status;
  title: string;
  body: string;
  issues?: number[];
  highlight?: boolean;
}

export const STATUS: StatusItem[] = [
  {
    state: 'live',
    title: 'The architecture, in writing',
    body: 'The documentation describes routing, sovereignty and citation. The public documentation and product site are being reconciled with the implementation.',
    highlight: true,
  },
  {
    state: 'live',
    title: 'Data sovereignty enforcement',
    body: 'The two rules on the Blueprint page are live in code, enforced at more than one layer, and covered by tests — not policy on a page.',
  },
  {
    state: 'building',
    title: "Ground's storage and search",
    body: 'Ground implements storage and retrieval; production service health and corpus coverage need separate verification.',
  },
  {
    state: 'building',
    title: 'The sources behind every answer',
    body: 'Sources are reviewed for rights and provenance. Priorities include agriculture, weather, news, places, local trade and African-language knowledge across emerging markets, starting in Zimbabwe. Law is one evidence use case. Source coverage and freshness vary; a cited answer is not a guarantee of complete coverage.',
    issues: [17, 18, 87, 267],
    highlight: true,
  },
  {
    state: 'building',
    title: 'Live platform intelligence',
    body: 'The private live Worker includes Mukoko Weather, Kweli, events and news adapters. Weather uses actual source data, not guesses. The Weather MCP service-binding path and MCP Apps rendering require end-to-end verification.',
    issues: [529, 436],
  },
  {
    state: 'building',
    title: 'Shamwari API',
    body: 'The service behind our own web and phone apps. It is not offered to outside developers: they build with the Nyuchi API, and Shamwari\'s answers will join it later.',
    issues: [19],
  },
  {
    state: 'building',
    title: 'Shamwari Chat',
    body: 'The installable web workspace at shamwari.ai/chat/ brings together conversations, projects and artifacts. Version 0.8.27 includes searchable artifacts and expandable previews. Sign-in and cited answers have been observed in owner testing; release evidence for production persistence, broader availability and complete end-to-end workflows is not yet verified. Shona and Ndebele wording still needs native review.',
    issues: [83, 430, 451, 453, 456],
  },
  {
    state: 'building',
    title: 'Shamwari mobile app',
    body: 'An Android and iPhone app built with Expo: the same chat with a queue for questions asked offline, English, Shona and Ndebele (drafts), and sign-in with your Mukoko Account. It is built and tested in code but not yet tried on a phone, and it is not in any app store.',
    issues: [144],
  },
  {
    state: 'planned',
    title: 'Shamwari CLI',
    body: 'Shamwari in your terminal, for people who work there. Not built yet.',
  },
  {
    state: 'planned',
    title: 'Shamwari MCP server',
    body: 'Connect Shamwari’s cited answers to your own agents and tools. Not built yet.',
  },
  {
    state: 'building',
    title: 'Shamwari Build',
    body: 'The coding workspace develops sandboxed execution, project artifacts and repository workflows. Full build, test and pull request creation are not yet verified as a released end-to-end feature.',
    issues: [430, 431, 453],
  },
  {
    state: 'building',
    title: 'Shamwari for GitHub',
    body: 'A GitHub App and MCP server that reviews pull requests and works with issues. It is deployed, and for now limited to a short list of Nyuchi repositories and to our own team. It comments and never approves or merges. Opening it to your repositories comes with Factory.',
  },
  {
    state: 'planned',
    title: 'Shamwari Mind',
    body: 'The on-device, open-weight model — the part that makes the sovereignty promise real for everyday use, not just for the API.',
    issues: [20],
    highlight: true,
  },
  {
    state: 'planned',
    title: 'Voice and image',
    body: 'Including Shona and Ndebele speech, once a provider actually supports them well.',
    issues: [21],
  },
];

export const issueUrl = (n: number) => `${REPO}/issues/${n}`;
