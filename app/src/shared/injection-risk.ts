/**
 * After a web or email read, which actions are ORDINARY enough to pass without a card when the
 * person has Auto-allow on (2026-12-16, "yes, build it": "after a web or email read only risky
 * commands ask, ordinary edits inside the project pass"). Pure and deliberately narrow: an action
 * is "ordinary" only when it can be shown from its own words; anything we cannot parse or do not
 * know is risky and keeps asking. Hardened after an independent bypass review (comments hiding a
 * second command, brace/glob expansion, `>&file`, sed w/e, flags carrying paths, jq env…): flags
 * are an allowlist per command, never "anything not starting with a path".
 *
 * Accepted limit (documented): an edit to ordinary SOURCE inside the project can be run by a later,
 * untainted turn. Files that run on their own (hooks, scripts, CI, package.json, agent
 * instructions, editor tasks) are never ordinary.
 */

export interface RiskEnv {
  /** The project folder of the agent (its worktree). Without it nothing is ordinary. */
  root: string
  /** Absolute, symlinks resolved as far as the path exists. */
  resolve: (p: string) => string
  /** Optional: does this directory exist? A `cd` into one that does not leaves the shell where it was. */
  isDir?: (p: string) => boolean
}

const SENSITIVE =
  /(^|\/)(\.git|\.github|\.claude|\.cursor|\.vscode|\.idea|\.devcontainer|\.husky|\.githooks|\.ssh|\.aws|\.gnupg|node_modules|scripts|bin|\.yarn|\.mvn|\.cargo|\.bundle|\.codex|\.agents|\.gemini|\.superagent)(\/|$)|(^|\/)(\.env[^/]*|package(-lock)?\.json|[Mm]akefile|GNUmakefile|[Jj]ustfile|Taskfile\.ya?ml|Rakefile|Dockerfile[^/]*|Podfile|Gemfile|CLAUDE\.md|AGENTS\.md|GEMINI\.md|\.cursorrules|\.npmrc|\.yarnrc[^/]*|\.zshrc|\.zshenv|\.zprofile|\.bashrc|\.bash_profile|\.bash_login|\.profile|\.gitconfig|\.gitmodules|\.gitattributes|\.mcp\.json|settings(\.local)?\.json|pyproject\.toml|setup\.(py|cfg)|tsconfig[^/]*\.json|requirements[^/]*\.txt|Cargo\.toml|go\.mod|Pipfile|CMakeLists\.txt|build\.gradle[^/]*|conftest\.py|\.eslintrc[^/]*|\.lintstagedrc[^/]*|\.prettierrc[^/]*|\.babelrc[^/]*|\.pnpmfile\.c?js|\.mise\.toml|\.tool-versions|lefthook[^/]*|Jenkinsfile[^/]*|pom\.xml|composer\.json|Brewfile|Procfile|gradlew[^/]*|Vagrantfile|[^/]*\.(mk|pbxproj|xcscheme|xcconfig)|[^/]*\.config\.[a-z]+|[^/]*\.pth)$|\.(sh|bash|zsh|command|plist|pem|key|p12|mobileprovision|yml|yaml|rules)$/i

/** The base directory relative paths are read against (a `cd` moves it). */
interface Ctx extends RiskEnv {
  cwd: string
  /** A `cd` is only believed while every operator so far was `&&` (after `||`, `|` or `;` we cannot know where the shell is). */
  cdOk: boolean
}

