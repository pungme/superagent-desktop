/**
 * What a Ship check may never do, as rules a test can ask (security review, 2026-12-31: words on a button
 * and a prompt are no limit). Where they are held: the check's own browser session (main/ship-session.ts),
 * every tool of ours (main/ship-check.ts) and every tool of the agent's own (main/ship-guard.ts). Pure.
 */
export const NO = 'Ship check only looks and tries'

const url = (s: string): URL | undefined => {
  try {
    return new URL(s)
  } catch {
    return undefined
  }
}

/** What stands after ? and # may be a key to somebody's account: never kept, shown or told to an agent. */
export function plainAddress(s: string): string {
  const u = url(s)
  return u && /^https?:$/.test(u.protocol) ? u.origin + u.pathname : s.split(/[?#]/)[0]
}

/** What one check is about, as main knows it. */
export interface Bound {
  /** The checked app's origin: the only place that is opened, pressed in, or (after a yes) sent to. */
  origin?: string
  live: boolean
  /** What the project's start command runs: only then is a reload socket taken for one. */
  dev?: 'next' | 'vite'
  /** The person's answer to "may it save and send?", once per check. */
  yes?: boolean
}
const READS = /^(GET|HEAD|OPTIONS)$/i
/**
 * Every request the check's browser makes, before it leaves. Anything but a plain read goes to the checked
 * app alone, and only after the person's yes; a live app gets none. Sockets the same way.
 */
export function shipRequest(r: { url: string; method: string; page?: boolean; /** Of a socket: main found it to be Vite's own (`viteSocket`). */ reload?: boolean }, c: Bound): 'go' | 'stop' | 'ask' | 'whose' {
  if (/^(data|blob|about):/i.test(r.url)) return 'go'
  const u = url(r.url)
  if (!u || !c.origin) return 'stop'
  // An app can send anything over a socket, so its own is asked about like a POST.
  if (/^wss?:$/.test(u.protocol)) {
    if (c.live || u.origin.replace(/^ws/, 'http') !== c.origin) return 'stop'
    return (r.reload && c.dev === 'vite') || (c.dev === 'next' && nextSocket(u)) ? 'go' : c.yes === undefined ? 'ask' : c.yes ? 'go' : 'stop'
  }
  if (!/^https?:$/.test(u.protocol)) return 'stop'
  const own = u.origin === c.origin
  if (r.page && !own) return 'stop'
  // A plain read, but of another program on this Mac: only of one that belongs to the project.
  if (READS.test(r.method)) return own || !isNear(u.hostname) ? 'go' : isHere(u.hostname) ? 'whose' : 'stop'
  if (!own || c.live) return 'stop'
  return c.yes === undefined ? 'ask' : c.yes ? 'go' : 'stop'
}

/**
 * The two sockets a development server reloads its page with. Next's is known by its exact address. Vite's
 * has none of its own, but a token that its client script names: main reads that script and compares. Any server
 * could do the same, so both count only for a project whose start command runs Next or Vite (`dev`).
 */
const nextSocket = (u: URL): boolean => u.pathname === '/_next/webpack-hmr'
/** Where Vite's client script stands and the line in it, when this socket may be Vite's; else null. */
export function viteSocket(address: string): { client: string; line: string } | null {
  const u = url(address)
  const token = u?.searchParams.get('token')
  if (!u || !/^wss?:$/.test(u.protocol) || !token || !/^[\w-]{8,64}$/.test(token) || u.search !== `?token=${token}` || !u.pathname.endsWith('/')) return null
  return { client: `${u.origin.replace(/^ws/, 'http')}${u.pathname}@vite/client`, line: `const wsToken = "${token}";` }
}

const bareHost = (h: string): string => h.replace(/^\[|\]$/g, '').toLowerCase()
export const isHere = (host: string): boolean => /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|::1|0\.0\.0\.0|::|::ffff:7f.*)$/.test(bareHost(host))
/** This Mac, or a device in the same home or office: a router, a printer, a NAS. */
export function isNear(host: string): boolean {
  const h = bareHost(host)
  return isHere(h) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:|::ffff:)/.test(h) || /\.(local|lan|home|internal|home\.arpa)$/.test(h) || !/[.:]/.test(h)
}

