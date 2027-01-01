/**
 * What an open approval is about, in words a person can decide on before pressing Approve.
 * Pure: used by the Conductor's cards, the banner in Main, the compact column, the opened agent
 * and (through `conductor.get`) the phone. The input is the gate's preview (`toolPreview` in
 * main/guardrail.ts): a shell script as is, `Edit <path>`, `Write <path>`, `<tool>: <arg>`, …
 */

import { WATCH_CARD_LINE } from './watch-message'

export interface ApprovalWords {
  /** One plain line, starting "Wants to": "Wants to run: git status", "Wants to edit app/src/Foo.tsx". */
  line: string
  /** The full text behind it (the whole script, the path, the mail), for the monospace block. */
  command?: string
  /** Why it needs a careful look ("deletes recursively", "force push"…), when it does. */
  risk?: string
  /** The line says where something is sent: shown in full, never cut to one row. */
  whole?: true
}

const SHORT = 64

/** A single line no longer than `max`, cut with an ellipsis. */
export function clip(s: string, max = SHORT): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

/**
 * What to add to a command cut by `clip`: its "…" alone is enough only for plain words, options and paths.
 * A quote, a `$` or an operator out of sight is said.
 */
function unread(s: string, max = SHORT): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max && !/^[\w./:=, -]*$/.test(t.slice(clip(s, max).length - 1)) ? ' and more to read' : ''
}