function inside(c: Ctx, p: string): boolean {
  const root = c.resolve(c.root).replace(/\/+$/, '')
  const abs = p.startsWith('/') ? p : c.cwd.replace(/\/+$/, '') + '/' + p
  const full = c.resolve(abs)
  if (full !== root && !full.startsWith(root + '/')) return false
  return !SENSITIVE.test(full.slice(root.length))
}

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/** Why it is NOT ordinary, or null when it is. */
export function riskAfterRead(
  toolName: string,
  input: unknown,
  env: RiskEnv | null
): string | null {
  if (!env?.root) return 'no project folder'
  const inp = (input ?? {}) as Record<string, unknown>
  const ctx: Ctx = { ...env, cwd: env.root, cdOk: true }
  if (EDITS.has(toolName)) {
    const p =
      typeof inp.file_path === 'string'
        ? inp.file_path
        : typeof inp.notebook_path === 'string'
          ? inp.notebook_path
          : ''
    if (!p || p.includes('\0') || /^~|\$|[*?[{]/.test(p)) return 'unclear file'
    return inside(ctx, p) ? null : 'a file outside the project or a file that runs code'
  }
  if (toolName === 'Bash') {
    const cmd = typeof inp.command === 'string' ? inp.command : ''
    return riskyCommand(cmd, ctx)
  }
  return 'not an edit or a plain command'
}

// Anything that nests a second command or expands unpredictably is out.
const NESTED = /\$\(|`|<\(|>\(|<<|\$\{|\$[A-Za-z_@*#?!0-9]|\\\n|\r|\0|\beval\b|\bexec\b|\bsource\b/

interface Tok {
  w: string
  op?: boolean
  /** An unquoted * ? [ in the word: it expands to files we cannot name. */
  glob?: boolean
}

/** Split on unquoted separators and redirects. Null when it cannot be read with certainty. */
function lex(cmd: string): Tok[] | null {
  const out: Tok[] = []
  let cur = ''
  let has = false
  let glob = false
  let q: '"' | "'" | null = null
  const push = (): void => {
    if (has) out.push({ w: cur, glob })
    cur = ''
    has = false
    glob = false
  }
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (q) {
      if (c === q) q = null
      else if (q === '"' && (c === '$' || c === '`')) return null
      else if (c === '\\' && q === '"' && i + 1 < cmd.length) cur += cmd[++i]
      else cur += c
      continue
    }
    if (c === '"' || c === "'") {
      q = c
      has = true
      continue
    }
    if (c === '\\') {
      if (i + 1 >= cmd.length) return null
      cur += cmd[++i]
      has = true
      continue
    }
    // A comment hides the rest of a line from us but not from the shell's quoting: refuse it.
    if (c === '#' && !has) return null
    // Brace expansion makes several words from one.
    if (c === '=' && !has) return null // zsh expands =word to a program's path
    if (c === ' ' || c === '\t') {
      push()
      continue
    }
    if (c === '\n' || c === ';') {
      push()
      out.push({ op: true, w: ';' })
      continue
    }
    if (c === '&' || c === '|') {
      push()
      let op = c
      if (cmd[i + 1] === c) {
        op += c
        i++
      } else if (c === '|' && cmd[i + 1] === '&') return null
      out.push({ op: true, w: op })
      continue
    }
    if (c === '>' || c === '<') {
      let fd = ''
      if (has && /^\d$/.test(cur)) {
        fd = cur
        cur = ''
        has = false
        glob = false
      } else push()
      let op = fd + c
      if (cmd[i + 1] === c) {
        op += c
        i++
      }
      if (cmd[i + 1] === '|' || cmd[i + 1] === '>' || cmd[i + 1] === '<') return null // >| <> and odd mixes
      if (cmd[i + 1] === '&') {
        // only "2>&1" style: a descriptor number or "-" after >&
        if (!/^[\d-]/.test(cmd[i + 2] ?? '')) return null
        i += 2
        let n = cmd[i]
        while (/\d/.test(cmd[i + 1] ?? '')) n += cmd[++i]
        if (cmd[i + 1] !== undefined && !/[\s;&|<>]/.test(cmd[i + 1])) return null // >&1/../x is one filename
        out.push({ op: true, w: op + '&' + n })
        continue
      }
      out.push({ op: true, w: op })
      continue
    }
    // Only plain characters outside quotes: anything the shell gives a meaning (( ) ! $ ^ ' { } ~ …)
    // is refused rather than modelled.
    if (!/[A-Za-z0-9_./:,@%+=*?[\]-]/.test(c)) return null
    if (c === '*' || c === '?' || c === '[') glob = true
    cur += c
    has = true
  }
  if (q) return null
  push()
  return out
}

