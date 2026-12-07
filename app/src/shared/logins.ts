/**
 * Saved logins ("Settings → Logins"): the rules, with nothing of Electron in them.
 *
 * The model is Muse's Secure Credentials Store and 1Password's agentic autofill: an
 * agent never sees a password. It asks Superagent to sign in with a saved login,
 * Superagent fills the fields itself, and the agent hears "signed in" or "failed".
 * What is here decides where a login may be filled (its origins, exactly), who may
 * use it (its scope, and the person's yes per project), and the last-line scrub
 * that takes a secret out of any text an agent would read.
 */

/** What the agent, the Settings list and the audit lines may know about a login. */
export interface LoginMeta {
  id: string
  /** The person's name for it ("GitHub (work)"). */
  name: string
  /** Exact origins it may be filled on: scheme, host and port ("https://github.com"). */
  origins: string[]
  username: string
  /** 'global' = every project; otherwise the ids of the projects that may use it. */
  scope: 'global' | string[]
  /** A TOTP secret is stored with it (never shown). */
  hasTotp: boolean
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
  /** Project id of the last use. */
  lastUsedIn?: string
  useCount: number
  /** Projects where the person chose "Always for this project". */
  allowedIn: string[]
  /**
   * A site stored this password in its own storage and a copy reached the browser's
   * files on disk (login-disk.ts): which site, and when it was found.
   */
  onDisk?: { site: string; at: number }
}

/** The whole record, held only in main. */
export interface LoginRecord extends LoginMeta {
  password: string
  /** Base32 TOTP secret, upper case, no spaces. */
  totp?: string
  /**
   * Where "Always for this project" holds: per project, the pages (origin + path)
   * the person allowed. Another page of the same site (a settings or "confirm to
   * delete" page) asks again.
   */
  allowedPages?: Record<string, string[]>
}

/** The page a grant is bound to: origin and path, no query or fragment. */
export function pageKey(url: string): string | null {
  const o = originOf(url)
  if (!o) return null
  try {
    const path = new URL(url).pathname.replace(/\/+$/, '') || '/'
    return o + path
  } catch {
    return null
  }
}

/** What Settings sends to save one (a blank password on an edit keeps the old one). */
export interface LoginInput {
  id?: string
  name: string
  origins: string[]
  username: string
  password?: string
  /** '' removes it; undefined keeps it. */
  totp?: string
  scope: 'global' | string[]
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Plain http is allowed only for a site on this Mac (a dev server); everything else is https. */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host.toLowerCase())
}

/**
 * The origin a person typed ("github.com", "https://github.com/login") as Superagent
 * stores it, or null when it cannot be one: not https (or http on this Mac), a
 * username or password in the address, no host.
 */
export function normalizeOrigin(input: string): string | null {
  let raw = input.trim()
  if (!raw) return null
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const host = raw.split(/[/:?#]/)[0]
    raw = (isLoopbackHost(host) ? 'http://' : 'https://') + raw
  }
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.username || u.password) return null
  if (!u.hostname) return null
  if (u.protocol === 'https:') return u.origin
  if (u.protocol === 'http:' && isLoopbackHost(u.hostname)) return u.origin
  return null
}

/** The origin of an address a page is on, or null for anything that is not http(s). */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return u.origin
  } catch {
    return null
  }
}

/**
 * May this login be filled on a page at `url`? Only on one of its own origins,
 * exactly: no "contains", no subdomain of it, no lookalike (githuh.com,
 * github.com.evil.io, xn--… punycode twins all have other origins), and never on
 * plain http unless the site is on this Mac.
 */
export function originAllowed(origins: string[], url: string): boolean {
  const o = originOf(url)
  if (!o) return false
  const u = new URL(url)
  if (u.protocol === 'http:' && !isLoopbackHost(u.hostname)) return false
  return origins.includes(o)
}

/** Is this login one the project may use at all? */
export function inScope(login: Pick<LoginMeta, 'scope'>, projectId: string): boolean {
  return login.scope === 'global' || login.scope.includes(projectId)
}

/**
 * Where a sign-in form may send what was filled into it: the page's own origin
 * or one of the login's origins. A form whose action points anywhere else, or
 * that would put the password in the address (GET), is not submitted.
 */
export function formTargetAllowed(
  action: string | null | undefined,
  method: string | null | undefined,
  pageUrl: string,
  origins: string[]
): { ok: true } | { ok: false; why: string } {
  if ((method ?? '').toLowerCase() === 'get')
    return { ok: false, why: 'the form would put the password in the page address (GET)' }
  if (!action) return { ok: true }
  let target: URL
  try {
    target = new URL(action, pageUrl)
  } catch {
    return { ok: false, why: 'the form sends to an address that cannot be read' }
  }
  if (target.protocol === 'javascript:') return { ok: true }
  const page = originOf(pageUrl)
  if (target.origin === page || origins.includes(target.origin)) {
    if (target.protocol === 'http:' && !isLoopbackHost(target.hostname))
      return { ok: false, why: 'the form sends over plain http' }
    return { ok: true }
  }
  return {
    ok: false,
    why: `the form sends to ${target.origin}, which is not one of this login's sites`
  }
}

