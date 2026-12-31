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

type Row = Record<string, unknown>
/** Entries the first round measured: main alone writes them. */
const MEASURED = /^c-[0-9a-f]{8}-(s|m|x)\d/
/** An id is told apart by its letters alone, in main and on the page: nothing that one of them would trim or fold gets as far as that. */
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,79}$/
const MAY: Record<string, string[]> = {
  checks: ['id', 'changed', 'failed', 'ended', 'kind'],
  screens: ['id', 'check', 'name', 'state', 'why'],
  problems: ['id', 'check', 'screen', 'title', 'meets', 'steps', 'weight', 'tries', 'seen', 'gone', 'goneIn'],
  skipped: ['id', 'check', 'what', 'why'],
  notes: ['id', 'check', 'version', 'better', 'fixed', 'new']
}
/** What main knows when something is handed in. */
export interface HandInAt {
  /** The check that is under way. */
  check: string
  kind?: string
  /** The day, as main has it. */
  today: string
  /** What is kept, with what still waits for the page. */
  checks: Row[]
  problems: Row[]
  screens?: Row[]
  skipped?: Row[]
}
/**
 * The id under which an entry of the agent is kept: the check's own id stands in front, so two checks never meet in
 * one entry, and none has the shape of a measured one.
 */
export function shipId(id: unknown, check: string): { id: string } | { no: string } {
  if (typeof id !== 'string' || !PLAIN.test(id)) return { no: 'Every entry needs an id of plain letters, digits and "-", up to 60 of them, such as "cart-total".' }
  if (id.startsWith(`${check}-a-`)) return { id }
  if (MEASURED.test(id)) return { no: `"${id.slice(0, 40)}" was measured by the first round and stays as it is. For what you saw yourself, use an id of your own, such as "cart-total".` }
  if (/^c-[0-9a-f]{8}(-|$)/.test(id)) return { no: `"${id.slice(0, 40)}" belongs to another entry. Use an id of your own, such as "cart-total".` }
  return id.length > 60 ? { no: 'An id has 60 letters at most.' } : { id: `${check}-a-${id}` }
}
/** Seen fixed, by a check that is still kept: with that check removed, nobody has seen it. */
export const isGone = (p: Row, checks: Row[]): boolean => !!p.gone && (!p.goneIn || checks.some((c) => c.id === p.goneIn))

/** Nothing that turns the words around it: they stand beside Superagent's own. */
const words = (v: unknown): unknown =>
  // eslint-disable-next-line no-control-regex
  typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').slice(0, 4000) : Array.isArray(v) ? v.map(words) : v

/**
 * What the agent hands in, as it may be kept, or why not. What was measured stays as it was measured, and what an
 * earlier check found stays its own. The ids are judged before anything else, and what comes back is what is handed on:
 * the page never sees the raw one.
 */
