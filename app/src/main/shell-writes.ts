import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync
} from 'fs'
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
 * It follows the command: a program it knows only reads with these options, or writes a path it can
 * name, or writes somewhere it cannot name (`unclear`: anywhere it runs in or names). A program it
 * does not know is not taken for a writer unless the command shows it (`unknown`): most commands
 * read or test, and a worktree for each of them is what this is here to avoid.
 *
 * It reads honest commands; it is not a wall against one written to get past it. Not seen: a hard
 * link into a repo, a git hook or configured helper that writes, what a script in a language other
 * than the shell's does, an option hidden in a value that is only known when it runs.
 */
export type Write =
  /** A file or folder it writes, absolute, links not followed yet. */
  | { path: string }
  /** The same, by way of a link this command makes itself (`through`: the path as it was given). */
  | { path: string; through: string }
  /** The name itself is removed or replaced: if it is a link, what it points at stays as it is. */
  | { entry: string }
  /** Copied with the links in it kept as links (a / at the end: this one itself is followed). */
  | { links: string }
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
    'set shift nproc tput clear ffprobe identify open host dig nslookup ping ssh getconf ulimit umask zcat bc expr ' +
    'factor cal jobs disown hash history say psql mysql redis-cli docker podman kubectl gcloud az aws ' +
    'brew vercel firebase supabase eas watchman codex claude nvm fnm rbenv pyenv volta mktemp pbcopy pbpaste'
)
/** Change what a name means in the shell itself. */
const NAMING = set(
  'export read unset declare typeset local readonly mapfile readarray getopts let integer float'
)
/** Every path they are given is written. */
const WRITERS = set(
  'rm rmdir unlink mkdir touch chmod chown chgrp chflags truncate shred mv mkfifo tee sponge'
)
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
/** What things that write are called: a script gen.sh, `x generate`, `npm run format`. */
const WRITING_NAME =
  /(?:^|[:._-])(?:fix|write|update|upgrade|gen|generate|codegen|scaffold|format|fmt|install|uninstall|add|remove|migrate|makemigrations|init|sync|bump|release|clean)(?:$|[:._=-])/
const namedToWrite = (name: string): boolean =>
  WRITING_NAME.test(name) && !/(?:^|[:._-])(?:check|dry)(?:\.\w+)?$/.test(name)
const ONLY_LOOKS = /^(?:--?(?:check|dry-run|diff|list|help|version)|--dry|-h)$/
/** Change the files they are given, or make some. */
const FORMATTERS = set(
  'black isort swiftformat xcodegen protoc patch autopep8 clang-format gofmt rubocop'
)

