import { basename, isAbsolute, join, normalize } from 'path'
import { isKeyword, lexShell, type ShellTok, type ShellWord } from './shell-lex'

/**
 * Does this command release, deploy, merge, push to a main branch or delete? Asked only in a turn an
 * Apple Watch message started (watch-turn.ts), before it runs: those need the person's yes there.
 *
 * It follows the command into `sh -c`, here-docs, `$(…)`, npm / make targets and scripts it can read.
 * It reads honest commands; it is not a wall against one written to get past it. NOT seen: a compiled
 * program, a script that starts another in a language other than the shell's, a name put together
 * while it runs, a script fetched from the web, what a git hook, a CI job or a scheduled task does
 * later, and a deletion inside a script that was there before the turn (builds and tests clean up
 * after themselves; its releases, deploys, merges and pushes are seen). Pure but for `ActEnv`.
 */
export type WatchAct = 'releases or deploys' | 'merges' | 'pushes to a main branch' | 'deletes'
export interface ActEnv {
  /** Where the command starts. */
  dir: string
  /** A script's text; `fresh`: written since the turn began. */
  read: (path: string) => { text: string; fresh?: boolean } | null
  /** The branch checked out in a folder; null: cannot tell, and that counts as a main one. */
  branch: (dir: string) => string | null
}

const SHIP: WatchAct = 'releases or deploys'
const MERGE: WatchAct = 'merges'
const PUSH: WatchAct = 'pushes to a main branch'
const DELETE: WatchAct = 'deletes'

const set = (s: string): Set<string> => new Set(s.split(' '))
const MAX_DEPTH = 6
/** Stands in a word for what is only known when it runs. */
const UNKNOWN = '\u0001'

const SHELLS = set('sh bash zsh dash ksh fish')
const LANGS = /^(?:python[\d.]*|node|bun|deno|tsx|ts-node|ruby|perl|php|osascript|swift)$/
const WRAPPERS = set('sudo doas env nohup time command builtin exec caffeinate nice timeout gtimeout xargs stdbuf setsid')
const RUNNERS = set('npx bunx pnpx uvx')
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
  fastlane: { ship: /^(?!action|actions|init|env|list|lanes|test|tests|scan|match|snapshot|-)/ },
  xcrun: { ship: /^(?:altool|iTMSTransporter|notarytool)$/, del: /^(?:delete|erase)$/ },
  glab: { ship: /^(?:release|run|trigger|retry|play)$/, del: /^delete$/ },
  'redis-cli': { del: /^(?:flushall|flushdb|del|unlink)$/i },
  tmutil: { del: /^delete/ },
  diskutil: { del: /erase|delete|partition/i }
}

