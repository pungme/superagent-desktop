import { spawn } from 'child_process'
import { createHash, randomBytes } from 'crypto'
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { delimiter, isAbsolute, join, resolve } from 'path'
import { cleanOutput, hiddenForms, secretParts } from './key-hide'
import { filesNamed, type Asked } from './asked-files'
import { putPaths, type KeyUse } from '../shared/keys'

/**
 * Runs a command that needs a key, without a shell, and gives back what it printed with the key taken
 * out. A pipe (/dev/fd/N) is the best way in: only this command holds it, nothing reaches the disk
 * and no other program can open it. Not every program reads its key that way, so a private temporary
 * file, the standard input and an environment variable are there too (shared/keys.ts KeyGiveAs).
 */

/** The program as it will be started: found on this PATH, never by a shell. Null when there is none. */
export function findProgram(name: string, path: string, cwd: string): string | null {
  const ok = (p: string): boolean => {
    try {
      accessSync(p, constants.X_OK)
      return statSync(p).isFile()
    } catch {
      return false
    }
  }
  if (name.includes('/')) {
    const p = isAbsolute(name) ? name : resolve(cwd, name)
    return ok(p) ? p : null
  }
  for (const d of path.split(delimiter))
    if (isAbsolute(d) && ok(join(d, name))) return join(d, name)
  return null
}

/** What a yes is for: these exact commands, given the key this way, in this folder, by these very programs, with the files they name as they are. */
export function commandHash(
  commands: (Asked & { path: string })[],
  uses: KeyUse[],
  cwd: string | null
): string {
  const h = createHash('sha256')
  h.update(JSON.stringify([cwd, uses.map((u) => [u.key, u.as, u.env ?? '', u.template ?? ''])]))
  for (const c of commands) {
    const real = realpathSync(c.path)
    h.update(JSON.stringify([c.path, real, c.argv]))
    h.update(createHash('sha256').update(readFileSync(real)).digest())
  }
  h.update(JSON.stringify([...filesNamed(commands, cwd)]))
  return h.digest('hex')
}

const DIR = 'key-run-'

/**
 * All a command gets of its surroundings (security review, 2026-12-22: curl read ~/.curlrc and kubectl
 * ~/.kube/kuberc, both written by an agent, and sent the key elsewhere). Built up from nothing, never
 * the app's own environment with some names taken out: any program has its own variable that names a
 * settings file. The home is new and empty for each command; the names that point past HOME are set to it.
 */
export function keyEnv(home: string, path: string): Record<string, string> {
  const lang = process.env.LANG
  return {
    PATH: path,
    HOME: home,
    CFFIXED_USER_HOME: home,
    CURL_HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local/state'),
    TMPDIR: join(home, 'tmp'),
    KUBERC: 'off',
    // Else a script's first run writes files beside it, and an "Always" for it would ask again.
    PYTHONDONTWRITEBYTECODE: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    LANG: lang && /^[\w.@-]+$/.test(lang) ? lang : 'en_US.UTF-8',
    TERM: 'dumb',
    NO_COLOR: '1',
    ...(process.env.USER ? { USER: process.env.USER, LOGNAME: process.env.USER } : {})
  }
}

/**
 * Ends the command and removes its folder when Superagent is gone (a force quit, a crash): it reads a
 * pipe only we hold open, so our end is its signal. First line: the command's process group. Second
 * line: all is done, nothing to do. A power cut is left to sweepKeyRuns.
 */
const WATCH = `IFS= read -r g
IFS= read -r done && exit 0
case "$g" in ''|*[!0-9]*) ;; *) kill -9 -- "-$g" 2>/dev/null ;; esac
rm -rf -- "$1"`

function watchdog(dir: string): { group(pid: number): void; done(): void } {
  const w = spawn('/bin/sh', ['-c', WATCH, 'key-watch', dir], {
    detached: true,
    cwd: '/',
    env: { PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'ignore', 'ignore']
  })
  w.on('error', () => {})
  w.stdin.on('error', () => {})
  w.unref()
  return { group: (pid) => void w.stdin.write(`${pid}\n`), done: () => void w.stdin.end('\n\n') }
}

/** Temporary key files a crash left behind. */
export function sweepKeyRuns(root: string): void {
  try {
    for (const n of readdirSync(root))
      if (n.startsWith(DIR)) rmSync(join(root, n), { recursive: true, force: true })
  } catch {
    // no such folder yet
  }
}

const KEEP = 4 * 1024 * 1024
export const OUTPUT_MAX = 40_000

