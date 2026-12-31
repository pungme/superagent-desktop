import type { AppColor, AppIcon } from './user-apps'
import { agentSays, commandLine, visible } from './keys'

/**
 * What an app the person's agent made may ask of the Mac, as its `app.json` says it:
 *
 *   { "helpers": [
 *     { "name": "months", "why": "Sorts your invoices by month", "kind": "fenced",
 *       "run": "helpers/months.py", "inputs": { "year": { "type": "number", "min": 2000, "max": 2100 } },
 *       "gives": "json", "example": { "months": [] } },
 *     { "name": "space", "why": "Shows how full the disk is", "kind": "full", "command": ["/bin/df", "-h", "/"] } ] }
 *
 * The file only asks. What the person allowed is in a sealed file of Superagent's own
 * (main/app-mac-store.ts), by app id, and never in the app's folder, its entries or its versions.
 * Pure: read, checked and put into words here; done in main/user-app-mac.ts.
 */
export const APP_FILE = 'app.json'

export const MAC_LIMITS = {
  helpers: 8,
  inputs: 8,
  choices: 50,
  words: 40,
  word: 500,
  appFile: 64 * 1024,
  script: 128 * 1024,
  /** What a helper gives back; past it, it is stopped. */
  output: 2 * 1024 * 1024,
  fencedMs: 20_000,
  fullMs: 60_000,
  memory: 1024 * 1024 * 1024,
  /** Helpers of one app at work at once. */
  running: 3
} as const

export type MacInput =
  | { type: 'number'; min: number; max: number; whole: boolean }
  | { type: 'date' }
  | { type: 'choice'; of: string[] }

interface HelperBase {
  name: string
  /** The app's own sentence: only ever shown as a quote of it. */
  why: string
  inputs: Record<string, MacInput>
  gives: 'text' | 'json'
  /** What the page gets while its agent looks at it (apps_check): never the person's files. */
  example: unknown
}
export interface FencedHelper extends HelperBase {
  kind: 'fenced'
  /** A script in the app's folder; its ending says what runs it. */
  run: string
}
export interface FullHelper extends HelperBase {
  kind: 'full'
  /** The program, then its words. `{input}` stands for a typed blank. */
  command: string[]
}
export type MacHelper = FencedHelper | FullHelper

