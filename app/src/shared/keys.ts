/**
 * Keys an agent needs but must not see (2026-12-22, "have a feature where the agent pops up a text
 * file and then I can safely paste the key there, and the agent cannot see it"). The rules, with
 * nothing of Electron in them; main/keys.ts has the tools and the wiring.
 *
 * Two places a key can go, and they promise different things:
 *  - KEPT (the default): sealed in <userData>/keys.vault. An agent uses it by name with
 *    run_with_key; Superagent hands it to that one command and tries to hide it in what comes back.
 *  - A FILE (a kubeconfig, a line in .env): for a program that reads its key from there by itself.
 *    Any agent with a shell can read that file afterwards; the card says so in those words.
 */

// --- What is asked --------------------------------------------------------------------------------

export type KeyDest =
  | { kind: 'kept' }
  /** The whole pasted text is the file, or (with `variable`) one NAME=value line in it. */
  | { kind: 'file'; path: string; variable?: string }

export interface KeyAskItem {
  id: string
  name: string
  dest: KeyDest
}

/** An open request, as kept (sealed) until it is answered: never a value in it. */
export interface KeyAsk {
  id: string
  chatId: string
  workspaceId: string
  reason: string
  items: KeyAskItem[]
  createdAt: number
  /** Names already saved from it, when only some could be. */
  saved?: string[]
}

/** Something the person has to tick before the key goes there. */
export type KeyCheck = 'replace-key' | 'replace-file' | 'replace-variable' | 'git-tracked'

export interface KeyItemView {
  id: string
  name: string
  kind: 'kept' | 'file' | 'variable'
  /** Full path of the file, links resolved. */
  path?: string
  variable?: string
  checks: { code: KeyCheck; text: string }[]
  notes: string[]
  /** It cannot be written there at all, and why. */
  blocked?: string
}

/** What the card draws. */
export interface KeyAskView {
  id: string
  chatId: string
  workspaceId: string
  /** The conversation that asks, by its title. */
  chatTitle: string
  project: string
  reason: string
  items: KeyItemView[]
}

/** What the card sends back. A value left empty is a key the person does not give. */
export interface KeyAnswer {
  values: { id: string; text: string }[]
  confirmed: { id: string; code: KeyCheck }[]
  /** Files the text was read from that the person wants in the Trash afterwards. */
  trash?: string[]
}

export type KeyAnswerResult =
  { ok: true } | { ok: false; error?: string; errors?: Record<string, string>; view?: KeyAskView }

/** What Settings and agents may know about a kept key. */
export interface KeyMeta {
  id: string
  name: string
  workspaceId: string
  shape: KeyShape
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
  useCount: number
  /** Commands the person said "Always allow" to. `wide`: also when the code behind them changes. */
  allowed?: { id: string; label: string; wide?: true }[]
  /** Superagent's own (the App Store Connect key of the Builds page): no agent can use it. The projects. */
  own?: string[]
  /** "Allow for 1 hour" that still runs (main/key-hour.ts). `chat`: the conversation it is for. */
  hours?: { id: string; label: string; chat: string; until: number }[]
}

export const KEY_MAX = 256 * 1024
export const KEYS_PER_ASK = 6
export const ASKS_PER_CHAT = 5

// Letters of any script: a person's language, not only ASCII.
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,59}$/u

export function cleanKeyName(raw: string): string | null {
  const n = raw.trim()
  return NAME.test(n) ? n : null
}

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/