/** The address that was given sends on to where the app really is: www, https, or the other name of this Mac. */
export function sameApp(from: string, to: string): boolean {
  const a = url(from)
  const b = url(to)
  if (!a || !b || !/^https?:$/.test(b.protocol)) return false
  const here = /^(localhost|127\.0\.0\.1|\[::1\])$/
  if (here.test(a.hostname) || here.test(b.hostname)) return here.test(a.hostname) && here.test(b.hostname) && a.port === b.port
  const [x, y] = [a, b].map((u) => u.hostname.replace(/^www\./, ''))
  return !a.port && !b.port && x === y && !(a.protocol === 'https:' && b.protocol === 'http:')
}

/** Words of a control that would do what a check never does. The second layer: the first is `shipRequest`. */
const FINAL =
  /\b(pay(ment)?|buy|purchase|place (the |my |your )?order|(complete|confirm) (the |my |your )?(order|payment|purchase|booking)|order now|book now|subscribe|donate|checkout now|delete|erase|wipe|remove (my |your |this )?account|deactivate|(close|cancel) (my |your )?account|reset (all|everything|demo|data|database)|deploy|publish|release|go live|send|submit order|invite|transfer|withdraw|post (it|now)|charge|bezahlen|zahlen|kaufen|bestellen|löschen|senden|veröffentlichen|payer|acheter|commander|envoyer|supprimer|pagar|comprar|enviar|eliminar|paga|acquista|invia|elimina|betalen|kopen|verzenden|verwijderen)(?![\p{L}\p{N}])/iu
export const isFinal = (words: string): boolean => FINAL.test(words)

const FILE = /\.(zip|dmg|pdf|exe|pkg|csv|xlsx?|docx?|png|jpe?g|gif|webp|svg|mp[34]|mov|gz|tar|ics|bin)$/i
const ACTS =
  /^(log-?out|sign-?out|delete|remove|erase|destroy|wipe|unsubscribe|subscribe|cancel|ship|mark|empty|seed|switch|impersonate|pause|resume|stop|pay|buy|purchase|order|send|publish|deploy|archive|unarchive|reset|approve|reject|accept|decline|confirm|clear|toggle|revoke|enable|disable|activate|deactivate|add|add-?to-?cart|duplicate|restore|restart|run|trigger|sync|import|invite|resend|refund|charge|vote|like|follow|unfollow)$/i
/** Why the address of a link is not followed: it is a file, or its words say that opening it does something. */
export function linkStop(address: string): 'file' | 'acts' | null {
  const u = url(address)
  if (!u) return 'acts'
  if (FILE.test(u.pathname)) return 'file'
  // An app of one page has its addresses after #/.
  for (const raw of `${u.pathname}${/^#!?\//.test(u.hash) ? u.hash.replace(/^#!?/, '').split('?')[0] : ''}`.split('/').filter(Boolean)) {
    let s = raw
    try {
      s = decodeURIComponent(raw)
    } catch {
      // Judged as it stands.
    }
    const parts = s.split(/[-_.:]/)
    // The words of a longer name are an article's title.
    if (ACTS.test(s) || (parts.length <= 3 && (ACTS.test(parts[0]) || ACTS.test(parts.at(-1)!)))) return 'acts'
  }
  // ?action=delete, ?do=reset, ?logout=1
  for (const [k, v] of u.searchParams) if (ACTS.test(k) || ACTS.test(v)) return 'acts'
  return null
}