const NAME = /^[a-z][a-z0-9-]{0,29}$/
const INPUT = /^[a-z][a-z0-9_]{0,29}$/
const SCRIPT = /^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,60}\/){0,3}[A-Za-z0-9][A-Za-z0-9_-]{0,60}\.(py|pl|sh)$/
/** A key written into the request would be on a card and in the list of what the app did. */
const KEYLIKE = /\b(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/
/** Code in the command itself: a yes would be to a text nobody can read. */
const SHELLS = /^(ba|z|da|k|c|tc|fi)?sh$/
const INLINE_CODE = /^(-[A-Za-z]*[ceE]|--?(eval|command|execute|print|run)(=.*)?|-[er].+)$/
const INTERPRETERS = /^((python|perl|ruby|node|php|osascript|lua|tclsh|deno|bun|swift|env|xargs|sudo|doas|nohup|nice|time|script|expect|awk|gawk|sed|find|ssh)[\d.]*|(ba|z|da|k|c|tc|fi)?sh)$/

/** More of them, whose first file is code. */
const READERS = /^(wish|irb|erb|rscript|pwsh|java|jshell|tsx|ts-node)[\d.]*$/
/** A program that reads a file out as code, or starts another program that may. */
export const runsCode = (name: string): boolean => INTERPRETERS.test(name.toLowerCase()) || READERS.test(name.toLowerCase())

/** Options that carry code, or say where code comes from, by program. First the words right after it, then any after it. */
const CARRIES: [RegExp, 'next' | 'before' | 'any', RegExp][] = [
  [/^env$/, 'next', /^-/],
  [/^git$/, 'before', /^(-c|--config-env|--exec-path=)/],
  [/^[gmn]?awk[\d.]*$/, 'any', /^--?(source|include|load)/],
  [/^(ssh|scp|sftp)$/, 'any', /^-[A-Za-z0-9]*[oF]/],
  [/^rsync$/, 'any', /^(-[A-Za-z]*e|--rsh|--rsync-path)/],
  [/^g?find$/, 'any', /^-(exec|execdir|ok|okdir)$/],
  // `-wI/dir` is `-w -I/dir`; `-M` takes more than a module's name.
  [/^(perl|ruby)[\d.]*$/, 'any', /^-[A-Za-z0-9]+I|^-[A-Za-z]*[Mm](?![\w:]+(=[\w:,./-]+)?$)/]
]
/**
 * Whether a word of the command is itself code, so that a yes would be to something nobody can read. No list of
 * them is complete: what the command may open is held by the fence (main/app-fence.ts `aroundFull`), and the
 * card says what is left. Asked for the command as written, and again with its blanks filled in.
 */
export function carriesCode(command: string[]): boolean {
  const names = command.map((w) => w.split('/').at(-1)!.toLowerCase())
  return names.some((n, i) => {
    const rest = command.slice(i + 1)
    // Behind `env`, `xargs` and the like stands another program: all words are looked at then.
    if (INTERPRETERS.test(n) && rest.some((x) => INLINE_CODE.test(x))) return true
    // Its program is its first word, unless that comes out of a file.
    if (/^[gmn]?awk[\d.]*$/.test(n) && !rest.some((x) => /^(-f|--file=)/.test(x))) return true
    return CARRIES.some(([p, where, option]) => {
      if (!p.test(n)) return false
      if (where === 'any') return rest.some((x) => option.test(x))
      if (where === 'next') return !!rest[0] && option.test(rest[0])
      for (let k = 0; k < rest.length && rest[k].startsWith('-'); k++) {
        if (option.test(rest[k])) return true
        if (/^(-C|--git-dir|--work-tree|--namespace|--super-prefix)$/.test(rest[k])) k++
      }
      return false
    })
  })
}
export const CODE_IN_COMMAND = 'has code in the command itself. Put it in a file in the agent’s folder and run that file'

export type Read = { ok: true; helpers: MacHelper[] } | { ok: false; why: string }

const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
/** A blank in a word of the command. */
const BLANK = /\{([a-z][a-z0-9_]*)\}/g

function readInput(raw: unknown): MacInput | string {
  if (!obj(raw)) return 'is not described'
  if (raw.type === 'date') return { type: 'date' }
  if (raw.type === 'number') {
    const { min, max } = raw
    if (typeof min !== 'number' || typeof max !== 'number' || !Number.isFinite(min) || !Number.isFinite(max) || min > max)
      return 'needs a min and a max'
    return { type: 'number', min, max, whole: raw.whole !== false }
  }
  if (raw.type === 'choice') {
    const of = raw.of
    if (!Array.isArray(of) || !of.length || of.length > MAC_LIMITS.choices) return 'needs 1 to 50 choices in "of"'
    if (!of.every((c) => typeof c === 'string' && c.length > 0 && c.length <= 80 && visible(c) === c))
      return 'has a choice that is empty, too long or has hidden characters'
    if (new Set(of).size !== of.length) return 'has the same choice twice'
    return { type: 'choice', of: of as string[] }
  }
  return 'must be a number, a date or a choice'
}

function readHelper(raw: unknown): MacHelper | string {
  if (!obj(raw)) return 'A helper is not described.'
  const name = raw.name
  if (typeof name !== 'string' || !NAME.test(name)) return 'A helper needs a name of small letters, digits and -.'
  const no = (s: string): string => `Helper "${name}" ${s}.`
  if (typeof raw.why !== 'string' || !raw.why.trim()) return no('needs "why": one sentence for the person')
  const inputs: Record<string, MacInput> = {}
  if (raw.inputs !== undefined && !obj(raw.inputs)) return no('has inputs that are not a list by name')
  const given = Object.entries((raw.inputs ?? {}) as Record<string, unknown>)
  if (given.length > MAC_LIMITS.inputs) return no(`has more than ${MAC_LIMITS.inputs} inputs`)
  for (const [k, v] of given) {
    if (!INPUT.test(k)) return no('has an input whose name is not small letters, digits and _')
    const r = readInput(v)
    if (typeof r === 'string') return no(`: the input "${k}" ${r}`)
    inputs[k] = r
  }
  const base = {
    name,
    why: agentSays(raw.why),
    inputs,
    gives: raw.gives === 'json' ? ('json' as const) : ('text' as const),
    example: raw.example ?? null
  }
  if (raw.kind === 'fenced') {
    if (typeof raw.run !== 'string' || !SCRIPT.test(raw.run))
      return no('needs "run": a .py, .pl or .sh file in the agent’s folder')
    return { ...base, kind: 'fenced', run: raw.run }
  }
  if (raw.kind !== 'full') return no('must be "fenced" or "full"')
  const c = raw.command
  if (!Array.isArray(c) || !c.length || c.length > MAC_LIMITS.words) return no('needs "command": a list of 1 to 40 words')
  if (!c.every((w) => typeof w === 'string' && w.length <= MAC_LIMITS.word && visible(w) === w))
    return no('has a word in its command that is too long or has hidden characters')
  const command = c as string[]
  const program = command[0]
  if (!program || /[{}\s]/.test(program)) return no('must name its program plainly, with no blank in it')
  const base0 = program.split('/').at(-1)!.toLowerCase()
  if (SHELLS.test(base0) && !command[1]) return no('starts a shell with nothing to run')
  if (carriesCode(command)) return no(CODE_IN_COMMAND)
  for (const w of command)
    for (const m of w.matchAll(BLANK)) if (!Object.hasOwn(inputs, m[1])) return no(`uses {${m[1]}}, which is not one of its inputs`)
  return { ...base, kind: 'full', command }
}

/** `app.json` as text. One bad entry refuses all of it, with a sentence the app's agent can act on. */
export function readRequest(text: string): Read {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, why: `${APP_FILE} is not valid JSON.` }
  }
  if (!obj(raw)) return { ok: false, why: `${APP_FILE} must hold { "helpers": [ … ] }.` }
  if (raw.helpers === undefined) return { ok: true, helpers: [] }
  if (!Array.isArray(raw.helpers)) return { ok: false, why: `"helpers" in ${APP_FILE} must be a list.` }
  if (raw.helpers.length > MAC_LIMITS.helpers) return { ok: false, why: `An agent can have ${MAC_LIMITS.helpers} helpers at most.` }
  if (KEYLIKE.test(text)) return { ok: false, why: `${APP_FILE} holds what looks like a key. A helper cannot be given one yet.` }
  const helpers: MacHelper[] = []
  for (const h of raw.helpers) {
    const r = readHelper(h)
    if (typeof r === 'string') return { ok: false, why: r }
    if (helpers.some((x) => x.name === r.name)) return { ok: false, why: `Two helpers are called "${r.name}".` }
    helpers.push(r)
  }
  return { ok: true, helpers }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
