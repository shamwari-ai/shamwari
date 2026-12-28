import type { Language } from './types';

/**
 * The words of the Profile and Settings pages that nothing else uses. They travel with those pages (pages.ts), so they cost
 * the first load nothing; a word the chat already has comes from strings.ts. English is the source and the type. Shona and
 * Ndebele are DRAFTS, and a sentence no native speaker has written yet stays in English, as in strings-sn.ts.
 */
const en = {
  profile: 'Profile',
  tabYou: 'You',
  tabApps: 'Apps',
  tabGeneral: 'General',
  tabPrivacy: 'Privacy',
  tabDevices: 'Devices',
  account: 'Account',
  yourDetails: 'Your details',
  yourDetailsLine: 'Your name and email',
  yourDetailsHelp: 'These come from your Mukoko account and are the same in every Mukoko app.',
  name: 'Name',
  email: 'Email',
  notKnown: 'Could not be read just now',
  mukokoApps: 'More from Mukoko',
  appNews: 'What is happening near you',
  appWeather: 'Forecasts for your places',
  appEvents: 'Things to do and see',
  appKweli: 'Places and businesses that have been checked',
  appLingo: 'Learn a language',
  appBushtrade: 'Buy and sell',
  look: 'Look and language',
  theme: 'Theme',
  themeHelp: 'Device follows the light or dark setting of this phone or computer.',
  light: 'Light',
  dark: 'Dark',
  device: 'Device',
  languageHelp: 'The words on the buttons and pages of Shamwari.',
  thisApp: 'This app',
  installHelp: 'Put Shamwari on your home screen, so it opens like any other app.',
  installLine: 'Put it on your home screen',
  installIphone: 'On an iPhone or iPad, open this page in Safari, tap Share, then Add to Home Screen.',
  installOther: 'In another browser, look for Install or Add to Home Screen in its menu.',
  installed: 'Shamwari is installed on this device.',
  versionTitle: 'Version and updates',
  versionHelp: 'Shamwari looks for new versions by itself. You can also check now.',
  savedHere: 'Your chat history is saved on this device only.',
  saveChats: 'Save a copy of your chats',
  saveChatsLine: 'One text file with every chat',
  saveChatsHelp: 'This puts every chat on this device into one text file. The file is not encrypted, so keep it somewhere safe.',
  saveChatsNow: 'Save the file',
  noChats: 'There are no chats on this device yet.',
  chatsSaved: 'Chats on this device: {n}',
  deleteLine: 'Remove everything saved here',
  deleteHelp: 'Every chat, project, saved answer and attachment on this device is deleted. This cannot be undone. Skills you wrote are kept.',
  deleteNow: 'Delete everything',
  kept: 'What Shamwari keeps',
  keptLine: 'On this device, and on the service',
  devices: 'Where you are signed in',
  devicesHelp: 'Every browser and app that is signed in with your Mukoko account.',
  devicesFailed: 'The list could not be loaded. Check your connection and try again.',
  devicesOffline: 'Connect, and turn offline mode off, to see this list.',
  thisDevice: 'This device',
  unknownDevice: 'Unknown device',
  browserOnSystem: '{browser} on {os}',
  lastActive: 'Last active {when}',
  signOutOf: 'Sign out {device}',
  deviceEnded: 'Signed out. That device can keep working for up to five hours, until its sign-in runs out.',
  deviceNotEnded: 'That device could not be signed out. Try again.',
  keyHelp: 'Your key is removed from this device. Your chats stay.',
};
export type PageStrings = typeof en;

const sn: PageStrings = {
  ...en,
  profile: 'Purofaira',
  tabYou: 'Iwe',
  tabPrivacy: 'Kuvanzika',
  name: 'Zita',
  deleteNow: 'Dzima zvese',
};
const nd: PageStrings = {
  ...en,
  profile: 'Iphrofayili',
  tabYou: 'Wena',
  tabPrivacy: 'Ubumfihlo',
  name: 'Igama',
  deleteNow: 'Cima konke',
};

export const PAGE_STRINGS: Record<Language, PageStrings> = { en, sn, nd };
