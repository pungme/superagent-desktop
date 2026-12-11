import { shellParts } from './shell-parts'

/**
 * An agent's shell never opens Superagent's live stores (cove.db, transcripts.sqlite in the app's
 * data folder) while the app runs. On 2026-12-01 an agent's `sqlite3 ".../SuperAgent/cove.db" .backup`
 * for a real-data test was followed by the fatal "Superagent could not open its data: attempt to
 * write a readonly database". Agents get a consistent copy from the app instead (data-copy.ts).
 *
 * A list of known ways, not a sandbox: a database tool, an interpreter or a file mover whose own
 * part of the command names a live store; `cd` into the data folder and then the bare name; a shell
 * variable holding the folder; a redirect into a store; COVE_USER_DATA / COVE_PERF_DATA pointed at the live folder (a
 * second app on the same data). Quoted text of another command (a commit message, an echo) does not
 * count: each part of the command is judged on its own. Pure.
 */

/** A store named bare, after `cd` into the data folder: `sqlite3 cove.db`, `cp ./cove.db-wal …`. */
const BARE =
  /(?:^|[\s=])(?:\.\/)?((?:cove\.db|transcripts\.sqlite)(?:-(?:wal|shm|journal))?)(?![\w.])/
const STORE_NAME = /(cove\.db|transcripts\.sqlite)(?:-(?:wal|shm|journal))?/

