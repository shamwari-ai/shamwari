import { join, remember } from './merge';
import type { Answer, AskError, ChatMessage, Scope } from './types';
import type { Rating, Reason } from './signals';
import type { Task } from './task';

/**
 * Conversation history lives on the device: IndexedDB here. A person can also have their chats
 * saved in their account (chat/sync.ts, docs/saved-chats.md); this copy is still the one the app works with. If IndexedDB
 * is unavailable (some private modes, very old WebViews) the chat still works
 * for the life of the tab through the in-memory fallback.
 */

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  scope?: Scope;
  /** user messages: `queued` = written offline, waiting to be sent. */
  status?: 'sent' | 'queued' | 'failed' | 'local';
  /** Explicit model chosen when this question was written; immutable across offline retries. */
  model?: string;
  /** assistant messages */
  answer?: Answer;
  /** What the person said about this answer, so it is still shown after a reload (chat/signals.ts). */
  rating?: { vote: Rating; reason?: Reason };
  /** Why a queued question is waiting, when it is not simply offline (a brief 503, say). */
  hint?: 'offline' | 'unavailable' | 'busy' | 'setting_up' | 'stopped';
  /** Delivery attempts that got no answer while the browser said it was online. */
  attempts?: number;
  /** user messages whose ask failed: why, so a reload still shows it. */
  error?: Pick<AskError, 'kind' | 'retryAfterSec' | 'upgradeUrl' | 'reasons' | 'requestId' | 'limit'>;
  /** While a queued question waits on an outage: what the gateway last said was wrong, and its request id. */
  why?: Pick<AskError, 'reasons' | 'requestId'>;
  /** Files and voice notes the person added. Kept on this device only: never sent anywhere (the bytes are in `files`). */
  attachments?: AttachmentMeta[];
  /** Platform-scope skills this was asked with (their ids), picked by the person or by Shamwari: sent with it, and with every retry of it. */
  skills?: string[];
  /** Their names as shown under the question. Never sent. */
  skillNames?: string[];
  /**
   * A personal-scope skill was on when this was asked (or the skills could not be read). The question is then sent as the
   * person's own information (`own_information`): the gateway answers it from cited sources only, with no model, and no
   * skill text is sent. It is also kept out of the context of later questions that are not.
   */
  ownInformation?: true;
  /** Its place in the account's copy of the chat. Missing: the account does not have it. */
  seq?: number;
}

/** The older part of a long chat, in the model's own words. Kept on this device with the chat, like the chat. */
export interface ChatSummary {
  text: string;
  /** The last question it covers. */
  through: string;
}

/** An answered question that may be sent again as context, with its answer. */
export interface Turn {
  id: string;
  messages: [ChatMessage, ChatMessage];
}

/** Project completed, explicitly non-personal turns into the inference context.
 * The local conversation remains intact; visibility in history is not permission
 * to forward it. The response scope is authoritative, not the requested scope.
 */
export function turnsOf(messages: StoredMessage[], target?: StoredMessage): Turn[] {
  const out: Turn[] = [];
  for (let i = 0; i < messages.length; i++) {
    const question = messages[i]!;
    if (target && (question === target || question.id === target.id)) break;
    if (question.role !== 'user' || question.ownInformation || question.scope === 'personal') continue;
    const reply = messages[i + 1];
    if (reply?.role !== 'assistant' || question.error || question.status === 'queued' || question.status === 'local' || question.status === 'failed') continue;
    if (reply.answer?.scope !== 'platform' && reply.answer?.scope !== 'community') continue;
    if (reply.answer.withoutOwnInformation) continue;
    out.push({ id: question.id, messages: [{ role: 'user', content: question.text }, { role: 'assistant', content: reply.text }] });
  }
  return out;
}

export const charsOf = (messages: ChatMessage[]): number => messages.reduce((n, m) => n + m.content.length, 0);

