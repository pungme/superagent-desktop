/**
 * How a shell command is run on this OS. macOS and Linux go through the user's
 * login shell (`$SHELL -lic`), so nvm, Homebrew and ~/.local/bin are on PATH.
 * Windows has no login shell: commands go through cmd.exe, and the two POSIX
 * idioms the app uses (`command -v X`, `printf %s "$PATH"`) are translated.
 *
 * Pure (no Electron), so it is unit-tested for both platforms on any machine.
 */
import { copyFileSync, existsSync, statSync, symlinkSync as fsSymlinkSync } from 'fs'
import { homedir } from 'os'
import { posix, win32 } from 'path'

export type Platform = NodeJS.Platform

export interface ShellCall {
  file: string
  args: string[]
  /** Set when the answer is known without running anything (Windows PATH). */
  answer?: string
}

/** The POSIX login shell (never used on Windows). */
export function posixShell(env: NodeJS.ProcessEnv = process.env): string {
  return env.SHELL || '/bin/zsh'
}

/** cmd.exe, from COMSPEC when Windows sets it. */
export function windowsShell(env: NodeJS.ProcessEnv = process.env): string {
  return env.ComSpec || env.COMSPEC || 'cmd.exe'
}

/**
 * The process call for `cmd`. On Windows `command -v X` becomes `where X` and
 * `printf %s "$PATH"` is answered from the environment; anything else runs
 * through `cmd.exe /d /s /c`, with stderr folded in when asked.
 */
export function shellCall(
  cmd: string,
  keepStderr = false,
  platform: Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): ShellCall {
  if (platform !== 'win32') {
    return { file: posixShell(env), args: ['-lic', keepStderr ? `{ ${cmd}\n} 2>&1` : cmd] }
  }
  const trimmed = cmd.trim()
  if (/^printf %s "\$PATH"$/.test(trimmed)) {
    return { file: windowsShell(env), args: [], answer: env.Path ?? env.PATH ?? '' }
  }
  const which = trimmed.match(/^command -v ([\w.@-]+)$/)
  const line = which ? `where ${which[1]}` : trimmed
  return {
    file: windowsShell(env),
    args: ['/d', '/s', '/c', keepStderr ? `${line} 2>&1` : line]
  }
}

/**
 * `where` lists every match, and on Windows an npm-installed CLI has a bare
 * POSIX script beside its `.cmd` shim. Prefer what Windows can start directly.
 */
export function pickWindowsBinary(whereOutput: string): string | undefined {
  const hits = whereOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const rank = (p: string): number => {
    const ext = win32.extname(p).toLowerCase()
    return ext === '.exe' ? 0 : ext === '.cmd' ? 1 : ext === '.bat' ? 2 : ext === '' ? 4 : 3
  }
  return [...hits].sort((a, b) => rank(a) - rank(b))[0]
}

/** Where agent CLIs land on Windows when PATH does not know them yet (just installed). */
export function windowsBinaryCandidates(name: string, env: NodeJS.ProcessEnv): string[] {
  const home = env.USERPROFILE || env.HOME || ''
  const appData = env.APPDATA || (home ? win32.join(home, 'AppData', 'Roaming') : '')
  const out: string[] = []
  if (home) out.push(win32.join(home, '.local', 'bin', `${name}.exe`))
  if (appData) out.push(win32.join(appData, 'npm', `${name}.cmd`))
  return out
}

/** The folders agent CLIs install into on Windows (Claude: ~\\.local\\bin, npm's globals: %APPDATA%\\npm). */
export function windowsCliDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.USERPROFILE || env.HOME || ''
  const appData = env.APPDATA || (home ? win32.join(home, 'AppData', 'Roaming') : '')
  return [home && win32.join(home, '.local', 'bin'), appData && win32.join(appData, 'npm')].filter(
    Boolean
  ) as string[]
}

/**
 * `env` with those folders on PATH. A CLI installed while the app runs (Claude's
 * installer edits the user's PATH in the registry, not this process) is then found by
 * the version and sign-in probes, which run through cmd.exe with this PATH.
 */
export function withCliDirs(
  env: NodeJS.ProcessEnv,
  platform: Platform = process.platform
): NodeJS.ProcessEnv {
  if (platform !== 'win32') return env
  const next: NodeJS.ProcessEnv = {
    ...env,
    PATH: joinPath([...windowsCliDirs(env), env.PATH ?? env.Path ?? ''], 'win32')
  }
  delete next.Path
  return next
}

/**
 * npm installs Codex as `codex.cmd`, which Node cannot spawn without a shell
 * (and a shell would re-parse the prompt). The package ships the real
 * executable inside it: use that instead.
 */