// Every control character and every letter that shows nothing, looks like a space or reorders the rest
// (blank Hangul and Braille, variation selectors, tags, no-break spaces), spelled out: on a card a
// person decides from, nothing may look like something else.
const INVISIBLE =
  /(?! )[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/gu

export function visible(s: string): string {
  return s.replace(INVISIBLE, (c) => {
    const n = c.codePointAt(0)!.toString(16)
    return n.length > 4 ? `\\u{${n}}` : '\\u' + n.padStart(4, '0')
  })
}

/** The agent's reason: one plain line. */
export function cleanReason(raw: string, max = 300): string {
  const s = visible(raw.replace(/\s+/g, ' ').trim())
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s
}

export const SAYS_MAX = 160

/**
 * What a command is for, in the agent's words, as the use card quotes it (Claude says: “…”). It is a
 * claim: no quotation mark of its own may end the quote and let the rest pass for Superagent's words.
 */
export function agentSays(raw: string): string {
  return cleanReason(raw.replace(/["“”„‟«»‹›＂❝❞〝〞〟]/g, "'"), SAYS_MAX)
}

// --- What was pasted ------------------------------------------------------------------------------

export type KeyShape = 'one line' | 'kubeconfig' | 'PEM key' | 'JSON file' | 'text file'

export function shapeOf(text: string): KeyShape {
  const t = text.trim()
  if (/^-----BEGIN [A-Z0-9 ]+-----/m.test(t)) return 'PEM key'
  if (/^\s*["']?clusters["']?\s*:/m.test(t) && /["']?users["']?\s*:/.test(t)) return 'kubeconfig'
  if (t.startsWith('{')) {
    try {
      JSON.parse(t)
      return 'JSON file'
    } catch {
      // not JSON
    }
  }
  return t.includes('\n') ? 'text file' : 'one line'
}

/** What is stored: a single line without the spaces and line end a copy brings along; a file as it is. */
export function tidyValue(text: string): string {
  const t = text.replace(/^\uFEFF/, '')
  return t.trim().includes('\n') ? t : t.trim()
}

export function valueProblem(text: string): string | null {
  if (!text.trim()) return 'Nothing was pasted'
  if (text.length > KEY_MAX) return 'That is too long for a key (256 KB at most)'
  if (text.includes('\u0000') || text.includes('\ufffd')) return 'That is not a text file'
  return null
}

// --- A line in a .env file ------------------------------------------------------------------------

/** NAME=value as dotenv, a shell and Docker's reader agree on it, or null when none can hold it. */
export function envLine(name: string, value: string): string | null {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return `${name}=${value}`
  if (!value.includes("'")) return `${name}='${value}'`
  if (!/["\\$`]/.test(value)) return `${name}="${value}"`
  return null
}

/** Where NAME is set in a .env text: [start, end) of each assignment, a quoted value over several lines included. */
function assignments(text: string, name: string): [number, number][] {
  const out: [number, number][] = []
  // Read from the top, so a line inside another variable's quoted value is not taken for one.
  const re = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*=[ \t]*/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    let end = re.lastIndex
    const q = text[end]
    if (q === '"' || q === "'" || q === '`') {
      let i = end + 1
      while (i < text.length && text[i] !== q) i += q === '"' && text[i] === '\\' ? 2 : 1
      if (i < text.length) end = i
    }
    const nl = text.indexOf('\n', end)
    end = nl < 0 ? text.length : nl + 1
    if (m[1] === name) out.push([m.index, end])
    re.lastIndex = Math.max(end, m.index + 1)
  }
  return out
}

export function hasEnv(text: string, name: string): boolean {
  return assignments(text, name).length > 0
}

/** The text with NAME set to this line: in place of the first one there, later ones taken out, else at the end. */
export function setEnv(text: string, name: string, line: string): string {
  const at = assignments(text, name)
  if (!at.length) return text + (text && !text.endsWith('\n') ? '\n' : '') + line + '\n'
  let out = text
  for (const [s, e] of at.slice(1).reverse()) out = out.slice(0, s) + out.slice(e)
  return out.slice(0, at[0][0]) + line + '\n' + out.slice(at[0][1])
}

// --- A command that uses a kept key ---------------------------------------------------------------

/**
 * How a command gets the key, safest first.
 *  pipe  – read once from /dev/fd/N, a pipe only that command holds: never on disk, not in `ps`.
 *  stdin – the same, on its standard input.
 *  file  – a private temporary file, removed when the command ends.
 *  env   – an environment variable.
 * With file and env, any program running as the person could look while the command runs.
 */
export type KeyGiveAs = 'pipe' | 'stdin' | 'file' | 'env'

export interface KeyUse {
  key: string
  as: KeyGiveAs
  /** For env: the variable that holds the key. For pipe and file: a variable that holds the path. */
  env?: string
  /** Text around the key, `{{key}}` where it goes (a kubeconfig around a token, an .npmrc line). */
  template?: string
}

const baseOf = (program: string): string => (program.split('/').pop() ?? program).toLowerCase()

/** Programs that print, copy, re-code or pass on whatever they are given, and those that start others. */
const REFUSED = new Set(
  (
    'sh bash zsh dash fish ksh csh tcsh env xargs sudo doas su nohup nice time timeout gtimeout watch script expect ' +
    'parallel find command exec eval cat tac head tail less more bat nl rev cut paste tr sed gsed awk gawk mawk grep egrep ' +
    'fgrep rg ag sort uniq tee dd cp mv ln install ditto rsync tar gtar zip gzip bzip2 xz zstd base64 base32 basenc xxd od ' +
    'hexdump strings fold fmt diff cmp comm split wc shasum md5 openssl gpg age nc ncat netcat socat telnet printenv plutil ' +
    'pbcopy open osascript say screen tmux launchctl at crontab vi vim nvim nano emacs ed ex jq yq'
  ).split(' ')
)
const INTERPRETER =
  /^((python|pypy|node|nodejs|ruby|perl|php|lua|tclsh)[\d.]*|deno|bun|swift|rscript|java|go)$/
const RUNNER =
  /^(git|npm|npx|pnpm|yarn|bunx|make|gmake|just|rake|gradle|gradlew|mvn|cargo|uv|uvx|poetry|pipx|pip\d*|tsx|ts-node|task|docker|docker-compose|podman)$/
/** Tools that load code or settings from the folder they run in (terraform's *.tf, a chart, a playbook). */
const PROJECT_TOOL =
  /^(terraform|tofu|terragrunt|helm|helmfile|kustomize|skaffold|tilt|pulumi|cdk|cdktf|sam|packer|vagrant|ansible.*|ssh|scp|sftp|mosh|serverless|sls|vercel|netlify|wrangler|flyctl|fly|heroku|firebase|eas|expo|fastlane|bazel|sbt|xcodebuild|pod|bundle|composer|dotnet|nx|turbo|vite|webpack|jest|vitest|pytest|mocha|playwright|gh|glab|act|direnv|mise|nix)$/
/** kubectl's own commands: any other word starts a program named kubectl-<word> from the PATH. */
const KUBECTL = new Set(
  (
    'create expose run set explain get edit delete rollout scale autoscale certificate cluster-info top cordon uncordon drain ' +
    'taint describe logs attach exec port-forward proxy cp auth debug events diff apply patch replace wait kustomize label ' +
    'annotate completion alpha api-resources api-versions config plugin version options help'
  ).split(' ')
)
/** An interpreter or a runner by name. */
export const runsCode = (program: string): boolean => {
  const n = baseOf(program).replace(/\.(exe|cmd|bat|com|ps1)$/, '')
  return INTERPRETER.test(n) || RUNNER.test(n)
}
const INLINE =
  /^(-c|-e|-p|-r|-E|-pe|-ne|-i|--eval|--print|--interactive|eval|repl)$|^-[a-zA-Z]*[ce]$|^--(eval|print)=/
/** Switches whose next word is code loaded first, not the script: `--import ./x.mjs -e "…"`. */
const LOADS = /^(-r|--(import|require|preload|(experimental-)?loader))$/
/** Code written as an address (`--import data:text/javascript,…`). Blanks in it are dropped, as node does. */
const isDataUrl = (a: string): boolean =>
  // eslint-disable-next-line no-control-regex
  /^(--[a-z-]+=)?data:/i.test(a.replace(/[\0-\x20]/g, ''))

/** node's switches that take the next word as their value (its own list, 22.23), beside those in LOADS. */
const NODE_TAKES = new RegExp(
  '^(-C|--(' +
    'conditions|title|run|input-type|env-file(-if-exists)?|(inspect|debug)-port|inspect-publish-uid|' +
    'watch-(path|kill-signal)|test-(concurrency|timeout|shard|(name|skip)-pattern|reporter(-destination)?|coverage-\\w+)|' +
    '(diagnostic|report|icu-data|cpu-prof|heap-prof)-dir|(cpu|heap)-prof-(name|interval)|report-(filename|signal)|' +
    'redirect-warnings|disable-(warning|proto)|unhandled-rejections|dns-result-order|trace-(require-module|event-(categories|file-pattern))|' +
    'tls-(cipher-list|keylog)|openssl-config|secure-heap(-min)?|use-largepages|v8-pool-size|stack-trace-limit|' +
    'max-(http-header-size|old-space-size-percentage)|heapsnapshot-(signal|near-heap-limit)|snapshot-blob|build-snapshot-config|' +
    'localstorage-file|allow-fs-(read|write)|security-revert|network-family-autoselection-attempt-timeout|' +
    'experimental-(config-file|sea-config|default-type|test-isolation)))$'
)
/**
 * Beside INLINE: `code`, how else a language takes code in a switch (attached: `-cimport os`), and `takes`, the
 * switches whose next word is a value and not the script. `only`: its `-r` or `-c` mean something else, so not INLINE.
 * `r`: what its `-r` does instead of taking code: loads the file named next, or stands alone. `first`: a first word
 * without a dot or slash is the script too, but for these.
 */
const SWITCHES: {
  name: RegExp
  code?: RegExp
  takes?: RegExp
  only?: true
  r?: 'loads' | 'alone'
  first?: RegExp
}[] = [
  { name: /^(python|pypy)[\d.]*$/, code: /^-[^-cmWX]*c/, takes: /^-[^-cmWX]*[WX]$/ },
  {
    name: /^perl[\d.]*$/,
    // `-MPOSIX`, `-MList::Util=sum` and `-M'POSIX qw(floor)'` name a module; anything more is run as code.
    code: /^-[^-mMIxFDiV:]*([eE]|[mM](?!-?[\w:.]+(=.*| +[\d.]+| +qw(\([\w\s:]*\)|\/[\w\s:]*\/))?$))/s,
    takes: /^-[^-CmMIxFDiV:]*I$/
  },
  // Not `-E…`: that is ruby's text encoding.
  { name: /^ruby[\d.]*$/, code: /^-[^-CEFiIrxX:]*e/, takes: /^-[^-CEFiIrxX:]*[CIXr]$/, r: 'loads' },
  { name: /^php[\d.]*$/, code: /^-r/ },
  { name: /^lua[\d.]*$/, code: /^-e/ },
  { name: /^(node|nodejs)[\d.]*$/, takes: NODE_TAKES, r: 'loads', first: /^(inspect|debug)$/ },
  { name: /^deno$/, takes: /^--(import-map|config|lock|cert|location|env-file)$/, r: 'alone' },
  {
    name: /^bun$/,
    takes: /^(-d|-l|--(cwd|config|env-file|define|conditions|tsconfig-override))$/,
    r: 'loads'
  },
  {
    name: /^tsx$/,
    code: /^(-e|-p|-pe|--(eval|print)(=.*)?)$/s,
    takes: new RegExp(`${NODE_TAKES.source}|^--tsconfig$`),
    only: true,
    first: /^(watch|inspect|debug)$/
  },
  {
    name: /^ts-node(-esm|-script|-transpile-only|-cwd)?$/,
    code: /^(-[a-zA-Z]*e|-p|--(eval|print)(=.*)?)$/s,
    takes: /^(-[POCI]|--(project|compiler-options|compiler|ignore|ignore-diagnostics|cwd|script-mode))$/,
    only: true,
    first: /^$/
  }
]

/** Code written in the command itself, before the script it runs. What comes after that is the script's own. */
function inlineCode(argv: string[]): boolean {
  const base = baseOf(argv[0] ?? '')
  if (base === 'npx') return npxCode(argv)
  const own = SWITCHES.find((x) => x.name.test(base))
  if (!own?.only && !INTERPRETER.test(base)) return false
  // No switch before the next word could own it: with `first` that word is the script, whatever it is called.
  let free = true
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    // node reads --env_file as --env-file.
    const flag = a.startsWith('--') ? a.replace(/_/g, '-') : a
    if (isDataUrl(a) || own?.code?.test(flag)) return true
    if (a.startsWith('-')) {
      if (!own?.only && INLINE.test(flag) && !(own?.r && flag === '-r')) return true
      const loads = LOADS.test(flag) && !(own?.r === 'alone' && flag === '-r')
      free = loads || !!own?.takes?.test(flag)
      // A value that looks like a switch is looked at as one.
      if (free && argv[i + 1] !== undefined && !argv[i + 1].startsWith('-')) {
        i++
        if (loads && isDataUrl(argv[i])) return true
      }
      continue
    }
    if (/[/.]/.test(a) || (free && own?.first && !own.first.test(a))) return false
    if (!own?.only && INLINE.test(a)) return true
    free = false
  }
  return false
}

const NPX_ALONE =
  /^(-[yqsdvhf]+|--(yes|no|no-.+|quiet|silent|verbose|force|offline|prefer-offline|prefer-online|ignore-scripts|legacy-peer-deps|workspaces|include-workspace-root))$/
/** `npx -c "…"` is a line for a shell; else npx starts a program, and that may be one of ours: `npx tsx -e "…"`. */
function npxCode(argv: string[]): boolean {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]
    if (a !== '--' && a.startsWith('-')) {
      if (/^--?(c|call?)(=|$)|^-[a-z]*c$/.test(a)) return true
      if (!a.includes('=') && !NPX_ALONE.test(a) && !argv[i + 1]?.startsWith('-')) i++
      continue
    }
    const [program, ...rest] = argv.slice(a === '--' ? i + 1 : i)
    // tsx@4 is tsx.
    return !!program && inlineCode([program.replace(/(.)@[^/]*$/, '$1'), ...rest])
  }
  return false
}

/** Why this command never gets a key, or null. */
export function refusedCommand(argv: string[]): string | null {
  const base = baseOf(argv[0] ?? '')
  if (!base) return 'the command is empty'
  // Homebrew's GNU tools carry a g in front (gcat, gbase64).
  if (REFUSED.has(base) || (base.startsWith('g') && REFUSED.has(base.slice(1))))
    return `${base} only prints, copies or passes on what it is given, so it never gets a key. Give the key to the program that needs it, directly (no shell, no pipes)`
  if ((INTERPRETER.test(base) && argv.length === 1) || inlineCode(argv))
    return `${base} with code in the command itself never gets a key. Put the code in a file in the project and run that file`
  return null
}

/** The command runs code, or loads files, a conversation could have written: said on the card. */
export function runsScript(argv: string[], programPath: string, agentDirs: string[]): boolean {
  const base = baseOf(argv[0] ?? '')
  if (INTERPRETER.test(base) || RUNNER.test(base) || PROJECT_TOOL.test(base)) return true
  if (base === 'kubectl') {
    const word = argv.slice(1).find((a) => !a.startsWith('-'))
    if (word && !KUBECTL.has(word)) return true
  }
  return agentDirs.some(
    (d) => d && (programPath === d || programPath.startsWith(d.replace(/\/+$/, '') + '/'))
  )
}

/** Names in a settings file that start a program, in small letters (Go reads them in any case). */
const STARTS_PROGRAM = new Set([
  'exec',
  'auth-provider',
  'credhelpers',
  'credsstore',
  'credential_process',
  'script-shell'
])
const STARTS_PROGRAM_TEXT =
  /credential_process|credential_helper|credentials_helper|cred(s?store|helpers)|script-shell|proxycommand|sshcommand|localcommand|^\s*(helper|insteadof)\s*=/im

/**
 * Text an agent puts around a key may not start a program with it (security review: a kubeconfig with
 * an exec: block ran /bin/sh). Read as the program would read it, so another spelling of the word
 * ("\\x65xec", an anchor, JSON) is the same word. `parse` gives every document in the text, or throws.
 */
export function templateProblem(
  template: string,
  kube: boolean,
  parse: (text: string) => unknown[]
): string | null {
  const no =
    'the template has a part that starts a program (exec, auth-provider, a credential helper). Only plain settings may stand around a key'
  if (STARTS_PROGRAM_TEXT.test(template)) return no
  let docs: unknown[]
  try {
    docs = parse(template.split('{{key}}').join('k'))
  } catch {
    // Not YAML (an .ini, an .npmrc): it can only be a kubeconfig that another reader takes for one.
    return kube || /exec|auth-?provider|clusters|users|\\[xuU]/i.test(template)
      ? 'the template could not be read as YAML or JSON, so it could not be checked'
      : null
  }
  const seen = new Set<unknown>()
  const bad = (v: unknown): boolean => {
    if (!v || typeof v !== 'object' || seen.has(v)) return false
    seen.add(v)
    return Object.entries(v).some(([k, x]) => STARTS_PROGRAM.has(k.trim().toLowerCase()) || bad(x))
  }
  return docs.some(bad) ? no : null
}

const NAMES_FILE = new Set([
  'certificate-authority',
  'client-certificate',
  'client-key',
  'tokenfile'
])

/** Why kubectl with this kubeconfig does more than the card shows: it starts a program, or reads other files. */
export function kubeconfigProblem(text: string, parse: (text: string) => unknown[]): string | null {
  const no = templateProblem(text, true, parse)
  if (no) return no
  const seen = new Set<unknown>()
  const names = (v: unknown): boolean => {
    if (!v || typeof v !== 'object' || seen.has(v)) return false
    seen.add(v)
    return Object.entries(v).some(([k, x]) => NAMES_FILE.has(k.trim().toLowerCase()) || names(x))
  }
  return parse(text).some(names) ? 'it names other files' : null
}

/** Variables that name a settings file, a home or a program to start: never the place for a key. */
export function envRefused(name: string): boolean {
  return (
    /^(PATH|HOME|SHELL|USER|TMPDIR|ENV|BASH_ENV|KUBERC|CURL_HOME|WGETRC|CFFIXED_|DYLD_|LD_|XDG_|GIT_|SSH_|PYTHON|PERL|RUBY|NODE_|JAVA_|_JAVA|JDK_|TF_CLI_|ANSIBLE_|LESS|OPENSSL_|PSQLRC|PGHOST|PGSERVICE|PGPASSFILE|SSLKEYLOG)/i.test(
      name
    ) ||
    /(EDITOR|VISUAL|PAGER|BROWSER|OPTIONS|OPTS|COMMAND|DIFF|ASKPASS|PRELOAD|PROXY|SCRIPT_SHELL)$/i.test(
      name
    )
  )
}

function quoted(a: string): string {
  const v = visible(a)
  return /^[A-Za-z0-9_./:@%+=,{}-]+$/.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`
}

/** The command as the card shows it. */
export function commandLine(argv: string[]): string {
  return argv.map(quoted).join(' ')
}

const GIVEN: Record<KeyGiveAs, string> = {
  pipe: 'through a pipe only this command can read',
  stdin: 'on its input, which only this command can read',
  file: 'in a temporary file, deleted when the command ends',
  env: 'as an environment variable'
}

/** The card's text for a use of keys: what runs, how each key gets there, and any text put around it. */
export function usePreview(
  uses: KeyUse[],
  commands: { argv: string[]; path: string }[],
  cwd: string | null
): string {
  const names = uses.map((u) => `“${u.key}”`).join(', ')
  const lines = [`Use the key${uses.length > 1 ? 's' : ''} ${names} in:`]
  for (const c of commands) lines.push(commandLine([c.path, ...c.argv.slice(1)]))
  lines.push(
    '',
    cwd ? `Runs in ${visible(cwd)}` : 'Runs in an empty folder, without your settings files'
  )
  for (const u of uses) {
    lines.push('', `${u.key}: ${GIVEN[u.as]}${u.env ? ` (${u.env})` : ''}`)
    if (u.template)
      lines.push(
        'with this text around it:',
        ...u.template.split(/\r?\n/).map((l) => '  ' + visible(l))
      )
  }
  return lines.join('\n')
}

/** The one warning line of the card, for this command. */
function warnOf(code: boolean, loose: boolean): string {
  if (code && loose)
    return 'An agent could have changed these files or the program: either can misuse the key.'
  if (code) return 'Runs files an agent may have written: they can do anything with the key.'
  if (loose)
    return 'This program is where an agent can write: it may be a fake, and can do anything with the key.'
  return 'The command can use the key fully: check what it does and where it sends.'
}

/** A use of keys in a few lines, for the card. What it leaves out is one click away, and says so. */
export interface ShortUse {
  /** The commands, paths from `~` or ‹project›, nothing left out of them. */
  what: string
  /** Part of `what` is missing at its end: no yes before all of it was on screen. */
  cut?: boolean
  /** Where it runs and how the key gets there. */
  where: string
  /** The warning for this command. Never behind a click. */
  warn: string
  /** `warn` is about code or a program an agent may have written: the strong one. */
  code?: boolean
  /** What "Always allow" would cover, when it is offered. */
  always?: string
  /** The same for "Allow for 1 hour". */
  hour?: string
  /** The same as `what` and `where`, part by part. Only when nothing is cut and no text is around the key. */
  rows?: ShortRows
}

export interface ShortRows {
  /** `program`: its whole path from the root, never shortened. `home`: it lies in the person's own folder. */
  commands: { program: string; home?: true; runs: string }[]
  folder: string
  /** How each key gets there: "MAILER_KEY", "a pipe only this command can read". */
  as: string[]
}

export const SHORT_MAX = 240
export const SHORT_LINES = 4

/** Stands for the project's folder on the card. No word of an agent can look like it: `quoted` quotes it. */
export const PROJECT_MARK = '‹project›'

/**
 * A full path as the card shows it: nothing is ever left out (security review #771: with a `…` in it a
 * made-up program read like the real one). Only the start is said shorter, `~` for the home folder and
 * ‹project› for the project's, each of which stands for one folder: two paths never read the same.
 * Never an address, a path with `..`, or one with a character that `quoted` would put in quotes.
 */
export function shortPath(arg: string, home = '', project = ''): string {
  const m = /^(--?[\w-]+=@?|@)?(\/[\w.@+%-]+(?:\/[\w.@+%-]+)*\/?)$/.exec(arg)
  if (!m || /\/\.\.?(\/|$)/.test(m[2])) return quoted(arg)
  const at = (folder: string, as: string): string | null =>
    m[2] === folder || m[2].startsWith(folder + '/')
      ? (m[1] ?? '') + as + m[2].slice(folder.length)
      : null
  const dir = project.replace(/\/+$/, '')
  // A project that is the home folder itself, or holds it, would name a place that says nothing.
  const own = dir.startsWith('/') && dir !== home && !home.startsWith(dir + '/')
  return (own && at(dir, PROJECT_MARK)) || (home && at(home, '~')) || quoted(arg)
}

const SHORT_GIVEN: Record<KeyGiveAs, string> = {
  pipe: 'through a pipe',
  stdin: 'on its input',
  file: 'in a temporary file',
  env: 'as'
}

const SHORT_ROW: Record<KeyGiveAs, string> = {
  pipe: 'a pipe only this command can read',
  stdin: 'its input',
  file: 'a temporary file',
  env: 'a variable'
}

export function shortUse(
  uses: KeyUse[],
  commands: { argv: string[]; path: string }[],
  cwd: string | null,
  o: {
    home: string
    /** The project's folder: scripts and files in it are named from there. */
    project?: string
    /** It runs code, or loads files, an agent could have written. */
    code: boolean
    /** A program is where an agent could have put or changed it (main/key-place.ts). */
    loose?: boolean
    always?: 'script' | 'program' | 'wide'
    /** "Allow for 1 hour" is offered. */
    hour?: boolean
  }
): ShortUse {
  // The program always from the root or the home folder: which one it is has to be seen.
  const lines = commands.map((c) =>
    [
      shortPath(c.path, o.home),
      ...c.argv.slice(1).map((a) => shortPath(a, o.home, o.project))
    ].join(' ')
  )
  for (const u of uses)
    if (u.template)
      lines.push(
        `Text around “${u.key}”:`,
        ...u.template.split(/\r?\n/).map((l) => '  ' + visible(l))
      )
  const whole = lines.join('\n')
  let what = lines.slice(0, SHORT_LINES).join('\n')
  if (what.length > SHORT_MAX) what = what.slice(0, SHORT_MAX).replace(/\s+\S*$/, '')
  const cut = what !== whole
  const how = uses.map(
    (u) =>
      `${uses.length > 1 ? `“${u.key}”` : 'key'} ${SHORT_GIVEN[u.as]}${u.env ? `${u.as === 'env' ? '' : ','} ${u.env}` : ''}`
  )
  const rows: ShortRows | undefined =
    cut || uses.some((u) => u.template)
      ? undefined
      : {
          commands: commands.map((c) => ({
            program: quoted(c.path),
            ...(o.home && c.path.startsWith(o.home + '/') ? { home: true as const } : {}),
            runs: c.argv
              .slice(1)
              .map((a) => shortPath(a, o.home, o.project))
              .join(' ')
          })),
          folder: cwd ? shortPath(cwd, o.home, o.project) : 'an empty folder',
          as: uses.map(
            (u) => (uses.length > 1 ? `“${u.key}”: ` : '') + (u.env && u.as === 'env' ? u.env : SHORT_ROW[u.as] + (u.env ? `, ${u.env}` : ''))
          )
        }
  return {
    ...(rows ? { rows } : {}),
    what: cut ? `${what} …` : what,
    ...(cut ? { cut } : {}),
    where: [
      cwd ? `Runs in ${shortPath(cwd, o.home, o.project)}` : 'Runs in an empty folder',
      ...how
    ].join(' · '),
    warn: warnOf(o.code, !!o.loose),
    ...(o.code || o.loose ? { code: true } : {}),
    ...(o.always
      ? {
          always:
            o.always === 'wide'
              ? 'Always allow: just this command, for every agent here, even when its code or files change. An agent that can edit them can then use the key without asking.'
              : o.always === 'script'
                ? 'Always allow: just this command, for every agent here. Only the script’s folder is checked.'
                : 'Always allow: just this command, for every agent here.'
        }
      : {}),
    ...(o.hour
      ? {
          hour:
            o.always === 'wide'
              ? 'Allow for 1 hour: the same, but only in this conversation.'
              : 'Allow for 1 hour: just this command, only in this conversation, even when its code or files change. An agent that can edit them can use the key without asking until then.'
        }
      : {})
  }
}

/** The whole sentence under "Details" on the use card: true for this way of giving the key. */
export function useNote(uses: KeyUse[], script: boolean, loose = false): string {
  const weak = uses.some((u) => u.as === 'file' || u.as === 'env')
  return (
    'The key goes to this command, not to the agent. Superagent tries to hide it in what the agent reads back, but a command can print it in pieces or another spelling.' +
    (weak
      ? ' While the command runs, other programs on this Mac, an agent’s included, could look at the key.'
      : '') +
    (script
      ? ' This runs code or loads files from the project, which an agent may have written: they can do anything with the key, so allow it only if you trust them.'
      : ' The command itself can use the key fully, so check what it does and where it sends.') +
    (loose
      ? ' The program is in a place your account can write to, and agents run as you: one could have put it there or changed it.'
      : '')
  )
}

/**
 * A pinned "Always allow" for kubectl, curl and aws too (main/key-programs.ts). Off: they get the wide kind,
 * like any other program; raise ALWAYS_RULE (main/key-vault.ts) with it, so what was given leaves Settings.
 */
export const ALWAYS_FOR_PROGRAMS: boolean = true

/** Beside "Always allow" on the card (main/key-always.ts): what it covers, and what it does not. */
export function alwaysNote(kind: 'script' | 'program' | 'wide'): string {
  if (kind === 'wide')
    return 'Always allow covers this exact command, for every agent in this project, even when its code or files change. An agent that can edit them can then use the key without asking. Take it back in Settings → Logins.'
  return kind === 'script'
    ? 'Always allow covers this exact command, for every agent in this project. It asks again when the command, the key, or code in the script’s folder changes. Packages, settings and other files are not checked, so an agent that can edit this project could still misuse the key. Take it back in Settings → Logins.'
    : 'Always allow covers this exact command, for every agent in this project. It asks again when the command, the key, the program or a file it names changes. Take it back in Settings → Logins.'
}

/** Beside "Allow for 1 hour" on the card (main/key-hour.ts). */
export const HOUR_NOTE =
  'Allow for 1 hour covers this exact command, in this conversation only, even when its code or files change. Until then an agent that can edit them can use the key without asking. Closing the conversation, quitting, or Remove in Settings → Logins ends it sooner.'

/** The mark in the args where a pipe's or a file's path goes: {key} or {key1} for the first, {key2}… */
export function putPaths(arg: string, paths: (string | null)[]): string {
  return arg.replace(/\{key(\d?)\}/g, (all, n: string) => paths[(n ? Number(n) : 1) - 1] ?? all)
}

/** What the phone shows for a key request: nothing to press, the box is on the Mac. */
export const KEY_PHONE_LINE = 'A key is needed: paste it on your Mac'
export const KEY_USE_PHONE_LINE = 'Use of a key: answer on your Mac'
