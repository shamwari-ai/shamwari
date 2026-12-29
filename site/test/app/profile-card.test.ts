import { describe, expect, it } from 'vitest';
import { missingLine, parseMissing, stepUrl } from '../../src/chat/profile-card';

describe('"Complete your profile"', () => {
  it('reads what is missing, in the order the step asks for it', () => {
    expect(parseMissing({ missing: ['username', 'family_name'] })).toEqual(['family_name', 'username']);
    expect(parseMissing({ missing: [] })).toEqual([]);
  });

  it('still asks for a field it has no word for, without showing its raw name', () => {
    expect(parseMissing({ missing: ['new_field', 'username', 3, null] })).toEqual(['username', 'new_field']);
    expect(missingLine(['username', 'new_field'])).toBe('Add your username.');
    expect(missingLine(['new_field'])).toBe('Add the details that are missing.');
    expect(missingLine(['constructor'])).toBe('Add the details that are missing.');
  });

  it('refuses an answer it cannot read', () => {
    for (const bad of [null, undefined, 'x', [], {}, { missing: null }, { missing: 'username' }]) expect(parseMissing(bad), JSON.stringify(bad)).toBeNull();
  });

  it('names only what is missing', () => {
    expect(missingLine(['username'])).toBe('Add your username.');
    expect(missingLine(['family_name', 'username'])).toBe('Add your last name and username.');
    expect(missingLine(['given_name', 'family_name', 'username', 'birthdate'])).toBe('Add your first name, last name, username and date of birth.');
  });

  it('opens the step with the page to come back to, and leaves the query behind', () => {
    const page = { origin: 'https://shamwari.ai', pathname: '/chat/', hash: '#settings/privacy', search: '?q=private' };
    expect(stepUrl('https://identity.mukoko.com/welcome?app=shamwari', page)).toBe('https://identity.mukoko.com/welcome?app=shamwari&return_to=https%3A%2F%2Fshamwari.ai%2Fchat%2F%23settings%2Fprivacy');
  });
});
