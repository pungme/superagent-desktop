/**
 * An app as one file, to send to someone (`.superagent-app`, JSON). Pure: what may be inside it,
 * and what a person should look at before it leaves their Mac. A received file is a stranger's:
 * it is checked whole before anything is written, and one bad entry refuses all of it.
 */
import {
  APP_LIMITS,
  cleanAppName,
  reservedName,
  toAppColor,
  toAppIcon,
  type AppColor,
  type AppIcon
} from './user-apps'

export const APP_FILE_EXT = 'superagent-app'
export const APP_LINE_MAX = 120
/** The whole file: the sources as base64, and a little around them. */
export const APP_FILE_MAX = Math.ceil(APP_LIMITS.sourceBytes * 1.4) + 64 * 1024

export interface AppPackage {
  name: string
  line: string
  icon: AppIcon
  color: AppColor
  /** Path inside the app → its bytes. */
  files: Record<string, Uint8Array>
}

/**
 * Only what a page is made of. No `.md`: the agent that changes an app works in its folder and reads
 * `CLAUDE.md` / `AGENTS.md` / `GEMINI.md` there as orders.
 */
const TYPES =
  /\.(html?|js|mjs|css|json|csv|txt|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|mp3|m4a|wav)$/i
/**
 * A letter or digit first: `.claude/`, `.mcp.json`, and Antigravity's `_agents/` and `_agent/`
 * (hooks and servers it runs from its working folder) are settings, not pages.
 */
const PART = /^[A-Za-z0-9][A-Za-z0-9_ .-]{0,80}$/
const SETTINGS = /^(hooks|mcp_config|mcp|plugin|plugins|skills|rules|settings)(\.local)?\.json$/i
const INSTRUCTIONS = /^(claude|agents|gemini|skill|memory)(\.local)?\.[a-z]+$/i

export function goodAppPath(path: string): boolean {
  const parts = path.split('/')
  if (!path || parts.length > 6) return false
  if (!parts.every((p) => PART.test(p) && !p.endsWith('.') && !p.endsWith(' '))) return false
  const name = parts[parts.length - 1]
  return TYPES.test(name) && !INSTRUCTIONS.test(name) && !SETTINGS.test(name)
}

const cleanLine = (raw: unknown): string =>
  (typeof raw === 'string' ? raw : '')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, APP_LINE_MAX)

export function packApp(p: AppPackage): string {
  const files: Record<string, string> = {}
  for (const [path, bytes] of Object.entries(p.files))
    files[path] = Buffer.from(bytes).toString('base64')
  return JSON.stringify({
    superagentApp: 1,
    name: p.name,
    line: p.line,
    icon: p.icon,
    color: p.color,
    files
  })
}

export function readPackage(
  text: string
): { ok: true; app: AppPackage } | { ok: false; why: string } {
  const no = (why: string): { ok: false; why: string } => ({ ok: false, why })
  if (text.length > APP_FILE_MAX) return no('This file is too big to be an agent.')
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(text) as Record<string, unknown>
  } catch {
    return no('This is not an agent made with Superagent.')
  }
  if (!raw || raw.superagentApp !== 1) {
    return no(
      typeof raw?.superagentApp === 'number'
        ? 'This agent was made with a newer Superagent. Update Superagent to open it.'
        : 'This is not an agent made with Superagent.'
    )
  }
  for (const [what, v] of [['name', raw.name], ['description', raw.line]])
    if (v != null && typeof v !== 'string') return no(`This agent’s file is damaged: its ${what} is not text.`)
  const entries = Object.entries((raw.files ?? {}) as Record<string, unknown>)
  if (!entries.length || entries.length > APP_LIMITS.sourceFiles)
    return no('This agent has no pages, or too many files.')
  const files: Record<string, Uint8Array> = {}
  const seen = new Set<string>()
  let bytes = 0
  for (const [path, data] of entries) {
    // The Mac's disk does not tell upper from lower case: two names for one file is a trick.
    const key = path.toLowerCase()
    if (!goodAppPath(path) || seen.has(key) || typeof data !== 'string')
      return no(`It holds a file Superagent does not open (${path.slice(0, 60)}).`)
    seen.add(key)
    const b = Buffer.from(data, 'base64')
    bytes += b.length
    if (b.length > APP_LIMITS.fileBytes || bytes > APP_LIMITS.sourceBytes)
      return no('This agent is too big: it can be 5 MB in all.')
    files[path] = b
  }
  // A file may not also be a folder of another.
  for (const k of seen)
    for (let i = k.indexOf('/'); i > 0; i = k.indexOf('/', i + 1)) {
      if (seen.has(k.slice(0, i))) return no('Its files are not put together properly.')
    }
  if (!files['index.html']) return no('This agent has no page to show.')
  return {
    ok: true,
    app: {
      name: reservedName(cleanAppName(raw.name)) ? 'Agent' : cleanAppName(raw.name) || 'Agent',
      line: cleanLine(raw.line),
      icon: toAppIcon(raw.icon),
      color: toAppColor(raw.color),
      files
    }
  }
}

