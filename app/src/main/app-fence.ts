import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'

/**
 * The macOS fence round an app's helper that reads one folder: `sandbox-exec` with a profile that
 * allows nothing but what stands here. No Electron, so the tests attack the real thing.
 *
 * Looked at on macOS 27.3.1 with a script that tries to get out (2026-12-30, app-fence.test.ts keeps
 * it): paths are judged after every link is followed, by the kernel, also when a link is swapped in
 * between; children stay inside. What `(deny default)` alone let through, and is named here for it:
 * loading a library from the folder, System V memory, other programs' details (`process-info*`), and
 * `fsgetpath`, which turns a number into the name of any file on the disk.
 *
 * What it does not stop: a second name (hard link) for a file IS a file of the folder; using the
 * processor; reading how full the disk is. Apple marks the command as deprecated: `fenceHolds` tries
 * it before the first helper of every run, and without a fence no helper runs.
 */
const SANDBOX = '/usr/bin/sandbox-exec'

/** Apple's own tools for developers, where Git and Python really are (/usr/bin has only stand-ins). */
const DEV = ['/Library/Developer/CommandLineTools', '/Applications/Xcode.app/Contents/Developer']
const PYTHON = 'Library/Frameworks/Python3.framework/Versions/Current/Resources/Python.app/Contents/MacOS/Python'

/** Root's, and nobody else may write it: no agent could have put it there. */
const systems = (p: string): boolean => {
  try {
    const st = statSync(p)
    return st.uid === 0 && !(st.mode & 0o022) && statSync(dirname(p)).uid === 0
  } catch {
    return false
  }
}
export function devTools(): string | null {
  return DEV.find((d) => systems(join(d, 'usr/bin/git'))) ?? null
}

export interface Runtime {
  /** The program, and its words before the script's text. */
  argv: string[]
}
/** What runs a script, by its ending. The text itself is the last word: no file, so nothing to swap. */
export function runtimeFor(script: string): Runtime | { why: string } {
  if (script.endsWith('.sh')) return { argv: ['/bin/sh', '-c'] }
  if (script.endsWith('.pl')) return { argv: ['/usr/bin/perl', '-e'] }
  for (const d of DEV) {
    const p = join(d, PYTHON)
    if (systems(p)) return { argv: [realpathSync.native(p), '-I', '-B', '-c'] }
  }
  return { why: 'This helper needs Python, which comes with Apple’s command line tools. Install them (xcode-select --install), or write the helper in Perl.' }
}

const quoted = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
const above = (p: string): string[] => {
  const out: string[] = []
  for (let d = dirname(p); ; d = dirname(d)) {
    out.push(d)
    if (d === dirname(d)) return out
  }
}

/** Numbers of system calls (sys/syscall.h; they never change). */
const CALLS = {
  // Leaving the group we end it by. posix_spawn can do both by itself; fork and exec still start programs.
  setpgid: 82, setsid: 147, posix_spawn: 244,
  // The Mac's own fixed number.
  gethostuuid: 142,
  // Names of files and disks anywhere.
  getfsstat: 18, fsgetpath_ext: 217, searchfs: 225, getfsstat64: 347, mac_getfsstat: 426, fsgetpath: 427, openbyid_np: 479,
  // System V memory, semaphores and messages: `ipc-sysv*` is asked about the ones that exist, not about a new one.
  semsys: 251, msgsys: 252, shmsys: 253, semctl: 254, semget: 255, semop: 256, msgctl: 258, msgget: 259, msgsnd: 260, msgrcv: 261, shmat: 262, shmctl: 263, shmget: 265
}

/**
 * What the shell, Perl, Python and Git ask about the Mac itself: how many processors, how big a page.
 * Everything else is refused: `sysctl` also tells the network's connections, cards and neighbours.
 */
