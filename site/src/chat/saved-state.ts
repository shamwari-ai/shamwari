/**
 * What this device remembers about saving chats to the person's account (chat/sync.ts does the saving). Kept apart because
 * the chat needs it before that part has loaded: a chat deleted with no connection must be deleted in the account later.
 * Per person, like the chats. It holds ids and yes or no, never a title or a word of a chat.
 */
export interface SavedState {
  /** Missing: never asked on this device. */
  on?: boolean;
  /** Chats deleted here that the account has not been told of yet. */
  deletes: string[];
  /** Everything is to be deleted in the account, and it has not been told yet. */
  wipe?: true;
}

const at = (key: string) => `shamwari.saved.${key}`;
/** For a browser that refuses storage: the tab still remembers. */
const inTab = new Map<string, SavedState>();

export function savedState(key: string): SavedState {
  try {
    const v = JSON.parse(localStorage.getItem(at(key)) ?? 'null') as Partial<SavedState> | null;
    if (v) return { ...v, deletes: Array.isArray(v.deletes) ? v.deletes : [] };
  } catch {
    /* what the tab remembers */
  }
  return { deletes: [], ...inTab.get(key) };
}

/** Read again just before it is written: another tab may have added a deletion. */
export function changeSaved(key: string, change: (s: SavedState) => void): SavedState {
  const s = savedState(key);
  change(s);
  inTab.set(key, s);
  try {
    localStorage.setItem(at(key), JSON.stringify(s));
  } catch {
    /* no storage */
  }
  return s;
}