/**
 * The turns with their summarised part replaced by the summary: an ordinary exchange, so it carries no more weight
 * with the model than the chat did. A summary whose place is no longer in the chat is not used.
 */
export function summarised(turns: Turn[], summary?: ChatSummary): Turn[] {
  const at = summary ? turns.findIndex((t) => t.id === summary.through) : -1;
  if (at < 0) return turns;
  const covered: Turn = {
    id: summary!.through,
    messages: [
      { role: 'user', content: 'What have we covered in this chat so far?' },
      { role: 'assistant', content: summary!.text },
    ],
  };
  return [covered, ...turns.slice(at + 1)];
}

/**
 * Where the part of a chat that is sent starts, when all of it does not fit in `chars`. Each time it is full the oldest
 * half goes at once, not one exchange with every question: the model charges about a fifth for a start it has just seen,
 * and a start that moved every time would be paid for, and counted towards the person's limits, in full every time.
 */
export function firstSent(turns: Turn[], chars: number): number {
  let from = 0;
  let sent = 0;
  turns.forEach((t, i) => {
    sent += charsOf(t.messages);
    if (sent > chars) while (from <= i && sent > chars / 2) sent -= charsOf(turns[from++]!.messages);
  });
  return from;
}

/** The last `limit` messages, or, when the person's plan remembers the whole chat, all that fits in `whole.chars`. */
export function contextFor(
  messages: StoredMessage[],
  target: StoredMessage,
  limit: number,
  whole?: { chars: number; summary?: ChatSummary },
): ChatMessage[] {
  const question: ChatMessage = { role: 'user', content: target.text };
  const turns = turnsOf(messages, target);
  if (!whole?.chars) return [...turns.flatMap((t) => t.messages), question].slice(-limit);
  const kept = summarised(turns, whole.summary); // `turns` itself when there is no summary to use
  // The summary stands for the most, so what goes first is the oldest exchange after it. `whole.chars` has room to spare
  // for the question (gateway/src/memory.ts, DEVICE_CHARS).
  const summary = kept !== turns ? [kept.shift()!] : [];
  const sent = kept.slice(firstSent(kept, whole.chars - charsOf(summary.flatMap((t) => t.messages))));
  return [...[...summary, ...sent].flatMap((t) => t.messages), question];
}

/** What the latest answer said the person's plan sends, in characters. 0 until one has said so. */
export function memoryChars(messages: StoredMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const chars = messages[i]!.answer?.memoryChars;
    if (chars !== undefined) return chars;
  }
  return 0;
}

/** What a message remembers about an attachment; the bytes are stored apart, in `files`. */
export interface AttachmentMeta {
  id: string;
  kind: 'file' | 'voice';
  name: string;
  type: string;
  size: number;
}

/** An attachment's bytes, on this device (IndexedDB) and nowhere else. */
export interface StoredFile extends AttachmentMeta {
  threadId: string;
  at: number;
  blob: Blob;
}

export interface Thread {
  id: string;
  title: string;
  updatedAt: number;
  messages: StoredMessage[];
  /** Assistant replies not yet read on this device. Missing means no unread replies (legacy chats). */
  unreadReplyIds?: string[];
  /** Pinned chats sit at the top of the drawer. */
  pinned?: boolean;
  /** The project this chat belongs to, when it belongs to one. */
  projectId?: string;
  /** The model preference for subsequent questions in this chat. Missing is automatic routing. */
  model?: { id: string; label: string };
  /** Stands in for the older part of a chat that outgrew the model (chat/memory.ts). */
  summary?: ChatSummary;
  /** The skills turned on for this chat (their ids). Off unless the person turns them on, chat by chat. */
  skills?: string[];
  /** What the account had when this device last agreed with it (chat/sync.ts). Missing: the chat is not in the account. */
  synced?: { seq: number; title: string; pinned: boolean; at: number };
  /** `device`: it stays on this device. `adding`: the person asked for it to be added to their account. */
  place?: 'device' | 'adding';
}

