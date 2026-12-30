// The icons a person can pick for a project, as one picture with a named part for each: Mzizi's drawings, under Mzizi's ids. Built
// once with the app and kept for offline use (scripts/post-build.mjs). src/chat/project-icon.ts draws from it.
import { ICON_PATHS } from '@bundu/ui/icons';
import { projectIcons } from '../../../../src/chat/project-icons-catalog';

export const prerender = true;
export const GET = () =>
  new Response(
    `<svg xmlns="http://www.w3.org/2000/svg">${projectIcons.map((i) => `<symbol id="${i.id}" viewBox="0 0 24 24"><path d="${ICON_PATHS[i.icon]}"/></symbol>`).join('')}</svg>\n`,
    { headers: { 'Content-Type': 'image/svg+xml' } },
  );