export interface Finding {
  what: string
  example: string
  file: string
}

const TEXT = /\.(html?|js|mjs|css|json|csv|txt|svg)$/i
const LOOK_FOR: [string, RegExp][] = [
  [
    'A password or key',
    /\b(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/g
  ],
  ['An email address', /\b[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ['A bank account number', /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/g],
  ['A phone number', /(?<![\w.])\+\d{1,3}[ -]?\(?\d{2,4}\)?(?:[ -]?\d{2,}){2,}/g],
  [
    'An amount of money',
    /(?:[€$£]\s?\d{1,3}(?:[,.]\d{3})+(?:[.,]\d\d)?|[€$£]\s?\d+[.,]\d\d\b|\b\d{1,3}(?:[,.]\d{3})*[.,]\d\d\s?(?:€|EUR\b))/g
  ]
]
/** Short and common words kept by an app ("top", "USD") are not the person's data. */
const PERSONAL_MIN = 6

/**
 * What a person should see before the app leaves: addresses, keys, amounts, and anything they typed
 * into it that also stands in its own files. It cannot know a name from a word, so the person still
 * looks through the app.
 */
export function privateFindings(
  files: Record<string, Uint8Array>,
  data: Record<string, string> = {}
): Finding[] {
  const typed = new Set<string>()
  const walk = (v: unknown, depth = 0): void => {
    if (typed.size > 2000 || depth > 6) return
    if (typeof v === 'string' && v.trim().length >= PERSONAL_MIN) typed.add(v.trim())
    // Big numbers are amounts and account numbers; years and times of day are not.
    else if (typeof v === 'number' && Math.abs(v) >= 10_000 && Math.abs(v) < 1e11)
      typed.add(String(v))
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        // A name used as a key. One word is the app's own field name.
        if (/[ @]/.test(k)) walk(k, depth + 1)
        walk(x, depth + 1)
      }
  }
  for (const v of Object.values(data)) {
    try {
      walk(JSON.parse(v))
    } catch {
      walk(v)
    }
  }
  const out: Finding[] = []
  const had = new Set<string>()
  const add = (what: string, example: string, file: string): void => {
    const n = out.filter((f) => f.what === what).length
    if (n >= 10 || had.has(example)) return
    had.add(example)
    out.push({ what, example: example.slice(0, 80), file })
  }
  for (const [file, bytes] of Object.entries(files)) {
    if (!TEXT.test(file)) continue
    // `\u00fc` in a script is the same letter the person typed.
    const text = Buffer.from(bytes)
      .toString('utf8')
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    for (const [what, re] of LOOK_FOR) for (const m of text.matchAll(re)) add(what, m[0], file)
    for (const t of typed) if (text.includes(t)) add('Something you typed into it', t, file)
  }
  return out
}
