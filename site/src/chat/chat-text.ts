import { h, plainText } from './render';
import type { Thread } from './store';
import type { Strings } from './strings';

/** One chat as plain words: who said what, and the sources of each answer. */
export function chatText(th: Thread, s: Strings): string {
  const lines = [th.title || s.appName, ''];
  for (const m of th.messages) {
    lines.push(`${m.role === 'user' ? s.you : s.shamwari}:`, m.role === 'user' ? m.text : plainText(m.text));
    for (const c of m.answer?.citations ?? []) lines.push(`- ${c.heading ? `${c.heading}, ${c.title}` : c.title}${c.url ? ` (${c.url})` : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Save words as a text file from this device. Nothing is sent anywhere. */
export function saveText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = h('a', { href: url, download: `${name}.txt` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
