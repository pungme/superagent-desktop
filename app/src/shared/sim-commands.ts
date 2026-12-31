/**
 * Which running commands really use a simulator, from `ps -Ao args` lines. Pure.
 *
 * 2026-12-22: any line that held a UDID counted as "running a test". The iPhone Duo was shut down and unused,
 * but Superagent's own input helper (`siminput --udid …`) was still alive, so for 25 minutes the device was
 * refused to the next agent. Now the command is read, not only searched:
 *
 *  - `use`: xcodebuild, or simctl doing something to the device (boot, install, launch, io …), itself or as a
 *    step of a running shell command;
 *  - `maybe`: a program we do not know that was given the UDID (maestro, a test script), or a shell with a
 *    waiting loop and a real step in it. Counts while the device is on, never when it is switched off;
 *  - nothing: our own helpers, the simulator's own processes, an agent's CLI, and whatever only looks or waits
 *    (ps, grep, pgrep, tail, `simctl list`, a loop around those).
 */
export type SimUse = 'use' | 'maybe' | null

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'])
const PASSIVE = new Set(
  // Superagent's own helpers, the simulator itself, the agents' CLIs (a UDID in their prompt)
  (
    'siminput simfb baguette superagent launchd_sim claude codex gemini agy antigravity ' +
    // looking and waiting
    'ps grep egrep fgrep zgrep rg ugrep ag pgrep pkill kill lsof awk gawk sed cat tail head less more tee ls find ' +
    'sleep wait echo printf test [ [[ true false : jq log watch curl open git diff wc sort uniq cut tr xargs ' +
    'rm cp mv mkdir touch du stat file plutil defaults vi vim nano code'
  ).split(' ')
)
/** simctl verbs that read, wait, or end the device: not a use of it. */
const SIMCTL_PASSIVE = new Set(
  'list help shutdown delete runtime getenv get_app_container listapps appinfo diagnose logverbose rename'.split(
    ' '
  )
)
const PREFIXES = new Set(
  'do then else elif if while until ! { } time env nohup exec command builtin nice caffeinate sudo export local arch'.split(
    ' '
  )
)

const base = (word: string): string =>
  word
    .slice(word.lastIndexOf('/') + 1)
    .replace(/^[-\\]/, '')
    .toLowerCase()

/** Options of the wrapping commands that take the next word as their value. */
const WRAPPER_VALUES: Record<string, RegExp> = {
  xcrun: /^--?(sdk|toolchain)$/,
  timeout: /^(-s|-k|--signal|--kill-after)$/,
  gtimeout: /^(-s|-k|--signal|--kill-after)$/,
  env: /^(-u|-C|--unset|--chdir)$/,
  sudo: /^(-u|-g|--user|--group)$/,
  caffeinate: /^-[tw]$/
}
/** The command itself, without what only wraps it: keywords, VAR=…, `nice -n 5`, `timeout -s KILL 600`, `xcrun --sdk x`, `bundle exec`. */
function unwrap(input: string[]): string[] {
  const w = [...input]
  for (;;) {
    if (!w.length) return w
    const b = base(w[0])
    if (/^[A-Za-z_]\w*=/.test(w[0])) w.shift()
    else if (b === 'bundle' && w[1] === 'exec') w.splice(0, 2)
    else if (PREFIXES.has(b) || b === 'timeout' || b === 'gtimeout' || b === 'xcrun') {
      w.shift()
      while (w.length && (/^-/.test(w[0]) || /^\d+[smhd]?$/.test(w[0]))) {
        // Taken before the test: `?.` would skip a shift() written inside it, and never end.
        const option = w.shift()!
        if (WRAPPER_VALUES[b]?.test(option)) w.shift()
      }
    } else return w
  }
}