/** The page's blanks, checked against what the helper takes: every one, nothing else, each as text. */
export function readInputs(
  h: Pick<MacHelper, 'inputs'>,
  raw: unknown
): { ok: true; values: Record<string, string> } | { ok: false; why: string } {
  const given = raw === undefined || raw === null ? {} : raw
  if (!obj(given)) return { ok: false, why: 'The inputs must be given by name.' }
  for (const k of Object.keys(given)) if (!Object.hasOwn(h.inputs, k)) return { ok: false, why: `This helper has no input "${k.slice(0, 40)}".` }
  const values: Record<string, string> = {}
  for (const [k, i] of Object.entries(h.inputs)) {
    const v = Object.hasOwn(given, k) ? given[k] : undefined
    const no = (what: string): { ok: false; why: string } => ({ ok: false, why: `"${k}" must be ${what}.` })
    if (i.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < i.min || v > i.max || (i.whole && !Number.isSafeInteger(v)))
        return no(`a${i.whole ? ' whole' : ''} number from ${i.min} to ${i.max}`)
      values[k] = String(v)
    } else if (i.type === 'date') {
      const t = typeof v === 'string' && DATE.test(v) ? new Date(`${v}T00:00:00Z`) : null
      if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== v) return no('a date like 2026-01-31')
      values[k] = v as string
    } else {
      if (typeof v !== 'string' || !i.of.includes(v)) return no('one of its choices')
      values[k] = v
    }
  }
  return { ok: true, values }
}

