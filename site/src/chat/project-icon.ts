import { PROJECT_TONES, projectIcon, type ProjectTone } from '@bundu/ui/project-icons';
import type { Project } from './store';
import { rowOf, type RowWords } from './rows';

/**
 * A project's icon and colour. The project stores the names only, from the set every Mukoko app shares (@bundu/ui/project-icons), so
 * the drawing and the colour stay Mzizi's to change. A name this version does not know is drawn as the plain folder.
 */
export type ProjectLook = Pick<Project, 'icon' | 'tone'>;
const isTone = (tone: string | undefined): tone is ProjectTone => (PROJECT_TONES as readonly (string | undefined)[]).includes(tone);

/** Turn the folder a row came with into the project's own icon. */
export function dressIcon(svg: SVGElement, { icon, tone }: ProjectLook): SVGElement {
  if (isTone(tone)) svg.dataset.tone = tone;
  // The set's own id, never the text that came in: only a name from the set can reach the address.
  const known = projectIcon(icon);
  if (known) {
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `/chat/pages/project-icons.svg#${known.id}`);
    svg.replaceChildren(use);
    svg.dataset.icon = known.id;
  }
  return svg;
}
/** The icon on its own: decorative, because the name is always beside it. */
export const iconOf = (look: ProjectLook): SVGElement =>
  dressIcon(document.querySelector<HTMLTemplateElement>('#work-rows')!.content.querySelector('[data-row="project"] svg')!.cloneNode(true) as SVGElement, look);

/** A project in a list, wherever it is listed. */
export function projectRow(p: Project, w: Pick<RowWords, 'description' | 'note'> = {}): HTMLAnchorElement {
  const row = rowOf('project', { ...w, label: p.name, href: `#projects/${encodeURIComponent(p.id)}` });
  dressIcon(row.querySelector('svg')!, p);
  return row;
}
