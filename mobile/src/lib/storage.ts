import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { parsePluginIds } from './plugins';
import { parseQueue, type QueuedAsk } from './queue';
import { parseSkillIds, parseSkillRecords, type SkillRecord } from './skills';

const QUEUE = 'shamwari.queue.v1';
const KEY = 'shamwari.key';
const LANG = 'shamwari.lang';
const SKILLS = 'shamwari.skills.v1';
const SKILLS_ON = 'shamwari.skillsOn.v1';
const PLUGINS_ON = 'shamwari.pluginsOn.v1';

export const loadQueue = async (): Promise<QueuedAsk[]> => parseQueue(await AsyncStorage.getItem(QUEUE));
export const saveQueue = (q: QueuedAsk[]) => AsyncStorage.setItem(QUEUE, JSON.stringify(q));
/** The key lives in the OS keystore, never in the bundle and never in AsyncStorage. */
export const loadLang = () => AsyncStorage.getItem(LANG);
export const saveLang = (l: string) => AsyncStorage.setItem(LANG, l);
export const loadKey = () => SecureStore.getItemAsync(KEY);
export const saveKey = (k: string) => (k ? SecureStore.setItemAsync(KEY, k) : SecureStore.deleteItemAsync(KEY));
export const loadSkills = async (): Promise<SkillRecord[]> => parseSkillRecords(await AsyncStorage.getItem(SKILLS));
export const saveSkills = (skills: SkillRecord[]) => AsyncStorage.setItem(SKILLS, JSON.stringify(skills));
export const loadSkillsOn = async (): Promise<string[]> => parseSkillIds(await AsyncStorage.getItem(SKILLS_ON));
export const saveSkillsOn = (ids: string[]) => AsyncStorage.setItem(SKILLS_ON, JSON.stringify(ids));
export const loadPluginsOn = async (): Promise<string[]> => parsePluginIds(await AsyncStorage.getItem(PLUGINS_ON));
export const savePluginsOn = (ids: string[]) => AsyncStorage.setItem(PLUGINS_ON, JSON.stringify(ids));
export const clearSkills = () => Promise.all([
  AsyncStorage.removeItem(SKILLS),
  AsyncStorage.removeItem(SKILLS_ON),
  AsyncStorage.removeItem(PLUGINS_ON),
]);
