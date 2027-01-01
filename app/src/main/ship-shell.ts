import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { NO, isSecret } from '../shared/ship-limits'
import { shipShellRefusal, type AgentVerdict } from '../shared/ship-check'
import { Unclear, lexShell, type ShellWord } from './shell-lex'

/** Where a path really leads, through every link; also of a file that is not there. */
export function realPath(p: string): string {
  let rest = ''
  let at = resolve(p)
  for (;;) {
    if (existsSync(at)) return join(realpathSync.native(at), rest)
    const up = dirname(at)
    if (up === at) return resolve(p)
    rest = join(basename(at), rest)
    at = up
  }
}
export const inside = (path: string, dir: string): boolean => {
  const [p, d] = [realPath(path), realPath(dir)]
  return p === d || p.startsWith(d.endsWith(sep) ? d : d + sep)
}

export interface ShellPlace {
  folder?: string
  at?: string
  run?: string
  /** The start command when it runs more than the app, and what that is. */
  asksRun?: string
  runs?: string
  secrets?: boolean
  cwd?: string
}
/** Long options git may be given without asking. Everything it does not know is asked for: git takes shortened ones too. */
const LONG =
  /^--(oneline|stat|shortstat|numstat|summary|name-only|name-status|format|pretty|since|after|until|before|author|grep|max-count|no-merges|merges|first-parent|reverse|date|decorate|no-decorate|abbrev|abbrev-commit|graph|all|tags|branches|heads|no-color|color|list|sort|contains|points-at|merged|no-merged|unified|patch|no-patch|find-renames|no-renames|diff-filter|cached|staged|follow|count|left-right|show-current|show-toplevel|verify|short|long|always|dirty|match|exclude|porcelain|branch|ignore-case|line-number|files-with-matches|word-regexp|extended-regexp|fixed-strings|untracked-files|no-ext-diff|no-textconv|no-pager|others|exclude-standard|ignore-all-space|word-diff|is-inside-work-tree)(=.*)?$/
const SHOWS = /^(show|diff|grep|blame|cat-file)$/

const said = (w: ShellWord): string | null => {
  if (w.glob) return null
  let s = ''
  for (const p of w.pieces) {
    if (!('lit' in p)) return null
    s += p.lit
  }
  return s
}

/** Reading git in the project, and nothing else it could be made to do. */
function gitRead(words: string[], cwd: string, p: ShellPlace): boolean {
  let i = 0
  let dir = cwd
  for (; words[i]?.startsWith('-'); i++) {
    if (words[i] === '-C' && words[i + 1]) dir = resolve(dir, words[++i])
    else if (words[i] !== '--no-pager') return false
  }
  if (!p.folder || !inside(dir, p.folder)) return false
  const [sub, ...rest] = words.slice(i)
  if (!/^(log|show|diff|status|rev-parse|rev-list|ls-files|ls-tree|describe|for-each-ref|shortlog|blame|merge-base|cat-file|grep|name-rev|tag|branch)$/.test(sub ?? '')) return false
  // Only their lists: shipShellRefusal turned the rest away.
  if (/^(tag|branch)$/.test(sub) && rest.some((x) => /^-[^lvarn\d]/.test(x) && !LONG.test(x))) return false
  const names = rest.filter((x) => !x.startsWith('-'))
  if (/^(tag|branch)$/.test(sub) && names.length && !rest.some((x) => /^(-l|--list|--contains|--points-at|--merged|--no-merged)$/.test(x))) return false
  for (const x of rest) {
    // -O opens a program, -o writes a file.
    if (x.startsWith('--') ? x !== '--' && !LONG.test(x) : /^-./.test(x) && !/^-[A-NP-Za-np-z0-9][^\s]*$/.test(x)) return false
    if (!x.startsWith('-') && (isAbsolute(x) || /(^|[/:])\.\.(\/|$)/.test(x)) && !inside(resolve(dir, x), p.folder)) return false
  }
  const shows = SHOWS.test(sub) ? !rest.some((x) => /^--(stat|shortstat|numstat|name-only|name-status)$/.test(x)) || rest.some((x) => /^(-p|-u|--patch)$/.test(x)) : rest.some((x) => /^(-[pucSGL]|--patch|--unified|--word-diff)/.test(x))
  return !(p.secrets && shows)
}
const FILTER: Record<string, RegExp> = { head: /^-(n?\d+|n)$/, tail: /^-(n?\d+|n)$/, wc: /^-[lwc]+$/, sort: /^-[nrufV]+$/, uniq: /^-[cdu]+$/, cat: /^$/ }

/**
 * What becomes of a command of a check: reading git in the project and the one start command go ahead, what
 * is known to change or send something is refused, and everything else is the person's to say.
 */
export function shipCommand(cmd: string, p: ShellPlace): AgentVerdict {
  const no = shipShellRefusal(cmd)
  if (no) return { no }
  const ask = { ask: cmd }
  try {
    let cwd = p.cwd ?? '/'
    let words: string[] = []
    let piped = false
    const parts: string[][] = []
    const run = (): boolean => {
      const [verb, ...rest] = words
      if (verb === undefined) return false
      parts.push(words)
      if (verb === 'cd') {
        if (piped || rest.length !== 1 || !p.folder) return false
        cwd = resolve(cwd, rest[0])
        return inside(cwd, p.folder)
      }
      if (verb === 'git') return !piped && gitRead(rest, cwd, p)
      const f = FILTER[verb]
      return piped && !!f && rest.every((x, i) => f.test(x) || (/^\d+$/.test(x) && rest[i - 1] === '-n'))
    }
    let fine = true
    for (const t of lexShell(cmd)) {
      if ('word' in t) {
        const w = said(t.word)
        if (w === null) return ask
        if (isSecret(w)) return { no: `${NO}: it reads no files with keys or passwords. Put what you could not do into "skipped", or tell the person.` }
        words.push(w)
      } else if ('redirect' in t) {
        // Only what throws the messages away.
        if (!(/^&?>$/.test(t.redirect) && said(t.to) === '/dev/null') && !(t.redirect === '>&' && said(t.to) === '1')) return ask
      } else if ('op' in t) {
        if (!/^(&&|\|\||;|\|)$/.test(t.op)) return ask
        fine = run() && fine
        words = []
        piped = t.op === '|'
      } else return ask
    }
    if (words.length) fine = run() && fine
    if (fine && parts.length) return null
    // The app's own start: that folder, that script, at most a port of its own.
    const [first, second] = parts
    if ((p.run || p.asksRun) && p.at && parts.length === 2 && /&&/.test(cmd) && first[0] === 'cd' && first.length === 2 && realPath(resolve(p.cwd ?? '/', first[1])) === realPath(p.at)) {
      const start = /^PORT=\d{4,5}$/.test(second[0]) ? second.slice(1) : second
      if (p.run && start.join(' ') === p.run && !/[|;<>]/.test(cmd)) return null
      if (p.asksRun && start.join(' ') === p.asksRun) return { ask: cmd, note: `This start command runs more than the app: ${(p.runs ?? '').replace(/\s+/g, ' ').slice(0, 600)}` }
    }
  } catch (e) {
    if (!(e instanceof Unclear)) throw e
  }
  return ask
}
