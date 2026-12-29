/**
 * The Skills tab: the person's Agent Skills (agentskills.io), a page for each, a builder to write one, and import and export of
 * SKILL.md files. The pages are markup (app-src/pages/chat/pages) and the rows Mzizi's (rows.ts). Loaded the first time the
 * Plugins section is opened, so the chat's first load does not carry it.
 *
 * Everything here stays on this device (chat/store.ts, `skills`). A skill is used from the message box, not from here: Shamwari
 * picks its own when they fit, and "/" picks any (chat/commands.ts). What a question then
 * sends is decided in chat/skills.ts: a personal-scope skill never leaves the device (Rule 1, AGENTS.md).
 *
 * The form is checked live against the specification (chat/skill.ts): each field says what is wrong with it under it,
 * once it has been typed in, and Save moves focus to the first field that is still wrong instead of being disabled.
 */
import { h } from './render';
import { BODY_MAX, DESCRIPTION_MAX, NAME_MAX, normaliseName, parseSkillMd, validateSkill, writeSkillMd, type SkillFields, type SkillProblem } from './skill';
import { allSkills, isOurs, titleOf } from './skills';
import type { SkillRecord, Store } from './store';
import type { Strings } from './strings';
import type { PageStrings } from './page-strings';
import { fillRows, rowOf } from './rows';

export interface SkillsHost {
  store: Pick<Store, 'skills' | 'putSkill' | 'removeSkill'>;
  strings: () => Strings;
  /** Open a page: `go('plugins', 'edit/new')`. */
  go: (section: 'projects' | 'tasks' | 'plugins', item?: string) => void;
  /** The skills picked in the open chat: one that is deleted here is no longer picked there. */
  onInChat: () => readonly string[];
  setOnInChat: (ids: string[]) => Promise<void>;
  say: (text: string) => void;
  newId: () => string;
}

const fill = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (_m, k: string) => String(v[k] ?? ''));

/** One problem, in the chosen language. */
export function problemText(p: SkillProblem, s: PageStrings): string {
  switch (p.code) {
    case 'missing':
      return s.skillErrMissing;
    case 'too_long':
      return fill(s.skillErrTooLong, { length: p.length, max: p.max });
    case 'name_case':
      return s.skillErrNameCase;
    case 'name_hyphen_end':
    case 'name_double_hyphen':
      return s.skillErrNameHyphen;
    case 'name_chars':
      return s.skillErrNameChars;
    case 'no_frontmatter':
    case 'unclosed':
      return s.skillErrHeader;
    case 'bad_yaml':
      return fill(s.skillErrYaml, { line: p.line });
    case 'unknown_field':
      return fill(s.skillErrField, { name: p.name });
    case 'not_map':
      return fill(s.skillErrField, { name: 'metadata' });
  }
}

/** A form's problems: the spec's, and one of the app's own (two skills with one name). */
type FormProblem = SkillProblem | { field: 'name'; code: 'taken' };

/** The name a stored skill has, read from its SKILL.md. */
const nameOf = (r: SkillRecord): string => {
  const p = parseSkillMd(r.skillMd);
  return p.ok ? p.skill.name : (p.partial?.name ?? '');
};

type Mode = { kind: 'new' } | { kind: 'edit'; record: SkillRecord; extras: Partial<SkillFields> } | { kind: 'import'; original: string; parsed: Partial<SkillFields> | null };

