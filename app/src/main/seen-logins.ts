import { echoForms } from './login-echo'
import { bareAddress } from '../shared/bare-address'

/**
 * Logins the browser met inside an address (`http://name:password@site/`), for as long as the app runs, so
 * no tool answer repeats one. The second line: the pages we open are loaded without them (typed-login.ts,
 * ExternalPage.loadURL). It is the only one for a tab the person opened in their own browser. Memory only.
 */
interface Seen {
  name: string
  /** '' for `http://token@site/`: then the name is the secret. */
  password: string
  raw: string
}
const MAX = 200
const HIDDEN = '[hidden by Superagent]'
const seen = new Map<string, Seen>()

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Remember the login in this address. True when there is one. */
export function rememberLogin(url: string): boolean {
  if (!url.includes('@') || !URL.canParse(url) || bareAddress(url) === url) return false
  const { username, password } = new URL(url)
  const raw = password ? `${username}:${password}` : username
  seen.delete(raw)
  seen.set(raw, { name: decoded(username), password: decoded(password), raw })
  if (seen.size > MAX) seen.delete(seen.keys().next().value!)
  return true
}
export function forgetSeenLogins(): void {
  seen.clear()
}

const quoted = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Not a word of ordinary text: long enough, and of more than one kind of character (or very long). */
const unlikeWords = (s: string): boolean =>
  s.length > 12 ||
  (s.length >= 8 && [/\p{Ll}/u, /\p{Lu}/u, /\d/, /[^\p{L}\d]/u].filter((r) => r.test(s)).length > 1)

/**
 * The pair always goes. The password alone goes everywhere when no ordinary text would have it; a short or common one
 * ("admin", "1234") only where it is a whole value (quoted, or a line of its own), or a page about an admin area
 * would lose its words, and the gaps would tell the password.
 */
export function scrubSeenLogins(text: string): string {
  let out = text
  for (const { name, password, raw } of seen.values()) {
    const pair = password ? `${name}:${password}` : name
    // In an address it leaves nothing behind.
    out = out.split(`//${raw}@`).join('//').split(`//${pair}@`).join('//')
    for (const p of new Set([raw, pair, encodeURIComponent(pair)]))
      out = out.replace(new RegExp(`(?<![\\p{L}\\d])${quoted(p)}(?=@${p.length >= 8 ? '|(?![\\p{L}\\d])' : ''})`, 'gu'), HIDDEN)
    if (pair.length >= 8) for (const f of echoForms(pair)) out = out.split(f).join(HIDDEN)
    const secret = password || name
    const spelled = password ? raw.slice(raw.indexOf(':') + 1) : raw
    if (unlikeWords(secret)) for (const f of [secret, spelled, ...echoForms(secret)]) out = out.split(f).join(HIDDEN)
    else out = out.replace(new RegExp(`(?<=^|["'\`\\n])${quoted(secret)}(?=$|\\\\?["'\`]|\\n|\\\\n)`, 'g'), HIDDEN)
  }
  return out
}
