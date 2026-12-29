import { describe, expect, it } from 'vitest';
import { missingLine, parseMissing, stepUrl } from '../../src/chat/profile-card';

describe('"Complete your profile"', () => {
  it('reads what is missing, in the order the step asks for it', () => {
    expect(parseMissing({ missing: ['username', 'family_name'] })).toEqual(['family_name', 'username']);
    expect(parseMissing({ missing: [] })).toEqual([]);
  });

  it('says nothing about a field it does not know, or an answer it cannot read', () => {
    expect(parseMissing({ missing: ['birthday', 3, null] })).toEqual([]);
    for (const bad of [null, undefined, 'x', [], {}, { missing: null }, { missing: 'username' }]) expect(parseMissing(bad), JSON.stringify(bad)).toBeNull();
  });

  it('names only what is missing', () => {
    expect(missingLine(['username'])).toBe('Add your username.');
    expect(missingLine(['family_name', 'username'])).toBe('Add your last name and username.');
    expect(missingLine(['given_name', 'family_name', 'username'])).toBe('Add your first name, last name and username.');
  });

  it('opens the step with the page to come back to, and leaves the query behind', () => {
    const page = { origin: 'https://shamwari.ai', pathname: '/chat/', hash: '#settings/privacy', search: '?q=private' };
    expect(stepUrl('https://identity.mukoko.com/welcome', page)).toBe('https://identity.mukoko.com/welcome?return_to=https%3A%2F%2Fshamwari.ai%2Fchat%2F%23settings%2Fprivacy');
  });
});
