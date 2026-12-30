import type { Artifact, Project, Store, Thread } from './store';
import { fillRows, has, rowOf, wordsIn, type Words } from './rows';

/**
 * Artifacts: the answers a person has kept. The list is here; one of them opens in the panel beside the chat (panel.ts). They are
 * kept on this device, and nothing here asks the network.
 */
export interface ArtifactsHost {
  store: Pick<Store, 'artifacts'>;
  whenOf(at: number): string;
  showArtifact(a: Artifact): void;
}
let host: ArtifactsHost;
let words: () => Words;

export function artifactRow(a: Artifact, projects: Project[], projectId = a.projectId): HTMLElement {
  const count = (a.versions?.length ?? 0) + 1;
  const project = projects.find((p) => p.id === projectId)?.name;
  const about = [host.whenOf(a.savedAt), project, count > 1 && words().versions.replace('{n}', String(count))].filter(Boolean).join(' · ');
  return rowOf('artifact', { label: a.title || '…', description: about, href: '#artifacts', open: () => host.showArtifact(a) });
}
/** The project a saved answer is in: the one its chat is in, unless it was filed in one itself. */
export const artifactProjectId = (a: Artifact, chats: Thread[]) => a.projectId ?? chats.find((t) => t.id === a.threadId)?.projectId;

export interface ArtifactData {
  artifacts: Artifact[];
  chats: Thread[];
  projects: Project[];
}
/** The saved answers `keep` says yes to, as rows. */
export const answerRows = ({ artifacts, chats, projects }: ArtifactData, keep: (a: Artifact, projectId?: string) => boolean): HTMLElement[] =>
  artifacts.flatMap((a) => {
    const projectId = artifactProjectId(a, chats);
    return keep(a, projectId) ? [artifactRow(a, projects, projectId)] : [];
  });

export function drawArtifacts(data: ArtifactData): void {
  const search = document.getElementById('artifact-search') as HTMLInputElement;
  const few = data.artifacts.length < 2;
  search.parentElement!.hidden = few;
  const query = few ? '' : wordsIn(search);
  fillRows('artifact-list', answerRows(data, (a) => has(query, a.title, a.text)), query ? words().noMatch : words().artifactsEmpty, query ? undefined : 'artifact');
}

/** Once, when the markup is in the page. */
export function bindArtifacts(theHost: ArtifactsHost, theWords: () => Words, redraw: () => Promise<void>): void {
  host = theHost;
  words = theWords;
  document.getElementById('artifact-search')!.addEventListener('input', () => void redraw());
}