/** The command with its blanks filled: a filled word stays one word, whatever is in it. */
export const fillCommand = (command: string[], values: Record<string, string>): string[] =>
  command.map((w) => w.replace(BLANK, (all, k: string) => (Object.hasOwn(values, k) ? values[k] : all)))

/** The command as a card shows it. */
export const shownCommand = (argv: string[]): string => visible(commandLine(argv))

/* ---------- what the window is told ---------- */

/** The line of an app's button and its list: never a file's contents, never an input's reason. */
export interface MacEvent {
  at: number
  /** "Read the folder Invoices", "Ran a command". */
  what: string
  detail?: string
  outcome: 'Allowed' | 'You said yes' | 'You said no' | 'Blocked' | 'Stopped' | 'Failed' | 'Connected' | 'Disconnected'
}

/** In the app's own row (UserApp): enough for the button. */
export interface MacState {
  /** How many helpers it asks for. */
  helpers: number
  on: boolean
  /** It asks for something else than what was allowed. */
  changed: boolean
  /** app.json cannot be used, in a sentence. */
  problem?: string
  /** This computer is no Mac. */
  notHere?: boolean
  /** Disconnected, but that could be written nowhere: off until Superagent quits. It keeps trying. */
  unsaved?: boolean
}

export interface MacAskHelper {
  name: string
  kind: 'fenced' | 'full'
  why: string
  /** For "Show details": the command, or the script as it is now. */
  code: string
}
/** A question on screen. Everything in it was put into words by main. */
export type MacAsk = {
  token: string
  appId: string
  appName: string
} & (
  | {
      kind: 'connect'
      changed: boolean
      helpers: MacAskHelper[]
      /** The folder picked so far. */
      folder: { name: string; path: string } | null
      needsFolder: boolean
    }
  | {
      kind: 'command'
      name: string
      why: string
      command: string
      files: MacAskFile[]
      /** The app's files that are in the copy and not shown. */
      others: string[]
      /** Named by the command and not of the app: they can change after the yes. */
      outside: string[]
      /** The one of `outside` that is the program itself, installed on this Mac and found by its name. */
      installed: string | null
    }
)

/** A file of the app a command uses, out of the private copy that runs (main/app-mac-copy.ts). */
export interface MacAskFile {
  name: string
  /** Whole, with nothing hidden in it. Null: it cannot be shown, and `why` says so. */
  text: string | null
  why?: string
}

export interface MacView {
  state: MacState
  folder: { name: string; path: string } | null
  helpers: MacAskHelper[]
  events: MacEvent[]
  running: number
}

/** One line of Settings, Connections. */
export interface MacConnected {
  id: string
  name: string
  icon: AppIcon
  color: AppColor
  folder: { name: string; path: string } | null
  at: number
}

/** Why a call failed, for the page's own code: `error.code`. */
export type MacWhy = 'not-connected' | 'refused' | 'stopped' | 'bad-call' | 'failed' | 'busy' | 'not-here'
export type MacAnswer = { ok: true; text: string; json: boolean } | { ok: false; code: MacWhy; why: string }

export const NOT_FOR_RECEIVED = 'Somebody else made this agent, so it cannot use this Mac.'
