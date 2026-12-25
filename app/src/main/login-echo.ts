import { secretForms } from '../shared/logins'

/**
 * A site that says the password back in the page after signing in (the form filled
 * in again after a wrong password, a "your details" page). Main looks for it there
 * before it lets an agent back in (login-hand.ts).
 */

/** Everything a script could read in a document: its source, texts, field values, address. */
export const PAGE_TEXT_JS = `(() => {
  const out = [location.href, document.title];
  try { out.push(document.cookie) } catch {} // refused in a page without a site of its own
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot);
      for (const a of el.attributes) out.push(a.value);
      if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value) out.push(el.value);
    }
    out.push(root === document ? (document.documentElement ? document.documentElement.textContent : '') : root.textContent);
    const c = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    while (c.nextNode()) out.push(c.currentNode.data);
  };
  walk(document);
  return out.join('\\n');
})()`

const reversed = (s: string): string => [...s].reverse().join('')
const escaped = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The password as it could stand in a page: plain, encoded (as for scrubbing), hex, escaped, each backwards too. */
export function echoForms(password: string): string[] {
  // Too short to tell from any other text on a page (secretForms has the limit).
  if (!secretForms(password).length) return []
  const hex = Buffer.from(password, 'utf8').toString('hex')
  const base = [...secretForms(password), escaped(password), hex, hex.toUpperCase()]
  // Reversed before it was encoded is another string than encoded and then reversed.
  const back = reversed(password)
  return [
    ...new Set([
      ...base,
      ...base.map(reversed),
      ...secretForms(back),
      Buffer.from(back, 'utf8').toString('hex')
    ])
  ]
}

export function holdsEcho(text: string, forms: string[]): boolean {
  return forms.some((f) => text.includes(f))
}