/** A path as a person reads it: relative to the project when inside it, else its last parts. */
export function shortPath(p: string, root?: string): string {
  let path = p.trim().replace(/^["']|["']$/g, '')
  const r = root?.replace(/\/+$/, '')
  if (r && (path === r || path.startsWith(r + '/'))) return path.slice(r.length + 1) || '.'
  // A worktree of ours: what follows the copy's folder is the repo-relative path.
  const wt = /\/\.worktrees\/[^/]+\/(.+)$/.exec(path)
  if (wt) path = wt[1]
  else if (path.startsWith('/')) {
    const home = /^\/Users\/[^/]+\/(.*)$/.exec(path)
    const rest = (home ? home[1] : path.slice(1)).split('/')
    path =
      (home ? '~/' : '/') + (rest.length > 3 ? '…/' + rest.slice(-3).join('/') : rest.join('/'))
  }
  return path
}

const TEMP =
  /^(\/tmp|\/private\/tmp|\/var\/folders|\/private\/var\/folders|\/dev\/(null|stdout|stderr))(\/|$)/

/** True when an absolute path is outside the project (and not a temporary or device path). */
function outside(path: string, root?: string): boolean {
  if (!root || !path.startsWith('/')) return false
  const r = root.replace(/\/+$/, '')
  if (path === r || path.startsWith(r + '/')) return false
  return !TEMP.test(path)
}

// --- Shell ------------------------------------------------------------------------------------
//
// The title may leave a part out only when it is certain what that part does. So a script is read by
// `readPlain`, which knows one small, plain form of shell and gives up on everything else: an escape, an
// operator glued to a quote, an unusual heredoc, `if`, a function, `${…}`. Given up, the title shows how the
// script starts and says that there is more to read (`describeShell`), and the warnings look at all of its text.
// Do not teach it more shell to make a title nicer: what it does not know is safe, what it gets wrong hides a
// command (review of 2027-01-01: `echo \>& rm -rf ~/x; ls` was titled "ls").

/** One word. `raw`: as written. `text`: without its quotes. `runs`: it holds a `$( )`. */
interface Word {
  raw: string
  text: string
  runs: boolean
}
interface Cmd {
  raw: string
  words: Word[]
  /** It reads or writes a file by `<` or `>` (not `2>&1`, `>/dev/null`). */
  files: boolean
  /** It is fed by the one before it. */
  piped: boolean
  /** The text given to it by `<<'EOF'`. */
  doc?: string
}

const CUT = /\n… \d+ more characters are not shown here\.$/
/** Any character that does not show as itself, and every space but the plain one. */
const ODD = /[^\P{C}\t\n]|[^\P{Z} ]/u
const RESERVED =
  /^(if|then|elif|else|fi|for|foreach|while|until|repeat|do|done|case|esac|select|function|coproc|in|nocorrect|noglob|\[\[|!|-|[{}].*)$/
const HARMLESS = /(?:\d?>&\d|&>[ ]?\/dev\/null|\d?>>?[ ]?\/dev\/null|<[ ]?\/dev\/null)(?=[ \t\n;)]|$)/y
const HEREDOC = /<<(['"]?)([A-Za-z_]\w*)\1(?=[ \t\n]|$)/y
const FILE = /(?:\d?>>?|<)[ ]?(?=[\w./~$"'])/y
const NAME = /\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\}|[0-9@*#?$!])/y
const SUBST = /\$\([\w./~ :=@%+,-]+\)/y
/** In "…" a `$` before these is only a dollar sign. */
const DOLLAR = /\$(?=[" .,;)])/y

/** The commands of a script in the plain form, in order; null as soon as one character is not in it. */
function readPlain(src: string): Cmd[] | null {
  if (ODD.test(src) || CUT.test(src)) return null
  const out: Cmd[] = []
  const groups: string[] = []
  let i = 0
  let cmd: (Cmd & { from: number; to: number }) | null = null
  let doc: { cmd: Cmd; end: string; plain: boolean } | null = null
  let piped = false
  // `&&` or a pipe still needs its next command; a group was just closed.
  let needs = false
  let closed = false
  const at = (re: RegExp): RegExpExecArray | null => {
    re.lastIndex = i
    return re.exec(src)
  }
  const gap = (n: number): boolean => n < 0 || n >= src.length || /\s/.test(src[n])
  const end = (): void => {
    if (cmd) {
      cmd.raw = src.slice(cmd.from, cmd.to).replace(/[ \t]\\\n[ \t]*/g, ' ')
      out.push({ raw: cmd.raw, words: cmd.words, files: cmd.files, piped: cmd.piped })
      if (doc?.cmd === cmd) doc.cmd = out[out.length - 1]
    }
    cmd = null
  }
  const word = (): Word | null => {
    const from = i
    const text: string[] = []
    let runs = false
    const dollar = (quoted: boolean): boolean => {
      const sub = at(SUBST)
      const m = sub ?? at(NAME) ?? (quoted ? at(DOLLAR) : null)
      // `$name[…]`: zsh reads what is in the brackets.
      if (!m || (!sub && src[i + m[0].length] === '[')) return false
      if (sub) runs = true
      text.push(m[0])
      i += m[0].length
      return true
    }
    while (i < src.length && !/[ \t\n;&|()<>]/.test(src[i])) {
      const c = src[i]
      if (c === "'") {
        const to = src.indexOf("'", i + 1)
        if (to < 0) return null
        text.push(src.slice(i + 1, to))
        i = to + 1
      } else if (c === '"') {
        i++
        while (src[i] !== '"') {
          const d = src[i]
          if (d === undefined || d === '`') return null
          if (d === '$') {
            if (!dollar(true)) return null
          } else if (d === '\\') {
            const e = src[i + 1]
            if (e === undefined || e === '\n') return null
            text.push(/["$`\\]/.test(e) ? e : d + e)
            i += 2
          } else {
            text.push(d)
            i++
          }
        }
        i++
      } else if (c === '$') {
        if (!dollar(false)) return null
      } else if (c === '\\' || c === '`' || (c === '=' && i === from)) return null
      else {
        text.push(c)
        i++
      }
      // A quote glued to an operator: `"a"&&b`, `'a'>b`.
      if ((c === "'" || c === '"') && /[&|<>(]/.test(src[i] ?? '')) return null
    }
    if (/[(<>]/.test(src[i] ?? '')) return null
    return { raw: src.slice(from, i), text: text.join(''), runs }
  }

  while (i < src.length) {
    const c = src[i]
    if (c === ' ' || c === '\t') {
      i++
      continue
    }
    if (c === '\\' && src[i + 1] === '\n' && i > 0 && /[ \t]/.test(src[i - 1])) {
      i += 2
      continue
    }
    if (c === '#') {
      if (!gap(i - 1)) return null
      const to = src.indexOf('\n', i)
      const stop = to < 0 ? src.length : to
      if (src[stop - 1] === '\\') return null
      i = stop
      continue
    }
    if (c === '\n') {
      if (cmd || closed) needs = false
      if (!needs && (cmd || closed)) piped = false
      end()
      closed = false
      i++
      if (doc) {
        // Its text goes up to a line that is the closing word and nothing else.
        const body: string[] = []
        for (;;) {
          if (i >= src.length) return null
          const to = src.indexOf('\n', i)
          const line = src.slice(i, to < 0 ? src.length : to)
          i = to < 0 ? src.length : to + 1
          if (line === doc.end) break
          body.push(line)
        }
        const text = body.join('\n')
        // Without quotes around the word the shell still reads the text.
        if (!doc.plain && /[\\`]|\$[^\w\s]/.test(text)) return null
        doc.cmd.doc = text
        doc = null
      }
      continue
    }
    if (c === ';' || c === '&' || c === '|') {
      if (!cmd && !closed) return null
      const two = src.slice(i, i + 2)
      const both = two === '&&' || two === '||'
      if (!both && /[;&|]/.test(src[i + 1] ?? '')) return null
      if (both && /[;&|]/.test(src[i + 2] ?? '')) return null
      // One in the background: only standing free, never beside a redirect.
      if (c === '&' && !both && !(gap(i - 1) && gap(i + 1))) return null
      if (c === '|' && !both && closed) return null
      end()
      closed = false
      needs = both || c === '|'
      piped = c === '|' && !both
      i += both ? 2 : 1
      continue
    }
    if (c === ')' || (c === '}' && !cmd && /[\s;]/.test(src[i + 1] ?? ' '))) {
      if ((!cmd && !closed && needs) || doc || groups.pop() !== c) return null
      end()
      closed = true
      needs = false
      i++
      continue
    }
    if (closed) return null
    if (!cmd && (c === '(' || (c === '{' && gap(i + 1)))) {
      if (piped || src[i + 1] === '(') return null
      groups.push(c === '(' ? ')' : '}')
      needs = false
      i++
      continue
    }
    if (c === '(') return null
    if (cmd && gap(i - 1)) {
      const quiet = at(HARMLESS)
      if (quiet) {
        i += quiet[0].length
        cmd.to = i
        continue
      }
      const here = at(HEREDOC)
      if (here) {
        if (doc || groups.length) return null
        doc = { cmd, end: here[2], plain: here[1] !== '' }
        i += here[0].length
        cmd.to = i
        continue
      }
      const file = at(FILE)
      if (file) {
        i += file[0].length
        if (!word()) return null
        cmd.files = true
        cmd.to = i
        continue
      }
    }
    if (c === '<' || c === '>') return null
    // `\. nvm.sh`: the dot itself, whatever an alias says.
    const dot = !cmd && src.startsWith('\\. ', i)
    const from = i
    const w: Word | null = dot ? { raw: '\\.', text: '.', runs: false } : word()
    if (dot) i += 2
    if (!w) return null
    if (!cmd) {
      if (RESERVED.test(w.raw)) return null
      cmd = { raw: '', words: [], files: false, piped, from, to: i }
      needs = false
      piped = false
    }
    cmd.words.push(w)
    cmd.to = i
  }
  if (doc || groups.length || (needs && !cmd)) return null
  end()
  return out
}

/** `FOO=1 BAR=2 cmd …` → `cmd …`; `sudo cmd` → `cmd`. Only for the warning. */
function core(cmd: string): string {
  let c = cmd.trim()
  for (;;) {
    const env = /^[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|\S*)\s+/.exec(c)
    if (env) {
      c = c.slice(env[0].length)
      continue
    }
    const pre = /^(sudo(\s+-\S+)*|env|nohup|time|command|exec|caffeinate(\s+-\S+)*)\s+/.exec(c)
    if (pre) {
      c = c.slice(pre[0].length)
      continue
    }
    return c
  }
}

/** Words of a command (quotes kept off), good enough for reading flags and arguments. */
function words(cmd: string): string[] {
  const out: string[] = []
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(cmd))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

const plainWords = (c: Cmd): string => c.words.map((w) => w.raw).join(' ')
/** The name of a command, '' when it is not written plainly. */
const verbOf = (c: Cmd): string => (c.words[0]?.raw === c.words[0]?.text ? c.words[0].text : '')
/** More happens in it than its words say: something else runs, or a file is read or written. */
const doesMore = (c: Cmd): boolean => c.files || c.words.some((w) => w.runs)

/** A shell's own usual start, word for word: its own nvm, its own profile, Homebrew's paths. */
const STARTS = [
  /^export NVM_DIR="?(\$HOME|\$\{HOME\}|~)\/\.nvm"?$/,
  /^\[ -s "?(\$NVM_DIR|\$HOME\/\.nvm|~\/\.nvm)\/nvm\.sh"? \]$/,
  /^(source|\\?\.) "?(\$NVM_DIR|(\$HOME|~)\/\.nvm)\/nvm\.sh"?( --no-use)?$/,
  /^(source|\.) "?(\$HOME|~)\/\.(bashrc|zshrc|zprofile|profile|bash_profile)"?$/,
  /^eval "\$\((\/opt\/homebrew\/bin\/|\/usr\/local\/bin\/)?brew shellenv\)"$/,
  /^(nvm|fnm) use( [\w./-]+)?( --silent)?$/
]

/** Passed over without a word: nothing but these, in just this form. `first`: nothing that is named came before. */
function isQuiet(c: Cmd, first: boolean): boolean {
  if (c.files || c.doc !== undefined) return false
  // After another command `$NVM_DIR` may be a different one.
  if (first && STARTS.some((re) => re.test(plainWords(c)))) return true
  const args = c.words.slice(1).map((w) => w.text)
  if (doesMore(c)) return false
  switch (verbOf(c)) {
    case 'cd':
      return args.length <= 1
    case 'echo':
      return true
    case 'printf':
      // A number format (`%d`) reads its argument as a sum, which can run a command; `%n` sets a name.
      return args.length > 0 && /^(?!-)([^%$]|%[sbq%])*$/.test(args[0])
    case 'set':
      return args.length > 0 && args.every((a) => /^([-+][a-zA-Z]+|pipefail|errexit|nounset)$/.test(a))
    case 'sleep':
      return args.length === 1 && /^[\d.]+[smh]?$/.test(args[0])
    case 'true':
    case 'pwd':
    case 'wait':
    case 'clear':
    case ':':
      return args.length === 0
    case 'date':
      return args.every((a) => a.startsWith('+') || a === '-u')
    case 'which':
      return args.every((a) => /^[\w.-]+$/.test(a))
    default:
      return false
  }
}

/** It changes what the commands after it do: counted ("and 1 more"), and the name only when nothing else is there. */
const PREPARES =
  /^(export|declare|typeset|local|readonly|unset|shopt|umask|ulimit|set|(nvm|fnm|volta|pyenv|rbenv|asdf|corepack) (use|shell|local|enable|activate|install)|conda activate|(source|\.) \S*bin\/activate)( |$)/
const ASSIGNS = /^[A-Za-z_]\w*\+?=/
const prepares = (c: Cmd): boolean =>
  !doesMore(c) && (PREPARES.test(plainWords(c)) || c.words.every((w) => ASSIGNS.test(w.raw)))

/** The end of a pipe that only picks from what it is given: `| tail -20`. It names no file, in just these forms. */
const FILTERS: Record<string, { flags: RegExp; args: RegExp; max: number }> = {
  head: { flags: /^-(\d+|[nc]\d*)$/, args: /^\d+$/, max: 1 },
  tail: { flags: /^-(\d+|[nc]\d*)$/, args: /^\+?\d+$/, max: 1 },
  wc: { flags: /^-[lwcm]+$/, args: /^$/, max: 0 },
  cat: { flags: /^-[nbsv]+$/, args: /^$/, max: 0 },
  nl: { flags: /^-ba$/, args: /^$/, max: 0 },
  tr: { flags: /^-[dsc]+$/, args: /./, max: 2 },
  cut: { flags: /^-([dfc]\S*)$/, args: /^([\d,-]+|\W)$/, max: 2 },
  sort: { flags: /^-([bdfghinrRuVsM]+|k[\d,.nr]*|t\W?)$/, args: /^([\d,.nr]+|\W)$/, max: 2 },
  uniq: { flags: /^-[cdiu]+$/, args: /^$/, max: 0 },
  sed: { flags: /^-n$/, args: /^[\d,$]+p$/, max: 1 },
  jq: { flags: /^-[rcesMS]+$/, args: /./, max: 1 }
}
function isFilter(c: Cmd): boolean {
  if (doesMore(c) || c.doc !== undefined) return false
  const verb = verbOf(c)
  const args = c.words.slice(1).map((w) => w.text)
  if (/^[ef]?grep$/.test(verb)) {
    // One pattern and no file: `grep -A 3 -E "a|b"`.
    const rest = args.filter((a, n) => !(/^-[ABCm]$/.test(args[n - 1] ?? '') && /^\d+$/.test(a)))
    const flags = rest.filter((a) => a.startsWith('-'))
    return (
      flags.every((a) => /^(-[EFPabchilnovwxqsABCm]*\d*|--color(=\w+)?|--line-buffered)$/.test(a)) &&
      rest.length - flags.length === 1
    )
  }
  const known = Object.hasOwn(FILTERS, verb) ? FILTERS[verb] : undefined
  if (!known) return false
  const rest = args.filter((a) => !known.flags.test(a))
  return rest.length <= known.max && rest.every((a) => known.args.test(a) && !/^-./.test(a))
}

const LANG: Record<string, string> = {
  python: 'Python',
  python3: 'Python',
  node: 'Node',
  bun: 'Bun',
  deno: 'Deno',
  ruby: 'Ruby',
  perl: 'Perl',
  php: 'PHP',
  osascript: 'AppleScript',
  bash: 'shell',
  sh: 'shell',
  zsh: 'shell'
}

/** "Python" when a command does nothing but run the code given in it (heredoc, `-c`, `-e`). */
function interpreter(c: Cmd): string | undefined {
  // Only the Mac's own: `./python3` may be anything.
  const base = verbOf(c).replace(/^(\/usr\/bin|\/bin|\/opt\/homebrew\/bin|\/usr\/local\/bin)\/(?=[^/]+$)/, '')
  const lang = LANG[base] ?? LANG[base.replace(/[\d.]+$/, '')]
  const args = c.words.slice(1).map((w) => w.text)
  if (!lang || doesMore(c)) return undefined
  if (c.doc !== undefined) return args.every((a) => a === '-') ? lang : undefined
  const given = args.length === 2 && /^(-c|-e|--eval)$/.test(args[0])
  return given ? lang : undefined
}

const FETCH_FLAG = /^(-[sSLfkiIv]+|--(silent|show-error|location|fail|compressed|head|include|insecure))$/
/** Options of curl with a word after them, and which word is harmless. */
const FETCH_WITH: Record<string, RegExp> = {
  '-H': /^[^@]/,
  '-X': /^[A-Z]+$/,
  '-d': /^[^@]/,
  '--data': /^[^@]/,
  '-o': /^\/dev\/null$/,
  '-m': /^\d+$/,
  '--max-time': /^\d+$/,
  '-w': /^(?!@)(?!.*%output)/s
}
/** "fetch https://…", only when every word of it is known: no file, no second address. */
function sayFetch(args: string[]): string | undefined {
  let url = ''
  let send = false
  for (let n = 0; n < args.length; n++) {
    const a = args[n]
    if (FETCH_FLAG.test(a)) continue
    if (Object.hasOwn(FETCH_WITH, a)) {
      const value = args[++n] ?? ''
      // `-H "X: $SECRET"`: what goes out with it is to be seen.
      if (/[$`]/.test(value) || !FETCH_WITH[a].test(value)) return undefined
      if (/^(-d|--data)$/.test(a) || (a === '-X' && !/^(GET|HEAD)$/.test(value))) send = true
      continue
    }
    if (url || !/^https?:\/\/[^{}[\]\s]+$/.test(a)) return undefined
    url = a
  }
  return url ? `Wants to ${send ? 'send to' : 'fetch'} ${clip(url, 52)}${unread(url, 52)}` : undefined
}

/** The plain-language line for one command. What it cannot say in words it shows as it is. `admin`: the tag says sudo. */
function sayCommand(c: Cmd, admin: boolean, root?: string): string {
  let w = c.words
  let raw = c.raw
  // Words that only run the next one, and only when a plain word follows.
  while (
    w.length > 1 &&
    /^(nohup|time|command|exec|env|caffeinate|sudo)$/.test(w[0].raw) &&
    (admin || w[0].raw !== 'sudo') &&
    /^[\w./~]/.test(w[1].raw) &&
    !ASSIGNS.test(w[1].raw)
  ) {
    raw = raw.slice(w[0].raw.length).trim()
    w = w.slice(1)
  }
  const one: Cmd = { ...c, words: w, raw }
  const asItIs = `Wants to run: ${clip(raw)}${unread(raw)}`
  const lang = interpreter(one)
  if (lang) return `Wants to run a ${lang} script`
  if (doesMore(one) || one.doc !== undefined) return asItIs
  const verb = verbOf(one)
  const args = w.slice(1).map((x) => x.text)
  const rm = verb === 'git' && args[0] === 'rm' ? args.slice(1) : /^(rm|trash|rmdir)$/.test(verb) ? args : null
  if (rm) {
    const stop = rm.indexOf('--')
    const flags = (stop < 0 ? rm : rm.slice(0, stop)).filter((x) => x.startsWith('-'))
    const files = rm.filter((x, n) => (stop >= 0 && n > stop) || !x.startsWith('-'))
    const recursive = flags.some((x) => /^-[a-zA-Z]*[rR]/.test(x) || x === '--recursive')
    if (files.length === 1) {
      const path = shortPath(files[0], root)
      return `Wants to remove ${clip(path, 100)}${recursive ? ' and everything in it' : ''}${unread(path, 100)}`
    }
    if (files.length > 1) {
      const dirs = new Set(files.map((a) => (a.includes('/') ? a.slice(0, a.lastIndexOf('/')) : '.')))
      const where = dirs.size === 1 ? [...dirs][0] : ''
      const n = `${files.length} ${recursive ? 'items' : 'files'}`
      return where && where !== '.'
        ? `Wants to remove ${n} in ${clip(shortPath(where, root), 100)}${unread(shortPath(where, root), 100)}`
        : `Wants to remove ${n}`
    }
  }
  if (verb === 'open' && args.length === 1 && /^https?:\/\//.test(args[0]))
    return `Wants to open ${clip(args[0], 56)}${unread(args[0], 56)}`
  return (verb === 'curl' && sayFetch(args)) || asItIs
}

/** The warnings, the most serious first: with several, the card shows the first of these. */
const RISKS = [
  'changes the disk',
  'deletes recursively',
  'deletes data',
  'changes infrastructure',
  'changes a cluster',
  'force push',
  'runs as administrator',
  'hard reset',
  'deletes untracked files',
  'publishes',
  'discards changes',
  'deletes a branch',
  'deletes a tag',
  'changes what runs on this Mac',
  'writes outside the project',
  'changes the owner',
  'changes permissions recursively',
  'pushes'
]
const worst = (found: (string | undefined)[]): string | undefined =>
  RISKS.find((r) => found.includes(r)) ?? found.find(Boolean)

/** Words that can start something worth a warning (`riskOf`), wherever they stand. */
const CAREFUL =
  /(?<![\w.-])(?:sudo|rm|git|npm|pnpm|yarn|gh|vercel|netlify|firebase|fly|flyctl|wrangler|heroku|eas|docker|kubectl|terraform|fastlane|xcrun|cargo|twine|gem|pod|make|dd|mkfs\S*|diskutil|shred|chown|chmod|launchctl|crontab|tee|cp|mv|ln|rsync)(?=\s)/g

/**
 * Every warning in a text that was not read for certain: in heredocs, quotes and comments too. One too many is
 * better than one missing.
 */
function risksIn(text: string, root?: string): (string | undefined)[] {
  const joined = text.replace(/\\\r?\n/g, ' ')
  const found = new Set<string | undefined>()
  // As it is, with quotes and escapes gone (`r\m "-rf"`), and with what is in quotes on its own.
  for (const t of new Set([joined, joined.replace(/["'\\]/g, ''), joined.replace(/["'\\]/g, '\n')]))
    for (const piece of t.split(/[\n;|&(){}`]+/)) {
      found.add(riskOf(piece, root))
      let first = true
      for (const m of piece.matchAll(CAREFUL)) {
        found.add(riskOf(piece.slice(m.index, first ? undefined : m.index + 2000), root))
        first = false
      }
    }
  return [...found]
}
/** They run what their words say: looked at like a text of its own. */
const RUNS =
  /^(xargs|find|env|nohup|time|command|exec|caffeinate|trap|alias|eval|source|\.|sh|bash|zsh|ssh|su|doas|parallel|watch|timeout|nice|sudo)$/

/** Why a command deserves a careful look, if it does. */
function riskOf(cmd: string, root?: string): string | undefined {
  const c = cmd.trim()
  if (/^sudo\b/.test(c) || /\|\s*sudo\b/.test(c)) return 'runs as administrator'
  const k = core(c)
  const w = words(k)
  const verb = (w[0] ?? '').split('/').pop() ?? ''
  if (
    (verb === 'rm' && w.some((x) => /^-[a-zA-Z]*[rR]/.test(x) || x === '--recursive')) ||
    (verb === 'git' && w[1] === 'rm' && w.includes('-r'))
  )
    return 'deletes recursively'
  if (verb === 'git') {
    const sub = w[1]
    if (
      sub === 'push' &&
      w.some(
        (x) =>
          /^(-f|--force|--force-with-lease|--mirror|--delete|-d)$/.test(x) ||
          /^\+/.test(x) ||
          x.startsWith('--force')
      )
    )
      return 'force push'
    if (sub === 'push') return 'pushes'
    if (sub === 'reset' && w.includes('--hard')) return 'hard reset'
    if (sub === 'clean' && w.some((x) => /^-[a-zA-Z]*f/.test(x))) return 'deletes untracked files'
    if (sub === 'branch' && w.some((x) => x === '-D')) return 'deletes a branch'
    if ((sub === 'checkout' || sub === 'restore') && w.some((x) => x === '.' || x === '--'))
      return 'discards changes'
    if (sub === 'tag' && w.some((x) => x === '-d')) return 'deletes a tag'
  }
  if (/^(npm|pnpm|yarn)$/.test(verb) && /\b(publish|release|deploy)\b/.test(k)) return 'publishes'
  if (
    /^(npm|pnpm|yarn)$/.test(verb) &&
    w[1] === 'run' &&
    /^(release|deploy|publish|ship)/.test(w[2] ?? '')
  )
    return 'publishes'
  if (
    verb === 'gh' &&
    /\b(release\s+(create|upload|delete|edit)|pr\s+merge|repo\s+delete|workflow\s+run)\b/.test(k)
  )
    return 'publishes'
  if (
    /^(vercel|netlify|firebase|fly|flyctl|wrangler|heroku|eas)$/.test(verb) &&
    /\b(deploy|--prod|publish|submit)\b/.test(k)
  )
    return 'publishes'
  if (verb === 'docker' && /\bpush\b/.test(k)) return 'publishes'
  if (verb === 'kubectl' && /\b(apply|delete|rollout|scale|patch|replace)\b/.test(k))
    return 'changes a cluster'
  if (verb === 'terraform' && /\b(apply|destroy)\b/.test(k)) return 'changes infrastructure'
  if (
    /^(fastlane|xcrun)$/.test(verb) &&
    /\b(release|deliver|pilot|upload|altool|notarytool\s+submit)\b/.test(k)
  )
    return 'publishes'
  if (/^(cargo|twine|gem|pod)$/.test(verb) && /\b(publish|upload|push|trunk\s+push)\b/.test(k))
    return 'publishes'
  if (verb === 'make' && /\b(deploy|release|publish|ship)\b/.test(k)) return 'publishes'
  if (/^(dd|mkfs\S*|diskutil|shred)$/.test(verb)) return 'changes the disk'
  if (verb === 'chown') return 'changes the owner'
  if (verb === 'chmod' && w.some((x) => /^-[a-zA-Z]*R/.test(x)))
    return 'changes permissions recursively'
  if (/\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM)\b/i.test(k))
    return 'deletes data'
  if (/^(launchctl|crontab)$/.test(verb)) return 'changes what runs on this Mac'
  if (verb === 'kill' || verb === 'killall' || verb === 'pkill') return undefined
  // Writing a file outside the project: redirection, tee, cp/mv into an absolute path.
  for (const m of k.matchAll(/(?:^|[^<>&\d])>>?\s*("[^"]+"|'[^']+'|\S+)/g)) {
    const p = m[1].replace(/^["']|["']$/g, '').replace(/^~(?=\/)/, '/Users/~')
    if (outside(p, root) || (p.startsWith('/Users/~') && root)) return 'writes outside the project'
  }
  if (verb === 'tee' || verb === 'cp' || verb === 'mv' || verb === 'ln' || verb === 'rsync') {
    const target = w.filter((x) => !x.startsWith('-')).pop() ?? ''
    if (outside(target, root)) return 'writes outside the project'
  }
  return undefined
}

/** How a script starts, for one that is not read for certain. Comments and empty lines before it say nothing. */
function startOf(text: string): string {
  const lines = text.split('\n')
  let n = 0
  while (n < lines.length - 1 && /^\s*(#.*[^\\])?$/.test(lines[n])) n++
  const start = clip(lines[n], 90)
  const all = n === lines.length - 1 && !start.endsWith('…')
  return `Wants to run: ${start}${all ? '' : `${start.endsWith('…') ? '' : ' …'} and more to read`}`
}

/** A shell script, said plainly. */
export function describeShell(script: string, root?: string): ApprovalWords {
  const text = script.trim()
  if (!text) return { line: 'Wants to run a command' }
  const say = (line: string, risk?: string): ApprovalWords => ({
    line,
    command: text,
    ...(risk ? { risk } : {})
  })
  const cmds = readPlain(text)
  if (!cmds?.length)
    return say(startOf(text), worst([...risksIn(text, root), ...(/\bsudo\b/.test(text) ? ['runs as administrator'] : [])]))

  const found = cmds.flatMap((c) => [
    riskOf(c.raw, root),
    // `rm -"rf" x`: a quote inside a word is not part of it.
    ...(c.words.some((w) => w.raw !== w.text && !/^("[^"]*"|'[^']*')$/.test(w.raw))
      ? [riskOf(c.words.map((w) => w.text).join(' '), root)]
      : []),
    // `unset 'a[$(rm x)]'`: bash runs that even in single quotes.
    ...(doesMore(c) || /\$\(|`/.test(c.raw) || RUNS.test(verbOf(c)) || !verbOf(c)
      ? risksIn(c.raw, root)
      : []),
    // A script in a language of its own is not shell. Any other heredoc is looked at like one.
    ...(c.doc !== undefined && /^(shell)?$/.test(interpreter(c) ?? '') ? risksIn(c.doc, root) : [])
  ])
  const shown: Cmd[] = []
  for (let n = 0; n < cmds.length; ) {
    let to = n + 1
    while (to < cmds.length && cmds[to].piped) to++
    const pipe = cmds.slice(n, to)
    // What one says is read by more than a filter (`echo … | sh`): then all of the pipe counts.
    const plain = pipe.slice(1).every(isFilter)
    if (!plain) {
      shown.push(...pipe)
      // What is fed to another program may be run by it: `echo 'rm -rf x' | sh`.
      for (const c of pipe) found.push(...risksIn(`${c.raw}\n${c.doc ?? ''}`, root))
    } else if (!isQuiet(pipe[0], shown.length === 0)) shown.push(pipe[0])
    n = to
  }
  // `docker exec c sudo make`: wherever it stands, in a text or a comment too.
  if (/\bsudo\b/.test(text)) found.push('runs as administrator')
  const risk = worst(found)
  if (shown.length === 0) {
    const last = cmds.findLast((c) => !c.piped) ?? cmds[0]
    return say(`Wants to run: ${clip(last.raw)}${unread(last.raw)}`, risk)
  }
  // The first command that is not a read-only look is the point of the script when there is one
  // (`git status && git commit …` is about the commit); plain looks lead otherwise.
  const look =
    /^(git (status|log|diff|show|branch|fetch|rev-parse|remote)|ls|cat|head|tail|grep|rg|find|wc|stat|file|du|df|ps|lsof|test|\[)( |$)/
  const lead =
    shown.find((c) => !prepares(c) && (doesMore(c) || !look.test(plainWords(c)))) ??
    shown.find((c) => !prepares(c)) ??
    shown[0]
  // `sudo` is left out of the name only when the tag beside it says so.
  const line = sayCommand(lead, risk === 'runs as administrator', root)
  const more = shown.length - 1
  return say(more > 0 ? `${line}${line.endsWith(' to read') ? ',' : ''} and ${more} more` : line, risk)
}

/** A host cut from the front: its end is what says whose it is. */
const hostEnd = (h: string): string => (h.length > 48 ? `…${h.slice(-47)}` : h)

/** Where an upload goes and how: "shop.test by pressing “Attach”", "a frame from pay.test in shop.test". */
function uploadPlace(said: string): string {
  const at = said.search(/ (by pressing|in the field) “/)
  const how = at < 0 ? '' : said.slice(at)
  const to = (at < 0 ? said : said.slice(0, at)).replace(/:$/, '')
  const site = (page: string): string => {
    const on = /^the page on (.+)$/.exec(page)
    return on ? hostEnd(on[1]) : /^the page\b/.test(page) ? 'a web page' : hostEnd(page)
  }
  const frame = /^a frame from (.+?) in (the page\b.*)$/.exec(to)
  return (frame ? `a frame from ${hostEnd(frame[1])} in ${site(frame[2])}` : site(to)) + how
}

// --- Any gated tool ---------------------------------------------------------------------------

/** The agent's tool for putting files on a web page (main/upload-approval.ts writes its preview). */
export const UPLOAD_TOOL = 'mcp__cove-browser__browser_upload_file'
/** main/ship-session.ts askOnce: may the checked app save and send? Once per check. */
export const SHIP_SEND_TOOL = 'mcp__cove-browser__ship_send'
/** main/ship-guard.ts: may Ship check's agent change the app's page? Each time. The heading, then why it matters. */
export const SHIP_PAGE_TOOL = 'mcp__cove-browser__ship_page'
export const SHIP_PAGE_ASK = 'Change the page of Ship check?\nIt shows and keeps the results of your checks, and could change them.'

type OwnAsk = (p: string) => { line: string; risk?: string } | null
const lower: OwnAsk = (p) => ({ line: p[0].toLowerCase() + p.slice(1) })
const OWN_ASKS: Record<string, OwnAsk> = {
  create_routine: (p) => ({ line: `set up a routine, e${p.slice(1)}` }),
  delete_routine: (p) => ({ ...lower(p)!, risk: 'deletes' }),
  app_routine: (p) => ({ line: p.replace(/^Run now: /, 'run a routine now: ').replace(/^Turn on: /, 'turn on a routine: ') }),
  app_routine_edit: lower,
  conductor_merge_session: (p) => ({ ...lower(p)!, risk: p.startsWith('Merge') ? 'merges' : 'deletes' })
}

const SHELL_TOOL =
  /^(Bash|Run|shell|local_shell|exec|exec_command|run_command|run_shell_command|terminal)$/i

/**
 * What an open approval asks. `toolName` is the tool the gate really held, and it alone decides
 * which wording applies: a shell command is free text and can spell any of them ("Upload a file to
 * …" with the harmful part out of sight). A shell tool, or no known tool, is shown as the whole
 * command. `root` is the agent's folder: paths are shown relative to it and writing outside it is
 * marked.
 */
export function describeApproval(
  preview: string,
  toolName: string | undefined,
  root?: string
): ApprovalWords {
  // The line on every card of Watch work is about the card, not what it asks; `command` keeps it.
  if (preview.startsWith(WATCH_CARD_LINE)) {
    const words = describeApproval(preview.slice(WATCH_CARD_LINE.length), toolName, root)
    return words.command ? { ...words, command: WATCH_CARD_LINE + words.command } : words
  }
  const p = preview.trim()
  if (!p || p === '(shell command)') return { line: 'Wants to run a command' }
  if (!toolName) return describeShell(p, root)
  if (SHELL_TOOL.test(toolName)) {
    // toolPreview puts the name before the command of every shell tool but Bash.
    const named = toolName !== 'Bash' && p.startsWith(`${toolName}: `)
    return describeShell(named ? p.slice(toolName.length + 2) : p, root)
  }
  const own = /^mcp__cove-browser__(\w+)$/.exec(toolName)?.[1]
  const file = /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(toolName)
    ? /^(Edit|Write)\s+(\S.*)$/.exec(p)
    : null
  if (file && !p.includes('\n')) {
    const path = file[2].trim()
    const r = outside(path, root) ? 'writes outside the project' : undefined
    return {
      line: `Wants to ${file[1] === 'Edit' ? 'edit' : 'write'} ${shortPath(path, root)}`,
      command: path,
      ...(r ? { risk: r } : {})
    }
  }
  // A kept key (main/keys.ts): asked for, or about to be used by a command.
  if (own === 'ask_for_key' && /^Paste a key: /.test(p))
    return { line: `Needs a key from you: ${clip(p.slice(13), 80)}` }
  const key = own === 'run_with_key' && /^Use the keys? (“.+”) in:\n([^\n]+)/.exec(p)
  if (key) {
    // Each command has its line, up to an empty one (keys.ts).
    const more = p.split('\n\n')[0].split('\n').length - 2
    return {
      line: `Wants to use the key ${clip(key[1], 40)}: ${clip(key[2].replace(/^\/\S*\/(?=[^/\s]+(\s|$))/, ''), 60)}${more > 0 ? ` and ${more} more` : ''}`,
      command: p,
      risk: 'uses a key'
    }
  }
  // Superagent's own tools that ask in work a Watch message started (main/watch-ask.ts).
  const say = own && Object.hasOwn(OWN_ASKS, own) ? OWN_ASKS[own](p) : null
  if (say) return { line: clip(`Wants to ${say.line}`, 90), command: p, ...(say.risk ? { risk: say.risk } : {}) }
  const mail = own === 'mail_send' && /^Send email\b.*?\bto ([^\n]+)/.exec(p)
  if (mail)
    return {
      line: `Wants to send an email to ${clip(mail[1], 48)}`,
      command: p,
      risk: 'sends an email'
    }
  // main/sim-cleanup.ts (deleteSimulatorsText).
  const sims = own === 'sim_delete' && /^Delete (\d+ unused simulators?) for good\./.exec(p)
  if (sims) return { line: `Wants to delete ${sims[1]}`, command: p, risk: 'deletes' }
  if (toolName === SHIP_PAGE_TOOL) return { line: 'Wants to change the page of Ship check. It shows and keeps the results of your checks, and could change them.', whole: true }
  // main/ship-session.ts askOnce.
  const inSim = own === 'ship_send' && /^Press and type in (.+) in the simulator while it is checked\n/.exec(p)
  if (inSim) return { line: `Wants to press and type in ${clip(inSim[1], 60)} in the simulator`, command: p, risk: 'may send or pay', whole: true }
  const checked = own === 'ship_send' && /^Let (.+) save and send while it is checked\nFirst: (.+)\n/.exec(p)
  if (checked) {
    const name = clip(checked[1], 40)
    return { line: `Wants to let ${name} save and send. First: ${clip(checked[2], 200)}`, command: p, risk: 'may send or pay', whole: true }
  }
  if (own === 'mail_draft') return { line: 'Wants to save an email draft', command: p }
  if (own === 'mail_draft_many') return { line: 'Wants to save email drafts', command: p }
  // main/upload-approval.ts writes the first line; the count is in it, since the list may be cut.
  const upload =
    toolName === UPLOAD_TOOL && /^Upload (?:(a file|\d+ files) )?to ([^\n]+)/.exec(p)
  if (upload) {
    const files = p.split('\n').slice(1).filter(Boolean)
    const many = upload[1] ? /^\d/.test(upload[1]) : files.length > 1
    // One file is said by name; the block below has the whole path of each.
    const name = files[0]?.split('/').pop()?.replace(/[“”"]/g, "'") ?? ''
    const one = name ? `“${name.length > 40 ? `…${name.slice(-39)}` : name}”` : 'a file'
    return {
      line: `Wants to upload ${many ? (upload[1] ?? `${files.length} files`) : one} to ${uploadPlace(upload[2])}`,
      command: files.join('\n') || undefined,
      risk: 'publishes',
      whole: true
    }
  }
  const short = toolName.replace(/^mcp__.*__/, '')
  const named = short.replace(/_/g, ' ')
  if (p === toolName) return { line: `Wants to use ${named}` }
  if (p.startsWith(`${toolName}: `)) {
    const arg = p.slice(toolName.length + 2).trim()
    if (
      /^https?:\/\//.test(arg) &&
      (/navigate|open|fetch|url/i.test(short) || toolName === 'WebFetch')
    )
      return { line: `Wants to open ${clip(arg, 56)}`, command: arg }
    if (toolName === 'WebSearch')
      return { line: `Wants to search the web for ${clip(arg, 48)}`, command: arg }
    return { line: `Wants to use ${named}`, command: arg || undefined }
  }
  return describeShell(p, root)
}
