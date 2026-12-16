import { execFileSync, execFile } from 'child_process'
import { accessSync, constants, existsSync } from 'fs'
import { homedir } from 'os'
import type { AgentProvider } from '../shared/agent-provider'
import { withGitBash } from './git-bash'
import {
  binDir,
  joinPath,
  nativeBehindShim,
  pickWindowsBinary,
  posixCliDirs,
  shellCall,
  windowsBinaryCandidates
} from './platform-shell'

/**
 * Resolves an agent's binary (`claude`, `codex`, `agy`) via a login shell — so the
 * user's real PATH (nvm/homebrew/~/.local/bin) is loaded — cached process-wide
 * so the slow login-shell spawn happens at most once per binary.
 */

const cachedPaths = new Map<string, string>()

/**
 * Run a command in a login+interactive shell and return trimmed output.
 *
 * stderr is discarded by default, because an interactive shell prints rc noise
 * that would otherwise land in a parsed version string. `keepStderr` folds it
 * back in for the commands that answer there — `codex login status` writes its
 * whole answer to stderr, so discarding it reads as "not signed in" forever.
 */
export function loginShellExec(cmd: string, timeoutMs = 8000, keepStderr = false): string {
  const call = shellCall(cmd, keepStderr)
  if (call.answer !== undefined) return call.answer
  return execFileSync(call.file, call.args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

/**
 * Async twin of loginShellExec. The sync version BLOCKS THE MAIN PROCESS for the
 * whole login-shell + command run (seconds when the command is a Node CLI) —
 * while it runs, every queued IPC stalls and the window can't hide native views,
 * so a modal opened at the wrong moment sits invisible under the browser pane.
 * Anything called from an ipcMain handler must use this instead.
 */
export function loginShellExecAsync(
  cmd: string,
  timeoutMs = 8000,
  keepStderr = false
): Promise<string> {
  const call = shellCall(cmd, keepStderr)
  if (call.answer !== undefined) return Promise.resolve(call.answer)
  return new Promise((resolve, reject) => {
    execFile(
      call.file,
      call.args,
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout.trim())
        // Keep what the command said: a signed-out `claude auth status` exits 1 with
        // {"loggedIn": false} on stdout, and the callers read it from the error.
        reject(Object.assign(err, { stdout, stderr }))
      }
    )
  })
}

/**
 * Absolute path to a CLI, resolved once via a login shell. Falls back to the
 * bare name so a spawn failure still names the binary the user is missing.
 */
export function findBinary(name: string): string {
  const cached = cachedPaths.get(name)
  if (cached) return cached
  // Mac/Linux: the installers' own folders first. ~/.local/bin is not on a fresh
  // Mac's PATH, so a shell lookup alone calls a finished install "not found".
  if (process.platform !== 'win32') {
    for (const dir of posixCliDirs(process.env.HOME || homedir())) {
      const file = `${dir}/${name}`
      try {
        accessSync(file, constants.X_OK)
        cachedPaths.set(name, file)
        return file
      } catch {
        // not here
      }
    }
  }
  try {
    const out = loginShellExec(`command -v ${name}`)
    // `where` (Windows) lists every match, the .cmd shim and the bare script both.
    let resolved = process.platform === 'win32' ? pickWindowsBinary(out) : out.split('\n').pop()
    if (resolved && process.platform === 'win32')
      resolved = nativeBehindShim(resolved).find((p) => existsSync(p)) ?? resolved
    // Only cache a real resolution. Caching the bare-name fallback would pin it
    // for the whole process even after the PATH later exposes the binary.
    if (resolved && resolved.length > 0) {
      cachedPaths.set(name, resolved)
      return resolved
    }
  } catch {
    // fall through to the un-cached fallback
  }
  // Windows: a CLI installed after the app started is not on the app's PATH yet.
  if (process.platform === 'win32') {
    const found = windowsBinaryCandidates(name, process.env)
      .flatMap((p) => [...nativeBehindShim(p), p])
      .find((p) => existsSync(p))
    if (found) {
      cachedPaths.set(name, found)
      return found
    }
  }
  return name
}

let shellPath: string | null | undefined

/** The user's PATH as their login shell has it (nvm, Homebrew, ~/.local/bin). Asked once. */
export function userShellPath(): string | null {
  if (shellPath !== undefined) return shellPath
  try {
    shellPath = loginShellExec('printf %s "$PATH"').split('\n').pop() || null
  } catch {
    shellPath = null
  }
  return shellPath
}

/**
 * An environment an agent's CLI can start in. Found through the login shell,
 * it was then started with the app's own PATH — which, launched from the Dock,
 * is /usr/bin:/bin and little else. A CLI installed with npm is a
 * `#!/usr/bin/env node` script, so it died at once ("env: node: No such file
 * or directory") and the chat said to make sure Codex was installed and signed
 * in, while Settings — which asks through the shell — said Connected. So: the
 * CLI's own folder first (nvm keeps node beside it), then the shell's PATH.
 */
export function agentEnv(bin: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const path = joinPath([binDir(bin), userShellPath() ?? '', env.PATH ?? env.Path ?? ''])
  // Codex and Antigravity one-shots: errors of apps they launch go to the log, never a dialog (boot.ts).
  const next: NodeJS.ProcessEnv = { ...env, PATH: path, SUPERAGENT_AGENT_RUN: '1' }
  // Windows keeps it as `Path`; two spellings in one block would leave the child the old one.
  if (process.platform === 'win32') delete next.Path
  // Windows: Claude Code's git-bash (the installer's own Git, else one on the PC).
  return withGitBash(next, process.resourcesPath)
}

/** Absolute path to `claude`. */
export function findClaude(): string {
  // A stand-in CLI for an e2e run (never set in a packaged app: harden.ts
  // strips every COVE_E2E_ variable).
  return process.env.COVE_E2E_CLAUDE_BIN || findBinary('claude')
}

/** Absolute path to `codex`. */
export function findCodex(): string {
  return findBinary('codex')
}

/** Absolute path to `agy`, Antigravity's CLI. */
export function findAgy(): string {
  // A stand-in for tests, as COVE_E2E_CLAUDE_BIN is for Claude (stripped when packaged).
  return process.env.COVE_E2E_AGY_BIN || findBinary('agy')
}

/** The binary that drives a given provider. */
export function findAgentBinary(provider: AgentProvider): string {
  if (provider === 'antigravity') return findAgy()
  return provider === 'codex' ? findCodex() : findClaude()
}
