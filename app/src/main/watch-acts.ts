import { isAbsolute, posix, sep } from 'path'
import { isKeyword, lexShell, type ShellTok, type ShellWord } from './shell-lex'

/**
 * A path as this check writes it: with `/`, on Windows too, where both are the same place and a command may
 * use either. Everything here that compares or takes apart a path goes through it.
 */
export const slashed = (path: string): string => (sep === '\\' ? path.replaceAll('\\', '/') : path)
const basename = (path: string): string => posix.basename(slashed(path))
const dirname = (path: string): string => posix.dirname(slashed(path))
const normalize = (path: string): string => posix.normalize(slashed(path))
const join = (...parts: string[]): string => posix.join(...parts.map(slashed))

/**
 * Does this command release, deploy, merge, push to a main branch or delete, start another agent, or
 * set up work for later? Asked only in a turn an Apple Watch message started (watch-turn.ts), before
 * it runs: those need the person's yes there.
 *
 * It follows the command into `sh -c`, here-docs, `$(…)`, npm / make targets and scripts. What it
 * cannot follow (a function, an array, `case`, a command only known when it runs, a script it cannot
 * open, too many levels) is UNREAD, and asks too. NOT seen, and so not asked about: a program it does
 * not know by name, what a script in another language does beyond the words looked for here, and a
 * deletion inside a script that was there before the turn (builds and tests clean up after
 * themselves). docs/watch/INTEGRATION.md in superagent-ios has the whole list. Pure but for `ActEnv`.
 */
export type WatchAct =
  | 'releases or deploys'
  | 'merges'
  | 'pushes to a main branch'
  | 'deletes'
  | 'starts another agent'
  | 'sets up work for later'
  | 'cannot be read by this check'
export interface ActEnv {
  /** Where the command starts. */
  dir: string
  /** A script's text; `fresh`: written since the turn began; `cut`: there is more than this. */
  read: (path: string) => { text: string; fresh?: boolean; cut?: boolean } | null
  /** The branch checked out in a folder; null: cannot tell, and that counts as a main one. */
  branch: (dir: string) => string | null
}

const SHIP: WatchAct = 'releases or deploys'
const MERGE: WatchAct = 'merges'
const PUSH: WatchAct = 'pushes to a main branch'
const DELETE: WatchAct = 'deletes'
const AGENT: WatchAct = 'starts another agent'
const LATER: WatchAct = 'sets up work for later'
export const UNREAD: WatchAct = 'cannot be read by this check'

const set = (s: string): Set<string> => new Set(s.split(' '))
/** Scripts in scripts, and commands looked at in all: past either it cannot be read. */
const MAX_DEPTH = 12
const MAX_COMMANDS = 3000
/** Stands in a word for what is only known when it runs. */
const UNKNOWN = '\u0001'

const SHELLS = set('sh bash zsh dash ksh fish')
const LANGS = /^(?:python[\d.]*|node|bun|deno|tsx|ts-node|ruby|perl|php|osascript|swift)$/
const WRAPPERS = set('sudo doas env nohup time command builtin exec caffeinate nice timeout gtimeout xargs stdbuf setsid arch watch parallel unbuffer script busybox ionice chronic')
const RUNNERS = set('npx bunx pnpx uvx')
const AGENTS = set('claude codex agy antigravity gemini cursor-agent aider opencode goose amp copilot qwen crush droid')
/** Programs that run another one, after this word of theirs. */
const EXEC: Record<string, RegExp> = {
  bundle: /^exec$/, poetry: /^run$/, uv: /^run$/, pipenv: /^run$/, pdm: /^run$/, rye: /^run$/, hatch: /^run$/, conda: /^run$/, mamba: /^run$/, pixi: /^run$/,
  rbenv: /^exec$/, pyenv: /^exec$/, nodenv: /^exec$/, asdf: /^exec$/, direnv: /^exec$/, mise: /^(?:exec|x)$/, dotenvx: /^run$/, doppler: /^run$/, op: /^run$/, infisical: /^run$/, 'aws-vault': /^exec$/
}
/** Programs that run a named task of the project; the name is all that is looked at. */
const TASKS = set('turbo nx lerna rake rails mise gulp grunt')
/** The package an `npx` starts, by the name its command has. */
const PACKAGES: Record<string, string> = { '@openai/codex': 'codex', '@anthropic-ai/claude-code': 'claude', '@google/gemini-cli': 'gemini', '@changesets/cli': 'changeset' }
/** Shell set-up files: functions, and nothing that does anything. */
const SETUP = /(?:^|\/)(?:bin\/activate|nvm\.sh|\.(?:zshrc|bashrc|profile|zprofile|bash_profile|zshenv))$/
/** Installed programs, known by their name or not at all; never opened as a script. */
const INSTALLED = /^\/(?:usr|bin|sbin|opt|dev|System|Library|Applications|nix)\//
const GIT = set(
  'add am annotate apply archive bisect blame branch bundle cat-file check-ignore check-attr checkout checkout-index cherry cherry-pick clean clone commit commit-tree config count-objects credential describe diff diff-files diff-index diff-tree difftool fetch filter-branch filter-repo for-each-ref format-patch fsck gc grep hash-object help init interpret-trailers lfs log ls-files ls-remote ls-tree maintenance merge merge-base merge-file merge-tree mergetool mktree mv name-rev notes pack-objects patch-id prune pull push range-diff read-tree rebase reflog remote repack replace request-pull rerere reset restore rev-list rev-parse revert rm shortlog show show-branch show-ref sparse-checkout stash status stripspace submodule switch symbolic-ref tag update-index update-ref var verify-commit verify-tag version whatchanged worktree write-tree'
)
const MAIN = /^(?:refs\/heads\/)?(?:main|master|trunk|prod|production|live|stable|gh-pages|release(?:[/-].*)?)$/
const SHIP_NAME = /(?:^|[-_.:/])(?:release|deploy|publish|ship|rollout|promote|go-?live|testflight)(?:[-_.:/]|$)/i
const DELETE_NAME = /(?:^|[-_.:/])(?:wipe|purge|destroy|drop|nuke)(?:[-_.:/]|$)/i
const SQL_DELETE = /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX|VIEW|COLLECTION)|TRUNCATE\s+(?:TABLE\s+)?\w|DELETE\s+FROM)\b/i
const SQL_TOOLS = set('psql mysql mariadb sqlite3 mongosh mongo clickhouse-client duckdb bq')