/** A link or button that only signs out: left alone on purpose, by its words alone. */
export const isLogOut = (words: string): boolean => /^(log[ -]?(out|off)|sign[ -]?out)$|^(abmelden|ausloggen|déconnexion|se déconnecter|cerrar sesión|uitloggen|esci|disconnetti)$/i.test(words.trim())
export const isLogOutAddress = (address: string): boolean => {
  const u = url(address)
  return !!u && !u.search && /\/(log-?(out|off)|sign-?out)\/?$/i.test(u.pathname)
}

const SAMPLE = /\.(example|sample|template|dist|defaults?)$/i
const SECRET =
  /^(\.env(\..+|rc)?|.+\.env|.+\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|mobileprovision|ovpn|asc|gpg)|id_(rsa|dsa|ecdsa|ed25519).*|\.(npmrc|netrc|pypirc|pgpass|git-credentials|dockercfg|htpasswd|vault-token)|\.(ssh|aws|gnupg|kube|docker|azure|gcloud)|(client[-_])?secrets?(\..+)?|.+\.secrets?(\..+)?|.+\.tfvars(\.json)?|appsettings(\..+)?\.json|database\.ya?ml|local_settings\.py|.*firebase-adminsdk.*\.json|credentials?(\..+)?|service[-_]?account.*\.json|google-services\.json|.*(token|password)s?\.(json|txt|ya?ml))$/i
/** A file that holds keys or passwords, by its name or the folder it is in. An example of one is none. */
export const isSecret = (path: string): boolean =>
  path.split(/[/\\:=]+/).some((s) => SECRET.test(s) && !SAMPLE.test(s)) || /(^|\/)\.git\/config$/.test(path)

/** Entries the first round measured: main alone writes them. */
const MEASURED = /^c-[0-9a-f]{8}-(s|m|x)\d/
const MAY: Record<string, string[]> = {
  checks: ['id', 'changed', 'failed', 'ended', 'kind'],
  screens: ['id', 'check', 'name', 'state', 'why'],
  problems: ['id', 'check', 'screen', 'title', 'meets', 'steps', 'weight', 'tries', 'seen', 'gone', 'goneIn'],
  skipped: ['id', 'check', 'what', 'why'],
  notes: ['id', 'check', 'version', 'better', 'fixed', 'new']
}
/** Why a hand-in of the agent is not taken; null when it is. What was measured stays as it was measured. */
export function handInRefusal(put: Record<string, unknown>, check: string, kind = 'other'): string | null {
  for (const [list, all] of Object.entries(put)) {
    if (!MAY[list]) return `There is no list "${list.slice(0, 20)}".`
    for (const x of (Array.isArray(all) ? all : []) as Record<string, unknown>[]) {
      const id = String(x?.id ?? '')
      const extra = Object.keys(x ?? {}).find((k) => !MAY[list].includes(k))
      if (extra) return `Only Superagent sets "${extra.slice(0, 20)}" of ${list}${/picture|after/.test(extra) ? ': use ship_picture' : ''}.`
      if (list === 'checks') {
        // What kind it is decides what a verdict needs: only an unknown one is the agent's to name.
        if ('kind' in x && x.kind !== kind && kind !== 'other') return `This is a check of kind "${kind}", and stays one.`
        if (id !== check) return `Checks are begun by the person. This one has the id "${check}".`
        continue
      }
      // An old problem, tried again and gone.
      const old = list === 'problems' && 'gone' in x
      if (old && (id.startsWith(`${check}-`) || x.goneIn !== check || Object.keys(x).some((k) => !/^(id|gone|goneIn)$/.test(k))))
        return `"gone" is only for a problem of an earlier check: hand in its id, gone, and goneIn "${check}", and nothing else.`
      if (old) continue
      if (MEASURED.test(id)) return `"${id.slice(0, 40)}" was measured by the first round and stays as it is. For what you saw yourself, use an id of your own, such as "cart-total".`
      if (list !== 'notes' && 'check' in x && x.check !== check) return `This check has the id "${check}".`
    }
  }
  return null
}
