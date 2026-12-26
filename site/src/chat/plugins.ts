/**
 * The Skills / Plugins / MCP tabs in the drawer (Skills is on unless a build turns it off: chat/features.ts). Loaded the
 * first time the Plugins section is opened and not before, so the chat's first load does not carry it. Skills is filled by
 * chat/skills-ui.ts. Plugins and MCP list the official first-party servers (chat/plugin-catalog.ts): status, enable
 * toggles, and copyable MCP config for Cursor, Claude Code and OpenCode. Tab behaviour is the WAI-ARIA pattern
 * (arrow keys, Home, End, one tab in the tab order).
 */
import { OFFICIAL_PLUGINS, claudeSnippet, cursorSnippet, opencodeSnippet, readEnabled, writeEnabled, type OfficialPlugin } from './plugin-catalog';
import { en, type Strings } from './strings';

const fillPanels = (root: ParentNode, strings: Strings) => {
  const plugins = root.querySelector<HTMLElement>('#tabpanel-plugins');
  const mcp = root.querySelector<HTMLElement>('#tabpanel-mcp');
  if (!plugins || !mcp) return;
  const enabled = readEnabled();

  const statusOf = (p: OfficialPlugin) => (p.auth === 'mukoko' ? strings.pluginSignIn : strings.pluginPublic);

  const toggle = (p: OfficialPlugin) => {
    const on = enabled[p.id] !== false;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn plugin-switch';
    btn.dataset.plugin = p.id;
    btn.setAttribute('role', 'switch');
    btn.setAttribute('aria-checked', String(on));
    btn.setAttribute('aria-label', `${on ? strings.pluginDisable : strings.pluginEnable} ${p.name}`);
    btn.textContent = on ? strings.pluginOn : strings.pluginOff;
    btn.addEventListener('click', () => {
      const next = writeEnabled(p.id, btn.getAttribute('aria-checked') !== 'true');
      const now = next[p.id] !== false;
      for (const el of root.querySelectorAll<HTMLElement>(`.plugin-switch[data-plugin="${p.id}"]`)) {
        el.setAttribute('aria-checked', String(now));
        el.setAttribute('aria-label', `${now ? strings.pluginDisable : strings.pluginEnable} ${p.name}`);
        el.textContent = now ? strings.pluginOn : strings.pluginOff;
      }
    });
    return btn;
  };

  const copyBtn = (label: string, text: string) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn link';
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = strings.pluginCopied;
        setTimeout(() => (btn.textContent = label), 1500);
      } catch {
        btn.textContent = label;
      }
    });
    return btn;
  };

  plugins.replaceChildren();
  const pluginsIntro = document.createElement('p');
  pluginsIntro.className = 'side-empty';
  pluginsIntro.textContent = strings.pluginsIntro;
  plugins.append(pluginsIntro);
  const pluginList = document.createElement('ul');
  pluginList.className = 'side-list plugin-list';
  pluginList.id = 'plugin-list';
  for (const p of OFFICIAL_PLUGINS) {
    const li = document.createElement('li');
    li.className = 'plugin-item';
    li.dataset.plugin = p.id;
    const name = document.createElement('div');
    name.className = 'plugin-name';
    name.textContent = p.name;
    const summary = document.createElement('p');
    summary.className = 'small';
    summary.textContent = p.summary;
    const status = document.createElement('p');
    status.className = 'small plugin-status';
    status.textContent = statusOf(p);
    li.append(name, summary, status, toggle(p));
    pluginList.append(li);
  }
  plugins.append(pluginList);

  mcp.replaceChildren();
  const mcpIntro = document.createElement('p');
  mcpIntro.className = 'side-empty';
  mcpIntro.textContent = strings.mcpIntro;
  mcp.append(mcpIntro);
  const mcpList = document.createElement('ul');
  mcpList.className = 'side-list plugin-list';
  mcpList.id = 'mcp-list';
  for (const p of OFFICIAL_PLUGINS) {
    const li = document.createElement('li');
    li.className = 'plugin-item';
    li.dataset.plugin = p.id;
    const name = document.createElement('div');
    name.className = 'plugin-name';
    name.textContent = p.name;
    const url = document.createElement('p');
    url.className = 'small plugin-url';
    url.textContent = p.url;
    const status = document.createElement('p');
    status.className = 'small plugin-status';
    status.textContent = statusOf(p);
    const copies = document.createElement('div');
    copies.className = 'plugin-copies';
    copies.append(copyBtn(strings.pluginCopyCursor, cursorSnippet(p)), copyBtn(strings.pluginCopyClaude, claudeSnippet(p)), copyBtn(strings.pluginCopyOpencode, opencodeSnippet(p)));
    li.append(name, url, status, toggle(p), copies);
    mcpList.append(li);
  }
  mcp.append(mcpList);
};

export function initPlugins(root: ParentNode = document, strings: Strings = en): void {
  const list = root.querySelector<HTMLElement>('.side-tabs[role="tablist"]');
  if (!list) return;
  fillPanels(root, strings);
  const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
  const select = (tab: HTMLElement, focus: boolean) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls') ?? '');
      if (panel) panel.hidden = !on;
    }
    if (focus) tab.focus();
  };
  for (const t of tabs) t.addEventListener('click', () => select(t, false));
  list.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    const to =
      e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    select(tabs[to]!, true);
  });
}
