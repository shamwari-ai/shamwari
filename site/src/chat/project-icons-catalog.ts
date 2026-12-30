import { PROJECT_ICONS, type ProjectIcon } from '@bundu/ui/project-icons';

export const projectIcons: readonly ProjectIcon[] = [
  ...PROJECT_ICONS,
  { id: 'calendar', name: 'Calendar', icon: 'calendar', tone: 'cobalt' },
  { id: 'code', name: 'Code', icon: 'code', tone: 'cobalt' },
  { id: 'terminal', name: 'Terminal', icon: 'terminal', tone: 'cobalt' },
  { id: 'cloud', name: 'Cloud', icon: 'cloud', tone: 'cobalt' },
  { id: 'workflow', name: 'Workflow', icon: 'workflow', tone: 'tanzanite' },
  { id: 'team', name: 'Team', icon: 'users', tone: 'terracotta' },
  { id: 'location', name: 'Location', icon: 'map-pin', tone: 'malachite' },
  { id: 'security', name: 'Security', icon: 'shield-check', tone: 'malachite' },
  { id: 'analytics', name: 'Analytics', icon: 'chart', tone: 'gold' },
  { id: 'documents', name: 'Documents', icon: 'file', tone: 'cobalt' },
  { id: 'inbox', name: 'Inbox', icon: 'inbox', tone: 'terracotta' },
  { id: 'activity', name: 'Activity', icon: 'activity', tone: 'malachite' },
];

export const projectIcon = (id?: string) => projectIcons.find((icon) => icon.id === id);