function riskyCommand(cmd: string, ctx: Ctx): string | null {
  const text = cmd.trim()
  if (!text) return 'empty command'
  if (NESTED.test(text)) return 'a command inside a command or a variable'
  const toks = lex(text)
  if (!toks) return 'a command that cannot be read with certainty'
  let seg: Tok[] = []
  const flush = (): string | null => {
    if (!seg.length) return null
    const r = riskySegment(seg, ctx)
    seg = []
    return r
  }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    if (!t.op) {
      seg.push(t)
      continue
    }
    if (/^(;|&&|\|\||\||&)$/.test(t.w)) {
      if (t.w === '&') return 'a background process'
      if (!seg.length && t.w !== ';') return 'an incomplete command'
      const r = flush()
      if (r) return r
      // A `cd` that failed (or sat before ; || |) leaves the shell where it was: only && keeps it.
      if (t.w !== '&&') {
        ctx.cwd = ctx.root
        ctx.cdOk = false
      }
      continue
    }
    if (/&[\d-]+$/.test(t.w)) continue // 2>&1
    const target = toks[i + 1]
    if (!target || target.op) return 'an unclear redirect'
    i++
    if (/>>?$/.test(t.w)) {
      if (target.w === '/dev/null') continue
      if (target.glob || !pathOk(target.w, ctx)) return 'writes outside the project or to a file that runs code'
    } else if (/<$/.test(t.w)) {
      if (!pathOk(target.w, ctx)) return 'reads outside the project'
    } else return 'an unclear redirect'
  }
  const last = toks[toks.length - 1]
  if (last?.op && /^(&&|\|\||\|)$/.test(last.w)) return 'an incomplete command'
  return flush()
}

function pathOk(p: string, ctx: Ctx): boolean {
  if (!p || p.startsWith('-') || /^~|\$|\0/.test(p)) return false
  if (p === '.') return true
  return inside(ctx, p)
}

const SHORT = /^-[A-Za-z0-9]+$/

interface Rule {
  /** Short-flag letters that are never allowed (they take files or run things). */
  no?: string
  /** The first plain argument is a pattern, not a path (grep, rg). */
  pattern?: boolean
  /** Arguments are not paths (echo, printf, tr, test). */
  free?: boolean
  /** Writes: no globs, every argument is a path. */
  write?: boolean
}
const RULES: Record<string, Rule> = {
  ls: { no: 'LH' }, cat: {}, head: { no: 'fF' }, tail: { no: 'fF' }, wc: {}, nl: {}, stat: {}, realpath: {},
  file: { no: 'fmC' }, diff: { no: 'XLr' }, cut: {}, grep: { no: 'fRSL', pattern: true }, rg: { no: 'fzL', pattern: true },
  echo: { free: true }, printf: { no: 'v', free: true }, tr: { free: true }, true: { free: true }, false: { free: true },
  pwd: { free: true }, basename: { free: true }, dirname: { free: true }, test: { free: true }, '[': { free: true },
  mkdir: { no: 'm', write: true }, touch: { no: 'rcdt', write: true }, cp: { no: 'tTfLHls', write: true }, mv: { no: 'tTf', write: true }
}

const GIT_FLAGS = new Set([
  '--stat', '--name-only', '--name-status', '--oneline', '--cached', '--staged', '--no-color', '--porcelain',
  '--short', '--graph', '--decorate', '--abbrev-commit', '--shortstat', '--numstat', '--summary', '--no-pager',
  '--all', '--', '--first-parent', '--no-merges', '--follow', '--check'
])