/** What a write looks like in a text that is not followed word by word. */
const LOOKS_LIKE_A_WRITE = new RegExp(
  [
    String.raw`\bgit\b(?:\s+-[cC]\s+\S+)*\s+(?:add|am|apply|branch\s+-[dDmMcC]|checkout|cherry-pick|clean|commit|merge|mv|pull|rebase|reset|restore|revert|rm|stash|switch|worktree\s+(?:add|remove))(?![\w-])`,
    String.raw`(?:^|[\s;&|({"'\x60])(?:rm|mv|cp|mkdir|touch|tee|chmod|ln|patch|truncate)\s`,
    String.raw`\bsed\s+(?:-[a-zA-Z]*\s+)*-[a-zA-Z]*i|\bperl\s+-[a-zA-Z]*i`,
    String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|remove|uninstall|update|upgrade|dedupe)\b`,
    String.raw`\b(?:pip3?|uv)\s+(?:install|sync|add)\b`,
    String.raw`\b(?:bundle|pod|cargo|go)\s+(?:install|update|add|get|mod\s+tidy)\b`,
    String.raw`(?:^|[^0-9&<>=-])>>?(?![&>(=])\s*(?!\/dev\/|\/tmp\/)\S`
  ].join('|'),
  'm'
)

const CHECKERS = set('vitest jest playwright pytest eslint prettier ruff mypy stylelint biome')
const CHECKER_WRITES = /^(?:-u|--update.*|--fix.*|--write|codegen|install|format|init)$/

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

/** A sed command that writes a file or runs a program. */
const sedWrites = (script: string): boolean =>
  !sedOnlyEdits(script) &&
  /(?:^|[;\n{}!\d$/|#,'"])\s*[wWe](?:\s|$)|[/|#,][gpiI\d]*[we](?:[\s;'"]|$)/.test(script)

type Lang = 'python' | 'node' | 'other'
const CODE_WRITES: Record<Lang, RegExp> = {
  python:
    /\bopen\s*\(|write_(?:text|bytes)|\.write\(|unlink|\bremove\(|\brename|\.replace\([^,)]*\)|mkdir|makedirs|rmdir|shutil|touch|symlink|chmod|truncate|subprocess|os\.system|popen|\bexec\(|\beval\(|to_(?:csv|json|excel|parquet)|\.save\(|\bdump\(|extractall|urlretrieve|\.commit\(|executescript/,
  node: /writeFile|appendFile|createWriteStream|copyFile|cpSync|\brm(?:Sync|dir\w*)?\s*\(|unlink|rename|mkdir|mkdtemp|child_process|execSync|spawn|truncate|symlink|\blink(?:Sync)?\(|chmod|utimes|openSync|(?:Bun|Deno)\.write|\beval\(/,
  other:
    /\bopen\s*\(|\bopen\s+(?:my|[A-Z])|\bsystem\b|\bunlink\b|\brename\b|mkdir|rmdir|`|%x|\bexec\b|\bqx\b|FileUtils|File\.(?:write|open|delete|rename)|IO\.write/
}

/** Whether a program given on the command line shows that it writes files or runs something. */
function codeWrites(lang: Lang, code: string): boolean {
  if (lang !== 'python') return CODE_WRITES[lang].test(code)
  // Opened without a mode, or with 'r', a file is only read.
  const c = code
    // An import by itself does nothing; `as` gives it a name not looked for below.
    .replace(/(^|[;\n])\s*import\s+(?![^;\n]*\sas\s)[\w., ]+/g, '$1')
    .replace(/\bsys\.std(?:out|err)\.write\b/g, '')
    .replace(
      /\bopen\(\s*[\w.'"/[\]{}~ -]+(?:,\s*['"]rb?t?['"]\s*)?(?:,\s*(?:encoding|errors|newline)\s*=\s*['"][\w-]*['"]\s*)*\)/g,
      ''
    )
  return CODE_WRITES.python.test(c)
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
  /** Links it makes: where, to what, and which writes come after (all of them, in a loop). */
  private readonly made: { at: string; to: string; own: [number, number]; loop: boolean }[] = []

  constructor(
    private readonly whole: string,
    private readonly cwd: string
  ) {}

  /** Its writes that go through a link it makes: that is not there yet to be followed. */
  through(): Write[] {
    const out: Write[] = []
    for (const { at, to, own, loop } of this.made) {
      const go = (path: string, itself: boolean): void => {
        const p = resolve(path)
        if (p.startsWith(at + sep) || (itself && p === at))
          out.push({ path: to + p.slice(at.length), through: p })
      }
      this.writes.forEach((w, i) => {
        if (i < own[1] && (i >= own[0] || !loop)) return
        if ('path' in w) go(w.path, true)
        else if ('entry' in w) go(w.entry, false)
        else if ('text' in w) {
          w.dirs.forEach((d) => go(d, true))
          if (w.text.includes(at + sep)) go(at, true)
        }
      })
    }
    return out
  }

  /** A link to `source` made at `to`, or in it when that is a folder. */
  private makes(source: string, to: string, own: [number, number], st: State): void {
    const dest = resolve(to)
    const inside =
      /\/\.?$/.test(to) ||
      isDir(dest) ||
      this.writes
        .slice(0, own[0])
        .some((w) => 'path' in w && (resolve(w.path) + sep).startsWith(dest + sep))
    const at = inside ? join(dest, basename(source)) : dest
    const loop = st.block > 0
    this.made.push({ at, to: source, own, loop })
    // Round a loop, what was written there before may have been through the link.
    if (inside && loop && !isDir(dest)) this.made.push({ at: dest, to: source, own, loop })
  }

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

  /** Files named by an option such as `--out dir`. */
  private outputs(args: Arg[], st: State): void {
    for (let n = 1; n < args.length; n++) {
      const m = /^(--out(?:put)?(?:-?(?:dir|file|Dir|File))?|--dest|-o)(?:=([\s\S]*))?$/.exec(
        args[n].text ?? args[n].raw
      )
      if (!m) continue
      const to = m[2] === undefined ? args[n + 1] : args[n].text === null ? UNKNOWN : known(m[2])
      // `-o json` says how to print.
      const how = /^(?:json\S*|ya?ml|text|table|wide|name|tsv|csv|plain|pretty)$/
      if (to && !how.test(to.text ?? '')) this.file(to, st)
    }
  }

  /** A program we do not know: what it was given may still show that it writes. */
  private unknown(st: State, args: Arg[]): void {
    const text = args.map((a) => a.text ?? a.raw)
    if (LOOKS_LIKE_A_WRITE.test(text.join(' '))) return this.unclear(st, args)
    this.outputs(args, st)
    if (text.some((x) => ONLY_LOOKS.test(x))) return
    const verbs = text
      .slice(1)
      .filter((x) => !x.startsWith('-'))
      .slice(0, 2)
    if (
      text.some((x) => /^--(?:write|fix|in-place|update-snapshots?)(?:=|$)/.test(x)) ||
      verbs.some((x) => !/\/|\.\w+$/.test(x) && namedToWrite(x))
    )
      this.unclear(st, args)
  }

  /**
   * A script by its path (`args[0]`). A shell script is read and followed; of another only the name
   * is known. One this same command wrote is not there to be read yet.
   */
  private script(args: Arg[], st: State, depth: number): void {
    const places = args[0].glob ? null : this.paths(args[0], st)
    if (!places) return this.unknown(st, args)
    const wrote = (p: string): boolean =>
      this.writes.some((w) => 'path' in w && resolve(w.path) === resolve(p))
    if (places.some(wrote)) return this.unclear(st, [...args, UNKNOWN])
    if (namedToWrite(basename(places[0])) && !args.some((a) => ONLY_LOOKS.test(a.text ?? '')))
      return this.unclear(st, args)
    for (const p of places) {
      const code = shellScript(p)
      if (code === null) continue
      try {
        this.run(code, { ...this.copy(st), vars: new Map() }, depth + 1)
      } catch (e) {
        if (!(e instanceof Unclear)) throw e
        // Too much of a program to follow: what it looks like decides, its comments aside.
        if (LOOKS_LIKE_A_WRITE.test(code.replace(/^\s*#.*$/gm, ''))) this.unclear(st, args)
      }
    }
    this.unknown(st, args)
  }

  /** Text that is run as a command. Not known in full: what can be seen of it decides. */
  private code(a: Arg | undefined, st: State, depth: number): void {
    if (!a) return
    if (a.text !== null) this.run(a.text, st, depth + 1)
    else if (LOOKS_LIKE_A_WRITE.test(a.raw)) this.unclear(st, [UNKNOWN])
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

  /** `itself`: a link given here is what is written, not what it points at. */
  private file(a: Arg | undefined, st: State, itself = false): void {
    if (!a) return this.unclear(st, [UNKNOWN])
    if (a.text === '' || a.text === '-') return
    if (a.text && /^\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)$/.test(a.text)) return
    const at = this.paths(a, st)
    if (!at) return this.unclear(st, [a])
    for (const p of at) {
      if (a.glob) this.pattern(p, a, st, itself)
      else this.add(itself ? { entry: p } : { path: p }, st)
    }
  }

  /** A pattern is known as far as the folder it starts from; below that it may go through a link. */
  private pattern(p: string, a: Arg, st: State, itself: boolean): void {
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
          this.add(
            itself && !deeper.length
              ? { entry: join(base, e.name) }
              : { path: join(base, e.name, ...below) },
            st
          )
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
    if (assigned.some(([n]) => movesGit(n)))
      this.program(args, { ...this.copy(st), dirs: null }, depth, holds, stdin)
    else this.program(args, st, depth, holds, stdin)
  }

  private assign(name: string, v: string | null, st: State, holds: Holds): void {
    if (st.block > 0) this.movedInBlock = true
    if (movesGit(name)) st.dirs = st.otherwise = null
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
    const unknown = (): void => this.unknown(st, args)
    if (args[0].tilde) return this.script(args, st, depth)
    if (!given || args[0].glob || given.startsWith('=')) return unknown()
    // A program given by its path is one of the system's, or a script of somebody's.
    if (given.includes('/') && !BIN_DIRS.test(dirname(given))) return this.script(args, st, depth)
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
      if (/^(?:docker|podman|kubectl|aws)$/.test(name)) {
        // `docker cp`, `aws s3 cp`: to a file here, unless the second one is over there.
        const n = free.findIndex((a, i) => i < 3 && /^(?:cp|sync|mv)$/.test(a.text ?? ''))
        const to = n < 0 ? undefined : free[n + 2]
        if (to && !/^(?:s3:|[\w./-]+:)/.test(to.text ?? '')) this.file(to, st)
      }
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
    if (/^(?:setopt|unsetopt|shopt|unalias|enable)$/.test(name)) return
    if (name === 'alias')
      return rest.some((a) => LOOKS_LIKE_A_WRITE.test((a.text ?? a.raw).replace(/^[^=]*=/, '')))
        ? unclear()
        : undefined
    if (name === 'eval') {
      const text = rest.some((a) => a.text === null) ? null : rest.map((a) => a.text).join(' ')
      return this.code({ ...UNKNOWN, text, raw: rest.map((a) => a.raw).join(' ') }, st, depth)
    }
    if (name === 'trap')
      return /^-/.test(text[0] ?? '') ? undefined : this.code(rest[0], this.copy(st), depth)
    if (name === 'source' || name === '.') {
      // A shell's own set-up (nvm, a Python environment, a .env) changes no files.
      const setUp = /(?:^|\/)(?:nvm\.sh|activate|env|\.env[\w.-]*|\.\w*(?:rc|profile|zshenv))["']?$/
      return !rest.length || setUp.test(rest[0].text ?? rest[0].raw)
        ? undefined
        : this.script(rest, st, depth)
    }
    if (NAMING.has(name)) {
      for (const a of rest) {
        const m = /^([A-Za-z_]\w*)(?:=([\s\S]*))?$/.exec(a.text ?? /^\w+/.exec(a.raw)?.[0] ?? '')
        if (!m || (name === 'export' && a.text !== null && m[2] === undefined)) continue
        this.assign(m[1], name === 'export' && a.text !== null ? m[2] : null, st, holds)
      }
      return
    }

    // Programs that run another.
    if (/^(?:nohup|exec|builtin|noglob|command|caffeinate|time|stdbuf|arch)$/.test(name)) {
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
          return unknown()
      }
      if (name.endsWith('timeout')) n++
      for (let m; name === 'env' && (m = /^(\w+)=(.*)$/s.exec(text[n] ?? '')); n++)
        if (movesGit(m[1])) st = { ...this.copy(st), dirs: null }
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
      const filled = rest
        .slice(n)
        .map((a) => (mark && a.text?.includes(mark) ? { ...a, text: null } : a))
      return again([...filled, UNKNOWN])
    }
    if (SHELLS.has(name)) return this.shell(args, st, depth, stdin)
    if (/^(?:python[\d.]*|node|perl|ruby)$/.test(name))
      return this.interpreter(name, args, st, depth, stdin, again)

    if (name === 'git') return this.git(args, st)
    if (/^(?:npm|pnpm|yarn|bun|npx|bunx|pnpx)$/.test(name))
      return this.packages(name, args, st, again)
    if (CHECKERS.has(name)) {
      const looks = has(/^--(?:check|diff|help|version)$/) && !has(/^--(?:write|fix)/)
      if (!looks && (has(CHECKER_WRITES) || (name === 'prettier' && has(/^-w$/)))) return unclear()
      return /^(?:jest|pytest)$/.test(name) ? undefined : this.outputs(args, st)
    }
    if (FORMATTERS.has(name)) {
      if (has(ONLY_LOOKS)) return
      if (/^(?:gofmt|clang-format|autopep8)$/.test(name) && !has(/^(?:-w|-i|--in-place)$/)) return
      return name === 'rubocop' && !has(/^(?:-[aAx]|--auto.*)$/) ? undefined : unclear()
    }
    // Builds go to their own output folder, as before: a copy of the repo would only make them cold.
    if (name === 'xcodebuild') return
    if (name === 'xcrun') {
      if (text[0] !== 'simctl') return again(rest)
      // simctl io <device> <what> <file>
      return text[1] === 'io' && free.length > 4 ? this.file(free[free.length - 1], st) : undefined
    }
    if (name === 'gh' || name === 'glab') {
      const local = /^(?:checkout|co|clone|sync|fork|download|develop|merge|extension|alias)$/
      return free.slice(0, 2).some((a) => local.test(a.text ?? '')) ? unclear() : undefined
    }

    if (WRITERS.has(name)) {
      if (/^ch(?:mod|own|grp|flags)$/.test(name)) return this.modes(rest, st)
      // Removing or moving a link leaves what it points at, unless the path goes on past it.
      free.forEach((a, i) => {
        const gone = name === 'mv' ? i < free.length - 1 : /^(?:rm|unlink)$/.test(name)
        this.file(a, st, gone && !/(?:^|\/)\.{0,2}$/.test(a.text ?? ''))
      })
      return
    }
    if (/^(?:cp|install|ditto|rsync|ln)$/.test(name)) return this.copies(name, args, free, st)
    // The last thing named is what they make; zip names it first.
    if (/^(?:ffmpeg|magick|convert)$/.test(name) && free.length > 1)
      return this.file(free[free.length - 1], st)
    if (name === 'zip') return free.length ? this.file(free[0], st) : undefined
    if (name === 'split' || name === 'csplit') {
      const valued = name === 'split' ? /^-[abClnp]$/ : /^-[fnbk]$/
      const named = free.filter((a) => !valued.test(rest[rest.indexOf(a) - 1]?.text ?? ''))
      const prefix = name === 'split' ? named[1] : after(/^-f$/)
      return prefix ? this.file(prefix, st) : this.here(st)
    }
    if (/^(?:n?vim?|gvim)$/.test(name)) {
      const saves = /(?:^\+?|[|\s])(?:w|wa|wq|wqa|x|xa|up|update)!?(?:[\s|]|$)/
      return has(saves) ? unclear() : undefined
    }
    if (/^(?:ed|ex)$/.test(name) || name.startsWith('create-')) return unclear()
    if (/^(?:uv|poetry|bundle|pipenv)$/.test(name) && /^(?:run|exec)$/.test(text[0] ?? ''))
      return again(rest.slice(1))
    if (name === 'scp') {
      const to = free[free.length - 1]
      return to && !/^[\w.@-]+:/.test(to.text ?? '') ? this.file(to, st) : undefined
    }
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
        else if (text[n] === '-f') return
        else if (/^-i/.test(text[n])) return unclear()
      }
      return awkWrites(rest[n]?.text ?? rest[n]?.raw ?? '') ? unclear() : undefined
    }
    if (name === 'sort' || name === 'tree') {
      if (has(/^(?:-[a-zA-Z]*o.+|--output=)/)) return unclear()
      const to = after(/^(?:-[a-zA-Z]*o|--output)$/)
      return to ? this.file(to, st) : undefined
    }
    if (name === 'uniq' || name === 'xxd') return free.length > 1 ? unclear() : undefined
    if (name === 'rg' || name === 'defaults') return
    if (name === 'fd') {
      const n = text.findIndex((x) => /^(?:-[a-zA-Z]*[xX]|--exec(?:-batch)?)$/.test(x))
      return n < 0 ? undefined : again([...rest.slice(n + 1), UNKNOWN])
    }
    if (name === 'plutil') {
      if (!has(/^-(?:convert|insert|replace|remove|create|extract)$/)) return
      const to = after(/^-o$/)
      return to ? this.file(to, st) : unclear()
    }
    if (name === 'sips') {
      if (text.every((x) => !x.startsWith('-') || /^(?:-g|--getProperty)$/.test(x))) return
      const to = after(/^(?:-o|--out)$/)
      return to ? this.file(to, st) : unclear()
    }
    if (name === 'sqlite3') {
      const sql = [...free.slice(1).map((a) => a.text ?? a.raw), ...stdin.map((x) => x ?? '?')]
      // What it is handed through a pipe or a file is at most in the command around it.
      if (!sql.length) sql.push(`select; ${this.whole}`)
      for (const x of sql)
        for (const m of x.matchAll(/\bvacuum\s+into\s+['"]([^'"]+)['"]/gi))
          this.file(known(m[1]), st)
      const other = /writefile|\battach\b|(?:^|\n)\s*\.(?:output|once|backup|save|clone|excel)/i
      if (sql.some((x) => other.test(x))) return unclear()
      const looks =
        /^\s*(?:select|with|explain|values|pragma\s+[\w.()'"]+\s*;?\s*$|\.(?:schema|tables|dump|headers|mode|indexes|dbinfo))/i
      const changes =
        /\b(?:insert\s+(?:or\s+\w+\s+)?into|update\s+\S+\s+set|delete\s+from|create|drop|alter|replace\s+into|vacuum(?!\s+into)|reindex)\b/i
      return sql.every((x) => (looks.test(x) || /^\s*vacuum\s+into/i.test(x)) && !changes.test(x))
        ? undefined
        : this.file(free[0], st)
    }
    if (name === 'tar') return this.tar(args, st)
    if (name === 'unzip') {
      if (/^-[lptvZ]+$/.test(text[0] ?? '')) return
      const to = after(/^-d$/)
      return to ? this.file(to, st) : this.here(st)
    }
    if (name === 'gzip' || name === 'gunzip') {
      if (!has(/^-[a-z]*[clt]/)) for (const a of free) this.file(a, st)
      return
    }
    if (name === 'curl') return this.curl(args, st)
    if (name === 'wget') {
      const to = after(/^-[a-zA-Z]*O$/) ?? after(/^-P$/)
      return to ? this.file(to, st) : unclear()
    }
    unknown()
  }

  /** `bash -c '…'`, or a script on its input: followed like the rest. */
  private shell(args: Arg[], st: State, depth: number, stdin: (string | null)[]): void {
    const text = args.slice(1).map((a) => a.text ?? '')
    let n = 0
    while (/^-./.test(text[n] ?? '') && !/^-[a-z]*c$/.test(text[n]))
      n += /^-[a-z]*o$/.test(text[n]) ? 2 : 1
    const flags = text.slice(0, n)
    if (/^--(?:version|help)$/.test(flags[0] ?? '') || flags.includes('-n')) return
    // It does not see this shell's own names.
    const inside: State = { ...this.copy(st), vars: new Map() }
    if (n < text.length) {
      if (/^-[a-z]*c$/.test(text[n])) this.code(args[n + 2], inside, depth)
      else this.script(args.slice(n + 1), st, depth)
    } else if (typeof stdin[0] === 'string' && stdin.length === 1)
      this.run(stdin[0], inside, depth + 1)
    // What comes through a pipe is a script nobody has seen.
    else this.unclear(st, [...args, UNKNOWN])
  }

  private interpreter(
    name: string,
    args: Arg[],
    st: State,
    depth: number,
    stdin: (string | null)[],
    again: (a: Arg[]) => void
  ): void {
    const rest = args.slice(1)
    const text = rest.map((a) => a.text ?? '')
    const lang: Lang = name.startsWith('python') ? 'python' : name === 'node' ? 'node' : 'other'
    if (lang === 'node' && /^(?:--check|-c)$/.test(text[0] ?? '')) return
    const codeFlag = {
      python: /^-[a-zA-Z]*c$/,
      node: /^(?:-[pe]+|--eval|--print)$/,
      other: /^-[a-zA-Z]*[eE]$/
    }[lang]
    let n = 0
    for (; /^-./.test(text[n] ?? '') && !codeFlag.test(text[n]); n++) {
      if (lang !== 'python' || text[n] !== '-m') continue
      if (text[n + 1] === 'venv') return this.file(rest[n + 2], st)
      return text[n + 1] === 'json.tool' ? undefined : again(rest.slice(n + 1))
    }
    // perl -pi edits the files it is given; the i may also come after the -e program.
    const inPlace = /^-[a-zA-HJ-Z0-9]*i/
    const options = codeFlag.test(text[n] ?? '') ? text : text.slice(0, n)
    if (lang === 'other' && options.some((x) => inPlace.test(x)))
      return this.unclear(st, [...args, UNKNOWN])
    let code: string | null = null
    if (n < rest.length && codeFlag.test(text[n]))
      code = rest[n + 1]?.text ?? rest[n + 1]?.raw ?? ''
    else if (n < rest.length ? text[n] !== '-' : n > 0 && !stdin.length) {
      if (n < rest.length) this.script(rest.slice(n), st, depth)
      return
    } else if (stdin.length) code = stdin[0] ?? this.whole
    // Through a pipe: a program nobody has seen.
    if (code === null || codeWrites(lang, code)) this.unclear(st, [...args, UNKNOWN])
  }

  private modes(rest: Arg[], st: State): void {
    // The first word that is no option is the mode or owner, even one with a dash: `chmod -x file`.
    let mode = rest.some((a) => a.text?.startsWith('--reference'))
    for (const a of rest) {
      if (a.text !== null && /^(?:-[RfhvHLPc]+|--.*)$/.test(a.text)) continue
      if (mode) this.file(a, st)
      mode = true
    }
  }

  private copies(name: string, args: Arg[], free: Arg[], st: State): void {
    const elsewhere =
      /^(?:-t|--target-directory|--remove-source|--log-file|--write-batch|--backup-dir|--temp-dir|--partial-dir)/
    const from = this.writes.length
    const flags = args.flatMap((a) => (a.text?.startsWith('-') ? [a.text] : []))
    if (name === 'rsync') {
      const valued =
        /^(?:--(?:exclude|include|filter|exclude-from|include-from|files-from|rsh|chmod|max-size|min-size)|-[ef])$/
      free = free.filter((a) => !valued.test(args[args.indexOf(a) - 1]?.text ?? ''))
    }
    const to = free[free.length - 1]
    const sources = free.slice(0, -1)
    // `ln -sfn` replaces a link that is there; without the n it writes in what that points at.
    const itself = name === 'ln' && flags.some((x) => /^-\w*[nh]/.test(x))
    const away = name === 'rsync' && /^[\w.@-]+:/.test(to?.text ?? '')
    if (free.length < 2 || args.some((a) => a.text && elsewhere.test(a.text)))
      this.unclear(st, args)
    else if (!away) {
      this.file(to, st, itself)
      // Into a folder it writes the names it brings, and one of those may be a link already.
      for (const f of itself ? [] : sources)
        if (to.text !== null && !to.glob && f.text !== null && !f.glob)
          this.file({ ...to, text: `${to.text}/${basename(f.text)}` }, st)
    }
    const own: [number, number] = [from, this.writes.length]
    if (name === 'ln') this.linking += own[1] - own[0]
    const dests = to && !to.glob && !away ? (this.paths(to, st) ?? []) : []
    if (name === 'ln')
      for (const f of sources) {
        if (f.text === null || f.glob) continue
        const symbolic = flags.some((x) => /^-\w*s|^--symbolic$/.test(x))
        for (const d of dests) {
          // A symbolic link's own text is read from the folder it is in.
          const folder = isDir(d) ? d : dirname(resolve(d))
          const from =
            symbolic && !isAbsolute(f.text) && !f.tilde ? [join(folder, f.text)] : this.paths(f, st)
          for (const p of from ?? []) this.makes(p, d, own, st)
        }
      }
    const kept = away ? 'none' : linksKept(name, flags)
    if (kept === 'none') return
    for (const f of sources) {
      if (!this.linksIn(f, st, kept)) this.unclear(st, [f])
      if (f.glob) continue
      for (const p of this.paths(f, st) ?? [])
        for (const link of linkTargets(kept === 'inside' ? `${p}/` : p))
          for (const d of dests) this.copied(p, link, name, d, own, st)
    }
  }

  /** A link in (or at) a copied source is at the same place in the copy. */
  private copied(
    source: string,
    link: string,
    name: string,
    to: string,
    own: [number, number],
    st: State
  ): void {
    const src = resolve(source)
    const below = resolve(link).slice(src.length)
    // `.` and `api/` copied by ditto or rsync are the folder's content, never the folder.
    const content = name === 'ditto' || basename(src) !== basename(source)
    const places = content ? [resolve(to)] : [resolve(to), join(to, basename(src))]
    for (const at of places) this.made.push({ at: at + below, to: link, own, loop: st.block > 0 })
  }

  /** Something is copied with its links kept; false when what cannot be told. */
  private linksIn(a: Arg, st: State, kept: 'inside' | 'all'): boolean {
    const at = this.paths(a, st)
    for (const p of at ?? []) {
      if (!a.glob) {
        this.add({ links: kept === 'inside' ? `${p}/` : p }, st)
        continue
      }
      const parts = p.split('/')
      const n = parts.findIndex((x) => /[*?[{]/.test(x))
      const base = parts.slice(0, n).join('/') || '/'
      try {
        for (const e of readdirSync(base))
          if (fits(parts[n], e))
            this.add({ links: [join(base, e), ...parts.slice(n + 1)].join('/') }, st)
      } catch {
        // nothing there to copy
      }
    }
    return at !== null
  }

  private sed(args: Arg[], st: State): void {
    const rest = args.slice(1)
    const scripts: string[] = []
    const files: Arg[] = []
    let inPlace = false
    let wantsScript = !rest.some((a) =>
      /^(?:-[nErsulz]*[ef]|--expression|--file)/.test(a.text ?? '')
    )
    for (let n = 0; n < rest.length; n++) {
      const x = rest[n].text
      if (x === '') continue
      if (x === null || !/^-./.test(x)) {
        if (wantsScript) scripts.push(x ?? rest[n].raw)
        else files.push(rest[n])
        wantsScript = false
      } else if (/^(?:-[nErsulz]*e|--expression)$/.test(x)) {
        n++
        scripts.push(rest[n]?.text ?? rest[n]?.raw ?? '')
      } else if (/^(?:-[nErsulz]*f|--file)$/.test(x)) n++
      else if (/^(?:-[nErsulz]*i|--in-place)/.test(x)) inPlace = true
      else if (x.startsWith('--expression=')) scripts.push(x.slice(13))
    }
    if (scripts.some(sedWrites) || (inPlace && !files.length)) return this.unclear(st, args)
    if (inPlace) for (const f of files) this.file(f, st)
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
        // An alias may be any command.
        if (/^alias\./.test(args[++n]?.text ?? '')) return this.unclear(at, args)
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
      /^(?:clone|init)$/.test(verb) &&
      !flags.some((x) => /^(?:-c|--(?:separate-git-dir|template|config))/.test(x))
    ) {
      const valued = /^(?:-[bojub]|--(?:depth|branch|origin|jobs|filter|initial-branch|reference))$/
      const named = rest.filter(
        (a, i) => !a.text?.startsWith('-') && !valued.test(text[i - 1] ?? '')
      )
      const to = named[verb === 'clone' ? 1 : 0]
      if (to) return this.file(to, at)
    }
    // These also write where they are told to, which may be another repo.
    if (
      (verb === 'worktree' && /^(?:add|move)$/.test(sub)) ||
      (verb === 'bundle' && sub === 'create') ||
      /^(?:format-patch|checkout-index)$/.test(verb)
    )
      for (const a of rest) {
        const to = a.text?.startsWith('-') ? known(/^-[\w-]+=(.*)$/.exec(a.text)?.[1] ?? '') : a
        if (to.text === null || to.text.includes('/')) this.file(to, at)
      }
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
      if (sub < 0 && /^(?:--filter|-F|-w|--workspace)$/.test(x)) {
        rest.push(args[n], args[++n] ?? UNKNOWN)
        continue
      }
      if (sub < 0 && !x.startsWith('-')) sub = rest.length
      rest.push(args[n])
    }
    const text = rest.map((a) => a.text ?? '')
    const unclear = (): void => this.unclear(at, args)
    // yarn alone installs.
    if (sub < 0) return name === 'yarn' && !rest.length ? unclear() : undefined
    if (name === 'yarn' && text[sub] === 'workspace') sub += 2
    if (typeof rest[sub]?.text !== 'string') return this.unknown(at, args)
    if (runner || /^(?:exec|x|dlx)$/.test(text[sub])) {
      if (at !== st) return this.unknown(at, args)
      const run = rest.slice(runner ? sub : sub + 1)
      return again(run[0]?.text === '--' ? run.slice(1) : run)
    }
    if (text.some((x) => ONLY_LOOKS.test(x))) return
    const installs =
      /^(?:install|i|ci|add|remove|rm|uninstall|un|update|up|upgrade|dedupe|prune|link|unlink|init|create|pack|version|patch|rebuild|import)$/
    const script = /^(?:run|run-script)$/.test(text[sub]) ? (text[sub + 1] ?? '') : text[sub]
    if (
      text.some((x) => /^-u$|^--(?:fix|write|update)/.test(x)) ||
      installs.test(text[sub]) ||
      (text[sub] === 'audit' ? text.includes('fix') : namedToWrite(script))
    )
      return unclear()
    this.outputs(args, at)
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
    let follows = false
    const from: Arg[] = []
    for (let n = 0; n < rest.length; n++) {
      const x = rest[n].text
      if (x === null) {
        if (n === 0) return this.unclear(st, args)
        from.push(rest[n])
      } else if (/^--(?:strip-components|exclude)(?:=|$)/.test(x)) {
        if (!x.includes('=')) n++
      } else if (x === '--dereference') follows = true
      else if (/^--no-/.test(x)) continue
      else if (x.startsWith('--')) return this.unclear(st, args)
      else if (n > 0 && !x.startsWith('-')) {
        const below = dir && !x.startsWith('/')
        from.push(
          below
            ? {
                ...rest[n],
                tilde: dir!.tilde,
                text: dir!.text === null ? null : `${dir!.text}/${x}`
              }
            : rest[n]
        )
      } else {
        const letters = x.replace(/^-/, '')
        if (!/^[xctvzjJkmpfCOhLP]+$/.test(letters)) return this.unclear(st, args)
        for (const c of letters) {
          if (c === 'f') file = rest[++n] ?? UNKNOWN
          else if (c === 'C') dir = rest[++n] ?? UNKNOWN
          else if (c === 'O') mode = 't'
          else if (/[hL]/.test(c)) follows = true
          else if (/[xct]/.test(c)) mode ||= c
        }
      }
    }
    if (mode === 't') return
    if (mode === 'c') {
      if (file) this.file(file, st)
      if (!follows) for (const f of from) this.linksIn(f, st, 'all')
      return
    }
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

/** A name that points git at another folder than the one it runs in. */
const movesGit = (name: string): boolean => /^GIT_(?:DIR|WORK_TREE|INDEX_FILE)$/.test(name)

/** The text of a shell script; null when it is not one, or too long to be a small one. */
function shellScript(path: string): string | null {
  try {
    if (/^(?:gradlew|mvnw)$/.test(basename(path)) || path.includes('/node_modules/')) return null
    const st = statSync(path)
    if (!st.isFile() || st.size > MAX_LENGTH) return null
    const text = readFileSync(path, 'utf8')
    return /^#!.*\b(?:ba|z|da|k)?sh\b/.test(text) || /\.(?:ba|z)?sh$/.test(path) ? text : null
  } catch {
    return null
  }
}

/** How a copy with these options treats links; measured on macOS with its own tools. */
function linksKept(name: string, flags: string[]): 'none' | 'inside' | 'all' {
  const letters = flags.flatMap((x) => (/^-\w/.test(x) ? x.slice(1).split('') : []))
  const has = (c: string): boolean => letters.includes(c)
  if (name === 'ditto') return 'inside'
  if (name === 'rsync')
    return (has('a') || has('l') || flags.some((x) => /^--(?:archive|links)$/.test(x))) &&
      !has('L') &&
      !flags.includes('--copy-links')
      ? 'all'
      : 'none'
  // The last of these three wins; -r follows links on a Mac and keeps them elsewhere.
  const says = letters.filter((c) => 'LPH'.includes(c)).pop()
  if (name !== 'cp' || says === 'L' || flags.includes('--dereference')) return 'none'
  const keeps =
    has('R') ||
    has('a') ||
    has('d') ||
    has('P') ||
    (has('r') && process.platform !== 'darwin') ||
    flags.some((x) => /^--(?:archive|recursive|no-dereference)$/.test(x))
  return !keeps ? 'none' : says === 'H' ? 'inside' : 'all'
}

/** The whole command, unclear: where it runs (the folder a leading `cd` goes to) and all it names. */
function anywhere(command: string, cwd: string): Write {
  const m = /^\s*cd\s+("[^"$`]+"|'[^']+'|[^\s;&|$`"']+)\s*(?:&&|;|\n)/.exec(command)
  return { text: command, dirs: [m ? resolve(cwd, m[1].replace(/^["']|["']$/g, '')) : cwd] }
}

/** Where this command writes, as far as its text shows. */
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
    return [...follow.result(), ...follow.through()]
  } catch {
    // Not followed to the end: what it looks like decides.
    return LOOKS_LIKE_A_WRITE.test(command)
      ? [...follow.writes, ...follow.through(), anywhere(command, cwd)]
      : [...follow.writes, ...follow.through()]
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

/** What the links in a copied file or folder point at (`links` of a Write), three folders deep. */
export function linkTargets(source: string): string[] {
  const out: string[] = []
  let left = 5000
  const top = resolve(source)
  const look = (at: string, depth: number): void => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (left-- <= 0) return
      const p = join(at, e.name)
      if (e.isSymbolicLink()) {
        const to = readlinkSync(p)
        // One that points at something else in the same copy points into the copy afterwards.
        const inside = !isAbsolute(to) && resolve(at, to).startsWith(top + sep)
        if (!inside) out.push(p)
      } else if (e.isDirectory() && depth < 3 && !/^(?:node_modules|\.git)$/.test(e.name)) {
        try {
          look(p, depth + 1)
        } catch {
          // not ours to read
        }
      }
    }
  }
  try {
    if (!/\/\.?$/.test(source) && lstatSync(source).isSymbolicLink()) return [source]
    if (statSync(source).isDirectory()) look(source, 0)
  } catch {
    // nothing there to copy
  }
  return out
}

/** Scratch space: a file here belongs to no checkout, unless a link leads into one. */
export function isScratch(path: string): boolean {
  const roots = ['/tmp', tmpdir()].filter((r) => existsSync(r)).flatMap(placesOf)
  return placesOf(path).every((p) => roots.some((r) => p === r || p.startsWith(r + sep)))
}
