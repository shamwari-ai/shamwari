// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { matchesPluginSearch, pluginSearchText } from '../../src/chat/plugin-filter';

describe('local plugin catalog search', () => {
  const text = pluginSearchText('Garden Kit', 'Farm/Tools', 'plugins/irrigation', 'water-it', 'Water early.');

  it('matches names, repositories, paths, skill names and descriptions without regard to case or word order', () => {
    for (const query of ['garden kit', 'FARM/tools', 'irrigation WATER-IT', 'water early', '  KIT  garden ']) {
      expect(matchesPluginSearch(query, text), query).toBe(true);
    }
  });

  it('requires every nonempty word, with no wildcard or regex interpretation', () => {
    for (const query of ['garden weather', '.*', '[water]', 'private/repo']) expect(matchesPluginSearch(query, text), query).toBe(false);
    expect(matchesPluginSearch('  ', text)).toBe(true);
    expect(matchesPluginSearch('ＦＡＲＭ', text)).toBe(true);
  });

  it('omits missing metadata rather than indexing undefined', () => {
    expect(pluginSearchText('name', undefined, '')).toBe('name');
  });
});
