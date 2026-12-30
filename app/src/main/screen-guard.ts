import { lexShell, isKeyword, type ShellTok, type ShellWord } from './shell-lex'

/**
 * Agents work headless: the person is using this Mac (2026-12-30, "it should always do things headless
 * please"). The standing rule is HEADLESS_RULE (shared/headless.ts); this stops the usual commands that
 * take the screen all the same, before they run, and answers with the headless way.
 *
 * It stops only what is sure to put a window in front, read from the command's own words: a built app
 * opened or run bare, Apple's Simulator app, macOS UI tests named as such, a headed browser run,
 * AppleScript's `activate`. What it cannot tell (a launch with options or variables, which may be the
 * app's own snapshot mode; a scheme that may hold UI tests; a script) runs. Sending keys and clicks is
 * computer-guard.ts's. It never answers a permission question: what it lets through is asked as before.
 *
 * The person's own "open it" wins: the agent says so with ON_SCREEN in front of that one command.
 */
export const ON_SCREEN = 'SUPERAGENT_ON_SCREEN'

/** Stands for a part of a word that is only known when the command runs. */
const UNKNOWN = '\uFFFC'
const MAX_LENGTH = 60_000
const MAX_DEPTH = 5

interface Cmd {
  words: string[]
  /** Set in front of the command itself: `A=1 cmd`. */
  env: Map<string, string>
  heredoc: string
}

const APP_WAY =
  'Check a Mac app with unit tests, by rendering its views offscreen to a picture, or with its own snapshot mode. ' +
  'If its real window is needed, open it behind with computer_open_mac_app and background: true, and look with computer_window_screenshot.'
const SIM_WAY =
  "The simulator runs without Apple's window: use the sim_* tools (sim_boot, sim_screen, sim_tap); the person sees it in Superagent's pane."
const WEB_WAY = 'Run it headless (without --headed, --ui or --debug), and look at screenshots or a trace.'

/** Without the slashes at its end. A loop: this runs in the app's main process, and `/\/+$/` is slow on many. */
const trim = (p: string): string => {
  let n = p.length
  while (n && p[n - 1] === '/') n--
  return p.slice(0, n)
}
const base = (p: string): string => trim(p).slice(trim(p).lastIndexOf('/') + 1)
/** An app someone installed or a disk image holds, not one being built here. */
const INSTALLED = /^(?:~|\/Users\/[^/]+|\uFFFC)?\/(?:Applications|System|Volumes)\/|\/Xcode[^/]*\.app\/Contents\//
const builtApp = (p: string): boolean => /\.app\/?$/.test(p) && p.includes('/') && !INSTALLED.test(p)
const isSimulator = (p: string): boolean => base(p).toLowerCase() === 'simulator.app'
/** After -a or -b: a name, a path or a bundle id. */
const namesSimulator = (a: string): boolean =>
  isSimulator(a) || /^(?:simulator|com\.apple\.iphonesimulator)$/i.test(a)

/** Wrappers that run the rest of their words; the options that take a value of their own. */
const WRAPPERS: Record<string, RegExp> = {
  time: /^$/, nohup: /^$/, exec: /^-a$/, command: /^$/, env: /^-[uCS]$/, nice: /^-n$/, sudo: /^-[ugp]$/,
  caffeinate: /^-[tw]$/, timeout: /^-[ks]$/, gtimeout: /^-[ks]$/
}

/** Past `timeout 300`, `nice -n 19`, `env A=1`: the program itself. */
function unwrap(c: Cmd): Cmd {
  let w = c.words
  const env = new Map(c.env)
  while (w.length && Object.hasOwn(WRAPPERS, base(w[0]))) {
    const name = base(w[0])
    w = w.slice(1)
    while (w[0]?.startsWith('-')) w = w.slice(WRAPPERS[name].test(w[0]) ? 2 : 1)
    if (/timeout$/.test(name)) w = w.slice(1)
    for (let m; name === 'env' && (m = /^(\w+)=([\s\S]*)$/.exec(w[0] ?? '')); w = w.slice(1)) env.set(m[1], m[2])
  }
  return { ...c, words: w, env }
}