function riskySegment(w: Tok[], ctx: Ctx): string | null {
  const name = w[0].w
  const args = w.slice(1)
  if (name.includes('=') || name.includes('/')) return 'a program given by path or a variable'
  if (name === 'cd') {
    if (!ctx.cdOk) return 'cd after ||, | or ;'
    if (args.length !== 1 || args[0].glob || !pathOk(args[0].w, ctx)) return 'cd outside the project'
    const next = ctx.resolve(args[0].w.startsWith('/') ? args[0].w : ctx.cwd + '/' + args[0].w)
    if (ctx.isDir && !ctx.isDir(next)) return 'cd into a folder that is not there'
    ctx.cwd = next
    return null
  }
  if (name === 'git') return riskyGit(args, ctx)
  if (name === 'sed') return riskySed(args, ctx)
  if (name === 'find') return riskyFind(args, ctx)
  const rule = Object.hasOwn(RULES, name) ? RULES[name] : undefined
  if (!rule) return `${name} is not an ordinary command`
  // `-e PATTERN` / `-ePATTERN` supplies the pattern itself: then every plain argument is a path.
  let patternDone =
    !rule.pattern || args.some((a) => /^-[A-Za-z0-9]*e/.test(a.w) && !a.w.startsWith('--'))
  for (const a of args) {
    const s = a.w
    if (s === '--') continue
    if (s.startsWith('-') && s.length > 1) {
      if (!SHORT.test(s)) return `an option of ${name} that could take a file or run something`
      if (rule.no && [...s.slice(1)].some((ch) => rule.no!.includes(ch))) return `an option of ${name} that reads or runs something`
      continue
    }
    if (rule.free) continue
    if (!patternDone) {
      patternDone = true
      continue
    }
    if (rule.write && a.glob) return 'a pattern as the target of a write'
    if (a.glob && !globOk(s)) return 'a pattern that could reach other files'
    if (!pathOk(a.glob ? s.replace(/[*?[].*$/, '') || '.' : s, ctx)) return 'a path outside the project or a file that runs code'
  }
  if (rule.write && !args.some((a) => !a.w.startsWith('-'))) return 'no target'
  return null
}

/** A pattern for READING: no `..`, no hidden-file start, no `**`, nothing before its first glob that is not a folder. */
function globOk(s: string): boolean {
  const g = s.search(/[*?[]/)
  // no `..`, no `**`, no hidden-file start, and the pattern only in the LAST part (a folder that
  // matches could be a link out of the project: l*/x)
  return !s.includes('..') && !s.includes('**') && !/(^|\/)\./.test(s) && g >= 0 && !s.slice(g).includes('/')
}

function riskyFind(args: Tok[], ctx: Ctx): string | null {
  let i = 0
  while (i < args.length && !/^[-(!]/.test(args[i].w)) {
    if (args[i].glob && !globOk(args[i].w)) return 'a pattern that could reach other files'
    if (!pathOk(args[i].glob ? args[i].w.replace(/[*?[].*$/, '') || '.' : args[i].w, ctx)) return 'find outside the project'
    i++
  }
  const VALUED = new Set(['-name', '-iname', '-path', '-ipath', '-type', '-maxdepth', '-mindepth', '-size', '-mtime', '-newer'])
  const PLAIN = new Set(['-not', '!', '-o', '-a', '-and', '-or', '(', ')', '-print', '-empty'])
  for (; i < args.length; i++) {
    const a = args[i].w
    if (VALUED.has(a)) {
      if (i + 1 >= args.length) return 'find with a missing value'
      if (a === '-newer' && !pathOk(args[i + 1].w, ctx)) return 'find outside the project'
      i++
    } else if (!PLAIN.has(a)) return 'find that runs, deletes or writes'
  }
  return null
}

function riskySed(args: Tok[], ctx: Ctx): string | null {
  let i = 0
  let inPlace = false
  for (; i < args.length; i++) {
    const a = args[i].w
    if (a === '-n' || a === '-E' || a === '-r') continue
    if (a === '-i') {
      inPlace = true
      // BSD sed: an empty suffix word follows
      if (args[i + 1] && args[i + 1].w === '') i++
      continue
    }
    break
  }
  const script = args[i]?.w
  if (script === undefined || script.startsWith('-')) return 'sed with an option that reads or runs a script file'
  if (!sedScriptOk(script)) return 'sed that writes or runs something'
  const files = args.slice(i + 1)
  if (inPlace && !files.length) return 'no target'
  for (const f of files) {
    if (f.w.startsWith('-')) return 'sed with a late option'
    if (f.glob && !globOk(f.w)) return 'a pattern that could reach other files'
    if (f.glob ? !pathOk(f.w.replace(/[*?[].*$/, '') || '.', ctx) : !pathOk(f.w, ctx)) return 'a path outside the project or a file that runs code'
    if (inPlace && f.glob) return 'a pattern as the target of a write'
  }
  return null
}

/** `10p`, `3,9p`, `$p`, or ONE `s/a/b/flags` with flags from g i p digits (no w, e). */
function sedScriptOk(script: string): boolean {
  if (/^(\d+|\$)(,(\d+|\$))?p$/.test(script)) return true
  const s = script.replace(/^(\d+|\$)(,(\d+|\$))?(?=s)/, '')
  if (s[0] !== 's' || s.length < 5) return false
  const d = s[1]
  if (/[\sw\;]/.test(d) || !/[^\w]/.test(d)) return false
  let n = 0
  let i = 2
  for (; i < s.length; i++) {
    if (s[i] === '\\') {
      i++
      continue
    }
    if (s[i] === d) {
      n++
      if (n === 2) break
    }
  }
  if (n !== 2) return false
  return /^[gGiIpP0-9]*$/.test(s.slice(i + 1))
}

function riskyGit(args: Tok[], ctx: Ctx): string | null {
  const sub = args[0]?.w
  const rest = args.slice(1)
  if (!sub || sub.startsWith('-')) return 'git with an option before the command'
  const flagsOk = (list: Tok[], extra: string[] = []): string | null => {
    for (const a of list) {
      const s = a.w
      if (!s.startsWith('-') || s === '-') continue
      if (s === '--') continue
      if (SHORT.test(s) && /^-[a-zA-Z0-9]$/.test(s) && !'cCmMdDfFnuoOeEtTbBL'.includes(s[1])) continue
      if (GIT_FLAGS.has(s) || extra.includes(s)) continue
      if (/^-(p|U\d+|\d+)$/.test(s)) continue // -p patch, -U3, -5
      return `git ${sub} option ${s}`
    }
    return null
  }
  const paths = (list: Tok[]): string | null => {
    for (const a of list) {
      if (a.w.startsWith('-')) continue
      if (a.w.includes(':')) return 'a git revision:path'
      if (a.glob) return 'a pattern as a git path'
      if (!pathOk(a.w, ctx)) return 'a path outside the project or a file that runs code'
    }
    return null
  }
  switch (sub) {
    case 'status':
    case 'diff':
    case 'log':
    case 'show':
    case 'blame':
    case 'ls-files':
    case 'rev-parse':
      return flagsOk(rest, ['-s', '-b', '-sb']) ?? paths(rest)
    case 'add':
      // only named files: -A, . and -u stage everything, secrets and other folders included
      return rest.length && rest.every((a) => !a.w.startsWith('-') && a.w !== '.' && !a.w.endsWith('/') && !a.glob) ? paths(rest) : 'git add of everything or with options'
    case 'branch':
      return rest.every((a) => ['-a', '-v', '-vv', '-r', '--list'].includes(a.w)) ? null : 'a branch change'
    default:
      return 'a git command that is not read-only or a local commit'
  }
}