export function shipHandIn(put: Row, at: HandInAt): { put: Record<string, Row[]> } | { no: string } {
  const { check, kind = 'other' } = at
  const out: Record<string, Row[]> = {}
  const isOld = (list: string, x: Row): boolean => list === 'problems' && 'gone' in x
  for (const [list, all] of Object.entries(put)) {
    if (!Object.hasOwn(MAY, list)) return { no: `There is no list "${list.slice(0, 20)}".` }
    if (!Array.isArray(all) || all.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) return { no: `"${list}" is a list of entries.` }
    out[list] = []
    for (const x of all as Row[]) {
      if (typeof x.id !== 'string' || !PLAIN.test(x.id)) return shipId(x.id, check) as { no: string }
      if (list === 'checks' && x.id !== check) return { no: `Checks are begun by the person. This one has the id "${check}".` }
      if (list === 'checks' || isOld(list, x)) continue
      const id = shipId(x.id, check)
      if ('no' in id) return id
    }
  }
  for (const [list, all] of Object.entries(put) as [string, Row[]][])
    for (const x of all) {
      const extra = Object.keys(x).find((k) => !MAY[list].includes(k))
      if (extra) return { no: `Only Superagent sets "${extra.slice(0, 20)}" of ${list}${/picture|after/.test(extra) ? ': use ship_picture' : ''}.` }
      const said = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, words(v)]))
      if (list === 'checks') {
        // What kind it is decides what a verdict needs: only an unknown one is the agent's to name, and "live" is an address the person gave.
        if ('kind' in x && x.kind !== kind && (kind !== 'other' || x.kind === 'live')) return { no: `This is a check of kind "${kind}", and stays one.` }
        // Over is over: a check that is not would show no gaps.
        if (at.checks.some((c) => c.id === check && c.over) && 'failed' in x && !String(x.failed || '').trim()) return { no: OVER }
        if ('ended' in x && x.ended !== true) return { no: '"ended" is true, or is left out.' }
        out[list].push(said)
        continue
      }
      if (isOld(list, x)) {
        const no = notGone(x, at)
        if (no) return { no }
        out[list].push({ id: x.id, gone: at.today, goneIn: check })
        continue
      }
      if ('check' in x && x.check !== check) return { no: `This check has the id "${check}".` }
      const { id } = shipId(x.id, check) as { id: string }
      if (smaller(list, id, said, at)) return { no: OVER }
      let screen: string | undefined
      if (x.screen !== undefined && x.screen !== '') {
        // One of this very check that was measured, or one of the agent's own.
        const s = typeof x.screen === 'string' && PLAIN.test(x.screen) && MEASURED.test(x.screen) && x.screen.startsWith(`${check}-`) ? { id: x.screen } : shipId(x.screen, check)
        if ('no' in s) return { no: `"screen" is the id of a screen of this check. ${s.no}` }
        screen = s.id
      }
      out[list].push({ ...said, id, check, ...(screen ? { screen } : {}) })
    }
  return { put: out }
}
const OVER = 'This check is over, and what it found is not made smaller. What is worse can still be added; a new check says what is fixed.'
/** After the end, an entry of its own that is there: nothing in it that the result goes by gets better. */
function smaller(list: string, id: string, x: Row, at: HandInAt): boolean {
  if (!at.checks.some((c) => c.id === at.check && c.over)) return false
  const old = (at[list as 'problems' | 'screens' | 'skipped'] ?? []).find((e) => e.id === id)
  if (!old) return false
  // A finding without a count was seen once: so the result reads it.
  // What the page would leave out as unreadable changes nothing; here it is refused with the rest.
  const less = (k: string): boolean => k in x && !(Number(x[k]) >= Number(old[k] ?? 1))
  if (list === 'problems') return ('weight' in x && x.weight !== 'stops' && x.weight !== old.weight) || less('seen')
  // Two gaps of one name count as one, and a gap named like something left alone on purpose counts as none.
  if (list === 'skipped') return 'what' in x && x.what !== old.what
  if (list === 'screens') return ('name' in x && x.name !== old.name) || ('state' in x && x.state !== old.state && !(x.state === 'unopened' || (x.state === 'problem' && old.state === 'fine')))
  return false
}
/** Seen fixed: only a problem that is there, of an earlier check of the same app, and nothing of it is changed but that. */
function notGone(x: Row, at: HandInAt): string | null {
  const only = `"gone" is only for a problem of an earlier check: hand in its id, gone, and goneIn "${at.check}", and nothing else.`
  if (x.goneIn !== at.check || !/^(today|\d{4}-\d\d-\d\d)$/.test(String(x.gone)) || Object.keys(x).some((k) => !/^(id|gone|goneIn)$/.test(k))) return only
  const p = at.problems.find((p) => p.id === x.id)
  const [was, now] = [p?.check, at.check].map((id) => at.checks.findIndex((c) => c.id === id))
  if (!p || was < 0 || now < 0 || was >= now) return `There is no problem of an earlier check with that id. ${only}`
  if (at.checks[was].where !== at.checks[now].where) return 'That problem was found in another app, and this check says nothing about that one.'
  if (isGone(p, at.checks) && p.goneIn !== at.check) return 'An earlier check saw that one fixed already.'
  if (at.problems.some((q) => q.check === at.check && !q.gone && q.title === p.title)) return 'This check found the same problem itself, so it is not gone.'
  return null
}