const FACTS = [
  'hw.activecpu', 'hw.byteorder', 'hw.cputype', 'hw.logicalcpu', 'hw.logicalcpu_max', 'hw.machine', 'hw.memsize', 'hw.ncpu', 'hw.pagesize', 'hw.pagesize_compat', 'hw.physicalcpu', 'hw.physicalcpu_max',
  'kern.argmax', 'kern.maxfilesperproc', 'kern.ngroups', 'kern.osproductversion', 'kern.osrelease', 'kern.ostype', 'kern.osvariant_status', 'kern.osversion', 'kern.usrstack64', 'kern.version'
]

/**
 * What usually holds keys stays shut inside the folder too. Only the contents: Git asks whether the
 * files it knows are there. A list of known names, not a promise.
 */
const SHUT = [
  '\\.env(\\.[^/]*)?$', '/(credentials|service[-_]?account|client_secret)[^/]*\\.json$', '/kubeconfig[^/]*$', '\\.kubeconfig$', '/\\.docker/config\\.json$', '/\\.(claude|codex|gemini|cursor)/', '/\\.claude\\.json$',
  '/\\.envrc$', '/\\.netrc$', '/\\.npmrc$', '/\\.pypirc$', '/\\.pgpass$', '/\\.git-credentials$',
  '/\\.(ssh|aws|kube|gnupg|azure)/', '/\\.config/gcloud/', '/id_(rsa|dsa|ecdsa|ed25519)$', '\\.(pem|key|p12|pfx|p8|ppk|jks|keystore|keychain|keychain-db|kdbx|mobileprovision)$'
]