/** What one command (already split into words) does to `udid`. */
function commandUse(input: string[], udid: string): SimUse {
  const w = unwrap(input)
  if (!w.some((x) => x.toUpperCase().includes(udid))) return null
  const name = base(w[0])
  if (name === 'xcodebuild') return w.includes('-showdestinations') ? null : 'use'
  if (name === 'simctl') {
    let i = 1
    while (w[i]?.startsWith('-')) i += w[i] === '--set' ? 2 : 1
    const verb = w[i] ?? ''
    if (SIMCTL_PASSIVE.has(verb)) return null
    if (verb === 'bootstatus' && !w.includes('-b')) return null
    if (verb === 'spawn' && w.slice(i + 1).some((x) => base(x) === 'log')) return null // a log left streaming
    return 'use'
  }
  if (PASSIVE.has(name)) return null
  // `node /…/claude --resume …`: the script is what runs.
  if (w[1] && /^(node|bun|python[\d.]*)$/.test(name) && PASSIVE.has(base(w[1]))) return null
  // Only a file path inside the device's folder names it.
  return w.some((x) => x.toUpperCase().includes(udid) && !/\/CoreSimulator\/Devices\//i.test(x))
    ? 'maybe'
    : null
}

/** A shell script as simple commands, each split into words: quotes, `$(…)` and `NAME=value` understood. */
export function shellCommands(script: string): string[][] {
  const out: string[][] = []
  const vars = new Map<string, string>()
  let words: string[] = []
  let word: string | null = null
  const endWord = (): void => {
    if (word === null) return
    const a = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(word)
    if (a && words.every((x) => PREFIXES.has(x) || /^[A-Za-z_]\w*=/.test(x))) vars.set(a[1], a[2])
    words.push(word)
    word = null
  }
  const endCommand = (): void => {
    endWord()
    if (words.length) out.push(words)
    words = []
  }
  /** Adds the value of the `$NAME` at `i` to the word; how many characters it took (0: not a name). */
  const variable = (i: number): number => {
    const m = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/.exec(script.slice(i, i + 80))
    if (!m) return 0
    word = (word ?? '') + (vars.get(m[1] ?? m[2]) ?? m[0])
    return m[0].length
  }
  for (let i = 0; i < script.length; i++) {
    const c = script[i]
    if (c === "'") {
      const end = script.indexOf("'", i + 1)
      word = (word ?? '') + script.slice(i + 1, end < 0 ? undefined : end)
      if (end < 0) break
      i = end
    } else if (c === '"') {
      word = word ?? ''
      for (i++; i < script.length && script[i] !== '"'; i++) {
        const n = script[i] === '$' ? variable(i) : 0
        if (n) i += n - 1
        else {
          if (script[i] === '\\' && /["\\$`]/.test(script[i + 1] ?? '')) i++
          word += script[i]
        }
      }
    } else if (c === '\\') {
      i++
      if (script[i] !== '\n') word = (word ?? '') + (script[i] ?? '')
    } else if (c === '$' && script[i + 1] === '(') {
      endCommand()
      i++
    } else if (c === '$') {
      const n = variable(i)
      if (n) i += n - 1
      else word = (word ?? '') + c
    } else if (c === '#' && word === null) {
      const end = script.indexOf('\n', i)
      if (end < 0) break
      i = end - 1
    } else if (/[;&|\n()`]/.test(c)) endCommand()
    else if (/\s/.test(c)) endWord()
    else word = (word ?? '') + c
  }
  endCommand()
  return out
}

/** What a running shell's script does to the device: a real step counts, less surely behind a waiting loop. */
function scriptUse(script: string, udid: string, depth = 0): SimUse {
  const commands = shellCommands(script)
  const waits = commands.some((c) => /^(while|until)$/.test(c[0]))
  let found: SimUse = null
  for (const c of commands) {
    const at = c.findIndex((x) => !PREFIXES.has(x))
    const name = base(c[at] ?? '')
    let r: SimUse = null
    if (depth < 4 && name === 'eval') r = scriptUse(c.slice(at + 1).join(' '), udid, depth + 1)
    else if (depth < 4 && SHELLS.has(name)) {
      const flag = c.findIndex((x, i) => i > at && /^-\w*c$/.test(x))
      if (flag > 0) r = scriptUse(c[flag + 1] ?? '', udid, depth + 1)
    } else {
      // An unknown program in the text is a process of its own while it runs, and is judged there.
      r = commandUse(c, udid) === 'use' ? 'use' : null
    }
    if (r === 'use') return waits ? 'maybe' : 'use'
    found = r ?? found
  }
  return found
}

/** What the process behind one `ps -Ao args` line does to `udid`. */
export function simUseOf(line: string, udid: string): SimUse {
  const want = udid.toUpperCase()
  if (!line.toUpperCase().includes(want)) return null
  // ps writes a newline inside an argument as \012.
  const text = line.trim().replace(/\\012/g, '\n').replace(/\\011/g, '\t')
  // The simulator's own processes.
  if (/^\/\S*\/CoreSimulator\/(Devices|Volumes|Profiles)\//i.test(text)) return null
  // The program's path, which may hold spaces ("/Applications/Brave Browser.app/Contents/…").
  const path =
    /^\/(?:(?! [/-])[^\n])*?(?:\.app\/Contents\/\S+|\/(?:siminput|simfb|baguette)(?=\s|$))/.exec(
      text
    )?.[0] ?? /^\S+/.exec(text)![0]
  const name = base(path)
  // A Mac app (a browser, an editor, Superagent) that shows the UDID somewhere is not using the device.
  if (
    /\.app\/Contents\/(MacOS|Frameworks|Resources|Helpers)\//.test(path) &&
    !/^(simulator|python)$/.test(name)
  )
    return null
  const rest = text.slice(path.length)
  if (SHELLS.has(name)) {
    const c = /^\s+(?:-\S+\s+)*?-\w*c\s+([\s\S]*)$/.exec(rest)
    if (c) return scriptUse(c[1], want)
  }
  return commandUse([path, ...rest.split(/\s+/).filter(Boolean)], want)
}

/** Text a here-document writes somewhere is not run; one that feeds a shell, before or after it, is. */
const withoutHeredocs = (script: string): string =>
  script.replace(/^(.*)<<-?\s*(['"]?)(\w+)\2(.*)\n[\s\S]*?\n\s*\3(?=\n|$|\))/gm, (all, before: string, _q, _end, after: string) =>
    /(^|[\s;&|(])(sh|bash|zsh)\b/.test(before) || /\|\s*((sudo|env)\s([^|;&]*\s)?)?(\S*\/)?(sh|bash|zsh)\b/.test(after) ? all : `${before}${after}`
  )
/** What a script runs inside double quotes: `OUT="$(…)"`. `shellCommands` reads those as plain text. */
function quotedCommands(script: string): string[] {
  const out: string[] = []
  let quoted = false
  for (let i = 0; i < script.length; i++) {
    const c = script[i]
    if (c === '\\') i++
    else if (c === '"') quoted = !quoted
    else if (c === "'" && !quoted) {
      const end = script.indexOf("'", i + 1)
      if (end < 0) break
      i = end
    } else if (quoted && c === '$' && script[i + 1] === '(') {
      let depth = 1
      let j = i + 2
      for (; j < script.length && depth; j++) depth += script[j] === '(' ? 1 : script[j] === ')' ? -1 : 0
      out.push(script.slice(i + 2, depth ? j : j - 1))
      i = j - 1
    }
  }
  return out
}
const UUID = /[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}/i
/** Unit tests and checks: they never touch a simulator, whatever the files they are given are called. */
const CHECKS = /(^|[\s/])(vitest|jest|eslint|tsc|prettier)\b/
/** Tools that only take a UDID as text. */
const TEXT_TOOLS = /^(gh|glab|hub|jj|hg)$/
const STARTS_A_COMMAND = /^(xcrun|simctl|xcodebuild|maestro|fastlane|idb|baguette|timeout|gtimeout|env|nice|sh|bash|zsh)$/
type Does = 'drives' | 'unclear' | null

/**
 * Does this shell command install, launch or test on `udid`, or change it otherwise? `own`: the agent's own device,
 * which it need not name. `unclear`: a script or a runner that may, and does not say. Reading, git, unit tests, plain
 * builds, screenshots and a UDID in a text do not.
 */
export function deviceCommand(command: string, udid: string, own: boolean): Does {
  const script = withoutHeredocs(command)
  const all = [
    ...shellCommands(script).map((c) => wordsDo(c, udid, own)),
    ...quotedCommands(script).map((q) => deviceCommand(q, udid, own))
  ]
  return all.includes('drives') ? 'drives' : all.includes('unclear') ? 'unclear' : null
}

function wordsDo(c: string[], udid: string, own: boolean): Does {
  const w = unwrap(c)
  if (!w.length) return null
  const name = base(w[0])
  if (name === 'eval') return deviceCommand(w.slice(1).join(' '), udid, own)
  const flag = SHELLS.has(name) ? w.findIndex((x, i) => i > 0 && /^-\w*c$/.test(x)) : -1
  if (flag > 0) return deviceCommand(w[flag + 1] ?? '', udid, own)
  if (name === 'xargs' || name === 'find') {
    // They run what follows: `xargs -n 1 xcrun simctl …`, `find … -exec ./x.sh {} ;`.
    const at = w.findIndex((x, i) =>
      name === 'find' ? /^-(exec|execdir|ok)$/.test(w[i - 1] ?? '') : i > 0 && (STARTS_A_COMMAND.test(base(x)) || /\.sh$/.test(x))
    )
    return at > 0 ? wordsDo(w.slice(at), udid, own) : null
  }
  const args = w.slice(1)
  const want = udid.toUpperCase()
  // Given to it: `<UDID>`, `--device=<UDID>`, `platform=iOS Simulator,id=<UDID>`, `{"udid": "<UDID>"}`, `UDID=<UDID> cmd`.
  // Not inside a sentence, a path in the device's folder, or a program's text (`node -e …`).
  const naming = [...c.slice(0, c.length - w.length), ...args.filter((_x, i) => !/^(-e|-c|-p|--eval)$/.test(args[i - 1] ?? ''))].filter(
    (x) =>
      x.toUpperCase().includes(want) &&
      !/\/CoreSimulator\/Devices\//i.test(x) &&
      (!/\s/.test(x) || /^\s*[{[]/.test(x) || /^[\w =,-]*\bid=[0-9A-F-]{36}\S*$/i.test(x))
  )
  const named = naming.length > 0
  // `parse.py <UDID>.log`, `--out=shots/<UDID>/a.png`: a file that is called after it, most likely only read or written.
  const onlyFiles = naming.every((x) => /^(--?[\w-]+=|\w+=)?[^\s=:,{]*[0-9A-F]{12}[^\s=:,/]*(\.\w{1,8}|\/[^\s=:,]*)$/i.test(x))
  const other = args.some((x) => UUID.test(x))
  const here = named || (own && !other)
  if (name === 'simctl') {
    const verb = args.filter((x, i) => !x.startsWith('-') && args[i - 1] !== '--set')[0] ?? ''
    if (SIMCTL_PASSIVE.has(verb) || /^(boot|bootstatus|io)$/.test(verb)) return null
    return named || (here && /^(install|uninstall|launch|install_app_data)$/.test(verb)) ? 'drives' : null
  }
  if (name === 'xcodebuild')
    return here && args.some((x, i) => /^(test|test-without-building|install)$/.test(x) && args[i - 1] !== '-scheme') ? 'drives' : null
  if (/^(maestro|fastlane|idb|baguette)$/.test(name)) return here ? 'drives' : null
  if (PASSIVE.has(name) || TEXT_TOOLS.test(name)) return null
  if (named) return onlyFiles ? 'unclear' : 'drives'
  const may =
    /\.(sh|bash|zsh|command)$/.test(name) ||
    ((SHELLS.has(name) || /^(source|\.)$/.test(w[0])) && args.some((x) => !x.startsWith('-'))) ||
    /^(flutter|expo|detox)$/.test(name) ||
    (/^(make|npx|npm|yarn|pnpm|bun|node|python[\d.]*|ruby|swift)$/.test(name) &&
      !CHECKS.test(args.join(' ')) &&
      /\b(ios|iphone|ipad|sim|simulator|simctl|uitests?|xctest|expo|detox|react-native)\b/i.test(args.join(' ')))
  return own && !other && may ? 'unclear' : null
}
export const commandDrives = (command: string, udid: string, own: boolean): boolean =>
  deviceCommand(command, udid, own) === 'drives'

/** The simulators running commands use. `off`: those switched off, where only a certain use counts. */
export function simulatorsNamedByCommands(
  lines: string[],
  udids: string[],
  off: ReadonlySet<string> = new Set()
): Set<string> {
  const out = new Set<string>()
  for (const raw of udids) {
    const u = raw.toUpperCase()
    const used = lines.some((l) => {
      const r = simUseOf(l, u)
      return r === 'use' || (r === 'maybe' && !off.has(u))
    })
    if (used) out.add(u)
  }
  return out
}

/**
 * Could the Xcode job or test runner behind one `ps -Ao args` line be using `udid`? Stricter than `simUseOf`: a job
 * that does not say which device it runs on (no destination, or one given by name) counts for every device.
 */
export function xcodeMayUse(line: string, udid: string): boolean {
  const want = udid.toUpperCase()
  const text = line.trim()
  if (/^(\/.*\/)?xcodebuild(\s|$)/.test(text)) {
    const targets = [...text.matchAll(/\s-destination\s+(.*?)(?=\s-[A-Za-z]|$)/g)].map((m) => m[1])
    if (!targets.length) return true
    return targets.some((t) => {
      const id = /(?:^|[\s,'"])id=([0-9A-Za-z-]+)/.exec(t)?.[1]
      if (id) return id.toUpperCase() === want
      return !/^['"]?generic\/platform=/.test(t) // builds for no device at all
    })
  }
  // The bundle id ends in .xctrunner; on disk the app is `…UITests-Runner.app`.
  if (!/-Runner\.app\/|\.xctrunner\//.test(text)) return false
  const on = /\/CoreSimulator\/Devices\/([0-9A-Fa-f-]{36})\//.exec(text)?.[1]
  return !on || on.toUpperCase() === want
}
