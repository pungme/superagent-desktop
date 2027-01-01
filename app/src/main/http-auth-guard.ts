import { createHash } from 'crypto'
import { basePaneOf } from './login-hold'
import { echoForms } from './login-echo'
import { namesIncognito } from './incognito-ids'
import { addressKey } from '../shared/bare-address'

/**
 * What stands between an agent and a page the person signed in to with a browser username/password
 * window. No Electron imports: browser and computer tools both ask here. Three separate things:
 *
 * - holds: which chats' pages agents are shut out of now, and why ('asking' while the window waits
 *   for the person, 'closed' while a page signed in this way is open);
 * - addresses: where a chat's pages stay closed when somebody comes back to them. No passwords;
 * - secrets: the passwords themselves, one per sign-in, forgotten with it.
 */
export type HoldKind = 'asking' | 'closed'

export const HTTP_AUTH_WAIT =
  'This site is waiting for a browser sign-in. The person must open this tab’s full browser pane and enter the username and password in its prompt. Browser tools cannot read, fill or submit it.'
export const HTTP_AUTH_CLOSED =
  'A page in this chat was signed in to with the browser’s own username and password window. While it is open you get nothing from the browser (no text, picture, script result, console or network list), so the password cannot reach you. The person sees and uses the page as usual. To go on elsewhere, browser_navigate to another site, or browser_close_tab if it is in another tab: either throws the person’s page away, with what they typed in it and its Back, so ask them first unless they told you to leave. That site stays closed to this chat until Superagent restarts, so do not go back to it. If you need something from the page, ask the person to tell you.'
/** `where`: each such page, as the person would find it ("a.test in the chat “Fix login” (shop)"). */
export function computerMessage(where: string[]): string {
  const at = where.length ? ` The page: ${where.join('; ')}.` : ''
  return `Computer use is paused in every chat: a browser page in Superagent is waiting for, or was signed in to with, the browser’s own username and password window, and it could be on the screen.${at} It works again when the person closes that page (its tab, or the browser pane with ✕) or goes to another site there; a hidden page still counts. Tell the person which page it is if you need the screen.`
}

// --- Holds --------------------------------------------------------------------

const held = new Map<string, Map<object, HoldKind>>()
/** The site of each held page, to tell the person which one it is. Never more of the address. */
const heldSites = new Map<object, { base: string; site: string }>()
const everywhere = new Set<object>()
const listeners = new Set<(base: string) => void>()

export function authHeld(id: string): boolean {
  return everywhere.size > 0 || held.has(basePaneOf(id))
}
/** The person has not answered yet: nothing may take the page elsewhere either. */
export function authAsking(id: string): boolean {
  return [...(held.get(basePaneOf(id))?.values() ?? [])].includes('asking')
}
export function anyAuthHeld(): boolean {
  return everywhere.size > 0 || held.size > 0
}
export function authMessage(id: string): string {
  return authAsking(id) ? HTTP_AUTH_WAIT : HTTP_AUTH_CLOSED
}
/** The pages behind the holds, by chat, each once. */
export function heldPages(): { base: string; site: string }[] {
  const once = new Map([...heldSites.values()].map((h) => [`${h.base} ${h.site}`, h]))
  return [...once.values()]
}
/**
 * One of them as the person would look for it: its site, chat and project. Every chat's agent is told this, so of an
 * incognito chat neither its name nor the site.
 */
export function heldWhere(page: { base: string; site: string }, title?: string | null, project?: string | null): string {
  const secret = namesIncognito(page.base)
  const chat = secret ? ' in an incognito chat' : title ? ` in the chat “${title}”` : ''
  return `${(!secret && page.site) || 'a page'}${chat}${project ? ` (project ${project})` : ''}`
}
export function holdAuth(id: string, token: object, kind: HoldKind, site = ''): void {
  const base = basePaneOf(id)
  heldSites.set(token, { base, site })
  const set = held.get(base) ?? new Map<object, HoldKind>()
  set.set(token, kind)
  held.set(base, set)
  if (kind === 'asking') for (const f of [...listeners]) f(base)
}
export function releaseAuth(id: string, token: object): void {
  const base = basePaneOf(id)
  const set = held.get(base)
  heldSites.delete(token)
  set?.delete(token)
  if (!set?.size) held.delete(base)
}
/** A signed-in response went to nobody we know: every page is closed until those sign-ins end. */
export function holdEverywhere(token: object): void {
  everywhere.add(token)
}
export function releaseEverywhere(token: object): void {
  everywhere.delete(token)
}

/** An agent navigation must return immediately when its load reaches a challenge. */
export function authAware<T>(id: string, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onHold = (base: string): void => {
      if (base !== basePaneOf(id)) return
      listeners.delete(onHold)
      reject(new Error(HTTP_AUTH_WAIT))
    }
    listeners.add(onHold)
    work.then(resolve, reject).finally(() => listeners.delete(onHold))
    if (authAsking(id)) onHold(basePaneOf(id))
  })
}

// --- Addresses that stay closed -------------------------------------------------

