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

/** Split one line on `&&`, `||`, `;` and `|` outside quotes. Pipes keep only their first part. */
function splitCommands(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let q: string | null = null
  let skipPipe = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) {
      if (c === '\\' && q === '"') {
        cur += c + (line[++i] ?? '')
        continue
      }
      if (c === q) q = null
      cur += c
      continue
    }
    if (c === '"' || c === "'") {
      q = c
      cur += c
      continue
    }
    if (c === '\\') {
      cur += c + (line[++i] ?? '')
      continue
    }
    const two = line.slice(i, i + 2)
    if (two === '&&' || two === '||' || c === ';' || (c === '|' && two !== '||')) {
      if (!skipPipe) out.push(cur)
      // The rest of a pipe (| head, | grep) is part of the same command, not another one.
      skipPipe = c === '|' && two !== '||'
      cur = ''
      if (two === '&&' || two === '||') i++
      continue
    }
    cur += c
  }
  if (!skipPipe) out.push(cur)
  else if (out.length === 0) out.push(cur)
  return out.map((s) => s.trim()).filter(Boolean)
}

/** Setup that says nothing about what the script is for. */
function isSetup(cmd: string): boolean {
  const c = cmd.replace(/^\s*(?:time|command|builtin)\s+/, '')
  if (/^#/.test(c)) return true
  if (
    /^(cd|pushd|popd|set|shopt|export|unset|alias|true|:|wait|clear|ulimit|umask|trap|exec\s+\d?[<>])(\s|$)/.test(
      c
    )
  )
    return true
  if (
    /^(source|\.)\s+\S*(nvm\.sh|\.bashrc|\.zshrc|\.profile|\.bash_profile|\.zprofile|\.env\b|venv\/bin\/activate|activate)/.test(
      c
    )
  )
    return true
  if (/^\[\s+-s\s.*nvm/.test(c) || /^\\?\.\s+"?\$NVM_DIR/.test(c)) return true
  if (
    /^(nvm|fnm|volta|pyenv|rbenv|asdf|corepack)\s+(use|shell|local|enable|activate|install)\b/.test(
      c
    )
  )
    return true
  if (
    /^eval\s+["']?\$\((?:\S+\s+)?(shellenv|env|init|activate|hook)/.test(c) ||
    /^eval\s+"\$\(.*(brew|pyenv|rbenv|direnv|fnm|conda).*\)"/.test(c)
  )
    return true
  // NAME=value alone, nothing after it.
  if (/^[A-Za-z_][A-Za-z0-9_]*=("[^"]*"|'[^']*'|\S*)$/.test(c)) return true
  if (/^(echo|printf)\s/.test(c) && !/[>]/.test(c)) return true
  if (/^(sleep|date|pwd|which|type|nproc)(\s|$)/.test(c)) return true
  if (/^(conda|source)\s+activate\b/.test(c)) return true
  return false
}

/** `FOO=1 BAR=2 cmd …` → `cmd …`; `sudo cmd` → `cmd` (the risk is noted apart). */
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

/** Off with the brackets around a group: `(set +x` → `set +x`. They hid what a command is from its name and its risk. */
const ungroup = (cmd: string): string => cmd.replace(/^(?:\(\s*|\{\s+)+/, '')

/** Inside brackets only these are passed over for the title: whatever else is there (`. some/file`) is named. */
const GROUP_SETUP = /^(cd|set|shopt|unset|true|:)(\s|$)/
/** Something runs, or is written, inside the word itself: `cd $(rm -rf x)`, `: > file`. */
const DOES_MORE = /\$\(|`|[<>]/

/** Without the closing brackets of `groups` opened earlier (`git push -f)`); its own pairs and quotes stay. */
function closeGroups(cmd: string, groups: number): { cmd: string; left: number } {
  let out = ''
  let depth = 0
  let q = ''
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (c === '\\' && q !== "'") {
      out += c + (cmd[++i] ?? '')
      continue
    }
    if (q) {
      if (c === q) q = ''
    } else if (c === '"' || c === "'") q = c
    else if (c === '(') depth++
    else if (c === ')') {
      if (depth > 0) depth--
      else if (groups > 0) {
        groups--
        out += ' '
        continue
      }
    }
    out += c
  }
  return { cmd: out.trim(), left: groups }
}

interface Script {
  /** The meaningful commands, in order (heredoc bodies left out, continuations joined). */
  commands: string[]
  /** Interpreter fed by a heredoc or -c/-e, per command index. */
  inline: Map<number, string>
  /** Every command, setup included, for the risk check. */
  all: string[]
}

function parseScript(script: string): Script {
  const lines = script.replace(/\\\r?\n/g, ' ').split(/\r?\n/)
  const all: string[] = []
  const commands: string[] = []
  const inline = new Map<number, string>()
  let groups = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const doc = /<<-?\s*(['"]?)([A-Za-z_][\w]*)\1/.exec(line)
    for (const raw of splitCommands(line)) {
      const inner = ungroup(raw)
      const opened = raw.slice(0, raw.length - inner.length)
      groups += opened.split('(').length - 1
      const closed = closeGroups(inner, groups)
      groups = closed.left
      const cmd = closed.cmd
      if (!cmd || cmd === '}') continue
      all.push(cmd)
      if (opened ? GROUP_SETUP.test(cmd) && !DOES_MORE.test(cmd) : isSetup(cmd)) continue
      const c = core(cmd)
      const lang = interpreter(c, !!doc && cmd.includes('<<'))
      if (lang) inline.set(commands.length, lang)
      commands.push(c)
    }
    if (doc) {
      // Skip the body: it is data (or code for the interpreter above), not more commands.
      const end = doc[2]
      while (i + 1 < lines.length && lines[i + 1].trim() !== end) i++
      i++
    }
  }
  return { commands, inline, all }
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
  zsh: 'shell',
  sqlite3: 'SQL',
  psql: 'SQL',
  mysql: 'SQL'
}

/** "Python" when the command runs code given inline (heredoc, -c, -e), not a file. */
function interpreter(c: string, heredoc: boolean): string | undefined {
  const w = words(c)
  const base = (w[0] ?? '').split('/').pop() ?? ''
  const lang = LANG[base] ?? LANG[base.replace(/[\d.]+$/, '')]
  if (!lang) return undefined
  if (heredoc) return lang
  if (w.slice(1).some((x) => x === '-c' || x === '-e' || x === '--eval' || x === '-')) return lang
  return undefined
}

/** The plain-language line for one command of a script. */
function sayCommand(c: string, lang: string | undefined, root?: string): string {
  const w = words(c)
  const verb = (w[0] ?? '').split('/').pop() ?? ''
  if (lang) {
    const file = w.slice(1).find((x) => /\.(py|js|mjs|ts|rb|pl|sql)$/.test(x))
    return file ? `Wants to run ${shortPath(file, root)}` : `Wants to run a ${lang} script`
  }
  if (verb === 'rm' || verb === 'trash' || verb === 'rmdir' || (verb === 'git' && w[1] === 'rm')) {
    const args = w.slice(verb === 'git' ? 2 : 1).filter((x) => !x.startsWith('-'))
    const recursive = w.some((x) => /^-[a-zA-Z]*[rR]/.test(x) || x === '--recursive')
    if (args.length === 1) {
      const p = shortPath(args[0], root)
      return recursive ? `Wants to remove ${p} and everything in it` : `Wants to remove ${p}`
    }
    if (args.length > 1) {
      const dirs = new Set(
        args.map((a) => (a.includes('/') ? a.slice(0, a.lastIndexOf('/')) : '.'))
      )
      const where = dirs.size === 1 ? [...dirs][0] : ''
      const n = `${args.length} ${recursive ? 'items' : 'files'}`
      return where && where !== '.'
        ? `Wants to remove ${n} in ${shortPath(where, root)}`
        : `Wants to remove ${n}`
    }
  }
  if (verb === 'open' && w[1] && /^https?:\/\//.test(w[w.length - 1]))
    return `Wants to open ${clip(w[w.length - 1], 56)}`
  if ((verb === 'curl' || verb === 'wget') && w.some((x) => /^https?:\/\//.test(x))) {
    const url = w.find((x) => /^https?:\/\//.test(x))!
    const send =
      w.some((x) => /^-X$|^--request$/.test(x)) ||
      w.some((x) => /^(-d|--data\S*|-F|--form)$/.test(x))
    return `Wants to ${send ? 'send to' : 'fetch'} ${clip(url, 52)}`
  }
  return `Wants to run: ${clip(c)}`
}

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
  if (/^(dd|mkfs\S*|diskutil|shred|chown)$/.test(verb)) return 'changes the disk'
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

/** A shell script, said plainly. */
export function describeShell(script: string, root?: string): ApprovalWords {
  const text = script.trim()
  if (!text) return { line: 'Wants to run a command' }
  const { commands, inline, all } = parseScript(text)
  let risk: string | undefined
  for (const c of all) if ((risk = riskOf(c, root))) break
  if (!risk && /\bsudo\b/.test(text.split('\n')[0])) risk = 'runs as administrator'
  if (commands.length === 0)
    return {
      line: `Wants to run: ${clip(all[all.length - 1] ?? text)}`,
      command: text,
      ...(risk ? { risk } : {})
    }
  // The first command that is not a read-only look is the point of the script when there is one
  // (`git status && git commit …` is about the commit); plain looks lead otherwise.
  const look =
    /^(git\s+(status|log|diff|show|branch|fetch|rev-parse|remote)|ls|cat|head|tail|grep|rg|find|wc|stat|file|du|df|ps|lsof|test|\[)(\s|$)/
  let at = commands.findIndex((c) => !look.test(c))
  if (at < 0) at = 0
  let line = sayCommand(commands[at], inline.get(at), root)
  const more = commands.length - 1
  if (more > 0) line += ` and ${more} more`
  return { line, command: text, ...(risk ? { risk } : {}) }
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
  if (key)
    return {
      line: `Wants to use the key ${clip(key[1], 40)}: ${clip(key[2].replace(/^\/\S*\/(?=[^/\s]+(\s|$))/, ''), 60)}`,
      command: p,
      risk: 'uses a key'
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