/** A GitHub repository a person chose for a project. `id` is GitHub's own number: a name can pass to somebody else. */
export interface ProjectRepository {
  id: number;
  name: string;
  description?: string;
  /** The repository was private when chosen. Older records imply account access. */
  private?: true;
  /** Chosen from the linked GitHub account, even when the repository is public. */
  account?: true;
}

/** A named group of chats. Kept on this device like the chats are. */
export interface Project {
  id: string;
  name: string;
  /** What it is for, in the person's words. */
  purpose?: string;
  /** Saved guidance the person can copy into a chat. */
  instructions?: string;
  /** Read for the questions asked in this project (repositories-ui.ts). */
  repositories?: ProjectRepository[];
  /** The names of its icon and colour, never a drawing or a colour value (project-icon.ts). */
  icon?: string;
  tone?: string;
  pinned?: boolean;
  updatedAt: number;
}

/** An answer the person chose to keep: its text and the sources behind it, apart from the chat it came from. */
export interface Artifact {
  id: string;
  projectId?: string;
  taskId?: string;
  versions?: Array<Pick<Artifact, 'text' | 'citations' | 'savedAt'>>;
  /** The chat it was saved from; the chat may since have been deleted. */
  threadId: string;
  title: string;
  text: string;
  citations: Answer['citations'];
  savedAt: number;
}

/**
 * One Agent Skill (agentskills.io), as a self-contained record: the SKILL.md text itself (the source of truth; name and
 * description are read from it, chat/skill.ts) and what Shamwari needs to know about it. Nothing else refers into it, so it
 * can move to the person's Bundu Cell later without being reshaped (docs/chat-app.md).
 */
export interface SkillRecord {
  id: string;
  /** Written in Lite by the person, published by Shamwari, or imported from a SKILL.md file. */
  source: 'personal' | 'platform' | 'plugin';
  /**
   * Platform skills are `platform`; one the person writes or imports is what they chose when saving it (default `personal`).
   * A personal-scope skill never leaves the device, and a question asked with one on is personal scope (Rule 1).
   */
  scope: 'personal' | 'platform';
  skillMd: string;
  /** A skill from a plugin the person added from GitHub (added-plugins.ts): where its text is. Strangers wrote it, so a question sends this and never the text. `checked`: this version was on our checked list when it was added. */
  from?: { repository: string; commit: string; path: string; name: string; checked?: true };
  createdAt: number;
  updatedAt: number;
}

export interface Store {
  /** Whether writes can survive closing this tab. Never assume an in-memory fallback is durable. */
  readonly durable: boolean;
  /** Let go of the database connection (a store that is no longer used). */
  close?(): void;
  list(): Promise<Thread[]>;
  put(thread: Thread): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
  tasks(): Promise<Task[]>;
  putTask(task: Task): Promise<void>;
  removeTask(id: string): Promise<void>;
  projects(): Promise<Project[]>;
  putProject(project: Project): Promise<void>;
  removeProject(id: string): Promise<void>;
  artifacts(): Promise<Artifact[]>;
  putArtifact(artifact: Artifact): Promise<void>;
  removeArtifact(id: string): Promise<void>;
  files(): Promise<StoredFile[]>;
  putFile(file: StoredFile): Promise<void>;
  getFile(id: string): Promise<StoredFile | undefined>;
  removeFile(id: string): Promise<void>;
  /** Every attachment of one chat (when the chat is deleted). */
  removeFilesOf(threadId: string): Promise<void>;
  /** The person's own skills (personal and imported). Not touched by `clear`: deleting chats does not delete skills. */
  skills(): Promise<SkillRecord[]>;
  putSkill(skill: SkillRecord): Promise<void>;
  removeSkill(id: string): Promise<void>;
}

export const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const titleOf = (text: string): string => {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length > 48 ? `${t.slice(0, 47)}…` : t;
};