/** Programs that open, copy, move or delete a database file. */
const OPENERS = new Set([
  'sqlite3',
  'sqlite',
  'sqlite3_analyzer',
  'sqlite3_rsync',
  'sqldiff',
  'litecli',
  'sqlite-utils',
  'datasette',
  'duckdb',
  'node',
  'bun',
  'deno',
  'tsx',
  'ts-node',
  'npx',
  'ruby',
  'perl',
  'php',
  'osascript',
  'cp',
  'mv',
  'rm',
  'ln',
  'rsync',
  'ditto',
  'dd',
  'truncate',
  'tee',
  'shred',
  'install',
  'chmod',
  'chflags',
  'xattr',
  'touch'
])
const isOpener = (word: string): boolean => {
  const name = word.replace(/^.*\//, '')
  return OPENERS.has(name) || /^(python|pypy)[\d.]*$/.test(name)
}

/** Quotes and backslash escapes gone, so `Application\ Support` and `"Application Support"` read alike. */
const unquote = (s: string): string => s.replace(/\\(.)/g, '$1').replace(/['"]/g, '')

/** The command cut at `;`, `&&`, `||`, `|`, newlines and `$(`/backticks, quotes and heredoc bodies kept. */
export function rawParts(command: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  const heredocs: { tag: string; dash: boolean }[] = []
  const s = command.replace(/\\\n/g, ' ')
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      cur += c
      if (c === '\\' && quote === '"' && i + 1 < s.length) cur += s[++i]
      else if (c === quote) quote = null
      continue
    }
    if (c === '\\' && i + 1 < s.length) {
      cur += c + s[++i]
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      cur += c
      continue
    }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {
      const m = /^<<(-?)\s*(['"]?)([\w.-]+)\2/.exec(s.slice(i))
      if (m) {
        heredocs.push({ tag: m[3], dash: m[1] === '-' })
        cur += m[0]
        i += m[0].length - 1
        continue
      }
    }
    if (c === '\n') {
      // A heredoc's body belongs to the command that reads it.
      while (heredocs.length) {
        const { tag, dash } = heredocs.shift()!
        let j = i + 1
        for (;;) {
          const end = s.indexOf('\n', j)
          const line = s.slice(j, end < 0 ? s.length : end)
          cur += '\n' + line
          j = end < 0 ? s.length : end + 1
          if ((dash ? line.trim() : line) === tag || end < 0) break
        }
        i = j - 1
      }
      out.push(cur)
      cur = ''
      continue
    }
    const two = s.slice(i, i + 2)
    if (two === '&&' || two === '||' || two === '$(') {
      out.push(cur)
      cur = ''
      i++
      continue
    }
    if (c === ';' || c === '|' || c === '`' || c === '(' || c === ')' || c === '&') {
      out.push(cur)
      cur = ''
      continue
    }
    cur += c
  }
  out.push(cur)
  return out.map((p) => p.trim()).filter(Boolean)
}

/** The live folders, as patterns: the real path(s) given, and any `…/Application Support/SuperAgent`. */
function folderPatterns(liveDirs: string[]): RegExp[] {
  const esc = (p: string): string => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const home = (p: string): string[] => {
    const m = /^\/Users\/[^/]+(\/.*)$/.exec(p)
    return m ? [p, `~${m[1]}`, `$HOME${m[1]}`, `\${HOME}${m[1]}`] : [p]
  }
  return [
    /Application Support\/Super ?Agent(?: Beta)?\/?/i,
    // Windows: %APPDATA%\SuperAgent, as a path (C:\Users\…\AppData\Roaming\SuperAgent, its Git
    // Bash form /c/Users/…, or with the backslashes read away) or through the variable.
    /AppData[\\/]?Roaming[\\/]?Super ?Agent(?: Beta)?[\\/]?/i,
    /(?:\$APPDATA|\$\{APPDATA\}|%APPDATA%)[\\/]?Super ?Agent(?: Beta)?[\\/]?/i,
    ...liveDirs
      .filter(Boolean)
      .flatMap((d) => home(d.replace(/\/+$/, '')).map((h) => new RegExp(esc(h) + '/?')))
  ]
}

const STORE_FILES = 'cove.db or transcripts.sqlite'

/**
 * Why the command may not run, or null. `liveDirs` are the app's real data folders (its userData);
 * any `Application Support/SuperAgent` counts too.
 */
export function liveDataVerdict(command: string, liveDirs: string[], hint: string): string | null {
  const folders = folderPatterns(liveDirs)
  const inLive = (text: string): RegExpExecArray | null => {
    for (const f of folders) {
      const m = new RegExp(f.source + '(' + STORE_NAME.source + ')', f.flags).exec(text)
      if (m) return m
    }
    return null
  }
  const namesFolder = (text: string): boolean => folders.some((f) => f.test(text))
  const vars = new Set<string>()
  let cdLive = false
  for (const raw of rawParts(command)) {
    const text = unquote(raw)
    const words = shellParts(raw)[0]?.words ?? []
    // A second app on the live data.
    // A second app on the live data, or a real-data test reading the live files.
    const env = /(?:^|\s)(COVE_USER_DATA|COVE_PERF_DATA)=(.*)$/.exec(text)
    if (env && namesFolder(env[2])) return refusal(`${env[1]} points at the live data folder`, hint)
    // `D=~/Library/Application Support/SuperAgent` (or export D=…): $D is the live folder from here on.
    const assign = /^(?:export\s+|local\s+|declare\s+(?:-\w+\s+)?)?([A-Za-z_]\w*)=(.*)$/.exec(text)
    if (assign && !words.length && namesFolder(assign[2])) {
      vars.add(assign[1])
      continue
    }
    if (/^cd(\s|$)/.test(text)) {
      const to = text.replace(/^\s*cd\s+/, '')
      cdLive =
        namesFolder(to) || [...vars].some((v) => to.includes(`$${v}`) || to.includes(`\${${v}}`))
      continue
    }
    let hit = inLive(text)?.[1] ?? null
    if (!hit)
      for (const v of vars) {
        const m = new RegExp(`\\$\\{?${v}\\}?/(${STORE_NAME.source})`).exec(text)
        if (m) hit = m[1]
      }
    if (!hit && cdLive) hit = BARE.exec(text)?.[1] ?? null
    if (!hit) continue
    // A redirect into a store: `> cove.db`, `>> …/cove.db`.
    if (/>{1,2}[^<>|;&]*?(cove\.db|transcripts\.sqlite)/.test(text))
      return refusal(`writes into ${hit}`, hint)
    if (words.length && isOpener(words[0]))
      return refusal(`${words[0].replace(/^.*\//, '')} on ${hit}`, hint)
  }
  return null
}

function refusal(what: string, hint: string): string {
  return (
    `Blocked by Superagent (${what}): never open Superagent's live data (${STORE_FILES} in its ` +
    'Application Support folder) while the app runs. Another program on that file once stopped the app ' +
    `with "could not open its data". Get a consistent copy instead: ${hint}`
  )
}

/** How an agent gets a copy: said in the refusal, the briefs and COVE_DATA_COPY_HINT. */
export const DATA_COPY_HINT =
  'call the data_copy tool (Superagent\'s cove-browser MCP), or run `curl -s -X POST "$COVE_HOOK_URL/DataCopy"`. ' +
  'It prints a folder with fresh copies of cove.db and transcripts.sqlite (reused for an hour); point ' +
  'COVE_PERF_DATA at it, and clone it again (cp -c) before anything writes to it.'
