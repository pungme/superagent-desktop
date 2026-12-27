import { secretForms } from '../shared/logins'

/**
 * A site that says the password back in the page after signing in (the form filled
 * in again after a wrong password, a "your details" page). Main looks for it there
 * before it lets an agent back in (login-hand.ts).
 */

export interface PageText {
  /** Everything a script could read in the document but its fields: source, texts, address. */
  text: string
  fields: string[]
}
export const PAGE_TEXT_JS = `(() => {
  const out = [location.href, document.title];
  const fields = [];
  try { out.push(document.cookie) } catch {} // refused in a page without a site of its own
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot);
      for (const a of el.attributes) out.push(a.value);
      if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value) fields.push(el.value);
    }
    out.push(root === document ? (document.documentElement ? document.documentElement.textContent : '') : root.textContent);
    const c = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    while (c.nextNode()) out.push(c.currentNode.data);
  };
  walk(document);
  return { text: out.join('\\n'), fields };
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

/** A word or a short number: any page may say it, so only a field holding just that tells something. */
const isPlainWord = (s: string): boolean => /^(\p{L}{1,12}|\d{1,8})$/u.test(s)

/** The forms this text has in it (looked for before the fill, to leave those out afterwards). */
export function formsIn(text: string, password: string): string[] {
  return echoForms(password).filter((f) => text.includes(f))
}

/** The page says the password. `known`: forms it said before it could know it. */
export function saysAgain(page: PageText, password: string, known: ReadonlySet<string>): boolean {
  return echoForms(password).some((f) =>
    known.has(f) || isPlainWord(f)
      ? page.fields.includes(f)
      : page.text.includes(f) || page.fields.some((v) => v.includes(f))
  )
}

/** What the browser keeps of a page in its history (Chromium's page state, base64) has the password in it. */
export function stateHolds(state: string | undefined, password: string): boolean {
  if (!state || !password) return false
  const b = Buffer.from(state, 'base64')
  return b.includes(Buffer.from(password, 'utf16le')) || b.includes(password)
}