/** Tools that put work where others get it: which of their words do that, and which delete. */
const TOOLS: Record<string, { ship?: RegExp; del?: RegExp; bare?: boolean }> = {
  vercel: { ship: /^(?:deploy|--prod|--prebuilt|promote|rollback|redeploy|alias)$/, del: /^(?:rm|remove)$/, bare: true },
  netlify: { ship: /^deploy$/, del: /delete/ },
  firebase: { ship: /deploy|distribute/, del: /delete|disable/ },
  surge: { ship: /^(?!list|whoami|login|logout|-)/, del: /^teardown$/, bare: true },
  wrangler: { ship: /^(?:deploy|publish|rollback|secret)$/, del: /^delete$/ },
  fly: { ship: /^(?:deploy|launch|scale)$/, del: /^destroy$/ },
  flyctl: { ship: /^(?:deploy|launch|scale)$/, del: /^destroy$/ },
  heroku: { ship: /release|promote|rollback|restart/, del: /destroy|reset/ },
  railway: { ship: /^(?:up|redeploy)$/, del: /^(?:down|delete)$/ },
  eas: { ship: /^(?:submit|update|deploy)$/, del: /delete/ },
  kubectl: { ship: /^(?:apply|create|replace|patch|rollout|scale|set|edit|run|autoscale)$/, del: /^(?:delete|drain)$/ },
  helm: { ship: /^(?:install|upgrade|rollback|push)$/, del: /^(?:uninstall|delete)$/ },
  argocd: { ship: /^(?:sync|rollback|set)$/, del: /^delete$/ },
  terraform: { ship: /^(?:apply|import)$/, del: /^destroy$/ },
  tofu: { ship: /^(?:apply|import)$/, del: /^destroy$/ },
  pulumi: { ship: /^up$/, del: /^destroy$/ },
  cdk: { ship: /^deploy$/, del: /^destroy$/ },
  sam: { ship: /^(?:deploy|sync)$/, del: /^delete$/ },
  serverless: { ship: /^deploy$/, del: /^remove$/ },
  sls: { ship: /^deploy$/, del: /^remove$/ },
  'ansible-playbook': { ship: /./ },
  cap: { ship: /deploy/ },
  kamal: { ship: /^(?:deploy|redeploy|setup|rollback)$/, del: /^remove$/ },
  aws: { ship: /^(?:deploy|update-(?:function|service|stack)\S*|publish\S*|create-(?:deployment|stack|invalidation)\S*|start-(?:pipeline|build)\S*)$/, del: /^(?:rm|rb|--delete|delete-\S+|terminate-\S+|remove-\S+|purge-\S+)$/ },
  gcloud: { ship: /^(?:deploy|submit|update-traffic|promote)$/, del: /^delete$/ },
  gsutil: { del: /^(?:rm|rb|-d)$/ },
  az: { ship: /^(?:up|deploy|deployment|swap)$/, del: /^(?:delete|purge)$/ },
  docker: { ship: /^push$/, del: /^(?:rm|rmi|prune|down)$/ },
  podman: { ship: /^push$/, del: /^(?:rm|rmi|prune|down)$/ },
  npm: { ship: /^(?:publish|dist-tag|deprecate)$/, del: /^unpublish$/ },
  pnpm: { ship: /^(?:publish)$/ },
  yarn: { ship: /^(?:publish)$/ },
  cargo: { ship: /^publish$/, del: /^yank$/ },
  gem: { ship: /^push$/, del: /^yank$/ },
  pod: { ship: /^push$/, del: /^delete$/ },
  twine: { ship: /^upload$/ },
  poetry: { ship: /^publish$/ },
  uv: { ship: /^publish$/ },
  hatch: { ship: /^publish$/ },
  flit: { ship: /^publish$/ },
  pdm: { ship: /^publish$/ },
  mvn: { ship: /^(?:deploy|release:\S+|deploy:\S+)$/ },
  dotnet: { ship: /^push$/ },
  'gh-pages': { ship: /./, bare: true },
  expo: { ship: /^publish$/ },
  amplify: { ship: /^(?:publish|push)$/, del: /^delete$/ },
  cdktf: { ship: /^deploy$/, del: /^destroy$/ },
  sst: { ship: /^deploy$/, del: /^remove$/ },
  skaffold: { ship: /^(?:run|deploy)$/, del: /^delete$/ },
  prisma: { ship: /^deploy$/, del: /^reset$/ },
  supabase: { ship: /^(?:push|deploy)$/, del: /^(?:reset|delete)$/ },
  fastlane: { ship: /^(?!action|actions|init|env|list|lanes|test|tests|scan|match|snapshot|-)/ },
  xcrun: { ship: /^(?:altool|iTMSTransporter|notarytool)$/, del: /^(?:delete|erase)$/ },
  glab: { ship: /^(?:release|run|trigger|retry|play)$/, del: /^delete$/ },
  'redis-cli': { del: /^(?:flushall|flushdb|del|unlink)$/i },
  'semantic-release': { ship: /./, bare: true },
  'release-it': { ship: /./, bare: true },
  np: { ship: /./, bare: true },
  goreleaser: { ship: /^(?!check|build|init|healthcheck)/, bare: true },
  changeset: { ship: /^(?:publish|tag)$/ },
  lerna: { ship: /^publish$/ },
  nx: { ship: /^release$/ },
  'electron-builder': { ship: /^(?:--publish(?:=.*)?|-p)$/ },
  tmutil: { del: /^delete/ },
  diskutil: { del: /erase|delete|partition/i }
}