export function nativeBehindShim(shim: string): string[] {
  if (!/[\\/]codex\.cmd$/i.test(shim)) return []
  const pkg = win32.join(win32.dirname(shim), 'node_modules', '@openai', 'codex')
  return ['x86_64-pc-windows-msvc', 'aarch64-pc-windows-msvc'].map((triple) =>
    win32.join(pkg, 'vendor', triple, 'codex', 'codex.exe')
  )
}

/** PATH joined for the platform, without duplicates or empty parts. */
export function joinPath(parts: string[], platform: Platform = process.platform): string {
  const sep = platform === 'win32' ? ';' : ':'
  const seen = new Set<string>()
  return parts
    .flatMap((p) => p.split(sep))
    .filter((p) => {
      const key = platform === 'win32' ? p.toLowerCase() : p
      return p && !seen.has(key) && (seen.add(key), true)
    })
    .join(sep)
}

/** The folder of a resolved binary, or '' for a bare name. */
export function binDir(bin: string, platform: Platform = process.platform): string {
  if (platform === 'win32') return /[\\/]/.test(bin) ? win32.dirname(bin) : ''
  return bin.includes('/') ? posix.dirname(bin) : ''
}

/**
 * Whether a binary has to be started through a shell. Node cannot spawn a
 * `.cmd`/`.bat` shim directly on Windows (EINVAL since the 2024 security fix),
 * which is how npm installs Codex.
 */
export function needsShell(bin: string, platform: Platform = process.platform): boolean {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(bin)
}

/** The one-line installer for an agent on this OS. */
export function installCommand(
  provider: 'claude' | 'codex' | 'antigravity',
  platform: Platform = process.platform
): ShellCall | null {
  if (platform === 'win32') {
    if (provider === 'claude')
      return {
        file: 'powershell.exe',
        args: [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'irm https://claude.ai/install.ps1 | iex'
        ]
      }
    if (provider === 'codex')
      return { file: 'cmd.exe', args: ['/d', '/s', '/c', 'npm install -g @openai/codex'] }
    // Antigravity's CLI installer is a bash script; nothing for Windows yet.
    return null
  }
  const line =
    provider === 'claude'
      ? 'curl -fsSL https://claude.ai/install.sh | bash'
      : provider === 'codex'
        ? 'npm install -g @openai/codex'
        : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
  return { file: '', args: ['-lic', line] }
}

/** The pids LISTENING on a TCP port, from Windows' `netstat -ano -p tcp`. */
export function listeningPids(netstat: string, port: number): number[] {
  const out = new Set<number>()
  for (const line of netstat.split(/\r?\n/)) {
    const m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line)
    if (m && Number(m[1]) === port && Number(m[2]) > 0) out.add(Number(m[2]))
  }
  return [...out]
}

/**
 * A symlink that works on Windows too. There a symlink needs Developer Mode or
 * admin rights, but a directory junction does not, so folders become junctions
 * (absolute targets) and a file falls back to a copy when the link is refused.
 */
export function linkPath(target: string, path: string): void {
  if (process.platform !== 'win32') {
    fsSymlinkSync(target, path)
    return
  }
  const abs = win32.resolve(win32.dirname(path), target)
  let dir = false
  try {
    dir = statSync(abs).isDirectory()
  } catch {
    /* a dangling target: treat as a folder link, as git worktrees are */
    dir = true
  }
  if (dir) {
    fsSymlinkSync(abs, path, 'junction')
    return
  }
  try {
    fsSymlinkSync(abs, path, 'file')
  } catch {
    copyFileSync(abs, path)
  }
}

/** linkPath for promise code. */
export async function linkPathAsync(target: string, path: string): Promise<void> {
  linkPath(target, path)
}

/**
 * Where Mac/Linux installers put a CLI. Anthropic's native installer uses
 * ~/.local/bin, which a fresh Mac's PATH does not include, so a shell lookup
 * alone reports a successful install as "not found".
 */
export function posixCliDirs(home: string): string[] {
  return [
    `${home}/.local/bin`,
    `${home}/.claude/local`,
    `${home}/.npm-global/bin`,
    `${home}/.bun/bin`,
    `${home}/.volta/bin`,
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ]
}

/** Puts the CLI folders on this process's own PATH. Safe to call again after an install. */
export function useCliDirs(): void {
  if (process.platform !== 'win32') {
    const home = process.env.HOME || homedir()
    const have = (process.env.PATH ?? '').split(':').filter(Boolean)
    const add = posixCliDirs(home).filter((d) => !have.includes(d) && existsSync(d))
    if (add.length) process.env.PATH = [...add, ...have].join(':')
    return
  }
  const next = withCliDirs(process.env)
  process.env.PATH = next.PATH
  delete (process.env as Record<string, string | undefined>).Path
}