/** Loose reading of code in another language, or of a command that cannot be followed. */
const LOOSE: [RegExp, WatchAct][] = [
  [/\bgit\b[^\n]{0,80}\bpush\b(?![^\n]{0,80}--dry-run)/, PUSH],
  [/\bgh\b[^\n]{0,20}\bpr\b[^\n]{0,10}\bmerge\b|\bglab\b[^\n]{0,10}\bmr\b[^\n]{0,10}\bmerge\b/, MERGE],
  [/\bgh\b[^\n]{0,10}\b(?:release\b[^\n]{0,10}\b(?:create|upload|edit)|workflow\b[^\n]{0,10}\brun)\b/, SHIP],
  [/\b(?:npm|pnpm|yarn|cargo|poetry)\b['", ]{1,6}publish\b|\b(?:vercel|netlify|firebase|fly|flyctl|wrangler|serverless|sls|cdk|sam|gcloud)\b[^\n]{0,60}(?:\bdeploy\b|--prod\b)/, SHIP],
  [/\b(?:kubectl|terraform|tofu|helm)\b[^\n]{0,60}\b(?:apply|upgrade|install|rollout|replace|patch)\b|\bdocker\b['", ]{1,6}push\b|\baltool\b|\bfastlane\b/, SHIP],
  [/\b(?:rmtree|rmSync|unlinkSync|rmdirSync|rm_rf|removeSync)\b|\bos\.(?:remove|unlink|rmdir|removedirs)\b|\.unlink\(|\bfs(?:\.promises|p)?\.(?:rm|unlink|rmdir)\b|\bFile\.delete\b|\bFileUtils\.rm|\bremoveItem\b/, DELETE],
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
  /** Files this very command writes, by path. */
  made: Map<string, string>
  /** What a `git checkout x` earlier in the command switched to. */
  on: string | null
  depth: number
  /** Inside a script that was there before the turn: its own clean-up is not asked about. */
  old: boolean
  seen: Set<string>
}

export function watchActIn(command: string, env: ActEnv): WatchAct | null {
  const st: State = { env, dir: env.dir, vars: new Map(), made: new Map(), on: null, depth: 0, old: false, seen: new Set() }
  return shell(command, st)
}

const kept = (act: WatchAct | null, st: State): WatchAct | null => (act === DELETE && st.old ? null : act)

function shell(text: string, st: State): WatchAct | null {
  if (st.depth >= MAX_DEPTH) return null
  let toks: ShellTok[]
  try {
    toks = lexShell(text.replace(/^#![^\n]*\n/, '\n'))
  } catch {
    return kept(loose(text), st)
  }
  return list(toks, { ...st, depth: st.depth + 1 })
}

function list(toks: ShellTok[], st: State): WatchAct | null {
  let words: ShellWord[] = []
  let docs: string[] = []
  let to: string[] = []
  let piped: string | null = null
  const flush = (op: string): WatchAct | null => {
    const act = words.length ? simple(words, docs, to, piped, st) : null
    // What `echo …` or `cat file` hands to the next command of a pipe.
    piped = op === '|' && words.length ? output(words, docs, st) : null
    words = []
    docs = []
    to = []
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
      const target = value(t.to, st)
      if (t.redirect === '<<<') docs.push(target)
      else if (t.redirect.includes('>')) to.push(target)
      else if (t.redirect === '<') docs.push(file(target, st)?.text ?? '')
    } else {
      const act = flush(t.op)
      if (act) return act
    }
  }
  return flush('')
}

function value(w: ShellWord, st: State): string {
  return w.pieces
    .map((p) => ('lit' in p ? p.lit : 'name' in p ? (st.vars.get(p.name) ?? UNKNOWN) : UNKNOWN))
    .join('')
}
const at = (path: string, st: State): string => normalize(isAbsolute(path) ? path : join(st.dir, path))
function file(path: string, st: State): { text: string; fresh?: boolean } | null {
  if (!path || path.includes(UNKNOWN)) return null
  const full = at(path, st)
  const made = st.made.get(full)
  return made !== undefined ? { text: made, fresh: true } : st.env.read(full)
}

/** The text a plain `echo`, `printf` or `cat` writes, or null. */
function output(words: ShellWord[], docs: string[], st: State): string | null {
  const w = words.map((x) => value(x, st))
  const cmd = basename(w[0] ?? '')
  if (cmd === 'echo' || cmd === 'printf') return w.slice(1).join(' ')
  if (cmd !== 'cat' && cmd !== 'tee') return null
  const files = w.slice(1).filter((x) => !x.startsWith('-'))
  return cmd === 'tee' || !files.length ? docs.join('\n') : files.map((f) => file(f, st)?.text ?? '').join('\n')
}

function simple(words: ShellWord[], docs: string[], to: string[], piped: string | null, st: State): WatchAct | null {
  let w = words.map((x) => value(x, st))
  while (w.length && isKeyword(w[0])) w = w.slice(1)
  while (w.length && /^\w+=/.test(w[0])) {
    const eq = w[0].indexOf('=')
    st.vars.set(w[0].slice(0, eq), w[0].slice(eq + 1))
    w = w.slice(1)
  }
  if (!w.length) return null
  const said = output(words.slice(-w.length), docs, st) ?? piped
  if (said !== null && /^(?:echo|printf|cat|tee)$/.test(basename(w[0])))
    for (const f of [...to, ...(basename(w[0]) === 'tee' ? w.slice(1).filter((x) => !x.startsWith('-')) : [])])
      if (!f.includes(UNKNOWN)) st.made.set(at(f, st), (st.made.get(at(f, st)) ?? '') + said + '\n')
  return run(w, [...docs, ...(piped === null ? [] : [piped])], st)
}

/** One command, its words known: what it does. `input`: what it reads from. */
function run(w: string[], input: string[], st: State): WatchAct | null {
  if (!w.length || st.depth >= MAX_DEPTH) return null
  const cmd = basename(w[0])
  const args = w.slice(1)
  if (cmd === 'cd' || cmd === 'pushd') {
    const to = args.find((a) => !a.startsWith('-'))
    if (to && !to.includes(UNKNOWN)) st.dir = at(to, st)
    return null
  }
  if (cmd === 'export') {
    for (const a of args) {
      const eq = a.indexOf('=')
      if (eq > 0) st.vars.set(a.slice(0, eq), a.slice(eq + 1))
    }
    return null
  }
  // What xargs adds is not known, only that there is something.
  if (WRAPPERS.has(cmd)) return wrapped(cmd === 'xargs' && args.length ? [...args, '{}'] : args, input, st)
  if (RUNNERS.has(cmd)) return wrapped(args, input, st)
  if (cmd === 'eval') return shell(args.join(' '), st)
  if (cmd === '.' || cmd === 'source') return script(args[0], st, true)
  if (SHELLS.has(cmd)) {
    const c = args.findIndex((a) => /^-\w*c$/.test(a))
    if (c >= 0) return shell(args[c + 1] ?? '', st)
    const f = args.find((a) => !a.startsWith('-'))
    if (f) return script(f, st, true)
    return first(input, (t) => shell(t, st))
  }
  if (LANGS.test(cmd)) {
    if ((cmd === 'bun' || cmd === 'deno') && /^(?:run|task|x|publish|deploy)$/.test(args[0] ?? '')) {
      if (args[0] === 'x') return wrapped(args.slice(1), input, st)
      return /^(?:publish|deploy)$/.test(args[0]) ? SHIP : (target(args[1], st) ?? script(args[1], st, false))
    }
    const e = args.findIndex((a) => /^(?:-\w*[cep]|--eval|--print|-r)$/.test(a))
    if (e >= 0 && !(cmd === 'node' && args[e] === '-r')) return kept(loose(args[e + 1] ?? ''), st)
    const f = args.find((a) => !a.startsWith('-'))
    if (f) return script(f, st, false)
    return first(input, (t) => kept(loose(t), st))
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
  if (cmd === 'rsync') return kept(args.some((a) => a.startsWith('--del')) ? DELETE : null, st)
  if (cmd === 'curl' || cmd === 'wget' || cmd === 'http' || cmd === 'https') return web(args, st)
  if (SQL_TOOLS.has(cmd)) return kept([...args, ...input].some((a) => SQL_DELETE.test(a)) ? DELETE : null, st)
  if (/^(?:npm|pnpm|yarn)$/.test(cmd)) {
    const act = packages(args, input, st)
    if (act) return act
  }
  if (cmd === 'make' || cmd === 'gmake' || cmd === 'just' || cmd === 'task') return make(cmd, args, st)
  const tool = Object.hasOwn(TOOLS, cmd) ? TOOLS[cmd] : undefined
  if (tool) {
    const plain = args.filter((a) => !a.startsWith('-') || /^--(?:prod|prebuilt|delete)$|^-d$/.test(a))
    if (cmd === 'aws' && args.includes('--dryrun')) return null
    if (cmd === 'glab' && plain.includes('merge')) return MERGE
    if (tool.del && plain.some((a) => tool.del!.test(a))) return kept(DELETE, st)
    // Its own command is one of its first words; what follows are names ("kubectl get deploy apply").
    if (tool.ship && (plain.slice(0, cmd === 'xcrun' ? 1 : 3).some((a) => tool.ship!.test(a)) || plain.includes('--prod'))) return SHIP
    if (tool.bare && !plain.length && !args.some((a) => /^(?:--version|-v|--help|-h)$/.test(a))) return SHIP
  }
  // `docker exec c sh -c "…"`, `kubectl exec p -- rm x`.
  const inner = args.findIndex((a, i) => SHELLS.has(basename(a)) && /^-\w*c$/.test(args[i + 1] ?? ''))
  if (inner >= 0) return shell(args[inner + 2] ?? '', st)
  const dash = args.indexOf('--')
  if (dash >= 0 && /^(?:docker|podman|kubectl|op|dotenv|doppler)$/.test(cmd)) return run(args.slice(dash + 1), input, st)
  // A program by its path is a script it may be possible to read.
  if (w[0].includes('/') || /\.(?:sh|bash|zsh|command|py|js|mjs|ts|rb|pl)$/.test(w[0])) return script(w[0], st, null)
  return null
}

const first = (texts: string[], look: (t: string) => WatchAct | null): WatchAct | null => {
  for (const t of texts) {
    const act = look(t)
    if (act) return act
  }
  return null
}

/** The command behind `sudo`, `xargs`, `timeout 60`, `env A=1`, `npx --yes`. */
function wrapped(args: string[], input: string[], st: State): WatchAct | null {
  let i = 0
  while (i < args.length && (/^-/.test(args[i]) || /^\w+=/.test(args[i]) || /^\d+(?:\.\d+)?[smhd]?$/.test(args[i]))) i++
  // An option's own value may stand first ("xargs -I X rm X"): the words after it are looked at too.
  return run(args.slice(i), input, st) ?? (/^-/.test(args[0] ?? '') && args.length > i + 1 ? run(args.slice(i + 1), input, st) : null)
}

/** `shellish`: read as a shell script; null: its first line or its name says. */
function script(path: string | undefined, st: State, shellish: boolean | null): WatchAct | null {
  if (!path || path === '-') return null
  const name = basename(path)
  if (SHIP_NAME.test(name) && !/\.(?:test|spec)\./.test(name)) return SHIP
  if (DELETE_NAME.test(name) && !/\.(?:test|spec)\./.test(name)) return DELETE
  const got = file(path, st)
  if (!got) return null
  const full = at(path, st)
  if (st.seen.has(full)) return null
  const next: State = { ...st, old: !got.fresh, seen: new Set([...st.seen, full]), vars: new Map(st.vars), depth: st.depth + 1 }
  const asShell =
    shellish ?? (/^#!.*\b(?:ba|z|da|k)?sh\b/.test(got.text) || (!got.text.startsWith('#!') && !/\.(?:py|js|mjs|ts|rb|pl)$/.test(name)))
  // A program, not a script.
  if (got.text.includes('\0')) return null
  return asShell ? shell(got.text, next) : kept(loose(got.text), next)
}

/** A script of package.json, by name. */
function target(name: string | undefined, st: State): WatchAct | null {
  if (!name) return null
  if (SHIP_NAME.test(name)) return SHIP
  if (DELETE_NAME.test(name)) return DELETE
  let body: unknown
  const got = file('package.json', st)
  try {
    body = (JSON.parse(got?.text ?? '{}') as { scripts?: Record<string, unknown> }).scripts?.[name]
  } catch {
    return null
  }
  const key = `${st.dir}\n${name}`
  if (typeof body !== 'string' || st.seen.has(key)) return null
  return shell(body, { ...st, old: true, seen: new Set([...st.seen, key]), depth: st.depth + 1 })
}

function packages(args: string[], input: string[], st: State): WatchAct | null {
  const here: State = { ...st }
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (/^(?:--prefix|-C|--dir|--cwd)$/.test(args[i])) here.dir = at(args[++i] ?? '.', st)
    else if (/^--(?:prefix|dir|cwd)=/.test(args[i])) here.dir = at(args[i].slice(args[i].indexOf('=') + 1), st)
    else if (/^(?:-w|--workspace|--filter|-F)$/.test(args[i])) i++
    else if (!args[i].startsWith('-')) rest.push(args[i])
  }
  const sub = rest[0]
  if (/^(?:exec|x|dlx)$/.test(sub ?? '')) return wrapped(args.slice(args.indexOf(sub) + 1).filter((a) => a !== '--'), input, here)
  return target(/^(?:run|run-script)$/.test(sub ?? '') ? rest[1] : sub, here)
}

function make(cmd: string, args: string[], st: State): WatchAct | null {
  const here: State = { ...st }
  const c = args.indexOf('-C')
  if (c >= 0) here.dir = at(args[c + 1] ?? '.', st)
  const names = args.filter((a, i) => !a.startsWith('-') && !a.includes('=') && !(c >= 0 && i === c + 1))
  const text = cmd.includes('make') ? (file('Makefile', here) ?? file('makefile', here))?.text : file(cmd === 'just' ? 'justfile' : 'Taskfile.yml', here)?.text
  const lines = (text ?? '').split('\n')
  for (const n of names) {
    if (SHIP_NAME.test(n)) return SHIP
    if (DELETE_NAME.test(n)) return DELETE
    const from = lines.findIndex((l) => l.startsWith(`${n}:`) || l.startsWith(`${n} :`))
    if (from < 0) continue
    const body: string[] = []
    for (let i = from + 1; i < lines.length && (/^\s/.test(lines[i]) || !lines[i]); i++) body.push(lines[i].trim().replace(/^[@-]+/, ''))
    const act = shell(body.join('\n').replace(/\$\((\w+)\)/g, '$$$1'), { ...here, old: true, depth: here.depth + 1 })
    if (act) return act
  }
  return null
}

function web(args: string[], st: State): WatchAct | null {
  const joined = args.join(' ')
  if (/(?:^| )(?:-X ?|--request[ =]|--method[ =])DELETE\b|^DELETE /i.test(joined)) return kept(DELETE, st)
  const sends = /(?:^| )(?:-X ?|--request[ =])(?:POST|PUT|PATCH)\b|(?:^| )(?:-d|--data\S*|--json|--post-data\S*)(?: |=)/i.test(joined)
  if (!sends) return null
  const urls = args.filter((a) => /^https?:/.test(a)).join(' ')
  if (/\/merge\b/i.test(urls)) return MERGE
  return /\/(?:dispatches|deploy\w*|releases?|publish|trigger|hooks?)\b/i.test(urls) ? SHIP : null
}

function gh(args: string[], st: State): WatchAct | null {
  const a = args.filter((x, i) => !/^-/.test(x) && !/^(?:-R|--repo)$/.test(args[i - 1] ?? ''))
  const [what, how] = a
  if (what === 'pr' && how === 'merge') return MERGE
  if (what === 'release' && /^(?:create|upload|edit)$/.test(how ?? '')) return SHIP
  if ((what === 'workflow' && how === 'run') || (what === 'run' && how === 'rerun')) return SHIP
  if (how === 'delete' || (what === 'release' && /^delete/.test(how ?? ''))) return kept(DELETE, st)
  if (what !== 'api') return null
  const all = args.join(' ')
  if (/(?:-X ?|--method[ =])DELETE\b/i.test(all)) return kept(DELETE, st)
  if (/\/merge(?:s)?\b|mergePullRequest/i.test(all)) return MERGE
  return /(?:-X ?|--method[ =])(?:POST|PUT|PATCH)\b|(?:^| )-[fF] /i.test(all) && /\/(?:dispatches|deployments|releases|rerun\S*)\b/i.test(all) ? SHIP : null
}

function git(args: string[], st: State): WatchAct | null {
  let i = 0
  let dir = st.dir
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C') dir = at(args[i + 1] ?? '.', st)
    i += /^(?:-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[i]) ? 2 : 1
  }
  const sub = args[i]
  const rest = args.slice(i + 1)
  const plain = rest.filter((a) => !a.startsWith('-'))
  const has = (re: RegExp): boolean => rest.some((a) => re.test(a))
  const onMain = (): boolean => {
    const b = dir === st.dir && st.on !== null ? st.on : st.env.branch(dir)
    return b === null || b.includes(UNKNOWN) || MAIN.test(b)
  }
  switch (sub) {
    case 'push': {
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
        if (/^refs\/tags\/|^v?\d+\.\d+/.test(to)) return SHIP
        if (to.includes(UNKNOWN) || MAIN.test(to) || (/^(?:HEAD|@)$/.test(to) && onMain())) return PUSH
      }
      return null
    }
    case 'merge':
      return !has(/^--(?:abort|quit)$/) && onMain() ? MERGE : null
    case 'checkout':
    case 'switch': {
      const to = plain[0]
      if (to && !rest.includes('--') && dir === st.dir) st.on = to
      return null
    }
    case 'update-ref':
      return has(/^-d$/) ? kept(DELETE, st) : plain.some((a) => MAIN.test(a)) ? MERGE : null
    case 'fetch':
    case 'pull':
      return plain.slice(1).some((a) => a.includes(':') && MAIN.test(a.slice(a.indexOf(':') + 1))) ? MERGE : null
    case 'branch':
      if (has(/^(?:-d|-D|--delete|-[a-zA-Z]*[dD][a-zA-Z]*)$/)) return kept(DELETE, st)
      return has(/^(?:-f|--force)$/) && plain.some((a) => MAIN.test(a)) ? MERGE : null
    case 'tag':
      return has(/^(?:-d|--delete)$/) ? kept(DELETE, st) : null
    case 'rm':
      return kept(has(/^--cached$/) ? null : DELETE, st)
    case 'clean':
      return kept(has(/^(?:-n|--dry-run)$|^-[a-zA-Z]*n[a-zA-Z]*$/) ? null : DELETE, st)
    case 'reset':
      return kept(has(/^--hard$/) ? DELETE : null, st)
    case 'stash':
      return kept(/^(?:drop|clear)$/.test(plain[0] ?? '') ? DELETE : null, st)
    case 'worktree':
      return kept(plain[0] === 'remove' ? DELETE : null, st)
    case 'filter-branch':
    case 'filter-repo':
      return kept(DELETE, st)
  }
  return null
}