export function initSkills(root: Document, host: SkillsHost, words: () => Strings & PageStrings): { show(item: string): Promise<void> } {
  const s = words;
  const $ = <T extends HTMLElement>(id: string) => root.getElementById(id) as T;
  const title = (page: string) => root.querySelector<HTMLElement>(`[data-page="plugins/${page}/*"] [data-slot="profile-section"] > h2`)!;
  let records: SkillRecord[] = [];
  let mode: Mode | null = null;
  /** The skill whose page is open. */
  let shown: SkillRecord | undefined;
  /** Fields the person has typed in: their problems are shown live. All of them are, once Save has been pressed. */
  const touched = new Set<string>();
  const importBtn = $('skill-import');
  const fileInput = $<HTMLInputElement>('skill-file');
  const fileError = $('skill-file-error');
  const search = $<HTMLInputElement>('plugins-search');

  // ---- the form ----------------------------------------------------------------------------------------------------
  const field = (id: string, control: HTMLInputElement | HTMLTextAreaElement, hint: boolean, count: boolean) => {
    const label = h('label', { for: id });
    const parts = [hint && `${id}-hint`, count && `${id}-count`, `${id}-err`].filter(Boolean).join(' ');
    control.id = id;
    control.setAttribute('aria-describedby', parts);
    const wrap = h(
      'div',
      { class: 'skill-field' },
      label,
      control,
      hint && h('p', { class: 'settings-hint', id: `${id}-hint` }),
      count && h('p', { class: 'settings-hint', id: `${id}-count` }),
      h('p', { class: 'small bad', id: `${id}-err`, hidden: true }),
    );
    return { wrap, label, control };
  };
  const name = field('skill-name', h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' }), true, false);
  const description = field('skill-description', h('textarea', { rows: '3' }), true, true);
  const body = field('skill-body', h('textarea', { rows: '8' }), false, true);

  // Who may see a skill is the person's choice, for one they write as for one they import (owner, 2026-12-29): personal
  // unless they say otherwise. Editing shows the choice made before.
  const scopeLegend = h('legend', { id: 'skill-scope-legend' });
  const radio = (value: 'personal' | 'platform') => {
    const input = h('input', { type: 'radio', name: 'skill-scope', value, id: `skill-scope-${value}` });
    const text = h('span', {});
    return { row: h('label', { class: 'radio-row', for: `skill-scope-${value}` }, input, text), input, text };
  };
  const personal = radio('personal');
  const platform = radio('platform');
  const scopeSet = h('fieldset', { class: 'skill-scope', id: 'skill-scope' }, scopeLegend, h('div', { class: 'radio-group' }, personal.row, platform.row));

  const formError = h('p', { class: 'small bad', id: 'skill-form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn primary', id: 'skill-save' });
  const cancel = h('button', { type: 'button', class: 'btn', id: 'skill-cancel' });
  const form = h(
    'form',
    { id: 'skill-form', class: 'skill-form', novalidate: true },
    formError,
    name.wrap,
    description.wrap,
    body.wrap,
    scopeSet,
    h('div', { class: 'row' }, save, cancel),
  );
  $('skill-editor').replaceChildren(form);

  // ---- words ---------------------------------------------------------------------------------------------------------
  const label = () => {
    const t = s();
    name.label.textContent = t.skillName;
    description.label.textContent = t.skillDescription;
    body.label.textContent = t.skillInstructions;
    root.getElementById('skill-name-hint')!.textContent = fill(t.skillNameHint, { max: NAME_MAX });
    root.getElementById('skill-description-hint')!.textContent = fill(t.skillDescriptionHint, { max: DESCRIPTION_MAX });
    scopeLegend.textContent = t.skillScope;
    personal.text.textContent = t.skillScopePersonal;
    platform.text.textContent = t.skillScopePlatform;
    save.textContent = t.saveSkill;
    cancel.textContent = t.cancel;
    title('edit').textContent = mode?.kind === 'edit' ? t.editSkill : mode?.kind === 'import' ? t.importSkill : t.newSkill;
  };

  // ---- live checking -------------------------------------------------------------------------------------------------
  const current = (): SkillFields => ({
    ...(mode?.kind === 'edit' ? mode.extras : mode?.kind === 'import' ? (mode.parsed ?? {}) : {}),
    name: name.control.value,
    description: description.control.value,
    body: body.control.value,
  });
  const problemsNow = (): FormProblem[] => {
    const f = current();
    const out: FormProblem[] = validateSkill(f).filter((p) => p.field === 'name' || p.field === 'description' || p.field === 'body');
    // Two skills with one name could not both be exported as the spec's folder of that name.
    const editing = mode?.kind === 'edit' ? mode.record.id : null;
    const n = normaliseName(f.name);
    if (n && records.some((r) => r.id !== editing && !r.from && nameOf(r) === n)) out.push({ field: 'name', code: 'taken' });
    return out;
  };
  const text = (p: FormProblem) => (p.code === 'taken' ? s().skillErrNameTaken : problemText(p, s()));
  const check = (all = false): FormProblem[] => {
    const problems = problemsNow();
    for (const f of [name, description, body]) {
      const key = f.control.id.replace('skill-', '');
      const mine = problems.filter((p) => p.field === key);
      const show = (all || touched.has(key)) && mine.length > 0;
      const err = root.getElementById(`${f.control.id}-err`)!;
      err.hidden = !show;
      err.textContent = show ? mine.map(text).join(' ') : '';
      if (show) f.control.setAttribute('aria-invalid', 'true');
      else f.control.removeAttribute('aria-invalid');
    }
    root.getElementById('skill-description-count')!.textContent = `${[...description.control.value].length} / ${DESCRIPTION_MAX}`;
    root.getElementById('skill-body-count')!.textContent = `${[...body.control.value].length} / ${BODY_MAX}`;
    return problems;
  };
  for (const f of [name, description, body]) {
    f.control.addEventListener('input', () => {
      touched.add(f.control.id.replace('skill-', ''));
      check();
    });
  }

  // ---- the form ------------------------------------------------------------------------------------------------------
  const open = (m: Mode, fields: Partial<SkillFields>, problems: SkillProblem[] = []) => {
    mode = m;
    touched.clear();
    name.control.value = fields.name ?? '';
    description.control.value = fields.description ?? '';
    body.control.value = fields.body ?? '';
    const general = m.kind === 'edit' && m.record.scope === 'platform';
    personal.input.checked = !general;
    platform.input.checked = general;
    const fileProblems = problems.filter((p) => p.field === 'file' || p.field === 'metadata');
    formError.hidden = fileProblems.length === 0;
    formError.textContent = fileProblems.map((p) => problemText(p, s())).join(' ');
    // An imported file's own problems are shown at once: the person did not type them.
    for (const p of problems) if (p.field !== 'file' && p.field !== 'metadata') touched.add(p.field);
    fileError.hidden = true;
    label();
    check();
  };
  /** Leave the form without saving: back to the skill it was opened from, or to the list. */
  const leave = () => {
    const from = mode?.kind === 'edit' ? `skill/${mode.record.id}` : undefined;
    mode = null;
    host.go('plugins', from);
  };
  cancel.addEventListener('click', leave);
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') leave();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!mode) return;
    const problems = check(true);
    if (problems.length) {
      const first = [name, description, body].find((f) => problems.some((p) => p.field === f.control.id.replace('skill-', '')));
      first?.control.focus();
      return;
    }
    const f = current();
    const now = Date.now();
    const scope = platform.input.checked ? 'platform' : 'personal';
    let record: SkillRecord;
    if (mode.kind === 'edit') {
      const old = parseSkillMd(mode.record.skillMd);
      const unchanged = old.ok && old.skill.name === normaliseName(f.name) && old.skill.description === f.description.trim() && old.skill.body === f.body.trim();
      record = { ...mode.record, scope, skillMd: unchanged ? mode.record.skillMd : writeSkillMd(f), updatedAt: now };
    } else if (mode.kind === 'import') {
      // The file as it came, when it was valid and nothing was changed; otherwise written afresh from the fields.
      const as = parseSkillMd(mode.original);
      const unchanged = as.ok && as.skill.name === normaliseName(f.name) && as.skill.description === f.description.trim() && as.skill.body === f.body.trim();
      record = { id: host.newId(), source: 'plugin', scope, skillMd: unchanged ? mode.original : writeSkillMd(f), createdAt: now, updatedAt: now };
    } else {
      record = { id: host.newId(), source: 'personal', scope, skillMd: writeSkillMd(f), createdAt: now, updatedAt: now };
    }
    try {
      await host.store.putSkill(record);
    } catch {
      host.say(s().storageFailed);
      return;
    }
    host.say(s().skillSaved);
    mode = null;
    host.go('plugins', `skill/${record.id}`);
  });

  // ---- import and export ---------------------------------------------------------------------------------------------
  importBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    // A SKILL.md is text, and a small one; a large file is not read into memory.
    const content = file.size <= 1024 * 1024 ? await file.text().catch(() => '') : '';
    const parsed = parseSkillMd(content);
    if (parsed.ok) {
      open({ kind: 'import', original: content, parsed: parsed.skill }, parsed.skill);
      host.go('plugins', 'edit/new');
      return;
    }
    const readable = parsed.partial && (parsed.partial.name || parsed.partial.description || parsed.partial.body);
    if (!readable) {
      // Nothing to put in a form: say why, beside the button that was pressed.
      fileError.textContent = parsed.problems.map((p) => problemText(p, s())).join(' ');
      fileError.hidden = false;
      importBtn.focus();
      return;
    }
    open({ kind: 'import', original: content, parsed: parsed.partial ?? null }, parsed.partial ?? {}, parsed.problems);
    host.go('plugins', 'edit/new');
  });

  const exportSkill = (r: SkillRecord) => {
    // A SKILL.md belongs in a folder named after the skill (the spec); the file itself is always SKILL.md.
    const url = URL.createObjectURL(new Blob([r.skillMd], { type: 'text/markdown' }));
    const a = h('a', { href: url, download: 'SKILL.md' });
    root.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  // ---- one skill's page ----------------------------------------------------------------------------------------------
  const kindOf = (r: SkillRecord) => (isOurs(r.from) ? s().skillFromShamwari : r.from ? `GitHub · ${r.from.repository}` : r.scope === 'personal' ? s().skillPersonal : r.source === 'platform' ? s().skillFromShamwari : s().skillGeneral);
  const read = (r: SkillRecord): Partial<SkillFields> => {
    const p = parseSkillMd(r.skillMd);
    return p.ok ? p.skill : (p.partial ?? {});
  };
  const drawOne = (r: SkillRecord) => {
    const t = s();
    const fields = read(r);
    // Shamwari's own skills are read-only: they can be exported, not changed or deleted here.
    const own = r.source !== 'platform';
    title('skill').textContent = titleOf(r);
    root.querySelector('[data-page="plugins/skill/*"] [data-slot="profile-section-description"]')!.textContent = fields.description ?? '';
    $('skill-kind').textContent = kindOf(r);
    $('skill-use').textContent = isOurs(r.from) && fields.metadata?.when ? t.skillUseOwn : r.from ? t.skillUseAdded : own ? t.skillUsePick : t.skillUseOwn;
    // Strangers wrote an added one: all of the file is shown, as it is.
    if (r.from) fields.body = r.skillMd;
    $('skill-text').textContent = fields.body ?? '';
    $('skill-text').closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!.hidden = !fields.body;
    $('skill-delete').hidden = !own;
    $('skill-edit').hidden = !own || !!r.from;
    $('skill-edit').setAttribute('href', `#plugins/edit/${r.id}`);
  };
  $('skill-export').addEventListener('click', () => shown && exportSkill(shown));
  $('skill-delete').addEventListener('click', async () => {
    const r = shown;
    if (!r || !confirm(s().deleteSkillConfirm)) return;
    try {
      await host.store.removeSkill(r.id);
    } catch {
      host.say(s().storageFailed);
      return;
    }
    if (host.onInChat().includes(r.id)) await host.setOnInChat(host.onInChat().filter((id) => id !== r.id));
    host.go('plugins');
  });

  // ---- the list ------------------------------------------------------------------------------------------------------
  const drawList = () => {
    const query = search.value.trim().toLocaleLowerCase();
    const found = records.map((r) => ({ label: titleOf(r), description: read(r).description, note: kindOf(r), href: `#plugins/skill/${r.id}` })).filter((r) => `${r.label} ${r.description}`.toLocaleLowerCase().includes(query));
    fillRows('skill-list', found.map((r) => rowOf('skill', r)), query ? s().noMatch : s().skillsEmpty);
  };
  search.addEventListener('input', drawList);

  /** Draw the page at an address: the list, `skill/<id>`, `edit/<id>` or `edit/new`. A failing store reads as no skills, never as a crash. */
  return {
    show: async (item) => {
      records = await allSkills(host.store);
      const [page, id] = item.split('/') as [string, string?];
      label();
      drawList();
      shown = page === 'skill' ? records.find((r) => r.id === id) : undefined;
      if (shown) return drawOne(shown);
      if (page !== 'edit') {
        mode = null;
        return;
      }
      const r = records.find((x) => x.id === id && x.source !== 'platform' && !x.from);
      if (r && !(mode?.kind === 'edit' && mode.record.id === r.id)) {
        // The optional fields (licence, metadata, ...) are kept as they are: the form edits only the three.
        const p = parseSkillMd(r.skillMd);
        const fields = read(r);
        const extras: Partial<SkillFields> = { ...fields };
        delete extras.name;
        delete extras.description;
        delete extras.body;
        open({ kind: 'edit', record: r, extras }, fields, p.ok ? [] : p.problems);
      } else if (!r && (!mode || mode.kind === 'edit')) open({ kind: 'new' }, {});
      else check();
    },
  };
}