/** Past this many, everything in the chat stays closed rather than one being forgotten. */
export const MAX_ADDRESSES = 2000
const sites = new Map<string, Set<string>>()
/** By chat: the digest of each closed address, and the site signed in to that led there ('' for a proxy). */
const addresses = new Map<string, Map<string, string>>()
/** By chat: digests of addresses agents could already read, before a sign-in. Known, so never closed. */
const open = new Map<string, Set<string>>()

export function originOf(url: string): string | null {
  try {
    const o = new URL(url).origin
    // A socket goes to the same server, with the same credentials.
    return o === 'null' ? null : o.replace(/^ws/, 'http')
  } catch {
    return null
  }
}
// Only a digest: an address the signed-in page made can have the password in it.
const digest = (url: string): string => createHash('sha256').update(addressKey(url)).digest('base64')
const put = (map: Map<string, Set<string>>, base: string, value: string): void => {
  const set = map.get(base) ?? new Set<string>()
  if (set.size <= MAX_ADDRESSES) set.add(value)
  map.set(base, set)
}
/** The person signed in here: this site stays closed to this chat's agent while the app runs. */
export function closeSite(id: string, origin: string): void {
  put(sites, basePaneOf(id), origin)
}
/** A page agents may read has this address. */
export function showAddress(id: string, url: string): void {
  if (url && !isClosedAddress(id, url)) put(open, basePaneOf(id), digest(url))
}
/** A page reached from a closed one; its address alone may say the password. `site`: the one signed in to. */
export function closeAddress(id: string, url: string, site: string): void {
  if (!url || isClosedAddress(id, url)) return
  const base = basePaneOf(id)
  const d = digest(url)
  // Shown while the page was open, so it was there before the password was.
  if (open.get(base)?.has(d)) return
  const map = addresses.get(base) ?? new Map<string, string>()
  if (map.size <= MAX_ADDRESSES) map.set(d, site)
  addresses.set(base, map)
}
/** The site signed in to that closed this address, '' when only that much is known; null: not closed. */
export function closedBy(id: string, url: string): string | null {
  if (!isClosedAddress(id, url)) return null
  const base = basePaneOf(id)
  const origin = originOf(url)
  if (origin && sites.get(base)?.has(origin)) return origin
  return addresses.get(base)?.get(digest(url)) ?? ''
}
/** The person signed in to this very site, not only to one that led here. */
export function isClosedSite(id: string, url: string): boolean {
  const origin = originOf(url)
  return !!origin && !!sites.get(basePaneOf(id))?.has(origin)
}
export function isClosedAddress(id: string, url: string): boolean {
  const base = basePaneOf(id)
  const s = sites.get(base)
  const a = addresses.get(base)
  if ((s?.size ?? 0) > MAX_ADDRESSES || (a?.size ?? 0) > MAX_ADDRESSES) return true
  const origin = originOf(url)
  return (!!origin && !!s?.has(origin)) || !!a?.has(digest(url))
}

/**
 * What may be saved, logged or told of this address. Of a closed one only the site the person signed in to,
 * for as long as the app runs: any other part, its host too, was chosen by a page that has the password. Not a
 * scrub: the password is forgotten when the page is left. `by`: the page is closed, by a sign-in to that site.
 */
export function publicAddress(id: string, url: string, by: string | null = null): string {
  // Nothing is open yet: told a site, the window takes the page for loaded.
  if (!url) return ''
  const site = closedBy(id, url) ?? by
  return site === null ? url : site && `${site}/`
}
/** For a log line, where an address may be cut short: any in a chat with closed pages goes, but a site signed in to. */
export function publicText(id: string, text: string): string {
  const base = basePaneOf(id)
  if (!sites.has(base) && !addresses.has(base)) return text
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@]*@)?([^\s/?#@]*)[^\s]*/gi, (_all, scheme, host) =>
    isClosedSite(id, scheme + host) ? `${scheme}${host}/` : `${scheme}…`
  )
}

// --- Secrets ----------------------------------------------------------------------

/** By page (its token), then by challenge: at most one password per sign-in, never a list for the app. */
const secrets = new Map<object, { base: string; byKey: Map<string, string[]> }>()

export function rememberHttpSecret(
  id: string,
  token: object,
  key: string,
  username: string,
  password: string
): void {
  if (!password) return
  const own = secrets.get(token) ?? { base: basePaneOf(id), byKey: new Map<string, string[]>() }
  own.byKey.set(key, [password, `${username}:${password}`])
  secrets.set(token, own)
}
/** One sign-in was refused or ended; without a key, the page went and all of its go. */
export function forgetHttpSecret(token: object, key?: string): void {
  const own = secrets.get(token)
  if (key === undefined || !own) return void secrets.delete(token)
  own.byKey.delete(key)
  if (!own.byKey.size) secrets.delete(token)
}
/** How many passwords are kept now (tests). */
export function httpSecretCount(): number {
  return [...secrets.values()].reduce((n, s) => n + s.byKey.size, 0)
}
/** A second line behind the hold, for this chat's own sign-ins only: another project's text is not touched. */
export function scrubHttpSecrets(text: string, id: string): string {
  let out = text
  for (const own of secrets.values()) {
    if (own.base !== basePaneOf(id)) continue
    for (const secret of [...own.byKey.values()].flat())
      for (const form of new Set([secret, ...echoForms(secret)]))
        if (form) out = out.split(form).join('[hidden by Superagent]')
  }
  return out
}
