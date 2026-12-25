import { existsSync, readdirSync, realpathSync, statSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'path'
import {
  lexShell,
  isKeyword,
  OPENERS,
  CLOSERS,
  Unclear,
  type ShellTok,
  type ShellWord
} from './shell-lex'

/**
 * Where a shell command writes, read from its text before it runs (copy-on-write.ts asks).
 *
 * This guards the checkouts every conversation shares, so it only says "nothing" about a command it
 * could follow to the end: each program is one it knows to only read with these options, and each
 * file written is a path it can name. Everything else is unclear, and unclear counts as a write: a
 * program or script it does not know, a value it cannot work out, syntax it does not follow.
 *
 * It reads honest commands; it is not a wall against one written to get past it. Not seen: a hard
 * link into a repo, a git hook or configured helper that writes, an option hidden in a value that is
 * only known when it runs.
 */
export type Write =
  /** A file or folder it writes, absolute, links not followed yet. */
  | { path: string }
  /** It may write anywhere it runs in (`dirs`) or names (`text`). */
  | { text: string; dirs: string[] }

const MAX_LENGTH = 60_000
const MAX_DEPTH = 8

// --- What programs do ---------------------------------------------------------------------------

const set = (words: string): Set<string> => new Set(words.split(' '))

/** Only read, or change nothing in a folder, whatever their arguments. */
const READERS = set(
  'ls cat head tail wc grep egrep fgrep zgrep nl cut tr cmp comm diff file stat du df pwd echo true false test [ [[ ' +
    'basename dirname realpath readlink which type whereis whoami id date uname hostname ps pgrep pkill kill killall lsof ' +
    'sleep seq jq md5 md5sum shasum sha1sum sha256sum cksum od hexdump strings column fold fmt paste rev tac expand uptime ' +
    'sw_vers printenv locale mdls mdfind otool top vm_stat man less more bat ag ack wait exit return break continue : ' +
    'set shift nproc arch tput clear ffprobe identify open host dig nslookup ping ssh getconf ulimit umask zcat bc expr ' +
    'factor cal jobs disown hash history gcloud az kubectl mktemp pbcopy pbpaste'
)
/** Change what a name means in the shell itself. */
const NAMING = set(
  'export read unset declare typeset local readonly mapfile readarray getopts let integer float'
)
/** Every path they are given is written. */
const WRITERS = set('rm rmdir unlink mkdir touch chmod chown chgrp truncate shred mv mkfifo tee')
const SHELLS = set('bash sh zsh dash ksh')
const BIN_DIRS =
  /^(?:\/usr)?(?:\/local)?\/s?bin$|^\/opt\/homebrew\/bin$|(?:^|\/)node_modules\/\.bin$/

/** Git that changes neither the files nor the branches of the folder it runs in. */
const GIT_READS = set(
  'log show diff shortlog whatchanged status rev-parse rev-list merge-base merge-tree cherry ls-files ls-tree ls-remote ' +
    'cat-file for-each-ref blame annotate describe name-rev show-ref show-branch var version help count-objects diff-tree ' +
    'diff-index diff-files range-diff check-ignore check-attr check-ref-format verify-commit verify-tag patch-id grep archive ' +
    // A worktree shares its repo's remote branches, so a copy would keep nothing apart here.
    'fetch push'
)
const GIT_LIST_FLAG =
  /^(?:-[lnair]|-n\d+|-vv?|-q|--(?:list|all|remotes|verbose|quiet|show-current|column|no-column|color|no-color|ignore-case|contains|no-contains|merged|no-merged|points-at|sort|format|abbrev|no-abbrev|omit-empty)(?:=.*)?)$/
/** Settings given with `-c` that only change how git prints. Others may name a program to run. */
const GIT_PLAIN_SETTING =
  /^(?:color\.|core\.quote[pP]ath=|user\.|log\.|advice\.|commit\.gpgsign=|diff\.(?:renames|algorithm|context)=|pager\.\w+=false$|core\.pager=(?:cat)?$|core\.fsmonitor=false$)/

const PACKAGE_SCRIPT =
  /^(?:test|tests|unit|e2e|vitest|typecheck|type-check|types|tsc|lint|check|build|dev|start|serve|preview|bench|verify|validate)(?:[:_-].*)?$/
const CHANGES =
  /(?:^|[:_-])(?:fix|write|update|gen|generate|format|release|deploy|publish|bump|sync)(?:$|[:_=-])/
const CHECKERS = set('vitest jest playwright pytest eslint prettier ruff mypy stylelint biome')
const CHECKER_WRITES =
  /^(?:-u|-w|-o.*|--update.*|--fix.*|--write|--output.*|--report-file.*|codegen|install|format|init)$/

/** An awk program that writes or runs something. A `>` before any print only compares. */
function awkWrites(program: string): boolean {
  if (/\bsystem\b|\bgetline\b|@/.test(program)) return true
  const at = program.search(/\bprintf?\b/)
  return at >= 0 && /[>|]/.test(program.slice(at))
}

const SED_ADDRESS = String.raw`(?:\d+|\$|\/(?:\\.|[^\/\\\n])*\/)`
const SED_COMMAND = new RegExp(
  String.raw`\s*(?:${SED_ADDRESS}(?:\s*,\s*\+?${SED_ADDRESS})?\s*!?\s*)?` +
    String.raw`(?:[pdqDPnNhHgGx=]|s([\/|#,:@~!])(?:\\.|(?!\1)[^\\\n])*\1(?:\\.|(?!\1)[^\\\n])*\1[gpiI\d]*)\s*(?:[;\n]|$)`,
  'y'
)
/** A sed script of nothing but printing, deleting and replacing (no `w`, no `e`, nothing unknown). */
function sedOnlyEdits(script: string): boolean {
  SED_COMMAND.lastIndex = 0
  while (SED_COMMAND.lastIndex < script.length) if (!SED_COMMAND.exec(script)) return false
  return true
}

type Lang = 'python' | 'node' | 'other'
const PY_MODULES =
  /^(?:json|sys|re|collections|math|datetime|time|csv|itertools|functools|statistics|textwrap|base64|hashlib|html|string|random|decimal|typing|struct|glob|difflib|unicodedata|urllib(?:\.\w+)*|xml(?:\.\w+)*|plistlib|tomllib)$/
const CODE_WRITES =
  /writ|appendFile|unlink|remove|rename|mkdir|makedirs|rmdir|rmtree|\brm|copy|\bcp|move|link|touch|chmod|chown|truncate|utime|subprocess|popen|\bos\b|shutil|pathlib|\bPath\b|exec|spawn|fork|system|child_process|require|import|eval|compile|getattr|globals|modules|Function|__|sqlite|save|dump\s*\(|\bto_|\bopen|Bun|Deno|extract|urlretrieve/i

/** Whether a program given on the command line does more than read and print, as far as can be told. */
function codeWrites(lang: Lang, code: string): boolean {
  let c = code
  if (lang === 'python') {
    let known = true
    c = c.replace(
      /(^|[;\n])\s*(?:import\s+([\w., ]+)|from\s+([\w.]+)\s+import\s+[\w*, ]+)/g,
      (_m, before: string, many?: string, one?: string) => {
        const modules = one ? [one] : (many ?? '').split(',').map((n) => n.trim().split(/\s+/)[0])
        if (!modules.every((n) => PY_MODULES.test(n))) known = false
        return before
      }
    )
    if (!known) return true
    c = c
      .replace(/\bsys\.stdout\.write\b/g, '')
      .replace(/\bopen\(\s*[\w.'"/[\]-]+\s*(?:,\s*encoding\s*=\s*['"][\w-]+['"]\s*)?\)/g, '')
  } else if (lang === 'node') {
    c = c
      .replace(
        /\brequire\(\s*(['"])(?:[^'"]+\.json|(?:node:)?(?:fs|path|util|url|crypto|assert))\1\s*\)/g,
        ''
      )
      .replace(/\bprocess\.stdout\.write\b/g, '')
  } else if (/[`>|]/.test(c)) return true
  return CODE_WRITES.test(c)
}

// --- Following a command ------------------------------------------------------------------------

interface State {
  /** The folders it may be in; null once that cannot be told. */
  dirs: string[] | null
  /** Where it is instead if the `cd` before did not happen. */
  otherwise: string[] | null
  vars: Map<string, string | null>
  /** Set by a part that may have been skipped: unknown once its `&&` chain is over. */
  maybe: Set<string>
  /** Inside if / for / while / { }. */
  block: number
}

/** Whether what a command changes about the shell holds after it: `chain` = as far as its && goes. */
type Holds = 'yes' | 'chain' | 'no'

interface Arg {
  /** Null: not known before it runs. */
  text: string | null
  glob: boolean
  tilde: boolean
  raw: string
}

const UNKNOWN: Arg = { text: null, glob: false, tilde: false, raw: '$?' }
const known = (text: string): Arg => ({ text, glob: false, tilde: false, raw: text })
const uniq = (a: string[]): string[] => [...new Set(a)]
const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** Whether a file name fits a pattern; anything but * and ? is taken to fit. */
function fits(pattern: string, name: string): boolean {
  if (/[[\]{}\\]/.test(pattern)) return true
  const re = pattern
    .replace(/[.+^$()|]/g, '\\$&')
    .replace(/\*+/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${re}$`, 'i').test(name)
}

class Follow {
  readonly writes: Write[] = []
  /** A loop may come round again with another folder or value than the one read first. */
  private movedInBlock = false
  private wroteInBlock = false
  /** Writes that make a link: the only ones that cannot go through it. */
  private linking = 0

  constructor(
    private readonly whole: string,
    private readonly cwd: string
  ) {}

  result(): Write[] {
    const linkedFirst = this.linking > 0 && this.writes.length > this.linking
    if ((this.movedInBlock && this.wroteInBlock) || linkedFirst)
      return [...this.writes, anywhere(this.whole, this.cwd)]
    return this.writes
  }

  run(code: string, st: State, depth = 0): void {
    if (depth > MAX_DEPTH || code.length > MAX_LENGTH) throw new Unclear()
    this.list(lexShell(code), st, depth)
  }

  private add(w: Write, st: State): void {
    if (st.block > 0) this.wroteInBlock = true
    this.writes.push(w)
  }

  /** May write where it runs and in what it names: all the command names, when a value is unknown. */
  private unclear(st: State, args: Arg[]): void {
    const all = !st.dirs || args.some((a) => a.text === null || a.glob)
    this.add(
      { text: all ? this.whole : args.map((a) => a.text).join(' '), dirs: st.dirs ?? [this.cwd] },
      st
    )
  }

  private here(st: State): void {
    if (!st.dirs) this.unclear(st, [])
    else for (const d of st.dirs) this.add({ path: d }, st)
  }

  private paths(a: Arg, st: State): string[] | null {
    if (a.text === null) return null
    let t = a.text
    if (a.tilde) {
      if (t !== '~' && !t.startsWith('~/')) return null
      t = homedir() + t.slice(1)
    }
    if (isAbsolute(t)) return [t]
    // Joined, not resolved: `link/../x` is beside what the link points at.
    return st.dirs ? st.dirs.map((d) => `${d}/${t}`) : null
  }

  private file(a: Arg | undefined, st: State): void {
    if (!a) return this.unclear(st, [UNKNOWN])
    if (a.text === '' || a.text === '-') return
    if (a.text && /^\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)$/.test(a.text)) return
    const at = this.paths(a, st)
    if (!at) return this.unclear(st, [a])
    for (const p of at) {
      if (a.glob) this.pattern(p, a, st)
      else this.add({ path: p }, st)
    }
  }

  /** A pattern is known as far as the folder it starts from; below that it may go through a link. */
  private pattern(p: string, a: Arg, st: State): void {
    const parts = p.split('/')
    const own = parts.length - a.text!.split('/').length
    const n = parts.findIndex((x, i) => i >= Math.max(0, own) && /[*?[{]/.test(x))
    const rest = parts.slice(n)
    if (n < 0 || rest.some((x) => x.includes('..'))) return this.unclear(st, [a])
    const base = parts.slice(0, n).join('/') || '/'
    this.add({ path: base }, st)
    const deeper = rest.slice(1)
    const plain = deeper.findIndex((x) => /[*?[{]/.test(x))
    const below = plain < 0 ? deeper : deeper.slice(0, plain)
    try {
      for (const e of readdirSync(base, { withFileTypes: true }))
        if ((e.isSymbolicLink() || (deeper.length && e.isDirectory())) && fits(rest[0], e.name))
          this.add({ path: join(base, e.name, ...below) }, st)
    } catch {
      // not there yet: nothing in it to go through
    }
  }

  private value(w: ShellWord, st: State): Arg {
    let text: string | null = ''
    for (const p of w.pieces) {
      let v: string | null = null
      if ('lit' in p) v = p.lit
      else if ('name' in p) {
        if (st.vars.has(p.name)) v = st.vars.get(p.name)!
        else if (p.name === 'HOME') v = homedir()
        else if (p.name === 'TMPDIR') v = tmpdir()
        else if (p.name === 'PWD' && st.dirs?.length === 1) v = st.dirs[0]
        // Unquoted, a value with a space or a pattern is more than one word.
        if (v !== null && !p.quoted && !/^[\w@%+=:,./-]+$/.test(v)) v = null
      } else if ('sub' in p) {
        if (/^\s*mktemp(?:\s+-d)?(?:\s+-t\s+[\w.-]+)?\s*$/.test(p.raw))
          v = join(tmpdir(), 'mktemp.new')
        else if (/^\s*pwd\s*$/.test(p.raw) && st.dirs?.length === 1) v = st.dirs[0]
      }
      text = v === null || text === null ? null : text + v
    }
    const first = w.pieces[0]
    const tilde = !!first && 'lit' in first && !first.quoted && first.lit.startsWith('~')
    return { text, glob: w.glob, tilde, raw: w.raw }
  }

  private subs(w: ShellWord, st: State, depth: number): void {
    for (const p of w.pieces) if ('sub' in p) this.list(p.sub, this.copy(st), depth + 1)
  }

  /** For ( … ) and $( … ): it runs, so the chain before it did too. */
  private copy(st: State): State {
    return { ...st, otherwise: null, vars: new Map(st.vars), maybe: new Set() }
  }

  private list(toks: ShellTok[], st: State, depth: number): void {
    if (depth > MAX_DEPTH) throw new Unclear()
    const background = toks.some((t) => 'op' in t && t.op === '&')
    let before: string | null = null
    let sure = true
    let or = false
    const settle = (): void => {
      if (st.otherwise && st.dirs) st.dirs = uniq([...st.dirs, ...st.otherwise])
      st.otherwise = null
      for (const n of st.maybe) st.vars.set(n, null)
      st.maybe.clear()
    }
    for (let i = 0; i < toks.length;) {
      const t = toks[i]
      if ('op' in t && t.op !== '(') {
        if (t.op === ')') throw new Unclear()
        before = t.op
        i++
        continue
      }
      if (before === '&&') sure = false
      else if (before !== '|') {
        settle()
        or = before === '||'
        sure = !or
      }
      if ('op' in t) {
        // ( … ): what it changes about the shell stays inside.
        let level = 1
        let j = i + 1
        for (; j < toks.length && level > 0; j++) {
          const u = toks[j]
          if ('op' in u) level += u.op === '(' ? 1 : u.op === ')' ? -1 : 0
        }
        if (level) throw new Unclear()
        this.list(toks.slice(i + 1, j - 1), this.copy(st), depth + 1)
        for (i = j; i < toks.length && !('op' in toks[i]); i++) {
          const r = toks[i]
          if (!('redirect' in r)) throw new Unclear()
          this.redirect(r.redirect, r.to, st, depth)
        }
        continue
      }
      const part: ShellTok[] = []
      while (i < toks.length && !('op' in toks[i])) part.push(toks[i++])
      const next = toks[i]
      const nextOp = next && 'op' in next ? next.op : null
      if (nextOp === '(' || nextOp === ')') throw new Unclear()
      const apart = before === '|' || nextOp === '|' || or || background
      this.command(part, st, depth, apart ? 'no' : sure ? 'yes' : 'chain')
    }
  }

  private redirect(op: string, to: ShellWord, st: State, depth: number): void {
    this.subs(to, st, depth)
    // `> >(cmd)`: the command was followed just now.
    if (!op.includes('>') || to.raw === '$()') return
    const a = this.value(to, st)
    if (op === '>&' && a.text && /^(?:\d+-?|-)$/.test(a.text)) return
    this.file(a, st)
  }

  private command(part: ShellTok[], st: State, depth: number, holds: Holds): void {
    let words = part.flatMap((t) => ('word' in t ? [t.word] : []))
    while (words.length && isKeyword(words[0].raw)) {
      if (OPENERS.has(words[0].raw)) st.block++
      else if (CLOSERS.has(words[0].raw)) st.block = Math.max(0, st.block - 1)
      words = words.slice(1)
    }
    for (const w of words) this.subs(w, st, depth)
    for (const t of part) if ('redirect' in t) this.redirect(t.redirect, t.to, st, depth)
    // What it is given to read, when that is written in the command itself.
    const stdin = part.flatMap((t) =>
      'heredoc' in t
        ? [t.heredoc.literal || !/\$/.test(t.heredoc.body) ? t.heredoc.body : null]
        : 'redirect' in t && t.redirect === '<<<'
          ? [this.value(t.to, st).text]
          : []
    )
    if (words[0]?.raw === 'for') {
      const name = words[1]?.raw ?? ''
      if (!/^[A-Za-z_]\w*$/.test(name)) throw new Unclear()
      st.block++
      st.vars.set(name, null)
      return
    }
    const assigned: [string, string | null][] = []
    while (words.length) {
      const m = /^([A-Za-z_]\w*)(\+?)=/.exec(words[0].raw)
      if (!m) break
      const v = this.value(words[0], st).text
      assigned.push([m[1], v === null || m[2] ? null : v.slice(m[0].length)])
      words = words.slice(1)
    }
    if (!words.length) {
      for (const [n, v] of assigned) this.assign(n, v, st, holds)
      return
    }
    const args = words.map((w) => this.value(w, st))
    if (assigned.some(([n, v]) => bringsProgram(n, v))) return this.unclear(st, [...args, UNKNOWN])
    this.program(args, st, depth, holds, stdin)
  }

  private assign(name: string, v: string | null, st: State, holds: Holds): void {
    if (st.block > 0) this.movedInBlock = true
    // `S=~/x` is expanded by the shell; not worth following.
    const keep = st.block === 0 && holds !== 'no' && v !== null && !v.includes('~')
    st.vars.set(name, keep ? v : null)
    if (holds === 'chain') st.maybe.add(name)
    else st.maybe.delete(name)
  }

  private cd(args: Arg[], st: State, holds: Holds): void {
    const to = args.slice(1).filter((a) => !(a.text && /^-[LPq]+$/.test(a.text)))
    if (st.block > 0) this.movedInBlock = true
    const was = st.otherwise ?? st.dirs
    const lost = to.length > 1 || to[0]?.glob || to[0]?.text === '-' || to[0]?.text === ''
    const at = lost ? null : this.paths(to[0] ?? known(homedir()), st)
    st.otherwise = null
    if (!at || !was) {
      const sure = holds === 'yes' && st.block === 0 && at?.length === 1 && isDir(at[0])
      st.dirs = sure ? at.map((p) => resolve(p)) : null
      return
    }
    const now = at.map((p) => resolve(p))
    if (st.block > 0 || holds === 'no') {
      st.dirs = uniq([...now, ...was])
      return
    }
    st.dirs = now
    // It may not be there, or never be reached: after the chain it may still be where it was.
    if (holds !== 'yes' || !now.every(isDir)) st.otherwise = was
  }

  private program(
    args: Arg[],
    st: State,
    depth: number,
    holds: Holds,
    stdin: (string | null)[]
  ): void {
    if (depth > MAX_DEPTH) throw new Unclear()
    const given = args[0].text
    const unclear = (): void => this.unclear(st, args)
    if (!given || args[0].glob || args[0].tilde || given.startsWith('=')) return unclear()
    // A program given by its path is one of the system's, or a script of somebody's.
    if (given.includes('/') && !BIN_DIRS.test(dirname(given))) return unclear()
    const name = basename(given)
    const rest = args.slice(1)
    const text = rest.map((a) => a.text ?? '')
    const free = rest.filter((a) => a.text === null || a.text === '-' || !a.text.startsWith('-'))
    const has = (flag: RegExp): boolean => text.some((x) => flag.test(x))
    const after = (flag: RegExp): Arg | undefined => {
      const n = text.findIndex((x) => flag.test(x))
      return n < 0 ? undefined : (rest[n + 1] ?? UNKNOWN)
    }
    const again = (a: Arg[]): void => {
      if (a.length) this.program(a, st, depth + 1, holds, stdin)
    }

    if (READERS.has(name)) {
      if (name === 'diff' && has(/^--output/)) return unclear()
      if (name === 'kubectl' && text.includes('cp')) return unclear()
      return
    }
    if (name === 'cd' || name === 'pushd') return this.cd(args, st, holds)
    if (name === 'popd') {
      if (st.block > 0) this.movedInBlock = true
      st.dirs = null
      return
    }
    if (name === 'printf') {
      if (text[0] === '-v') this.assign(text[1], null, st, holds)
      return
    }
    if (/^(?:setopt|unsetopt|shopt|unalias)$/.test(name)) return
    if (NAMING.has(name)) {
      for (const a of rest) {
        const m = /^([A-Za-z_]\w*)(?:=([\s\S]*))?$/.exec(a.text ?? /^\w+/.exec(a.raw)?.[0] ?? '')
        if (!m || (name === 'export' && a.text !== null && m[2] === undefined)) continue
        this.assign(m[1], name === 'export' && a.text !== null ? m[2] : null, st, holds)
      }
      return
    }

    // Programs that run another.
    if (/^(?:nohup|exec|builtin|noglob|command|caffeinate|time|stdbuf)$/.test(name)) {
      if (name === 'command' && /^-[vV]$/.test(text[0] ?? '')) return
      const n = text.findIndex((x) => !x.startsWith('-'))
      return again(n < 0 ? [] : rest.slice(n))
    }
    if (/^(?:nice|timeout|gtimeout|sudo|env)$/.test(name)) {
      let n = 0
      for (; /^-/.test(text[n] ?? ''); n++) {
        if (/^-[nksu]$/.test(text[n]) && !(name === 'sudo' && text[n] === '-n')) n++
        else if (
          !/^-(?:n?-?\d+|[inEH]|-preserve-status|-foreground|[ks]\S+|-signal=\S+)$/.test(text[n])
        )
          return unclear()
      }
      if (name.endsWith('timeout')) n++
      for (let m; name === 'env' && (m = /^(\w+)=(.*)$/s.exec(text[n] ?? '')); n++)
        if (bringsProgram(m[1], m[2])) return unclear()
      return again(rest.slice(n))
    }
    if (name === 'xargs') {
      let n = 0
      let mark: string | null = null
      while (/^-/.test(text[n] ?? '')) {
        if (/^-[IJ]/.test(text[n])) mark = text[n].slice(2) || (text[n + 1] ?? '')
        n += /^-[nPILsdEJR]$/.test(text[n]) ? 2 : 1
      }
      if (n >= rest.length) return
      // What it is handed is only known when it runs.
      const filled = rest.slice(n).map((a) => (mark && a.text?.includes(mark) ? UNKNOWN : a))
      return again([...filled, UNKNOWN])
    }
    if (SHELLS.has(name)) return this.shell(args, st, depth, stdin)
    if (/^(?:python[\d.]*|node|perl|ruby)$/.test(name))
      return this.interpreter(name, args, st, stdin)

    if (name === 'git') return this.git(args, st)
    if (/^(?:npm|pnpm|yarn|bun|npx|bunx|pnpx)$/.test(name))
      return this.packages(name, args, st, again)
    if (name === 'tsc') return has(/^--(?:noEmit|version|showConfig|help)$/) ? undefined : unclear()
    if (CHECKERS.has(name)) return has(CHECKER_WRITES) ? unclear() : undefined
    // Builds go to their own output folder, as before: a copy of the repo would only make them cold.
    if (name === 'xcodebuild') return
    if (name === 'swift' || name === 'cargo')
      return /^(?:build|test|check|clippy|tree|metadata|--version)$/.test(text[0] ?? '') &&
        !has(/^--fix/)
        ? undefined
        : unclear()
    if (name === 'go')
      return /^(?:test|vet|list|version)$/.test(text[0] ?? '') ? undefined : unclear()
    if (name === 'xcrun')
      return text[0] !== 'simctl' ? again(rest) : text[1] === 'io' ? unclear() : undefined
    if (name === 'gh') {
      const local = /^(?:checkout|co|clone|sync|fork|download|develop|merge|extension|alias)$/
      return free.slice(0, 2).some((a) => a.text === null || local.test(a.text))
        ? unclear()
        : undefined
    }

    if (WRITERS.has(name)) {
      const mode = /^ch(?:mod|own|grp)$/.test(name) && !has(/^--reference/)
      for (const a of mode ? free.slice(1) : free) this.file(a, st)
      return
    }
    if (/^(?:cp|install|ditto|rsync|ln)$/.test(name)) return this.copies(name, args, free, st)
    if (name === 'dd') {
      const to = text.find((x) => x.startsWith('of='))
      if (rest.some((a) => a.text === null)) return unclear()
      return to ? this.file(known(to.slice(3)), st) : undefined
    }
    if (name === 'find') return this.find(args, st, again)
    if (name === 'sed') return this.sed(args, st)
    if (/^(?:awk|gawk|mawk|nawk)$/.test(name)) {
      let n = 0
      for (; /^-./.test(text[n] ?? ''); n++) {
        if (/^-[Fv]$/.test(text[n])) n++
        else if (!/^-[Fv]/.test(text[n])) return unclear()
      }
      const program = rest[n]?.text
      return typeof program !== 'string' || awkWrites(program) ? unclear() : undefined
    }
    if (name === 'sort' || name === 'tree') {
      if (has(/^(?:-[a-zA-Z]*o.+|--output=)/)) return unclear()
      const to = after(/^(?:-[a-zA-Z]*o|--output)$/)
      return to ? this.file(to, st) : undefined
    }
    if (name === 'uniq' || name === 'xxd') return free.length > 1 ? unclear() : undefined
    if (name === 'rg') return has(/^--pre/) ? unclear() : undefined
    if (name === 'fd') return has(/^(?:-[a-zA-Z]*[xX]|--exec)/) ? unclear() : undefined
    if (name === 'plutil') return /^-(?:p|lint)$/.test(text[0] ?? '') ? undefined : unclear()
    if (name === 'defaults')
      return /^(?:read|find|domains)/.test(text[0] ?? '') ? undefined : unclear()
    if (name === 'sips') {
      if (text.every((x) => !x.startsWith('-') || /^(?:-g|--getProperty)$/.test(x))) return
      const to = after(/^(?:-o|--out)$/)
      return to ? this.file(to, st) : unclear()
    }
    if (name === 'sqlite3') {
      const sql = free.slice(1)
      const plain = (a: Arg): boolean =>
        a.text !== null && !/(?:^|\n)\s*\.|attach|writefile|vacuum|load_ext/i.test(a.text)
      return sql.length && sql.every(plain) ? this.file(free[0], st) : unclear()
    }
    if (name === 'tar') return this.tar(args, st)
    if (name === 'unzip') {
      if (/^-[lptvZ]+$/.test(text[0] ?? '')) return
      const to = after(/^-d$/)
      return to ? this.file(to, st) : this.here(st)
    }
    if (name === 'gzip' || name === 'gunzip')
      return has(/^-[a-z]*c/) || !free.length ? undefined : unclear()
    if (name === 'curl') return this.curl(args, st)
    if (name === 'wget') {
      const to = after(/^-[a-zA-Z]*O$/) ?? after(/^-P$/)
      return to ? this.file(to, st) : unclear()
    }
    unclear()
  }

  /** `bash -c '…'`, or a script on its input: followed like the rest. A script file is not opened. */
  private shell(args: Arg[], st: State, depth: number, stdin: (string | null)[]): void {
    const text = args.slice(1).map((a) => a.text ?? '')
    let n = 0
    while (/^-./.test(text[n] ?? '') && !/^-[a-z]*c$/.test(text[n])) n++
    const flags = text.slice(0, n)
    if (/^--(?:version|help)$/.test(flags[0] ?? '') || flags.includes('-n')) return
    const given =
      n < text.length ? (/^-[a-z]*c$/.test(text[n]) ? args[n + 2]?.text : null) : stdin[0]
    if (typeof given !== 'string' || stdin.length > 1) return this.unclear(st, [...args, UNKNOWN])
    // It does not see this shell's own names.
    this.run(given, { ...this.copy(st), vars: new Map(), block: st.block }, depth + 1)
  }

  private interpreter(name: string, args: Arg[], st: State, stdin: (string | null)[]): void {
    const rest = args.slice(1)
    const text = rest.map((a) => a.text ?? '')
    const lang: Lang = name.startsWith('python') ? 'python' : name === 'node' ? 'node' : 'other'
    if (rest.length === 1 && /^(?:--version|-V|-v|--help|-h)$/.test(text[0])) return
    if (lang === 'node' && /^--(?:check|test)$/.test(text[0] ?? '')) return
    if (lang === 'python' && text[0] === '-m' && text[1] === 'json.tool' && rest.length <= 3) return
    const codeFlag = {
      python: /^-[a-zA-Z]*c$/,
      node: /^(?:-[pe]+|--eval|--print)$/,
      other: /^-[a-zA-Z]*[eE]$/
    }[lang]
    let n = 0
    while (/^-./.test(text[n] ?? '') && !codeFlag.test(text[n])) n++
    const flags = text.slice(0, n + 1)
    const code =
      n < rest.length && codeFlag.test(text[n])
        ? rest[n + 1]?.text
        : (n === rest.length || text[n] === '-') && stdin.length === 1
          ? stdin[0]
          : null
    // Loads something else first, or edits the files it is given.
    const more = flags.some(
      (x) =>
        /^(?:-r|-m|-M|--require|--import|--loader)/.test(x) ||
        (lang === 'other' && /^-[a-zA-Z]*i/.test(x))
    )
    if (typeof code !== 'string' || more || codeWrites(lang, code))
      this.unclear(st, [...args, UNKNOWN])
  }

  private copies(name: string, args: Arg[], free: Arg[], st: State): void {
    const elsewhere =
      /^(?:-t|--target-directory|--remove-source|--log-file|--write-batch|--backup-dir|--temp-dir|--partial-dir)/
    const from = this.writes.length
    if (free.length < 2 || args.some((a) => a.text && elsewhere.test(a.text)))
      this.unclear(st, args)
    else {
      const to = free[free.length - 1]
      this.file(to, st)
      // Into a folder it writes the names it brings, and one of those may be a link already.
      for (const f of free.slice(0, -1))
        if (to.text !== null && !to.glob && f.text !== null && !f.glob)
          this.file({ ...to, text: `${to.text}/${basename(f.text)}` }, st)
    }
    if (name === 'ln') this.linking += this.writes.length - from
  }

  private sed(args: Arg[], st: State): void {
    const rest = args.slice(1)
    const scripts: string[] = []
    const files: Arg[] = []
    let inPlace = false
    let wantsScript = !rest.some((a) => /^(?:-[nErsulz]*e|--expression)/.test(a.text ?? ''))
    for (let n = 0; n < rest.length; n++) {
      const x = rest[n].text
      if (x === '') continue
      if (x === null || !/^-./.test(x)) {
        if (!wantsScript) files.push(rest[n])
        else if (x === null) return this.unclear(st, args)
        else {
          scripts.push(x)
          wantsScript = false
        }
      } else if (/^(?:-[nErsulz]*e|--expression)$/.test(x)) {
        const s = rest[++n]?.text
        if (typeof s !== 'string') return this.unclear(st, args)
        scripts.push(s)
      } else if (/^(?:-[nErsulz]*i|--in-place)/.test(x)) inPlace = true
      else if (!/^(?:-[nErsulz]+|--quiet|--silent|--regexp-extended)$/.test(x))
        return this.unclear(st, args)
    }
    if (!scripts.length || !scripts.every(sedOnlyEdits)) return this.unclear(st, args)
    if (!inPlace) return
    if (!files.length) return this.unclear(st, args)
    for (const f of files) this.file(f, st)
  }

  private git(args: Arg[], st: State): void {
    let at = st
    let elsewhere = false
    let n = 1
    for (; n < args.length; n++) {
      const o = args[n].text
      if (o === null) return this.unclear(st, args)
      if (o === '-C') {
        const to = args[++n]
        at = { ...at, dirs: to && !to.glob ? this.paths(to, at) : null }
      } else if (o === '-c') {
        if (!GIT_PLAIN_SETTING.test(args[++n]?.text ?? '')) return this.unclear(at, args)
      } else if (/^--(?:git-dir|work-tree)(?:=|$)/.test(o)) {
        elsewhere = true
        if (!o.includes('=')) n++
      } else if (
        /^(?:-P|--no-pager|--no-optional-locks|--literal-pathspecs|--version|--help)$/.test(o)
      )
        continue
      else if (o.startsWith('-')) return this.unclear(at, args)
      else break
    }
    if (n >= args.length) return
    const verb = args[n].text
    if (verb === null) return this.unclear(at, args)
    const rest = args.slice(n + 1)
    const text = rest.map((a) => a.text ?? '')
    const free = rest.filter((a) => a.text === null || !a.text.startsWith('-'))
    const flags = text.filter((x) => x.startsWith('-'))
    const sub = text[0] ?? ''
    const writes = (): void => {
      if (elsewhere) this.unclear({ ...at, dirs: null }, args)
      else if (!at.dirs) this.unclear(at, args)
      else this.here(at)
    }

    if (GIT_READS.has(verb)) {
      if (flags.includes('--ext-diff')) return this.unclear(at, args)
      if (verb === 'grep' && flags.some((x) => /^(?:-O|--open-files)/.test(x)))
        return this.unclear(at, args)
      if (verb === 'fetch' || verb === 'push') return
      const i = text.findIndex(
        (x) => /^--output(?:=|$)/.test(x) || (verb === 'archive' && /^-o/.test(x))
      )
      if (i < 0) return
      const joined = /^(?:--output=|-o(?=.))([\s\S]*)$/.exec(text[i])
      return this.file(joined ? known(joined[1]) : rest[i + 1], at)
    }
    if (/^(?:stash|notes)$/.test(verb) && /^(?:list|show)$/.test(sub)) return
    if (verb === 'worktree' && sub === 'list') return
    if (verb === 'bisect' && /^(?:log|view)$/.test(sub)) return
    if (verb === 'bundle' && /^(?:verify|list-heads)$/.test(sub)) return
    if (verb === 'submodule' && (!rest.length || /^(?:status|summary)$/.test(sub))) return
    if (verb === 'reflog' && (!rest.length || /^(?:show|-.*)$/.test(sub))) return
    if (
      verb === 'remote' &&
      (!rest.length || /^(?:show|get-url)$/.test(sub) || text.join() === '-v')
    )
      return
    if (verb === 'config') {
      const own = text.filter(
        (x) => !/^--(?:local|global|system|worktree|show-\w+|null|type=\w+)$/.test(x)
      )
      if (/^(?:--get.*|--list|-l|get|list)$/.test(own[0] ?? '')) return
      return own.length === 1 && /^[\w-]+\.[\w.-]+$/.test(own[0]) ? undefined : writes()
    }
    if (
      verb === 'symbolic-ref' &&
      free.length === 1 &&
      flags.every((x) => /^(?:--short|--quiet|-q)$/.test(x))
    )
      return
    if (verb === 'hash-object' && !flags.some((x) => /^-[a-z]*w/.test(x))) return
    if (verb === 'format-patch' && flags.includes('--stdout')) return
    if (verb === 'tag' || verb === 'branch') {
      const lists = flags.some((x) =>
        /^(?:-l|--list|--show-current|--(?:no-)?(?:contains|merged)(?:=.*)?|--points-at(?:=.*)?)$/.test(
          x
        )
      )
      // A bare name makes one; behind --list it only looks for it.
      return flags.every((x) => GIT_LIST_FLAG.test(x)) && (lists || !free.length)
        ? undefined
        : writes()
    }
    if (
      verb === 'clone' &&
      free.length === 2 &&
      !flags.some((x) => /^(?:-c|--(?:separate-git-dir|template|config))/.test(x))
    )
      return this.file(free[1], at)
    if (verb === 'init' && free.length === 1 && !flags.length) return this.file(free[0], at)
    writes()
  }

  private packages(name: string, args: Arg[], st: State, again: (a: Arg[]) => void): void {
    const runner = /^(?:npx|bunx|pnpx)$/.test(name)
    const rest: Arg[] = []
    let at = st
    let sub = -1
    for (let n = 1; n < args.length; n++) {
      const x = args[n].text ?? ''
      if (!runner && (x === '--prefix' || (sub < 0 && /^(?:-C|--dir|--cwd)$/.test(x)))) {
        const to = args[++n]
        at = { ...at, dirs: to && !to.glob ? this.paths(to, at) : null }
        continue
      }
      if (sub < 0 && !x.startsWith('-')) sub = rest.length
      rest.push(args[n])
    }
    const text = rest.map((a) => a.text ?? '')
    const unclear = (): void => this.unclear(at, args)
    if (sub < 0) return /^(?:-v|--version|--help)$/.test(text[0] ?? '') ? undefined : unclear()
    if (rest[sub].text === null) return unclear()
    if (runner || /^(?:exec|x|dlx)$/.test(text[sub])) {
      const before = text.slice(0, sub)
      if (at !== st || before.some((x) => !/^(?:--no-install|--no|-y|--yes)$/.test(x)))
        return unclear()
      const run = rest.slice(runner ? sub : sub + 1)
      return again(run[0]?.text === '--' ? run.slice(1) : run)
    }
    if (text.some((x) => /^-u$|^--(?:fix|write|update)/.test(x))) return unclear()
    if (
      /^(?:ls|list|view|info|show|outdated|why|explain|root|bin|prefix|help|search|ping|whoami)$/.test(
        text[sub]
      )
    )
      return
    if (text[sub] === 'audit') return text.includes('fix') ? unclear() : undefined
    const run = /^(?:run|run-script)$/.test(text[sub])
    if (run && sub + 1 >= rest.length) return
    const script = run ? rest[sub + 1].text : text[sub]
    if (script === 't' || (script !== null && PACKAGE_SCRIPT.test(script) && !CHANGES.test(script)))
      return
    unclear()
  }

  private find(args: Arg[], st: State, again: (a: Arg[]) => void): void {
    const rest = args.slice(1)
    const text = rest.map((a) => a.text ?? '')
    let n = 0
    while (/^-[HLPEXdsx]+$/.test(text[n] ?? '')) n++
    const throughLinks = text.slice(0, n).some((x) => /[HL]/.test(x)) || text.includes('-follow')
    const from = n
    while (n < rest.length && (rest[n].text === null || !/^[-(!]/.test(text[n]))) n++
    // Below a root it does not go through links; the root itself may be one.
    const roots = rest
      .slice(from, n)
      .map((r) => (r.text === null ? r : { ...r, text: `${r.text}/.` }))
    const found = throughLinks || !roots.length ? [UNKNOWN] : roots
    for (; n < rest.length; n++) {
      if (/^-f(?:print0?|printf|ls)$/.test(text[n])) this.file(rest[++n], st)
      else if (text[n] === '-delete') for (const r of found) this.file(r, st)
      else if (/^-(?:exec|ok)(?:dir)?$/.test(text[n])) {
        const end = text.findIndex((x, i) => i > n && (x === ';' || x === '+'))
        if (end < 0) return this.unclear(st, args)
        again(
          rest
            .slice(n + 1, end)
            .flatMap((a) => (a.text === '{}' ? found : a.text?.includes('{}') ? [UNKNOWN] : [a]))
        )
        n = end
      }
    }
  }

  private tar(args: Arg[], st: State): void {
    const rest = args.slice(1)
    let mode = ''
    let file: Arg | undefined
    let dir: Arg | undefined
    for (let n = 0; n < rest.length; n++) {
      const x = rest[n].text
      if (x === null) {
        if (n === 0) return this.unclear(st, args)
      } else if (/^--(?:strip-components|exclude)(?:=|$)/.test(x)) {
        if (!x.includes('=')) n++
      } else if (x.startsWith('--')) return this.unclear(st, args)
      else if (n === 0 || /^-./.test(x)) {
        const letters = x.replace(/^-/, '')
        if (!/^[xctvzjJkmpfCOh]+$/.test(letters)) return this.unclear(st, args)
        for (const c of letters) {
          if (c === 'f') file = rest[++n] ?? UNKNOWN
          else if (c === 'C') dir = rest[++n] ?? UNKNOWN
          else if (c === 'O') mode = 't'
          else if (/[xct]/.test(c)) mode ||= c
        }
      }
    }
    if (mode === 't') return
    if (mode === 'c') return file && this.file(file, st)
    if (mode !== 'x') return this.unclear(st, args)
    return dir ? this.file(dir, st) : this.here(st)
  }

  private curl(args: Arg[], st: State): void {
    for (let n = 1; n < args.length; n++) {
      const x = args[n].text
      if (x === null || !/^-./.test(x)) continue
      if (x.startsWith('--')) {
        if (/^--(?:output|dump-header|cookie-jar)$/.test(x)) this.file(args[++n], st)
        else if (
          /^--(?:output|dump-header|cookie-jar|remote-name|config|trace|stderr|hsts|etag-save|libcurl|alt-svc)/.test(
            x
          )
        )
          this.unclear(st, args)
        continue
      }
      for (let k = 1; k < x.length; k++) {
        if (x[k] === 'O') this.here(st)
        if (x[k] === 'K') this.unclear(st, args)
        // These take a value: the rest of the word, or the next one.
        if (!'AbcCdDeEFhHKmoPQrtTuUwxXyYz'.includes(x[k])) continue
        const v = k + 1 < x.length ? known(x.slice(k + 1)) : args[++n]
        if ('ocD'.includes(x[k])) this.file(v, st)
        break
      }
    }
  }
}

/** A name set for a command that makes it run or load something else. */
function bringsProgram(name: string, value: string | null): boolean {
  if (/^GIT_(?:PAGER|OPTIONAL_LOCKS|TERMINAL_PROMPT)$/.test(name)) return false
  if (name === 'GIT_EDITOR' && value === 'true') return false
  if (/^PYTHON(?:IOENCODING|UNBUFFERED|DONTWRITEBYTECODE)$/.test(name)) return false
  return /^(?:GIT_|LD_|DYLD_|BASH_ENV$|ENV$|NODE_OPTIONS$|PERL5|PYTHON|RUBYOPT$)/.test(name)
}

/** The whole command, unclear: where it runs (the folder a leading `cd` goes to) and all it names. */
function anywhere(command: string, cwd: string): Write {
  const m = /^\s*cd\s+("[^"$`]+"|'[^']+'|[^\s;&|$`"']+)\s*(?:&&|;|\n)/.exec(command)
  return { text: command, dirs: [m ? resolve(cwd, m[1].replace(/^["']|["']$/g, '')) : cwd] }
}

/** Where this command writes. Empty only when it was followed to the end and writes nothing. */
export function writesOf(command: string, cwd: string): Write[] {
  const follow = new Follow(command, cwd)
  try {
    follow.run(command, {
      dirs: [cwd],
      otherwise: null,
      vars: new Map(),
      maybe: new Set(),
      block: 0
    })
    return follow.result()
  } catch {
    return [...follow.writes, anywhere(command, cwd)]
  }
}

/** The path with every link in it followed, as far as it exists (`..` after a link is the target's). */
function followed(path: string): string {
  let at: string = sep
  for (const part of path.split(sep)) {
    if (!part || part === '.') continue
    if (part === '..') {
      at = dirname(at)
      continue
    }
    const next = join(at, part)
    try {
      // native: gives the name as it is on disk, so API/ is api/ on a Mac.
      at = realpathSync.native(next)
    } catch {
      at = next
    }
  }
  return at
}

/** Every place a path may mean: as written, and with its links followed. */
export function placesOf(path: string): string[] {
  const plain = resolve(path)
  return process.platform === 'win32' ? [plain] : uniq([plain, followed(path), followed(plain)])
}

/** Scratch space: a file here belongs to no checkout, unless a link leads into one. */
export function isScratch(path: string): boolean {
  const roots = ['/tmp', tmpdir()].filter((r) => existsSync(r)).flatMap(placesOf)
  return placesOf(path).every((p) => roots.some((r) => p === r || p.startsWith(r + sep)))
}