function openTakesScreen(words: string[]): string | null {
  const targets: string[] = []
  const apps: string[] = []
  for (let i = 1; i < words.length; i++) {
    const w = words[i]
    if (w === '--args') break
    if (w === '-a' || w === '-b') apps.push(words[++i] ?? '')
    else if (w === '--env' || w === '-s' || w === '-u' || /^--(?:stdin|stdout|stderr|arch)$/.test(w) || /^-[io]$/.test(w)) i++
    // -g and -j leave the person where they are; -R only shows it in Finder.
    else if (/^-[a-zA-Z]*[gjR]/.test(w) || /^--(?:background|hide|reveal)$/.test(w)) return null
    else if (/^-[a-zA-Z]+[ab]$/.test(w)) apps.push(words[++i] ?? '')
    else if (!w.startsWith('-')) targets.push(w)
  }
  if (targets.some(isSimulator) || apps.some(namesSimulator)) return `opens Apple's Simulator app in front of the person. ${SIM_WAY}`
  if ([...targets, ...apps].some(builtApp)) return `opens the app you built in front of the person. ${APP_WAY}`
  return null
}

function macUITests(words: string[]): boolean {
  if (!words.some((w) => w === 'test' || w === 'test-without-building')) return false
  const after = (flag: string): string[] => words.filter((_, i) => words[i - 1] === flag)
  if (!after('-destination').some((d) => /platform=(?:macOS|OS X)\b/i.test(d))) return false
  const only = words.flatMap((w) => /^-only-testing:([^/]+)/.exec(w)?.[1] ?? [])
  // Whole targets left out (`-skip-testing:NotesUITests`), not one test of them.
  const skipped = words.flatMap((w) => /^-skip-testing:([^/]+)\/?$/.exec(w)?.[1] ?? [])
  const isUI = (t: string): boolean => /UITests?$/i.test(t)
  if (only.length) return only.some((t) => isUI(t) && !skipped.includes(t))
  return after('-scheme').some(isUI) && !skipped.some(isUI)
}

/** Options of the runners whose next word is a text to match, not an option: `--grep "--headed"`. */
const TAKES_TEXT = /^(?:-g|--grep|--grep-invert|-k|-m|-t|--testNamePattern)$/

const RUNNERS = new Set('playwright cypress pytest npm pnpm yarn bun nx turbo'.split(' '))

function headedBrowser(c: Cmd, exported: Map<string, string>): boolean {
  let w = c.words
  if (/^(?:npx|bunx)$/.test(base(w[0]))) w = w.slice(1)
  else if (/^(?:npm|pnpm|yarn|bun)$/.test(w[0]) && /^(?:exec|dlx|x)$/.test(w[1] ?? '')) w = w.slice(2)
  else if (/^python[\d.]*$/.test(base(w[0])) && w[1] === '-m') w = w.slice(2)
  while (w[0]?.startsWith('-')) w = w.slice(1)
  w = w.filter((_, i) => i === 0 || !TAKES_TEXT.test(w[i - 1]))
  const tool = base(w[0] ?? '').replace(/@[\w.^~-]+$/, '')
  if (!RUNNERS.has(tool)) return false
  if (w.some((x) => x === '--help' || x === '-h')) return false
  if (tool === 'cypress' && w[1] === 'open') return true
  if (tool === 'playwright' && (w[1] === 'open' || w[1] === 'codegen')) return true
  // A UI served on a port opens no window.
  if (tool === 'playwright' && w[1] === 'test' && !w.some((x) => /^--ui-(?:host|port)/.test(x)))
    if (w.includes('--ui') || w.includes('--debug')) return true
  if (w.includes('--headed')) return true
  const is = (name: string, value: RegExp): boolean => value.test(c.env.get(name) ?? exported.get(name) ?? '')
  return is('PWDEBUG', /^(?:1|true|console)$/) || is('HEADED', /^(?:1|true)$/) || is('COVE_E2E_QUIET', /^0$/)
}