export interface KeyRunResult {
  code: number | null
  /** It was stopped because it took too long. */
  stopped: boolean
  out: string
  err: string
}

function cut(text: string): string {
  if (text.length <= OUTPUT_MAX) return text
  return `${text.slice(0, OUTPUT_MAX)}\n… (${text.length - OUTPUT_MAX} more characters left out)`
}

export async function runWithKeys(o: {
  /** The program's full path, and its arguments (argv[0] is the name it was called by). */
  path: string
  argv: string[]
  uses: { use: KeyUse; value: string }[]
  /** Null: an empty folder, so no settings file of a project is found. */
  cwd: string | null
  /** The folders programs are looked for in. */
  envPath: string
  timeoutMs: number
  /** Where a private folder for a temporary key file is made. */
  tempRoot: string
}): Promise<KeyRunResult> {
  const texts = o.uses.map(({ use, value }) =>
    use.template ? use.template.split('{{key}}').join(value.trim()) : value
  )
  // The text around a key may hold the key encoded with what stands beside it: looked for whole too.
  const forms = hiddenForms([
    ...new Set(
      o.uses
        .flatMap(({ value }) => secretParts(value))
        .concat(o.uses.flatMap(({ use }, i) => (use.template ? [texts[i].trim()] : [])))
    )
  ])
  const paths: (string | null)[] = []
  const pipes: { fd: number; text: string }[] = []
  let stdin: string | null = null
  const dir = join(o.tempRoot, DIR + randomBytes(12).toString('hex'))
  const home = join(dir, 'home')
  mkdirSync(join(home, 'tmp'), { recursive: true, mode: 0o700 })
  const watch = watchdog(dir)
  try {
    const env = keyEnv(home, o.envPath)
    o.uses.forEach(({ use }, i) => {
      const text = texts[i]
      const file = text.includes('\n') && !text.endsWith('\n') ? text + '\n' : text
      let path: string | null = null
      if (use.as === 'pipe') {
        const fd = 3 + pipes.length
        pipes.push({ fd, text: file })
        path = `/dev/fd/${fd}`
      } else if (use.as === 'file') {
        path = join(dir, `key${i + 1}`)
        writeFileSync(path, file, { mode: 0o600, flag: 'wx' })
      } else if (use.as === 'stdin') stdin = file
      else if (use.env) env[use.env] = text
      if (path && use.env) env[use.env] = path
      paths.push(path)
    })
    return await new Promise<KeyRunResult>((done) => {
      const child = spawn(
        o.path,
        o.argv.slice(1).map((a) => putPaths(a, paths)),
        {
          cwd: o.cwd ?? home,
          env,
          shell: false,
          // Its own group, so what it started ends with it and nothing keeps the key.
          detached: true,
          stdio: [
            stdin === null ? 'ignore' : 'pipe',
            'pipe',
            'pipe',
            ...pipes.map(() => 'pipe' as const)
          ]
        }
      )
      if (child.pid) watch.group(child.pid)
      const got = { out: [] as Buffer[], err: [] as Buffer[], n: 0 }
      let stopped = false
      let failed = ''
      const kill = (): void => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL')
        } catch {
          // gone already
        }
      }
      const timer = setTimeout(() => {
        stopped = true
        kill()
      }, o.timeoutMs)
      const take =
        (to: Buffer[]) =>
        (d: Buffer): void => {
          if (got.n < KEEP) to.push(d)
          got.n += d.length
        }
      child.stdout!.on('data', take(got.out))
      child.stderr!.on('data', take(got.err))
      const give = (s: NodeJS.WritableStream | null | undefined, text: string): void => {
        // A command that ends without reading it closes the other end: not an error of ours.
        s?.on('error', () => {})
        s?.end(text)
      }
      if (stdin !== null) give(child.stdin, stdin)
      for (const p of pipes) give(child.stdio[p.fd] as NodeJS.WritableStream, p.text)
      child.on('error', (e) => {
        failed = `It could not be started (${(e as NodeJS.ErrnoException).code ?? 'unknown'})`
      })
      // What it left running still holds the output open: ended with it.
      child.on('exit', kill)
      child.on('close', (code) => {
        clearTimeout(timer)
        done({
          code,
          stopped,
          // Hidden before it is cut: a key across the cut would show its first half.
          out: cut(cleanOutput(Buffer.concat(got.out).toString('utf8'), forms)),
          err: failed || cut(cleanOutput(Buffer.concat(got.err).toString('utf8'), forms))
        })
      })
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
    watch.done()
  }
}
