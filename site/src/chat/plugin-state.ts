import type { SkillRecord } from './store';

type Plugin = Pick<NonNullable<SkillRecord['from']>, 'repository' | 'path'>;

export function pluginSetting(account: string | null | undefined, plugin: Plugin): string {
  return `shamwari.plugin.paused:${JSON.stringify([account ?? null, plugin.repository.toLowerCase(), plugin.path])}`;
}

export function pluginEnabled(setting: string): boolean {
  try {
    return (globalThis.localStorage?.getItem(setting) ?? null) === null;
  } catch {
    return false;
  }
}

export function setPluginEnabled(setting: string, enabled: boolean): void {
  if (enabled) localStorage.removeItem(setting);
  else localStorage.setItem(setting, '1');
}