/** AppleScript without its texts and comments, where `activate` is only a word. */
const scriptOnly = (s: string): string =>
  s.replace(/"(?:\\[\s\S]|[^"\\])*(?:"|$)|\(\*[\s\S]*?(?:\*\)|$)|(?:--|#).*/g, (m) => (m[0] === '"' ? '""' : ' '))

/** What this one command does to the screen, and the way without it; null when nothing is sure. */
function takesScreen(c: Cmd, exported: Map<string, string>): string | null {
  const { words, env } = c
  const program = words[0]
  const name = base(program)
  if (name === 'open') return openTakesScreen(words)
  if (/\.app\/Contents\/MacOS\/[^/]+$/.test(program)) {
    const app = program.replace(/\/Contents\/MacOS\/[^/]+$/, '')
    if (isSimulator(app)) return `opens Apple's Simulator app in front of the person. ${SIM_WAY}`
    // With options or variables it may be a snapshot run, a helper, node: only the bare start is sure.
    return words.length === 1 && !env.size && !exported.size && builtApp(app)
      ? `starts the app you built on the person's screen. ${APP_WAY}`
      : null
  }
  if (name === 'xcodebuild' || (name === 'xcrun' && words[1] === 'xcodebuild'))
    return macUITests(words)
      ? 'runs macOS UI tests, which take the mouse and keyboard. ' +
          `Run the unit tests instead (-only-testing:<unit test target>, or -skip-testing:<UI test target>). ${APP_WAY}`
      : null
  if (name === 'osascript') {
    const script = scriptOnly([...words.slice(1), c.heredoc].join('\n'))
    return /\bto activate\b|^[ \t]*activate[ \t\r]*$/im.test(script)
      ? 'brings an app to the front, away from what the person is doing. Leave out `activate`: AppleScript reaches an app behind the others too.'
      : null
  }
  return headedBrowser(c, exported) ? `opens browser windows on the person's screen. ${WEB_WAY}` : null
}

function look(toks: ShellTok[], known: Map<string, string>, depth: number): string | null {
  if (depth > MAX_DEPTH) return null
  let cur: Cmd = { words: [], env: new Map(), heredoc: '' }
  let hit: string | null = null

  const text = (w: ShellWord): string =>
    w.pieces
      .map((p) => {
        if ('lit' in p) return p.lit
        if ('name' in p) return known.get(p.name) ?? UNKNOWN
        // What stands inside $( … ) runs as well.
        if ('sub' in p) hit ??= look(p.sub, new Map(known), depth + 1)
        return UNKNOWN
      })
      .join('')

  const exported = new Map<string, string>()

  const end = (): void => {
    const c = unwrap(cur)
    cur = { words: [], env: new Map(), heredoc: '' }
    if (!c.words.length) return void c.env.forEach((v, k) => known.set(k, v))
    if (c.words[0] === 'export')
      for (const w of c.words) {
        const m = /^(\w+)=([\s\S]*)$/.exec(w)
        if (m) known.set(m[1], m[2]), exported.set(m[1], m[2])
      }
    if (hit || c.env.get(ON_SCREEN) === '1') return
    if (/^(?:ba|z|da|k)?sh$/.test(base(c.words[0]))) {
      const at = c.words.findIndex((w, i) => i > 0 && /^-[a-z]*c$/.test(w))
      if (at > 0 && c.words[at + 1]) hit = look(lexShell(c.words[at + 1]), new Map(known), depth + 1)
      return
    }
    hit = takesScreen(c, exported)
  }

  for (const t of toks) {
    if ('op' in t) end()
    else if ('heredoc' in t) cur.heredoc += t.heredoc.body
    else if ('word' in t) {
      const value = text(t.word)
      const set = /^(\w+)=/.exec(t.word.raw)
      if (!cur.words.length && set) cur.env.set(set[1], value.slice(set[0].length))
      else if (cur.words.length || !isKeyword(t.word.raw)) cur.words.push(value)
    }
  }
  end()
  return hit
}

/** Why this command is not run as written, or null. A command it cannot follow runs. */
export function screenShellVerdict(command: string): string | null {
  if (command.length > MAX_LENGTH) return null
  let what: string | null
  try {
    what = look(lexShell(command), new Map(), 0)
  } catch {
    return null
  }
  return (
    what &&
    `Not run by Superagent: agents work headless, and this ${what} ` +
      'If it can only be proven on the screen, leave it, say it is untested, and ask the person first. ' +
      `Only when the person themselves asked in this conversation to have this on their screen, put ${ON_SCREEN}=1 in front of this one command.`
  )
}

/** Called before a shell tool runs (Claude's and Antigravity's hook); null lets it through. */
export function screenBeforeShell(toolName: string, input: unknown): string | null {
  if (!/^(Bash|run_command|run_terminal_command|shell)$/i.test(toolName)) return null
  const command = (input as { command?: unknown } | null)?.command
  return typeof command === 'string' && command ? screenShellVerdict(command) : null
}
