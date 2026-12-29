/**
 * Build-time switches for parts of the chat. Each says below what its default is and the one exact value that changes it;
 * unset, misspelled or anything else is the default.
 *
 * Skills (PUBLIC_CHAT_SKILLS): ON. The Skills tab reads and writes Agent Skills as SKILL.md (chat/skill.ts) and has a
 * builder (chat/skills-ui.ts), which is what shamwari-ai/shamwari#291 found missing when the tab was first hidden. Only a
 * build with exactly 'false' leaves the tab out, and then the Plugins row is a "Coming soon" row again. Plugins and
 * MCP list the official first-party servers (chat/plugin-catalog.ts). app-src/pages/chat/index.astro reads this; test/app/features.test.ts and
 * `node check.mjs app` hold it.
 */
export const skillsEnabled = (value: string | null | undefined): boolean => value !== 'false';

/**
 * "Complete your profile" (PUBLIC_CHAT_PROFILE_CARD): OFF. Only a build with exactly 'true' puts the row on the page
 * (chat/profile-card.ts). It waits for the step it opens on identity.mukoko.com and for the gateway route that says what is missing.
 */
export const profileCardEnabled = (value: string | null | undefined): boolean => value === 'true';