export function memoryStore(): Store {
  const threads = new Map<string, Thread>();
  const projects = new Map<string, Project>();
  const tasks = new Map<string, Task>();
  const artifacts = new Map<string, Artifact>();
  const files = new Map<string, StoredFile>();
  const skills = new Map<string, SkillRecord>();
  return {
    durable: false,
    list: async () => [...threads.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    put: async (t) => void threads.set(t.id, structuredClone(t)),
    remove: async (id) => void threads.delete(id),
    clear: async () => {
      threads.clear();
      projects.clear();
      tasks.clear();
      artifacts.clear();
      files.clear();
    },
    tasks: async () => [...tasks.values()].map((t) => structuredClone(t)).sort((a, b) => b.updatedAt - a.updatedAt),
    putTask: async (t) => void tasks.set(t.id, structuredClone(t)),
    removeTask: async (id) => void tasks.delete(id),
    projects: async () => [...projects.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    putProject: async (p) => void projects.set(p.id, structuredClone(p)),
    removeProject: async (id) => void projects.delete(id),
    artifacts: async () => [...artifacts.values()].sort((a, b) => b.savedAt - a.savedAt),
    putArtifact: async (a) => void artifacts.set(a.id, structuredClone(a)),
    removeArtifact: async (id) => void artifacts.delete(id),
    files: async () => [...files.values()],
    putFile: async (f) => void files.set(f.id, f),
    getFile: async (id) => files.get(id),
    removeFile: async (id) => void files.delete(id),
    removeFilesOf: async (threadId) => {
      for (const [id, f] of files) if (f.threadId === threadId) files.delete(id);
    },
    skills: async () => [...skills.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    putSkill: async (k) => void skills.set(k.id, structuredClone(k)),
    removeSkill: async (id) => void skills.delete(id),
  };
}

/** The store nobody owns: developer-key mode, a device before anyone has signed in, and chats from before stores were per person. */
const DB = 'shamwari-chat';
const dbName = (userKey: string | null) => (userKey ? `${DB}-u-${userKey}` : DB);
const TABLE = 'threads';
const PROJECTS = 'projects';
const TASKS = 'tasks';
const ARTIFACTS = 'artifacts';
const FILES = 'files';
const SKILLS = 'skills';

const wrap = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((ok, no) => {
    req.onsuccess = () => ok(req.result);
    req.onerror = () => no(req.error);
  });

/** Resolve writes only after IndexedDB commits them; a successful request may still be rolled back. */
function commitWrite(db: IDBDatabase, names: string[], write: (tx: IDBTransaction) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'));
    try {
      write(tx);
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

export async function openStore(userKey: string | null = null): Promise<Store> {
  if (typeof indexedDB === 'undefined') return memoryStore();
  try {
    const db = await new Promise<IDBDatabase>((ok, no) => {
      const open = indexedDB.open(dbName(userKey), 5);
      let blocked = false;
      open.onupgradeneeded = () => {
        // Version 2 adds projects and artifacts, version 3 the files (attachments), version 4 the skills, version 5 local tasks; existing records are preserved.
        for (const name of [TABLE, PROJECTS, ARTIFACTS, FILES, SKILLS, TASKS]) {
          if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name, { keyPath: 'id' });
        }
      };
      open.onsuccess = () => {
        // A blocked request may eventually succeed after the old tab closes. We already returned
        // temporary storage; do not leak an unused connection that blocks a later upgrade.
        if (blocked) open.result.close();
        else ok(open.result);
      };
      open.onerror = () => no(open.error);
      open.onblocked = () => {
        blocked = true;
        no(new Error('blocked'));
      };
    });
    let durable = true;
    const close = () => {
      durable = false;
      db.close();
    };
    // Installed PWAs and multiple tabs can overlap releases. Yield the old connection so the
    // new release can upgrade, rather than making its history appear empty.
    db.onversionchange = close;
    db.onclose = () => { durable = false; };
    const tx = (name: string, mode: IDBTransactionMode) => db.transaction(name, mode).objectStore(name);
    const put = (name: string, value: unknown) =>
      commitWrite(db, [name], (write) => { write.objectStore(name).put(value); });
    const remove = (name: string, id: string) =>
      commitWrite(db, [name], (write) => { write.objectStore(name).delete(id); });
    return {
      get durable() { return durable; },
      close,
      list: async () =>
        ((await wrap(tx(TABLE, 'readonly').getAll())) as Thread[]).sort((a, b) => b.updatedAt - a.updatedAt),
      // Read and written in one transaction, so nothing another tab wrote can be missed between the two.
      put: async (t) => {
        let stored = () => {};
        await commitWrite(db, [TABLE], (write) => {
          const table = write.objectStore(TABLE);
          const now = table.get(t.id);
          now.onsuccess = () => {
            if (now.result) join(t, now.result as Thread);
            table.put(t);
            stored = remember(t);
          };
        });
        stored();
      },
      remove: (id) => remove(TABLE, id),
      clear: async () => {
        const names = [TABLE, PROJECTS, ARTIFACTS, FILES, TASKS];
        await commitWrite(db, names, (write) => {
          for (const name of names) write.objectStore(name).clear();
        });
      },
      tasks: async () =>
        ((await wrap(tx(TASKS, 'readonly').getAll())) as Task[]).sort((a, b) => b.updatedAt - a.updatedAt),
      putTask: (t) => commitWrite(db, [TASKS], (write) => {
        write.objectStore(TASKS).put(t);
      }),
      removeTask: (id) => commitWrite(db, [TASKS], (write) => {
        write.objectStore(TASKS).delete(id);
      }),
      projects: async () =>
        ((await wrap(tx(PROJECTS, 'readonly').getAll())) as Project[]).sort((a, b) => b.updatedAt - a.updatedAt),
      putProject: (p) => put(PROJECTS, p),
      removeProject: (id) => remove(PROJECTS, id),
      artifacts: async () =>
        ((await wrap(tx(ARTIFACTS, 'readonly').getAll())) as Artifact[]).sort((a, b) => b.savedAt - a.savedAt),
      putArtifact: (a) => put(ARTIFACTS, a),
      removeArtifact: (id) => remove(ARTIFACTS, id),
      files: async () => (await wrap(tx(FILES, 'readonly').getAll())) as StoredFile[],
      putFile: (f) => put(FILES, f),
      getFile: async (id) => (await wrap(tx(FILES, 'readonly').get(id))) as StoredFile | undefined,
      removeFile: (id) => remove(FILES, id),
      // One transaction and a cursor: the files are not all read into memory to find one chat's.
      removeFilesOf: (threadId) =>
        new Promise<void>((ok, no) => {
          const t = db.transaction(FILES, 'readwrite');
          const req = t.objectStore(FILES).openCursor();
          req.onsuccess = () => {
            const c = req.result;
            if (!c) return;
            if ((c.value as StoredFile).threadId === threadId) c.delete();
            c.continue();
          };
          t.oncomplete = () => ok();
          t.onerror = () => no(t.error);
        }),
      skills: async () =>
        ((await wrap(tx(SKILLS, 'readonly').getAll())) as SkillRecord[]).sort((a, b) => b.updatedAt - a.updatedAt),
      putSkill: (k) => put(SKILLS, k),
      removeSkill: (id) => remove(SKILLS, id),
    };
  } catch {
    return memoryStore();
  }
}

/**
 * A store that can be pointed at another person's database without the code holding it being told: everything in
 * the app keeps using one object. `switchTo` opens the other database; with `adopt` the contents of the unowned store
 * (what a device held before stores were per person) move into it, so the first person to sign in keeps the chats
 * that were already there and nobody else ever sees them.
 */
export interface SwitchableStore extends Store {
  readonly key: string | null;
  /** Counts every switch. A read that began under an older number belongs to someone else's store and must be dropped. */
  readonly generation: number;
  /** A legacy move is incomplete; history may exist in the original store. */
  readonly adoptionPending: boolean;
  switchTo(userKey: string | null, adopt?: boolean): Promise<void>;
}

const ADOPTED = 'shamwari.chat.adopted';
const ADOPTION_OWNER = 'shamwari.chat.adoptionOwner';
const adopted = (): boolean => {
  try {
    return localStorage.getItem(ADOPTED) === '1';
  } catch {
    return true; // cannot tell: do not copy anything between people
  }
};
// Claim the legacy move for the first authenticated account before copying any records.
// If a write fails, another account must not inherit the same legacy history.
const claimAdoption = (key: string): boolean => {
  try {
    const owner = localStorage.getItem(ADOPTION_OWNER);
    if (owner && owner !== key) return false;
    localStorage.setItem(ADOPTION_OWNER, key);
    return localStorage.getItem(ADOPTION_OWNER) === key;
  } catch {
    return false;
  }
};
const markAdopted = (): boolean => {
  try {
    localStorage.setItem(ADOPTED, '1');
    return localStorage.getItem(ADOPTED) === '1';
  } catch {
    return false;
  }
};

export async function openSwitchableStore(initialKey: string | null): Promise<SwitchableStore> {
  let current = await openStore(initialKey);
  let key = initialKey;
  let generation = 0;
  let adoptionPending = false;
  const delegate = <K extends keyof Store>(name: K): Store[K] => ((...a: unknown[]) => (current[name] as (...x: unknown[]) => unknown)(...a)) as Store[K];
  return {
    get durable() { return current.durable; },
    get adoptionPending() { return adoptionPending; },
    get key() {
      return key;
    },
    get generation() {
      return generation;
    },
    list: delegate('list'),
    put: delegate('put'),
    remove: delegate('remove'),
    clear: delegate('clear'),
    tasks: delegate('tasks'),
    putTask: delegate('putTask'),
    removeTask: delegate('removeTask'),
    projects: delegate('projects'),
    putProject: delegate('putProject'),
    removeProject: delegate('removeProject'),
    artifacts: delegate('artifacts'),
    putArtifact: delegate('putArtifact'),
    removeArtifact: delegate('removeArtifact'),
    files: delegate('files'),
    putFile: delegate('putFile'),
    getFile: delegate('getFile'),
    removeFile: delegate('removeFile'),
    removeFilesOf: delegate('removeFilesOf'),
    skills: delegate('skills'),
    putSkill: delegate('putSkill'),
    removeSkill: delegate('removeSkill'),
    async switchTo(next, adopt = false) {
      if (next === key) return;
      const from = current;
      const to = await openStore(next);
      adoptionPending = false;
      // Never copy a legacy store into a temporary destination or mark an unread
      // source as migrated. Retain the original on failure; switching accounts
      // must never expose it to a different signed-in account.
      if (adopt && next !== null && key === null && !adopted() && claimAdoption(next)) {
        adoptionPending = true;
        if (from.durable && to.durable) {
          try {
            for (const t of await from.list()) await to.put(t);
            for (const p of await from.projects()) await to.putProject(p);
            for (const t of await from.tasks()) await to.putTask(t);
            for (const a of await from.artifacts()) await to.putArtifact(a);
            for (const f of await from.files()) await to.putFile(f);
            for (const k of await from.skills()) await to.putSkill(k);
            if (from.durable && to.durable && markAdopted()) {
              // Every copy has committed before this point. Only this successful
              // migration may clear the source; an old flag alone is not proof.
              await from.clear();
              for (const k of await from.skills()) await from.removeSkill(k.id);
              adoptionPending = false;
            }
          } catch {
            // Keep the source for recovery. The claim prevents another account from adopting it.
          }
        }
      }
      generation += 1;
      current = to;
      key = next;
      from.close?.();
    },
  };
}