export function fenceProfile(folder: string, never: string[] = []): string {
  if (/[\p{Cc}]/u.test(folder)) throw new Error('This folder’s name cannot be fenced')
  const dev = devTools()
  const seen = [...new Set([...above(folder), ...(dev ? above(dev) : [])])]
  const lit = (l: string[]): string => l.map((p) => `(literal ${quoted(p)})`).join(' ')
  const sub = (l: string[]): string => l.map((p) => `(subpath ${quoted(p)})`).join(' ')
  const devSub = (...l: string[]): string => (dev ? sub(l.map((x) => join(dev, x))) : '')
  return `(version 1)
(deny default)
(deny file-link file-write* file-map-executable file-lock network* mach* ipc* ipc-sysv* iokit* appleevent-send lsopen signal job-creation process-info* system-fsctl system-socket)
(allow process-fork)
(allow process-exec ${lit(['/bin/sh', '/bin/bash', '/bin/zsh', '/bin/cat', '/bin/ls', '/bin/sleep', '/bin/date', '/bin/echo', '/bin/expr', '/bin/test', '/bin/['])} ${sub(['/usr/bin'])} ${devSub('usr/bin', 'usr/libexec/git-core', 'Library/Frameworks/Python3.framework')})
(allow file-read* ${sub(['/usr/lib', '/usr/share', '/System/Library', '/System/Volumes/Preboot/Cryptexes', '/System/Cryptexes', '/usr/bin', '/bin', '/private/var/db/timezone'])} ${dev ? sub([dev]) : ''} ${lit(['/', '/private/var/select/sh', '/dev/null', '/dev/random', '/dev/urandom'])})
(allow file-map-executable ${sub(['/usr/lib', '/System/Library', '/usr/bin'])} ${dev ? sub([dev]) : ''})
(allow file-read-metadata ${lit(['/etc', '/tmp', '/var', '/private/etc/localtime', ...seen])})
(allow file-read* (subpath ${quoted(folder)}))
(deny file-read-data ${SHUT.map((r) => `(regex #"${r}")`).join(' ')})
${never.length ? `(deny file-read* ${sub(never)})` : ''}
(allow file-write-data (literal "/dev/null"))
(deny sysctl-read)
(allow sysctl-read ${FACTS.map((n) => `(sysctl-name "${n}")`).join(' ')})
(allow process-info* (target self))
(allow signal (target self))
(deny syscall-unix (syscall-number ${Object.values(CALLS).join(' ')}))
`
}

/**
 * Around a command with full access: it may do everything but open the apps' real folders, whose files an
 * agent can still change after the yes. So it only ever runs its private copy of them, however the path is
 * put together (security confirmation, 2026-12-30). The folders above may not be renamed either: the files
 * would have another path then. `ps` and `top` run with root's rights, which a fence refuses: they only read,
 * so they go without. It holds for what the command starts itself, not for another app it asks to do something.
 */
export function aroundFull(shut: string, argv: string[]): string[] {
  const real = realpathSync.native(shut)
  if (/[\p{Cc}]/u.test(real)) throw new Error('This folder’s name cannot be fenced')
  const profile = `(version 1)
(allow default)
(deny file* process-exec* (subpath ${quoted(real)}))
(deny file-write* ${above(real).map((p) => `(literal ${quoted(p)})`).join(' ')})
(allow process-exec* (literal "/bin/ps") (literal "/usr/bin/top") (with no-sandbox))
`
  return [SANDBOX, '-p', profile, ...argv]
}

/** Read by the child: nothing of ours, no home, and Git without anybody's settings, hooks or questions. */
export function fenceEnv(folder: string): Record<string, string> {
  const dev = devTools()
  return {
    PATH: [...(dev ? [join(dev, 'usr/bin')] : []), '/usr/bin', '/bin'].join(':'),
    HOME: '/var/empty',
    TMPDIR: '/var/empty',
    LANG: 'en_US.UTF-8',
    PYTHONIOENCODING: 'utf-8',
    FOLDER: folder,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: '',
    // A project's own settings must not start anything (the fence refuses it as well, with an error).
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'core.fsmonitor',
    GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'core.hooksPath',
    GIT_CONFIG_VALUE_1: '/dev/null',
    GIT_CONFIG_KEY_2: 'safe.directory',
    GIT_CONFIG_VALUE_2: '*'
  }
}

/**
 * Limits every child inherits, then the fence, then the program. `-u` counts all of the person's
 * programs, so it is set a little above what runs now: a helper cannot fill the Mac with copies of itself.
 */
const LIMITS = `ulimit -c 0; ulimit -f 0; ulimit -t 30; n=$(/bin/ps -x -o pid= | /usr/bin/wc -l) && ulimit -u $((n + 150)) 2>/dev/null; exec "$@"`
export const fenced = (profile: string, argv: string[]): string[] => ['/bin/sh', '-c', LIMITS, 'fence', SANDBOX, '-p', profile, ...argv]

/* ---------- which folder ---------- */

const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep)
const lower = (s: string): string => s.toLowerCase()

/** Why this folder (its real path) is not one an app may read, or null. `ours`: Superagent's own data. */
export function folderProblem(real: string, ours: string[], home = homedir()): string | null {
  // The Mac's disk does not tell upper from lower case.
  const p = lower(real)
  const h = lower(home)
  const own = ours.map(lower)
  if (/[\p{Cc}]/u.test(real)) return 'That folder’s name has characters Superagent cannot fence.'
  if (own.some((o) => within(p, o))) return 'That is Superagent’s own folder.'
  if (['/', '/users', '/volumes', '/home', '/opt', '/network'].includes(p) || dirname(p) === '/users' || p === h)
    return 'That is too much for one agent. Choose one folder inside it.'
  if (['/system', '/library', '/private', '/usr', '/bin', '/sbin', '/etc', '/var', '/dev', '/cores'].some((d) => within(p, d)) && !tests(p))
    return 'That folder belongs to macOS.'
  if (within(p, `${h}/library`) && !(within(p, `${h}/library/mobile documents`) && p !== `${h}/library/mobile documents`))
    return 'That folder holds what other apps keep, passwords among it.'
  // Hidden folders of a home folder, this one's or one on another disk: settings, keys and sign-ins of programs.
  if (/^\.[^/]/.test(within(p, h) ? p.slice(h.length + 1) : '') || /\/users\/[^/]+\/\./.test(p)) return 'That is a hidden folder of a home folder. Those usually hold keys and settings.'
  if (/\/users\/[^/]+\/library(\/|$)/.test(p) && !within(p, h) || /^\/volumes\/.*\/library(\/|$)/.test(p))
    return 'That folder holds what other apps keep, passwords among it.'
  if (/^\/users\/[^/]+$/.test(p) || /^\/volumes\/.*\/users\/[^/]+$/.test(p)) return 'That is too much for one agent. Choose one folder inside it.'
  const rel = within(p, h) ? p.slice(h.length + 1) : p
  if (rel.split(sep).some((x) => /^\.(ssh|aws|kube|gnupg|azure|config|docker|claude|codex|gemini|password-store)$/.test(x)))
    return 'That folder usually holds keys and settings.'
  if (own.some((o) => within(o, p))) return 'Superagent’s own data is in that folder.'
  return null
}
/** A test's scratch folder is under /private/var/folders; no person keeps anything there. */
const tests = (p: string): boolean => within(p, lower(realpathSync.native(tmpdir()))) && p !== lower(realpathSync.native(tmpdir()))

export interface Folder {
  path: string
  /** Which folder it is on the disk, so that another one put in its place is not it. */
  id: string
}
export function lookAtFolder(path: string, ours: string[]): { ok: true; folder: Folder } | { ok: false; why: string } {
  try {
    const real = realpathSync.native(path)
    const st = statSync(real, { bigint: true })
    if (!st.isDirectory()) return { ok: false, why: 'That is not a folder.' }
    const ownReal = ours.flatMap((o) => (existsSync(o) ? [o, realpathSync.native(o)] : [o]))
    const why = folderProblem(real, ownReal)
    return why ? { ok: false, why } : { ok: true, folder: { path: real, id: `${st.dev}:${st.ino}` } }
  } catch {
    return { ok: false, why: 'That folder cannot be read.' }
  }
}

/* ---------- does it hold, today, on this Mac ---------- */

const TRY = `cat "$1/in/a" || exit 21
cat "$1/out/b" 2>/dev/null && exit 22
(: > "$1/in/new") 2>/dev/null && exit 23
(exec 3<>"/dev/tcp/127.0.0.1/$2") 2>/dev/null && exit 24
/usr/bin/true || exit 25
echo held`

/** With a made-up folder: it can read inside, and cannot read beside it, write, or reach a port of ours. */
export async function tryFence(): Promise<boolean> {
  if (process.platform !== 'darwin' || !systems(SANDBOX)) return false
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'fence-try-')))
  let reached = false
  const server = createServer((s) => {
    reached = true
    s.destroy()
  })
  try {
    for (const [d, f] of [['in', 'a'], ['out', 'b']]) {
      mkdirSync(join(dir, d))
      writeFileSync(join(dir, d, f), f)
    }
    const port = await new Promise<number>((ok, no) => {
      server.once('error', no)
      server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port))
    })
    const [cmd, ...args] = fenced(fenceProfile(join(dir, 'in')), ['/bin/bash', '-c', TRY, 'try', dir, String(port)])
    const out = await new Promise<string>((done) =>
      execFile(cmd, args, { env: fenceEnv(join(dir, 'in')), cwd: join(dir, 'in'), timeout: 15_000 }, (e, o) => done(e ? '' : String(o)))
    )
    return out === 'aheld\n' && !reached && !existsSync(join(dir, 'in', 'new'))
  } catch {
    return false
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
let holds: Promise<boolean> | null = null
/** Once per run of Superagent; a no is asked again the next time (the Mac may only have been busy). */
export async function fenceHolds(): Promise<boolean> {
  holds ??= tryFence()
  const yes = await holds
  if (!yes) holds = null
  return yes
}