/** Loose reading of code in another language, or of a command that cannot be followed. */
const LOOSE: [RegExp, WatchAct][] = [
  [/\bgit\b[^\n]{0,80}\bpush\b(?![^\n]{0,80}--dry-run)/, PUSH],
  [/\bgit\b['", ]{1,6}merge\b(?!-)/, MERGE],
  [/\bgit\b['", ]{1,6}(?:branch['", ]{1,6}-D|reset['", ]{1,6}--hard)/, DELETE],
  [/\b(?:npm|pnpm|yarn|make)\b['", ]{1,6}(?:run['", ]{1,6})?(?:release|deploy|publish)\b/, SHIP],
  [/\bclaude\b['", ]{1,6}(?:-p|--print)\b|\bcodex\b['", ]{1,6}exec\b/, AGENT],
  [/\bgh\b[^\n]{0,20}\bpr\b[^\n]{0,10}\bmerge\b|\bglab\b[^\n]{0,10}\bmr\b[^\n]{0,10}\bmerge\b/, MERGE],
  [/\bgh\b[^\n]{0,10}\b(?:release\b[^\n]{0,10}\b(?:create|upload|edit)|workflow\b[^\n]{0,10}\brun)\b/, SHIP],
  [/\b(?:npm|pnpm|yarn|cargo|poetry)\b['", ]{1,6}publish\b|\b(?:vercel|netlify|firebase|fly|flyctl|wrangler|serverless|sls|cdk|sam|gcloud)\b[^\n]{0,60}(?:\bdeploy\b|--prod\b)/, SHIP],
  [/\b(?:kubectl|terraform|tofu|helm)\b[^\n]{0,60}\b(?:apply|upgrade|install|rollout|replace|patch)\b|\bdocker\b['", ]{1,6}push\b|\baltool\b|\bfastlane\b/, SHIP],
  [/\b(?:rmtree|rmSync|unlinkSync|rmdirSync|rm_rf|removeSync)\b|\bos\.(?:remove|unlink|rmdir|removedirs)\b|\.unlink\(|\bfs(?:\.promises|p)?\.(?:rm|unlink|rmdir)\b|\bFile\.delete\b|\bFileUtils\.rm|\bremoveItem\b/, DELETE],
  [/\bunlink[\s(]+[\w'"$]/, DELETE],
  [/(?:^|[\s;&|('"`])rm['", ]{1,4}-[a-zA-Z]*[rf]|(?:^|[\s;&|('"`])rm\s+[\w./~$]/m, DELETE],
  [/\brequests\.delete\(|\bmethod\s*[:=]\s*['"]DELETE['"]|(?:-X\s*|--request[ =])DELETE\b/i, DELETE],
  [SQL_DELETE, DELETE]
]
function loose(text: string): WatchAct | null {
  const code = text
    .split('\n')
    .filter((l) => !/^\s*(?:#(?!!)|\/\/)/.test(l))
    .join('\n')
  for (const [re, act] of LOOSE) if (re.test(code)) return act
  return null
}

interface State {
  env: ActEnv
  dir: string
  vars: Map<string, string>
  /** Files this very command writes, by path; UNKNOWN: with what is not known. */
  made: Map<string, string>
  /** What a `git checkout x` earlier in the command switched to. */
  on: string | null
  depth: number
  /** Commands still to look at, shared by everything the command leads to. */
  left: { n: number }
  /**
   * Shared the same way, since a ( … ), a `bash -c` or a script switches the branch for what comes after
   * it too. `to`: the last branch switched to; `moved`: something ran that may have switched it unseen.
   */
  went: { to: string | null; moved: boolean; name?: string }
  /** Inside a script that was there before the turn: its own clean-up is not asked about. */
  old: boolean
  seen: Set<string>
  /** The script being read, for `$(dirname "$0")`. */
  script: string | null
}

export function watchActIn(command: string, env: ActEnv, vars: Record<string, string> = {}): WatchAct | null {
  const act = reading(command, env, vars)
  // On Windows it may be PowerShell's, where an unquoted `.git\HEAD` is a path and no escaped H: read both ways.
  if (act || sep !== '\\' || !/\\[\w.]/.test(command)) return act
  return reading(command.replace(/\\+(?=[\w.])/g, '/'), env, vars)
}
function reading(command: string, env: ActEnv, vars: Record<string, string>): WatchAct | null {
  return shell(command, {
    env,
    dir: slashed(env.dir),
    vars: new Map(Object.entries(vars)),
    made: new Map(),
    on: null,
    depth: 0,
    left: { n: MAX_COMMANDS },
    went: { to: null, moved: false },
    old: false,
    seen: new Set(),
    script: null
  })
}

const kept = (act: WatchAct | null, st: State): WatchAct | null => (act === DELETE && st.old ? null : act)
const unknown = (s: string | undefined): boolean => !!s && s.includes(UNKNOWN)
/** Code in another language: the words looked for, or that it was not there to look at. */
const code = (text: string, st: State): WatchAct | null => (text.trim() === UNKNOWN ? UNREAD : kept(loose(text), st))

function shell(text: string, st: State): WatchAct | null {
  if (st.depth >= MAX_DEPTH) return UNREAD
  let toks: ShellTok[]
  try {
    toks = lexShell(text.replace(/^#![^\n]*\n/, '\n'))
  } catch {
    return kept(loose(text), st) ?? UNREAD
  }
  return list(toks, { ...st, depth: st.depth + 1 })
}

function list(toks: ShellTok[], st: State): WatchAct | null {
  let words: ShellWord[] = []
  let docs: string[] = []
  let to: string[] = []
  let piped: string | null = null
  /** Where each open ( … ) began: a change of folder or branch ends with it. */
  const outside: { dir: string; on: string | null }[] = []
  const flush = (op: string): WatchAct | null => {
    const act = words.length ? simple(words, docs, to, piped, st) : null
    // What `echo …` or `cat file` hands to the next command of a pipe; from anything else, not known.
    piped = op === '|' ? (words.length ? (output(words, docs, piped, st) ?? UNKNOWN) : UNKNOWN) : null
    words = []
    docs = []
    to = []
    if (op === '(') outside.push({ dir: st.dir, on: st.on })
    if (op === ')') Object.assign(st, outside.pop())
    return act
  }
  for (const t of toks) {
    if ('word' in t) {
      for (const p of t.word.pieces) if ('sub' in p) {
        const act = list(p.sub, { ...st, vars: new Map(st.vars) })
        if (act) return act
      }
      words.push(t.word)
    } else if ('heredoc' in t) docs.push(t.heredoc.body)
    else if ('redirect' in t) {
      for (const p of t.to.pieces) if ('sub' in p) {
        const act = list(p.sub, { ...st, vars: new Map(st.vars) })
        if (act) return act
      }
      const target = value(t.to, st)
      if (t.redirect === '<<<') docs.push(target)
      else if (t.redirect.includes('&') && /^(?:\d+|-)$/.test(target)) continue
      else if (t.redirect.includes('>')) {
        to.push(target)
        intoGit(target, st)
      }
      else if (t.redirect === '<') docs.push(file(target, st)?.text ?? UNKNOWN)
    } else {
      const act = flush(t.op)
      if (act) return act
    }
  }
  return flush('')
}

function value(w: ShellWord, st: State): string {
  return w.pieces
    .map((p) => {
      if ('lit' in p) return p.lit
      if ('name' in p) return st.vars.get(p.name) ?? UNKNOWN
      return 'sub' in p ? where(p.raw, st) : UNKNOWN
    })
    .join('')
}
/** `$(pwd)` and the ways a script finds its own folder. */
function where(raw: string, st: State): string {
  // The branch by its name, when nothing earlier in the command can have switched it.
  if (/^git\s+(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+(?:HEAD|@)|symbolic-ref\s+(?:--short\s+|-q\s+)+HEAD)(?:\s+2>\s*\/dev\/null)?$/.test(raw.trim()))
    return st.went.moved || st.on !== null || unknown(st.dir) || [...st.vars.keys()].some((k) => /^GIT_(?:DIR$|CONFIG)/.test(k)) ? UNKNOWN : (st.went.name = st.env.branch(st.dir) ?? UNKNOWN)
  const own = /^(?:cd\s+)?"?(?:\$\()?dirname\s+(?:--\s+)?"?\$(?:0|\{?BASH_SOURCE(?:\[0\])?\}?)"?\)?(\/[\w./-]*)?"?(?:\s*(?:&&|;)\s*pwd(?:\s+-P)?)?$/.exec(raw.trim())
  if (own && st.script) return normalize(join(dirname(st.script), own[1] ?? ''))
  return raw.trim() === 'pwd' && !unknown(st.dir) ? st.dir : UNKNOWN
}
/** The words of a command: an unquoted variable with spaces in it is several. */
const expand = (w: ShellWord, st: State): string[] => {
  const v = value(w, st)
  return w.pieces.some((p) => 'name' in p && !p.quoted) && /\s/.test(v) ? v.split(/\s+/).filter(Boolean) : [v]
}
const at = (path: string, st: State): string =>
  unknown(path) ? slashed(path) : normalize(isAbsolute(path) ? path : unknown(st.dir) ? UNKNOWN : join(st.dir, path))
function file(path: string, st: State): { text: string; fresh?: boolean; cut?: boolean } | null {
  const full = at(path, st)
  if (!path || unknown(full)) return null
  const made = st.made.get(full)
  return made !== undefined ? { text: made, fresh: true } : st.env.read(full)
}
/** A file's text for whoever runs it; UNKNOWN when it is not there to read. */
const textOf = (path: string, st: State): string => file(path, st)?.text ?? UNKNOWN

/** The text a plain `echo`, `printf` or `cat` writes, or null. */
function output(words: ShellWord[], docs: string[], piped: string | null, st: State): string | null {
  const w = words.flatMap((x) => expand(x, st))
  const cmd = basename(w[0] ?? '')
  const rest = w.slice(1)
  if (cmd === 'echo' || cmd === 'printf') {
    while (/^-[neE]+$/.test(rest[0] ?? '')) rest.shift()
    return rest.join(' ').replace(/\\n/g, '\n')
  }
  if (cmd !== 'cat' && cmd !== 'tee') return null
  const files = rest.filter((x) => !x.startsWith('-'))
  const given = [...docs, ...(piped === null ? [] : [piped])].join('\n')
  return cmd === 'tee' || !files.length ? given : files.map((f) => textOf(f, st)).join('\n')
}

/** Git's own files hold the branch and where it pushes to; what is kept in info and hooks does not. */
function intoGit(path: string, st: State): void {
  if (/(?:^|\/)\.git\/(?!(?:info|hooks)\/)/.test(at(path, st))) Object.assign(st.went, { moved: true, to: UNKNOWN })
}
/** Files a command writes whose text is another file's, or not known. */
function writes(w: string[], st: State): void {
  const cmd = basename(w[0])
  const put = (path: string | undefined, text: string): void => {
    if (path) intoGit(path, st)
    if (path && !unknown(at(path, st))) st.made.set(at(path, st), text)
  }
  const plain = w.slice(1).filter((x) => !x.startsWith('-'))
  if (/^(?:cp|mv|ln|install)$/.test(cmd) && plain.length > 1) {
    const to = plain[plain.length - 1]
    for (const from of plain.slice(0, -1)) {
      const text = textOf(from, st)
      put(to, text)
      put(join(to, basename(from)), text)
    }
  } else if (cmd === 'sed' && w.some((x) => /^-\w*i|^--in-place/.test(x))) for (const f of plain) put(f, UNKNOWN)
  else if (cmd === 'curl' || cmd === 'wget') {
    const o = w.findIndex((x) => (cmd === 'curl' ? /^-\w*o$|^--output$/ : /^-\w*O$|^--output-document$/).test(x))
    if (o > 0) put(w[o + 1], UNKNOWN)
    else for (const u of plain) put(basename(u.replace(/[?#].*$/, '')), UNKNOWN)
  }
}

function assign(word: string, st: State): boolean {
  const m = /^(\w+)(\+?)=([\s\S]*)$/.exec(word)
  if (!m) return false
  const had = st.vars.get(m[1])
  const now = m[2] ? (had ?? UNKNOWN) + m[3] : m[3]
  // A second value may be set only on some way through the command: then which one holds is not known.
  st.vars.set(m[1], had === undefined || had === now || m[2] ? now : UNKNOWN)
  return true
}

function simple(words: ShellWord[], docs: string[], to: string[], piped: string | null, st: State): WatchAct | null {
  if (--st.left.n < 0) return UNREAD
  let from = 0
  let timed = false
  // Keywords and `A=1` in front; an assignment is one word, whatever is in it.
  for (; from < words.length; from++) {
    const v = value(words[from], st)
    if (isKeyword(words[from].raw)) {
      timed = words[from].raw === 'time'
      // What stands further down in a loop runs before it the second time.
      if (/^(?:while|until|for|select)$/.test(words[from].raw)) st.went.moved = true
    }
    else if (!(timed && v === '-p') && !assign(v, st)) break
  }
  words = words.slice(from)
  const w = words.flatMap((x) => expand(x, st))
  if (!w.length) return null
  const cmd = basename(w[0])
  const said = output(words, docs, piped, st) ?? UNKNOWN
  for (const f of [...to, ...(cmd === 'tee' ? w.slice(1).filter((x) => !x.startsWith('-')) : [])]) {
    intoGit(f, st)
    if (!unknown(at(f, st))) st.made.set(at(f, st), (st.made.get(at(f, st)) ?? '') + said + '\n')
  }
  writes(w, st)
  return run(w, [...docs, ...(piped === null ? [] : [piped])], st)
}

/** One command, its words known: what it does. `input`: what it reads from. */
function run(w: string[], input: string[], st: State): WatchAct | null {
  if (!w.length) return null
  const cmd = basename(w[0])
  const args = w.slice(1)
  // `$CMD x`, `$(which git) push`: whatever it is. (`$VENV/bin/python x.py` is still python.)
  if (unknown(cmd) || w[0] === st.went.name) return UNREAD
  if (!stays(cmd, args)) st.went.moved = true
  if (cmd === 'cd' || cmd === 'pushd') {
    const to = args.find((a) => !a.startsWith('-'))
    st.dir = to ? at(to, st) : UNKNOWN
    st.on = null
    return null
  }
  if (cmd === 'popd') {
    st.dir = UNKNOWN
    return null
  }
  if (/^(?:export|declare|local|readonly|typeset)$/.test(cmd)) {
    for (const a of args) assign(a, st)
    return null
  }
  // They give a variable a value that is only known when it runs.
  if (/^(?:for|read|mapfile|readarray|getopts|unset)$/.test(cmd) || (cmd === 'printf' && args[0] === '-v')) {
    for (const a of cmd === 'for' ? args.slice(0, 1) : args) if (/^\w+$/.test(a)) st.vars.set(a, UNKNOWN)
    return null
  }
  if (cmd === 'alias') return first(args.filter((a) => a.includes('=')).map((a) => a.slice(a.indexOf('=') + 1)), (t) => shell(t, st))
  if (cmd === 'trap') return args.length > 1 && !args[0].startsWith('-') ? shell(args[0], st) : null
  if (cmd === 'command' && /^-\w*[vV]/.test(args[0] ?? '')) return null
  if (WRAPPERS.has(cmd)) return wrapped(cmd === 'xargs' && args.length ? [...args, '{}'] : args, input, st)
  if (RUNNERS.has(cmd)) return wrapped(args.map((a) => PACKAGES[a.replace(/(?<=.)@.*$/, '')] ?? a), input, st)
  if (Object.hasOwn(EXEC, cmd)) {
    const i = args.findIndex((a) => EXEC[cmd].test(a))
    // `direnv exec <folder> …`, `aws-vault exec <profile> …`
    // The name of an environment is no command.
    const rest = args.slice(i + (cmd === 'direnv' || cmd === 'aws-vault' ? 2 : 1))
    const named = /^(?:conda|mamba|micromamba)$/.test(cmd) ? rest.filter((a, k) => !/^(?:-n|--name|-p|--prefix)$/.test(a) && !/^(?:-n|--name|-p|--prefix)$/.test(rest[k - 1] ?? '')) : rest
    if (i >= 0) return behind(named, input, st) ?? own(w[0], st)
  }
  if (cmd === 'dotenv' || cmd === 'screen') return behind(args, input, st) ?? own(w[0], st)
  if (cmd === 'flock') {
    const rest = args.slice(args.findIndex((a) => !/^(?:-|\d+(?:\.\d+)?$)/.test(a)) + 1)
    return (/^-\w*c$/.test(rest[0] ?? '') ? shell(rest[1] ?? '', st) : behind(rest, input, st)) ?? own(w[0], st)
  }
  if (cmd === 'tmux') return tmux(args, input, st) ?? own(w[0], st)
  if (AGENTS.has(cmd)) return agent(args) ? AGENT : null
  if (cmd === 'at' || cmd === 'batch') return LATER
  if (cmd === 'crontab') return args.includes('-l') ? null : LATER
  if (cmd === 'launchctl') return /^(?:load|bootstrap|submit|start|kickstart|enable)$/.test(args[0] ?? '') || unknown(args[0]) ? LATER : null
  if (cmd === 'eval') return shell(args.join(' '), st)
  if (cmd === '.' || cmd === 'source') return script(args[0], st, true, true)
  if (SHELLS.has(cmd)) {
    const c = args.findIndex((a) => /^-\w*c$/.test(a))
    if (c >= 0) return shell(args[c + 1] ?? '', st)
    const f = args.find((a) => !a.startsWith('-'))
    if (f) return script(f, st, true)
    // Nothing given: it is at a terminal nobody types in.
    return first(input, (t) => shell(t, st))
  }
  if (LANGS.test(cmd)) {
    if ((cmd === 'bun' || cmd === 'deno') && /^(?:run|task|x|publish|deploy)$/.test(args[0] ?? '')) {
      if (args[0] === 'x') return wrapped(args.slice(1), input, st)
      return /^(?:publish|deploy)$/.test(args[0]) ? SHIP : (target(args[1], st) ?? script(args[1], st, false))
    }
    const e = args.findIndex((a) => /^(?:-\w*[cep]|--eval|--print|-r)$/.test(a))
    const f = args.findIndex((a) => !a.startsWith('-'))
    const m = args.indexOf('-m')
    if (cmd.startsWith('python') && m >= 0 && m < (f < 0 ? Infinity : f)) return args[m + 1] ? run(args.slice(m + 1), input, st) : null
    if (e >= 0 && (f < 0 || e < f) && !(cmd === 'node' && args[e] === '-r')) return unknown(args[e + 1]) ? UNREAD : code(args[e + 1] ?? '', st)
    if (f < 0) return first(input, (t) => code(t, st))
    if (unknown(args[f])) return UNREAD
    // `node --import tsx x.ts`: a flag's value may stand first; the scripts after it are looked at too.
    return first(args.slice(f).filter((a, i) => (i ? /\.(?:py|[cm]?[jt]s|rb|pl|php)$/.test(a) && !!file(a, st) : /[./]/.test(a) || !!file(a, st))), (a) => script(a, st, false))
  }
  if (cmd === 'ssh') {
    let i = 0
    while (i < args.length && args[i].startsWith('-')) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[i]) ? 2 : 1
    return shell(args.slice(i + 1).join(' '), st) ?? first(input, (t) => shell(t, st))
  }
  if (cmd === 'git') return git(args, st)
  if (cmd === 'gh') return gh(args, st)
  if (/^(?:rm|rmdir|unlink|trash|shred|srm)$/.test(cmd)) return kept(args.length ? DELETE : null, st)
  if (cmd === 'find') {
    if (args.includes('-delete')) return kept(DELETE, st)
    const e = args.findIndex((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a))
    return e < 0 ? null : run(args.slice(e + 1).filter((a) => a !== '{}' && a !== '+' && a !== ';').concat('{}'), [], st)
  }
  if (cmd === 'rsync' || cmd === 'scp') {
    if (args.some((a) => a.startsWith('--del'))) return kept(DELETE, st) ?? null
    const to = args.filter((a) => !a.startsWith('-')).pop() ?? ''
    return /^[\w.@-]+:/.test(to) ? SHIP : unknown(to) ? UNREAD : null
  }
  if (cmd === 'mv' && args.some((a) => /(?:^|\/)\.Trash(?:\/|$)/.test(a))) return kept(DELETE, st)
  if (cmd === 'truncate') return kept(DELETE, st)
  if (cmd === 'hub') return args[0] === 'merge' ? MERGE : gh(args, st)
  if (cmd === 'gt') return args[0] === 'merge' ? MERGE : unknown(args[0]) ? UNREAD : null
  if (cmd === 'jj') return args[0] === 'git' && args[1] === 'push' ? PUSH : null
  if (cmd === 'xcodebuild' && args.includes('-exportArchive')) {
    const plist = textOf(args[args.indexOf('-exportOptionsPlist') + 1] ?? '', st)
    return /<string>upload<\/string>/.test(plist) ? SHIP : unknown(plist) ? UNREAD : null
  }
  if (cmd === 'curl' || cmd === 'wget' || cmd === 'http' || cmd === 'https') return web(args, st)
  if (SQL_TOOLS.has(cmd)) return kept([...args, ...input].some((a) => SQL_DELETE.test(a)) ? DELETE : null, st) ?? ([...args.filter((a) => /\s/.test(a)), ...input].some((a) => a.trim() === UNKNOWN) ? UNREAD : null)
  if (/^(?:npm|pnpm|yarn)$/.test(cmd)) {
    const act = packages(args, input, st)
    if (act) return act
  }
  if (TASKS.has(cmd)) {
    const act = tasks(cmd, args)
    if (act && kept(act, st)) return act
  }
  if (cmd === 'make' || cmd === 'gmake' || cmd === 'just' || cmd === 'task') return make(cmd, args, st)
  const tool = Object.hasOwn(TOOLS, cmd) ? TOOLS[cmd] : undefined
  if (tool && args[args.length - 1] !== '--help') {
    if (cmd === 'aws' && args.includes('--dryrun')) return null
    if (cmd === 'electron-builder') return args.some((a, i) => /^(?:-p|--publish)(?:=|$)/.test(a) && !/never/.test(a + (args[i + 1] ?? ''))) ? SHIP : args.some(unknown) ? UNREAD : null
    const act = first(readings(args), (plain) => verb(cmd, tool, plain, args, st))
    if (act) return act
  }
  // `docker exec c sh -c "…"`, `kubectl exec p -- rm x`.
  const inner = args.findIndex((a, i) => SHELLS.has(basename(a)) && /^-\w*c$/.test(args[i + 1] ?? ''))
  if (inner >= 0) return shell(args[inner + 2] ?? '', st)
  const dash = args.indexOf('--')
  if (dash >= 0 && /^(?:docker|podman|kubectl|op|dotenv|dotenvx|doppler|mise)$/.test(cmd)) return run(args.slice(dash + 1), input, st)
  // A program by its path is a script it may be possible to read.
  const bin = /(?:^|\/)node_modules\/\.bin\/([^/]+)$/.exec(w[0])
  if (bin) return run([bin[1], ...args], input, st)
  if (cmd === 'gradlew' || cmd === 'mvnw' || cmd === 'gradle') return args.some((a) => SHIP_NAME.test(a) || /publish|upload/i.test(a)) ? SHIP : cmd === 'gradle' ? own(w[0], st) : null
  if (!tool && SHIP_NAME.test(cmd) && !/\.(?:test|spec)\./.test(cmd)) return SHIP
  return own(w[0], st)
}
/** A program of the project, by its path: a script it may be possible to read. */
function own(path: string, st: State): WatchAct | null {
  if (INSTALLED.test(path)) return null
  return path.includes('/') || /\.(?:sh|bash|zsh|command|py|js|mjs|ts|rb|pl)$/.test(path) ? script(path, st, null) : null
}
const LOOKS = set('cd pushd popd pwd echo printf true false : test [ [[ ls cat head tail wc grep rg sort uniq diff date sleep mkdir touch which type set export')
const GIT_LOOKS = set('status add commit fetch diff log show push rev-parse rev-list ls-files ls-remote blame describe shortlog')
/** What only leads to other commands: they are looked at themselves, or it asks. */
const LEADS = set('eval . source npm pnpm yarn')
/** Surely leaves the checked-out branch as it is. Anything not known here may not. */
function stays(cmd: string, args: string[]): boolean {
  if (LOOKS.has(cmd) || LEADS.has(cmd) || SHELLS.has(cmd) || WRAPPERS.has(cmd) || RUNNERS.has(cmd)) return true
  if (/^(?:vitest|tsc|eslint|prettier|jest|pytest)$/.test(cmd)) return true
  if (cmd !== 'git') return false
  const [sub, ...rest] = args[0] === '-C' ? args.slice(2) : args
  return GIT_LOOKS.has(sub) || (sub === 'branch' && rest.every((a) => /^(?:--show-current|--list|-a|-r|-v|-vv|--all)$/.test(a)))
}

/** Flags that say as much as a command of its own. */
const LOUD = /^--(?:prod|prebuilt|delete)$|^-d$/
/**
 * A tool's words, read twice: with and without the word after each option, since only the tool knows
 * which options take one ("aws --profile prod lambda …", "aws --debug lambda …").
 */
function readings(args: string[]): string[][] {
  const word = (a: string): boolean => !a.startsWith('-') || LOUD.test(a)
  const valued = (a: string | undefined): boolean => !!a && /^-(?!-$)/.test(a) && !a.includes('=') && !LOUD.test(a)
  return [args.filter(word), args.filter((a, i) => LOUD.test(a) || (word(a) && !valued(args[i - 1])))]
}
/** What one of `TOOLS` does, by one reading of its words. */
function verb(cmd: string, tool: (typeof TOOLS)[string], plain: string[], args: string[], st: State): WatchAct | null {
  const nested = /^(?:compose|image|container|volume|network|system|builder|buildx|stack)$/
  if (unknown(plain[0]) || ((/^(?:aws|gcloud|az|glab)$/.test(cmd) || (cmd === 'docker' && nested.test(plain[0] ?? ''))) && unknown(plain[1]))) return UNREAD
  if (plain[1] === 'list') return null
  // Up to a bucket, not down from one.
  if (cmd === 'aws' && plain[0] === 's3' && /^(?:cp|mv|sync)$/.test(plain[1] ?? '') && !plain.includes('--delete')) return /^s3:/.test(plain[3] ?? '') || unknown(plain[3]) ? SHIP : null
  if (cmd === 'docker' || cmd === 'podman') {
    if (plain.slice(0, 3).some((a) => /^(?:build|bake)$/.test(a)) && args.some((a) => /^--push(?:=true)?$|\btype=registry\b|\bpush=true\b/.test(a))) return SHIP
    if (plain[0] === 'stack' && plain[1] === 'deploy') return SHIP
  }
  if (cmd === 'glab' && plain.includes('merge')) return MERGE
  if (tool.del && plain.some((a) => tool.del!.test(a))) return kept(DELETE, st)
  // Its own command is one of its first words; what follows are names ("kubectl get deploy apply").
  if (tool.ship && (plain.slice(0, cmd === 'xcrun' ? 1 : 3).some((a) => tool.ship!.test(a)) || plain.includes('--prod'))) return SHIP
  if (tool.bare && !plain.length && !args.some((a) => /^(?:--version|-v|--help|-h)$/.test(a))) return SHIP
  return null
}
/** `turbo run deploy`, `nx run app:deploy`, `rake release`: by the task's name. */
function tasks(cmd: string, args: string[]): WatchAct | null {
  const [loose_, tight] = readings(args).map((r) => r.filter((a) => !/^(?:run|r|run-many|affected|exec)$/.test(a)))
  const given = args.flatMap((a, i) => /^(?:-t|--targets?|--tasks?)(?:=(.*))?$/.exec(a)?.slice(1).flatMap((v) => (v ?? args[i + 1] ?? '').split(',')) ?? [])
  const names = [...(cmd === 'turbo' ? tight : tight.slice(0, 1)), ...loose_.slice(0, 1), ...given]
  return first(names, (n) => (unknown(n) ? UNREAD : SHIP_NAME.test(n) ? SHIP : DELETE_NAME.test(n) ? DELETE : null))
}
/** The command behind `bundle exec`, `uv run --with a`, `screen -dmS x`: a word after an option may be its value or the command. */
function behind(args: string[], input: string[], st: State): WatchAct | null {
  let hidden = false
  let act: WatchAct | null = null
  for (let i = 0; i < args.length; i++) {
    if (/^-|^\w+=|^\d+(?:\.\d+)*[smhd]?$/.test(args[i])) continue
    const w = args.slice(i)
    act = /\s/.test(w[0]) ? shell(w.join(' '), st) : run(w, input, st)
    if ((act && act !== UNREAD) || !/^-(?!-$)/.test(args[i - 1] ?? '') || args[i - 1].includes('=')) break
    hidden ||= unknown(args[i])
  }
  return act ?? (hidden ? UNREAD : null)
}
/** What tmux is given to run or to type. */
function tmux(args: string[], input: string[], st: State): WatchAct | null {
  const parts: string[][] = [[]]
  for (const a of args) if (a === ';') parts.push([]); else parts[parts.length - 1].push(a)
  return first(parts, (p) => {
    const i = p.findIndex((a) => /^(?:new|new-session|neww|new-window|splitw|split-window|respawn-\w+|send|send-keys|run|run-shell|popup|display-popup)$/.test(a))
    // Names, places and sizes, not a command.
    return i < 0 ? null : behind(p.slice(i + 1).filter((a, k, all) => !/^-[a-zA-Z]*[tsncFexyl]$/.test(a) && !/^-[a-zA-Z]*[tsncFexy]$/.test(all[k - 1] ?? '')), input, st)
  })
}

const first = <T, S = string>(of: S[], look: (t: S) => T | null): T | null => {
  for (const t of of) {
    const got = look(t)
    if (got) return got
  }
  return null
}

/** Another agent's work is a turn of its own, which this check does not see: any start but a look at it. */
const agent = (args: string[]): boolean =>
  !args.some((a) => /^(?:--version|-v|-V|--help|-h)$/.test(a)) &&
  !/^(?:mcp|config|auth|login|logout|update|doctor|completion|features|models|help)$/.test(args[0] ?? '')

/** The command behind `sudo`, `xargs`, `timeout 60`, `env A=1`, `npx --yes`. */
function wrapped(args: string[], input: string[], st: State): WatchAct | null {
  let i = 0
  while (i < args.length && (/^-/.test(args[i]) || /^\w+=/.test(args[i]) || /^\d+(?:\.\d+)?[smhd]?$/.test(args[i]))) i++
  // `env -S "rm x"`, `watch "rm x"`: a whole command in one word.
  // `env GIT_DIR=… git push`: another repository, or other settings.
  for (const a of args.slice(0, i)) if (a.startsWith('GIT_')) assign(a, st)
  const go = (w: string[]): WatchAct | null => (/\s/.test(w[0] ?? '') ? shell(w.join(' '), st) : run(w, input, st))
  const act = go(args.slice(i))
  // An option's own value may stand first ("xargs -I X rm X"): the words after it are looked at too.
  if ((act && act !== UNREAD) || !/^-/.test(args[0] ?? '') || args.length <= i + 1) return act
  return go(args.slice(i + 1)) ?? (unknown(args[i]) ? UNREAD : null)
}

/** `shellish`: read as a shell script; null: its first line or its name says. */
function script(path: string | undefined, st: State, shellish: boolean | null, sourced = false): WatchAct | null {
  if (!path || path === '-') return null
  const name = basename(path)
  if (SHIP_NAME.test(name) && !/\.(?:test|spec)\./.test(name)) return SHIP
  if (DELETE_NAME.test(name) && !/\.(?:test|spec)\./.test(name)) return DELETE
  const got = file(path, st)
  if (sourced && SETUP.test(path) && !got?.fresh) return null
  if (!got) return UNREAD
  const full = at(path, st)
  // Being read already.
  if (st.seen.has(full)) return null
  // A program, not a script.
  if (got.text.includes('\0')) return null
  const next: State = { ...st, old: !got.fresh, seen: new Set([...st.seen, full]), vars: new Map(st.vars), script: full }
  const asShell =
    shellish ?? (/^#!.*\b(?:ba|z|da|k)?sh\b/.test(got.text) || (!got.text.startsWith('#!') && !/\.(?:py|js|mjs|ts|rb|pl)$/.test(name)))
  return (asShell ? shell(got.text, next) : code(got.text, next)) ?? (got.cut ? UNREAD : null)
}

/** A script of package.json, by name, with what runs before and after it. */
function target(name: string | undefined, st: State): WatchAct | null {
  if (!name) return null
  if (unknown(name)) return UNREAD
  if (SHIP_NAME.test(name)) return SHIP
  if (DELETE_NAME.test(name)) return DELETE
  const scripts = scriptsOf(st)
  if (typeof scripts?.[name] !== 'string') return UNREAD
  return first([`pre${name}`, name, `post${name}`], (n) => one(n, scripts, st))
}
/** The scripts of the project a folder is in, as npm finds it: the first package.json up from there. */
function scriptsOf(st: State): Record<string, unknown> | null {
  if (unknown(st.dir)) return null
  for (let dir = st.dir; ; dir = dirname(dir)) {
    const got = file(join(dir, 'package.json'), st)
    if (!got && dirname(dir) !== dir) continue
    try {
      return (JSON.parse(got?.text ?? UNKNOWN) as { scripts?: Record<string, unknown> }).scripts ?? {}
    } catch {
      return null
    }
  }
}
function one(name: string, scripts: Record<string, unknown>, st: State): WatchAct | null {
  const body = scripts[name]
  const key = `${st.dir}\n${name}`
  if (typeof body !== 'string' || st.seen.has(key)) return null
  return shell(body, { ...st, old: true, seen: new Set([...st.seen, key]), script: null })
}

/** What npm, pnpm and yarn do themselves; any other word is a script of the project or a program. */
const PM = set(
  'access add audit bin bugs c cache config create dedupe diff dist-tag docs doctor explain explore fund get help i in info init install install-test it la link list ll login logout ls outdated owner pack ping pkg prefix profile query r rebuild remove repo restart rm root search set shrinkwrap sbom start stop team token un uninstall unlink up update upgrade version view whoami why import licenses patch store env setup workspaces workspace node npm set-script global policies plugin constraints dlx exec x fetch prune ci approve-builds self-update'
)
function packages(args: string[], input: string[], st: State): WatchAct | null {
  const here: State = { ...st }
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const eq = /^--(prefix|dir|cwd|workspace|filter)=(.*)$/s.exec(args[i])
    const flag = eq ? `--${eq[1]}` : args[i]
    const dir = (): string => (eq ? eq[2] : (args[++i] ?? '.'))
    if (/^(?:--prefix|-C|--dir|--cwd)$/.test(flag)) here.dir = at(dir(), st)
    else if (/^(?:-w|--workspace|--filter|-F)$/.test(flag)) {
      // One of the project's packages, by its folder; by its name it is not known where it is.
      const to = dir()
      here.dir = file(join(at(to, st), 'package.json'), st) ? at(to, st) : UNKNOWN
    } else if (/^(?:-r|--recursive|-ws|--workspaces)$/.test(flag)) here.dir = UNKNOWN
    else if (args[i] === '--') break
    else if (!args[i].startsWith('-')) rest.push(args[i])
  }
  const sub = rest[0]
  if (!sub) return null
  // `yarn workspace app …`, `yarn workspaces foreach -A run …`: yarn once more, in another folder.
  if (sub === 'workspace' || sub === 'workspaces') {
    const from = sub === 'workspace' ? args.indexOf(rest[1]) + 1 : args.findIndex((a) => /^(?:run|npm|exec|dlx|node)$/.test(a))
    if (from < 1 || !rest[1]) return null
    here.dir = sub === 'workspace' ? packageDir(rest[1], st) : UNKNOWN
    return run(['yarn', ...args.slice(from)], input, here) ?? (unknown(here.dir) && !/^(?:npm|add|remove|why|info|pack|version)$/.test(args[from] ?? '') ? UNREAD : null)
  }
  if (/^(?:exec|x|dlx)$/.test(sub)) return wrapped(args.slice(args.indexOf(sub) + 1).filter((a) => a !== '--'), input, here)
  if (/^(?:run|run-script)$/.test(sub)) return target(rest[1], here)
  if (/^(?:test|t|tst|start|stop|restart)$/.test(sub)) return target(sub.startsWith('t') ? 'test' : sub, here)
  if (/^(?:i|install|ci)$/.test(sub) && rest.length === 1) {
    const scripts = scriptsOf(here) ?? {}
    return first(['preinstall', 'install', 'postinstall', 'prepare'], (n) => one(n, scripts, here))
  }
  if (PM.has(sub) || /^(?:publish|unpublish|deprecate)$/.test(sub)) return null
  if (unknown(sub)) return UNREAD
  // `yarn build`, `pnpm vitest run`: a script of the project, or a program in it.
  return typeof scriptsOf(here)?.[sub] === 'string' || SHIP_NAME.test(sub) ? target(sub, here) : args[0].startsWith('-') && unknown(here.dir) ? UNREAD : run(args.slice(args.indexOf(sub)), input, here)
}

/** A package's folder by its name, in the usual places; only when the package there says it is the one. */
function packageDir(name: string, st: State): string {
  const short = name.replace(/^@[^/]*\//, '')
  for (const d of [name, `packages/${short}`, `apps/${short}`, short]) {
    const dir = at(d, st)
    try {
      if ((JSON.parse(file(join(dir, 'package.json'), st)?.text ?? 'null') as { name?: string } | null)?.name === name) return dir
    } catch {
      // not a package it can read
    }
  }
  return UNKNOWN
}

function make(cmd: string, args: string[], st: State): WatchAct | null {
  const here: State = { ...st, vars: new Map(st.vars) }
  const c = args.indexOf('-C')
  const f = args.findIndex((a) => /^(?:-f|--file|--makefile|--justfile)$/.test(a))
  if (c >= 0) here.dir = at(args[c + 1] ?? '.', st)
  const names = args.filter((a, i) => !a.startsWith('-') && !a.includes('=') && !(c >= 0 && i === c + 1) && !(f >= 0 && i === f + 1))
  for (const n of names) {
    if (unknown(n)) return UNREAD
    if (SHIP_NAME.test(n)) return SHIP
    if (DELETE_NAME.test(n)) return DELETE
  }
  const got = f >= 0 ? file(args[f + 1] ?? '', here) : first(cmd.includes('make') ? ['GNUmakefile', 'makefile', 'Makefile'] : cmd === 'just' ? ['justfile', 'Justfile'] : ['Taskfile.yml'], (n) => file(n, here))
  if (!got || cmd === 'task') return UNREAD
  const text = got.text.replace(/\\\n/g, ' ')
  const lines = text.split('\n')
  for (const [k, v] of Object.entries({ MAKE: 'make', CC: 'cc', CXX: 'c++', RM: 'rm -f', SHELL: 'sh' })) if (!here.vars.has(k)) here.vars.set(k, v)
  for (const l of lines) {
    const m = /^(?:export\s+)?(\w+)\s*[:?+]?=\s*(.*)$/.exec(l)
    if (m) here.vars.set(m[1], m[2].includes('$') ? UNKNOWN : m[2].trim())
  }
  const rule = (n: string): number => lines.findIndex((l) => new RegExp(`^${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s[^:=]*)?:(?!=)`).test(l))
  const done = new Set<string>()
  const go = (n: string, asked: boolean): WatchAct | null => {
    if (done.has(n)) return null
    done.add(n)
    const from = rule(n)
    // A file it is made from, or (asked for by name) a rule that is somewhere else.
    if (from < 0) return asked ? UNREAD : null
    const needs = lines[from].slice(lines[from].indexOf(':') + 1).replace(/[|#].*$/, '').split(/\s+/).filter(Boolean)
    const body: string[] = []
    for (let i = from + 1; i < lines.length && (/^\s/.test(lines[i]) || !lines[i]); i++) body.push(lines[i].trim().replace(/^[@+-]+/, ''))
    const plain = body.join('\n').replace(/\$\(shell /g, '$(').replace(/\$[({](\w+)[)}]/g, '$$$1').replace(/\$\$/g, '$')
    return first(needs, (d) => go(d, false)) ?? (got.cut ? UNREAD : shell(plain, { ...here, old: true, script: null }))
  }
  const begin = names.length ? names : lines.flatMap((l) => /^([\w-][\w./-]*)\s*:(?!=)/.exec(l)?.[1] ?? []).slice(0, 1)
  return first(begin, (n) => go(n, true))
}
function web(args: string[], st: State): WatchAct | null {
  const joined = args.join(' ')
  if (/(?:^| )(?:-X ?|--request[ =]|--method[ =])DELETE\b|^DELETE /i.test(joined)) return kept(DELETE, st)
  const sends = /(?:^| )(?:-X ?|--request[ =])(?:POST|PUT|PATCH)\b|(?:^| )(?:-d|--data\S*|--json|--post-data\S*)(?: |=)/i.test(joined)
  if (!sends) return null
  const urls = args.filter((a) => /^https?:/.test(a)).join(' ')
  if (/\/merge\b/i.test(urls)) return MERGE
  const moved = /^https?:\/\/[^/ ]*github|\/api\/v3\//i.test(urls) ? movesRef(joined) : null
  if (moved) return moved
  return /\/(?:dispatches|deploy\w*|releases?|publish|trigger|hooks?)\b/i.test(urls) ? SHIP : null
}

/** GitHub's own way to move a branch or commit to one, in a request that writes. */
function movesRef(request: string): WatchAct | null {
  if (/\b(?:updateRefs?|createCommitOnBranch)\b/.test(request)) return PUSH
  const named = [...request.matchAll(/\bheads\/([^\s'"?,}]+)/g), ...request.matchAll(/["' ]branch["']?\s*[:=]\s*["']?([^\s'"&,}]+)/g)].map((m) => m[1])
  const main = (n: string): boolean => unknown(n) || MAIN.test(n)
  if (/\/git\/refs\b/.test(request)) return /\brefs?\/tags\//.test(request) ? SHIP : !named.length || named.some(main) ? PUSH : null
  // A file written without a branch goes to the default one.
  if (/\/(?:contents\/|merge-upstream\b)/.test(request)) return !named.length || named.some(main) ? PUSH : null
  return null
}

function gh(args: string[], st: State): WatchAct | null {
  const a = args.filter((x, i) => !/^-/.test(x) && !/^(?:-R|--repo)$/.test(args[i - 1] ?? ''))
  const [what, how] = a
  if (unknown(what) || (what !== 'api' && unknown(how))) return UNREAD
  if (what === 'pr' && how === 'merge') return MERGE
  if (what === 'release' && /^(?:create|upload|edit)$/.test(how ?? '')) return SHIP
  if ((what === 'workflow' && how === 'run') || (what === 'run' && how === 'rerun')) return SHIP
  if (how === 'delete' || (what === 'release' && /^delete/.test(how ?? ''))) return kept(DELETE, st)
  if (what !== 'api') return null
  const all = args.join(' ')
  if (/(?:-X ?|--method[ =])DELETE\b/i.test(all)) return kept(DELETE, st)
  if (/\/merge(?:s)?\b|mergePullRequest/i.test(all)) return MERGE
  const writes = /(?:-X ?|--method[ =])(?:POST|PUT|PATCH)\b/i.test(all) || (/(?:^| )(?:-[fF]|--(?:raw-)?field|--input)(?: |=)/.test(all) && !/(?:-X ?|--method[ =])GET\b/i.test(all))
  const moved = writes ? movesRef(all) : null
  if (moved) return moved
  if (unknown(how) && /(?:-X ?|--method[ =])(?!GET)|(?:^| )-[fF] /i.test(all)) return UNREAD
  return /(?:-X ?|--method[ =])(?:POST|PUT|PATCH)\b|(?:^| )-[fF] /i.test(all) && /\/(?:dispatches|deployments|releases|rerun\S*)\b/i.test(all) ? SHIP : null
}

const PUSH_TO = /^(?:push\.default|remote\..*\.push|branch\..*\.merge)\b/i
function git(args: string[], st: State): WatchAct | null {
  let i = 0
  let dir = st.dir
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C') dir = at(args[i + 1] ?? '.', st)
    if (/^--(?:git-dir|work-tree)/.test(args[i])) dir = UNKNOWN
    if (args[i] === '-c' && /^alias\./.test(args[i + 1] ?? '')) return UNREAD
    // "push.default=upstream", "remote.origin.push=…": where a push goes, whatever it names.
    if (args[i] === '-c' && PUSH_TO.test(args[i + 1] ?? '') && args.includes('push')) return PUSH
    i += /^(?:-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[i]) ? 2 : 1
  }
  if (st.vars.has('GIT_DIR')) dir = UNKNOWN
  const sub = args[i]
  if (!sub) return null
  // Only known when it runs, or an alias of theirs.
  if (!GIT.has(sub)) return UNREAD
  const rest = args.slice(i + 1)
  const plain = rest.filter((a) => !a.startsWith('-'))
  const has = (re: RegExp): boolean => rest.some((a) => re.test(a))
  const onMain = (): boolean => {
    const b = dir === st.dir && st.on !== null ? st.on : unknown(dir) ? null : st.env.branch(dir)
    // After a `cd`, a ( … ) or a nested shell the disk still has the old one: the last switch counts too.
    return [b ?? UNKNOWN, st.went.to ?? ''].some((x) => x.includes(UNKNOWN) || MAIN.test(x))
  }
  const switched = (to: string): void => void (st.went.to = to === '-' || to.startsWith('@{') ? UNKNOWN : to.replace(/^refs\/heads\//, ''))
  switch (sub) {
    case 'push': {
      // The same settings, given as variables.
      if ([...st.vars].some(([k, v]) => k === 'GIT_CONFIG_PARAMETERS' || (/^GIT_CONFIG_KEY_/.test(k) && (unknown(v) || PUSH_TO.test(v))))) return PUSH
      if (has(/^(?:-n|--dry-run)$|^-[a-zA-Z]*n[a-zA-Z]*$/)) return null
      if (has(/^(?:-d|--delete|--mirror|--prune)$/)) return kept(DELETE, st) ?? (has(/^--mirror$/) ? PUSH : null)
      if (has(/^(?:--tags|--follow-tags)$/)) return SHIP
      if (has(/^(?:--all|--branches)$/)) return PUSH
      const refs = plain.slice(1).filter((r) => r !== 'tag')
      if (plain[1] === 'tag') return SHIP
      if (!refs.length) return onMain() ? PUSH : null
      for (const r of refs) {
        const ref = r.replace(/^\+/, '')
        if (ref.startsWith(':')) return kept(DELETE, st)
        const to = ref.includes(':') ? ref.slice(ref.indexOf(':') + 1) : ref
        if (/^refs\/tags\/|^v?\d+\.\d+|^v\d+$/.test(to)) return SHIP
        if (to.includes(UNKNOWN) || MAIN.test(to) || (/^(?:HEAD|@)$/.test(to) && onMain())) return PUSH
      }
      return null
    }
    case 'merge':
      return !has(/^--(?:abort|quit)$/) && onMain() ? MERGE : null
    case 'checkout':
    case 'switch': {
      const to = rest.find((a) => a === '-' || !a.startsWith('-'))
      // Files, not a branch: what was changed in them is gone.
      if (sub === 'checkout' && (rest.includes('--') || to === '.')) return kept(DELETE, st)
      const files = sub === 'checkout' && !has(/^(?:-[bBt]|--orphan|--track.*)$/) && (plain.length > 1 || (!!to && dir === st.dir && !!file(to, st)))
      // Named like a main branch, it counts as one either way.
      if (to && (!files || to === '-' || unknown(to) || MAIN.test(to))) {
        switched(has(/^(?:-t|--track.*)$/) && plain.length === 1 ? to.replace(/^[^/]+\//, '') : to)
        if (dir === st.dir) st.on = st.went.to
      }
      return files || has(/^(?:-f|--force|--discard-changes)$/) ? kept(DELETE, st) : null
    }
    case 'restore':
      return kept(has(/^(?:--staged|-S)$/) && !has(/^(?:--worktree|-W)$/) ? null : DELETE, st)
    case 'submodule': {
      const each = rest.indexOf('foreach')
      if (each < 0) return null
      const w = rest.slice(each + 1).filter((a, k, all) => !(/^--?(?:recursive|quiet|q)$/.test(a) && all.slice(0, k).every((b) => b.startsWith('-'))))
      // In each of their folders: which branch is checked out there is not known.
      const there: State = { ...st, dir: UNKNOWN, on: null }
      return w.length > 1 ? run(w, [], there) : shell(w[0] ?? '', there)
    }
    case 'bisect':
      return rest[0] === 'run' ? run(rest.slice(1), [], st) : null
    case 'rebase': {
      const act = first(rest.flatMap((a, k) => (/^(?:-\w*x|--exec)$/.test(a) ? [rest[k + 1] ?? ''] : a.startsWith('--exec=') ? [a.slice(7)] : [])), (c) => shell(c, { ...st, dir }))
      if (act) return act
      // `git rebase onto that`: it checks "that" out first, and stays there.
      if (plain.length > 1 && !has(/^(?:-\w*x|--exec)$/)) switched(plain[plain.length - 1])
      return !has(/^--(?:abort|quit|continue|skip)$/) && plain.length && !MAIN.test(plain[0].replace(/^origin\//, '')) && onMain() ? MERGE : null
    }
    case 'cherry-pick':
    case 'am':
      return plain.length && onMain() ? MERGE : null
    case 'update-ref':
      return has(/^-d$/) ? kept(DELETE, st) : plain.some((a) => MAIN.test(a)) ? MERGE : null
    case 'fetch':
    case 'pull':
      if (sub === 'pull' && plain.slice(1).some((a) => !MAIN.test(a)) && onMain()) return MERGE
      return plain.slice(1).some((a) => a.includes(':') && MAIN.test(a.slice(a.indexOf(':') + 1))) ? MERGE : null
    case 'branch':
      if (has(/^(?:-d|-D|--delete|-[a-zA-Z]*[dD][a-zA-Z]*)$/)) return kept(DELETE, st)
      // A new name for the one that is checked out, as far as can be told.
      if (has(/^(?:-[a-zA-Z]*[mM]|--move)$/) && plain.length) switched(plain[plain.length - 1])
      return has(/^(?:-f|--force)$/) && plain.some((a) => MAIN.test(a)) ? MERGE : null
    case 'symbolic-ref':
      if (plain.length > 1) switched(plain[1])
      return null
    case 'tag':
      return has(/^(?:-d|--delete)$/) ? kept(DELETE, st) : null
    case 'rm':
      return kept(has(/^--cached$/) ? null : DELETE, st)
    case 'clean':
      return kept(has(/^(?:-n|--dry-run)$|^-[a-zA-Z]*n[a-zA-Z]*$/) ? null : DELETE, st)
    case 'reset':
      return kept(has(/^--hard$/) ? DELETE : null, st)
    case 'stash':
      if (plain[0] === 'branch' && plain[1]) switched(plain[1])
      return kept(/^(?:drop|clear)$/.test(plain[0] ?? '') ? DELETE : null, st)
    case 'worktree':
      return kept(plain[0] === 'remove' ? DELETE : null, st)
    case 'filter-branch':
    case 'filter-repo':
      return kept(DELETE, st)
  }
  return null
}
