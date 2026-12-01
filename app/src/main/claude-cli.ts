import { execFileSync, execFile } from 'child_process'
import { dirname } from 'path'
import type { AgentProvider } from '../shared/agent-provider'

/**
 * Resolves an agent's binary (`claude`, `codex`, `agy`) via a login shell — so the
 * user's real PATH (nvm/homebrew/~/.local/bin) is loaded — cached process-wide
 * so the slow login-shell spawn happens at most once per binary.
 */

const cachedPaths = new Map<string, string>()

function loginShell(): string {
  return process.env.SHELL || '/bin/zsh'
}

/**
 * Run a command in a login+interactive shell and return trimmed output.
 *
 * stderr is discarded by default, because an interactive shell prints rc noise
 * that would otherwise land in a parsed version string. `keepStderr` folds it
 * back in for the commands that answer there — `codex login status` writes its
 * whole answer to stderr, so discarding it reads as "not signed in" forever.
 */
export function loginShellExec(cmd: string, timeoutMs = 8000, keepStderr = false): string {
  return execFileSync(loginShell(), ['-lic', keepStderr ? `{ ${cmd}\n} 2>&1` : cmd], {
    encoding: 'utf8',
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
  return new Promise((resolve, reject) => {
    execFile(
      loginShell(),
      ['-lic', keepStderr ? `{ ${cmd}\n} 2>&1` : cmd],
      { encoding: 'utf8', timeout: timeoutMs },
      (err, stdout) => (err ? reject(err) : resolve(stdout.trim()))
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
  try {
    const resolved = loginShellExec(`command -v ${name}`).split('\n').pop()
    // Only cache a real resolution. Caching the bare-name fallback would pin it
    // for the whole process even after the PATH later exposes the binary.
    if (resolved && resolved.length > 0) {
      cachedPaths.set(name, resolved)
      return resolved
    }
  } catch {
    // fall through to the un-cached fallback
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
  const seen = new Set<string>()
  const path = [bin.includes('/') ? dirname(bin) : '', userShellPath() ?? '', env.PATH ?? '']
    .join(':')
    .split(':')
    .filter((p) => p && !seen.has(p) && (seen.add(p), true))
    .join(':')
  // Codex and Antigravity one-shots: errors of apps they launch go to the log, never a dialog (boot.ts).
  return { ...env, PATH: path, SUPERAGENT_AGENT_RUN: '1' }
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