/** How a login is named to the agent and in the chat: its name and first site. */
export function loginLabel(l: Pick<LoginMeta, 'name' | 'origins'>): string {
  return `“${l.name}”`
}

/** A site as the person reads it: the host, with the port only when there is one. */
export function siteOf(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

/** The ask card's question (preview of the approval). */
export function askLine(
  l: Pick<LoginMeta, 'name' | 'origins'>,
  origin: string,
  page?: string | null
): string {
  const path = page ? page.slice(origin.length) : ''
  return `Sign in to ${siteOf(origin)}${path && path !== '/' ? ` (on ${path})` : ''} with ${loginLabel(l)}`
}

/** What the phone shows for a saved login's ask: no buttons, only the Mac answers it. */
export const LOGIN_PHONE_LINE = 'Sign-in approval: answer on your Mac'
export function loginPhoneNotice(preview: string): string {
  return `${LOGIN_PHONE_LINE}. ${preview.replace(/\.$/, '')}.`
}

/** The audit line left in the agent's chat after each use. */
export function auditLine(
  l: Pick<LoginMeta, 'name'>,
  origin: string,
  how: 'once' | 'always' | 'remembered',
  outcome: 'signed-in' | 'failed' | 'denied',
  why?: string
): string {
  const site = siteOf(origin)
  if (outcome === 'denied') return `🔑 Did not sign in to ${site} with “${l.name}”: you said no`
  const allowed =
    how === 'once'
      ? 'allowed once'
      : how === 'always'
        ? 'allowed for this project from now on'
        : 'allowed for this project'
  if (outcome === 'failed')
    return `🔑 Tried to sign in to ${site} with “${l.name}” (${allowed}): ${why ?? 'it did not work'}`
  return `🔑 Signed in to ${site} with “${l.name}” (${allowed})`
}

/** Shorter than this is not scrubbed from text (it would match ordinary words). */
const MIN_SCRUB = 4
export const HIDDEN = '[hidden by Superagent]'

function b64(s: string): string {
  // Buffer in main, btoa in the window; both give the same for UTF-8 text.
  const g = globalThis as unknown as {
    Buffer?: { from(s: string, enc: string): { toString(enc: string): string } }
  }
  if (g.Buffer) return g.Buffer.from(s, 'utf8').toString('base64')
  return btoa(unescape(encodeURIComponent(s)))
}

/** Every form a secret could take in text an agent reads: as is, URL-encoded, form-encoded, JSON-escaped, base64. */
export function secretForms(secret: string): string[] {
  if (secret.length < MIN_SCRUB) return []
  const forms = new Set<string>([secret])
  forms.add(encodeURIComponent(secret))
  forms.add(encodeURIComponent(secret).replace(/%20/g, '+'))
  forms.add(JSON.stringify(secret).slice(1, -1))
  const base = b64(secret)
  forms.add(base)
  forms.add(base.replace(/=+$/, ''))
  return [...forms].filter((f) => f.length >= MIN_SCRUB)
}

/**
 * The last line of defence: any stored secret in text bound for an agent is
 * replaced. The seal (nothing of the agent runs on the page while a secret is in
 * it) is the real wall; this catches what a page might echo afterwards.
 */
export function redactSecrets(text: string, secrets: string[]): string {
  if (!text || !secrets.length) return text
  let out = text
  const forms = secrets.flatMap(secretForms).sort((a, b) => b.length - a.length)
  for (const f of forms) if (out.includes(f)) out = out.split(f).join(HIDDEN)
  return out
}

/** RFC 4648 base32, as authenticator setup keys are written. */
export function base32Decode(input: string): Uint8Array | null {
  const clean = input.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase()
  if (!clean || /[^A-Z2-7]/.test(clean)) return null
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const c of clean) {
    value = (value << 5) | alphabet.indexOf(c)
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

/**
 * A 2FA setup key as the person pastes it: the key itself ("JBSW Y3DP …") or the
 * otpauth:// address a QR code holds. Returns the clean base32 key, or null.
 * Only SHA-1, 6 digits, 30 seconds (what nearly every site uses) is accepted, so
 * a code is never silently wrong.
 */
export function parseTotpInput(input: string): string | null {
  const raw = input.trim()
  if (!raw) return null
  if (/^otpauth:\/\//i.test(raw)) {
    let u: URL
    try {
      u = new URL(raw)
    } catch {
      return null
    }
    if (u.host.toLowerCase() !== 'totp') return null
    const alg = (u.searchParams.get('algorithm') ?? 'SHA1').toUpperCase()
    const digits = u.searchParams.get('digits') ?? '6'
    const period = u.searchParams.get('period') ?? '30'
    if (alg !== 'SHA1' || digits !== '6' || period !== '30') return null
    const secret = u.searchParams.get('secret') ?? ''
    return base32Decode(secret)
      ? secret.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase()
      : null
  }
  const key = raw.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase()
  const bytes = base32Decode(key)
  return bytes && bytes.length >= 10 ? key : null
}

/** The answer to the ask card. */
export type LoginGrant = 'once' | 'always' | 'deny'
