import { BrowserWindow, ipcMain, WebContents } from 'electron'
import { cancelAgentSignIn, signInAgent } from './agent-signin'
import { execFile, spawn } from 'child_process'
import { appendFileSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { findBinary, loginShellExec, loginShellExecAsync } from './claude-cli'
import { installCommand, posixShell, useCliDirs } from './platform-shell'
import { findGitBash } from './git-bash'
import { ensureGit, gitLine, gitState, onGitState } from './git-download'
import { AGENT_PROVIDERS, type AgentProvider } from '../shared/agent-provider'

/**
 * Is the user's machine ready to run an agent — is the CLI installed, and is it
 * signed in? Drives onboarding, and the version line in Settings.
 *
 * Superagent supports more than one agent, and needs only one of them to work.
 * So this reports on each independently and onboarding decides: a machine that
 * already has Claude Code, Codex or Antigravity installed and signed in needs no
 * setup at all, and never sees the flow.
 */

export interface ProviderStatus {
  installed: boolean
  version: string | null
  loggedIn: boolean
  issue?: string
  setupBlocked?: boolean
}

export interface EnvStatus {
  claude: ProviderStatus
  codex: ProviderStatus
  antigravity: ProviderStatus
  /**
   * The pre-Codex shape, kept so every existing caller (Settings' version line,
   * the e2e specs) keeps working unchanged. `loggedIn` now means "at least one
   * agent is ready", which is what it was always used to decide.
   */
  claudeInstalled: boolean
  claudeVersion: string | null
  loggedIn: boolean
}

/** True when at least one agent is installed and signed in. */
export function isReady(env: EnvStatus): boolean {
  return AGENT_PROVIDERS.some((p) => env[p].installed && env[p].loggedIn)
}

/** How each provider reports its version, and how it says whether it is signed in. */
const PROBES: Record<
  AgentProvider,
  {
    version: string
    loginCheck: (out: string) => boolean
    loginCommand: string
    /** The command answers on stderr, so it has to be folded into stdout. */
    loginOnStderr?: boolean
  }
> = {
  claude: {
    version: 'claude --version',
    // `claude auth status` says so outright, as JSON, without a model call.
    // It used to be a one-word reply asked of the model, which also failed for
    // a signed-in account that had used up its allowance — and Settings then
    // said "Not signed in" beside the usage meters of the account it was on.
    loginCommand: 'claude auth status',
    loginCheck: (out) => /"loggedIn"\s*:\s*true/.test(out)
  },
  codex: {
    version: 'codex --version',
    // Codex answers this directly, in milliseconds — no inference call needed.
    // It writes the answer to stderr, though, which the shell helper discards by
    // default: without loginOnStderr this silently reads "not signed in" always.
    loginCommand: 'codex login status',
    loginOnStderr: true,
    loginCheck: (out) => /logged in/i.test(out) && !/not logged in/i.test(out)
  },
  antigravity: {
    version: 'agy --version',
    // No "am I signed in" command, but the model list only comes back for an
    // account that is: a signed-out agy prints "Please sign in" and exits
    // non-zero, which the shell helper reports as a failure. No inference call.
    loginCommand: 'agy models',
    // Slug, then name: padded with spaces on a terminal, a tab through a pipe.
    loginCheck: (out) => /^[a-z0-9][\w.-]*(?:\t+|\s{2,})\S/im.test(out)
  }
}

// A CLI's version can't change mid-run, so one probe serves the whole session.
// Uncached, every Settings open paid for an interactive zsh + the CLI's startup.
let versionCache: Record<AgentProvider, { installed: boolean; version: string | null }> | null =
  null

function parseVersion(raw: string): string {
  // e.g. "2.1.220 (Claude Code)" → "2.1.220"; regex rather than first-word, since
  // an interactive shell may print rc noise before the real output.
  const m = raw.match(/\d+\.\d+\.\d+\S*/)
  return m ? m[0] : raw.trim()
}

/** Async + cached: never blocks main. A total miss is not cached, so a re-check still works. */
export async function detectVersionAsync(): Promise<
  Record<AgentProvider, { installed: boolean; version: string | null }>
> {
  if (versionCache) return versionCache
  const found = {} as Record<AgentProvider, { installed: boolean; version: string | null }>
  await Promise.all(
    AGENT_PROVIDERS.map(async (provider) => {
      try {
        const raw = await loginShellExecAsync(PROBES[provider].version)
        found[provider] = raw
          ? { installed: true, version: parseVersion(raw) }
          : { installed: false, version: null }
      } catch {
        found[provider] = { installed: false, version: null }
      }
    })
  )
  if (AGENT_PROVIDERS.some((p) => found[p].installed)) versionCache = found
  return found
}

/** Sync twin, for the few callers that run off the IPC path. */
export function detectVersion(): Record<
  AgentProvider,
  { installed: boolean; version: string | null }
> {
  if (versionCache) return versionCache
  const found = {} as Record<AgentProvider, { installed: boolean; version: string | null }>
  for (const provider of AGENT_PROVIDERS) {
    try {
      const raw = loginShellExec(PROBES[provider].version)
      found[provider] = raw
        ? { installed: true, version: parseVersion(raw) }
        : { installed: false, version: null }
    } catch {
      found[provider] = { installed: false, version: null }
    }
  }
  if (AGENT_PROVIDERS.some((p) => found[p].installed)) versionCache = found
  return found
}

function probeError(error: unknown): string {
  const e = error as { stderr?: string; stdout?: string; message?: string; killed?: boolean }
  if (e?.killed) return 'The check timed out. Choose Check again to retry.'
  return String(e?.stderr || e?.stdout || e?.message || 'Unknown error')
    .trim()
    .slice(-500)
}

/**
 * The full picture, sign-in included.
 *
 * The probes run concurrently: Claude and Codex answer instantly, Antigravity
 * makes one network call, and there is no reason to pay for them in series
 * while someone waits on a first-run screen.
 */
export async function detectEnvironment(): Promise<EnvStatus> {
  // Re-check missing or repaired installations, including changes made outside the app.
  versionCache = null
  const versions = await detectVersionAsync()
  const statuses = {} as Record<AgentProvider, ProviderStatus>
  await Promise.all(
    AGENT_PROVIDERS.map(async (provider) => {
      const { installed, version } = versions[provider]
      let loggedIn = false
      let issue: string | undefined
      let setupBlocked = false
      if (!installed) {
        try {
          await loginShellExecAsync(`command -v ${provider === 'antigravity' ? 'agy' : provider}`)
          issue = 'Installed, but could not start. Check the error details below.'
          setupBlocked = true
          try {
            await loginShellExecAsync(PROBES[provider].version, 8000, true)
          } catch (error) {
            issue = `Installed, but could not start: ${probeError(error)}`
          }
        } catch {
          // A missing CLI can be installed, provided its installer can run.
        }
        if (provider === 'codex') {
          for (const dependency of ['node', 'npm']) {
            try {
              await loginShellExecAsync(`${dependency} --version`)
            } catch {
              issue = `${dependency === 'node' ? 'Node.js' : 'npm'} is missing or cannot run. Install Node.js with npm, then choose Check again.`
              setupBlocked = true
              break
            }
          }
        }
      }
      if (installed) {
        try {
          const out = await loginShellExecAsync(
            PROBES[provider].loginCommand,
            30000,
            PROBES[provider].loginOnStderr
          )
          loggedIn = PROBES[provider].loginCheck(out)
          if (
            !loggedIn &&
            !/not logged in|"loggedIn"\s*:\s*false|sign in|not authenticated/i.test(out)
          ) {
            issue = 'Could not confirm sign-in. Choose Check again to retry.'
            setupBlocked = true
          }
        } catch (error) {
          const detail = probeError(error)
          // A signed-out CLI exits non-zero and says so on stdout (`claude auth status`
          // prints {"loggedIn": false}); an interactive shell's rc noise lands on stderr,
          // so look at both, or a fresh install reads "Could not confirm sign-in".
          const e = error as { stdout?: string; stderr?: string }
          const said = `${e?.stdout ?? ''}\n${e?.stderr ?? ''}\n${detail}`
          if (
            !/not logged in|"loggedIn"\s*:\s*false|please sign in|not authenticated/i.test(said)
          ) {
            issue = `Could not check sign-in: ${detail}`
            setupBlocked = true
          }
        }
      }
      // Claude Code on Windows runs its shell commands in Git Bash. Setup downloads one
      // when the PC has none (git-download.ts); this shows where that stands.
      if (process.platform === 'win32' && provider === 'claude' && installed && !issue) {
        if (!findGitBash(process.env, process.resourcesPath)) {
          void ensureGit() // starts it, or retries after a failure; shared while running
          const g = gitState()
          issue = gitLine(g) || 'Setting up Git for Windows…'
          if (g.state === 'failed') setupBlocked = true
        }
      }
      statuses[provider] = { installed, version, loggedIn, issue, setupBlocked }
    })
  )
  const env: EnvStatus = {
    ...statuses,
    claudeInstalled: statuses.claude.installed,
    claudeVersion: statuses.claude.version,
    loggedIn: false
  }
  env.loggedIn = isReady(env)
  return env
}

/**
 * Install an agent for the user, streaming progress lines back so onboarding can
 * show what is happening. Runs in a login shell so PATH/curl/npm resolve normally.
 *
 * Claude Code goes in via Anthropic's native installer — a standalone binary into
 * ~/.local/bin, so it needs no Node or npm, which is the whole point for a
 * non-developer's first run. Codex has no such installer, so it goes in via npm.
 * Antigravity ships a native installer of its own, which puts `agy` in
 * ~/.local/bin the same way.
 */
const BINARY: Record<AgentProvider, string> = {
  claude: 'claude',
  codex: 'codex',
  antigravity: 'agy'
}
const INSTALL_TIMEOUT_MS = 10 * 60_000

/** What a failed install says, in words, never a command to paste. */
function installFailure(raw: string, code?: number | null): string {
  const text = raw.trim()
  if (
    /could not resolve|couldn't resolve|network|timed out|connection|reset by peer|download failed|offline|ssl/i.test(
      text
    )
  )
    return 'Superagent could not finish the download. Check your internet connection and try again.'
  if (/permission denied|operation not permitted/i.test(text))
    return 'The install was blocked by a folder permission. Try again; if it repeats, restart your Mac first.'
  const last = text.split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 200)
  return last || `The install did not finish${code ? ` (code ${code})` : ''}. Try again.`
}

export function installProvider(
  provider: AgentProvider,
  onLine: (line: string) => void
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const call = installCommand(provider)
    if (!call) {
      resolve({ ok: false, error: `${provider} has no installer for this computer yet.` })
      return
    }
    void (async () => {
      if (process.platform === 'win32' && provider === 'claude') {
        // Claude Code needs Git on Windows: get it first, showing its progress.
        const off = onGitState((g) => onLine(gitLine(g)))
        const g = await ensureGit()
        off()
        if (g.state === 'failed') {
          resolve({ ok: false, error: g.error })
          return
        }
      }
      const proc = spawn(call.file || posixShell(), call.args, {
        env: process.env,
        windowsHide: true,
        // Nothing to type into: an open pipe nobody closes can stall an installer.
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let err = ''
      let settled = false
      const finish = (r: { ok: boolean; error?: string }): void => {
        if (settled) return
        settled = true
        clearInterval(beat)
        clearTimeout(limit)
        resolve(r)
      }
      // The installers say nothing while their download runs: say how long it has
      // been, and never wait forever on a connection that dropped.
      const startedAt = Date.now()
      const beat = setInterval(
        () => onLine(`Downloading… ${Math.round((Date.now() - startedAt) / 1000)}s`),
        5000
      )
      const limit = setTimeout(() => {
        err += 'connection timed out'
        proc.kill('SIGKILL')
      }, INSTALL_TIMEOUT_MS)
      proc.stdout.on('data', (d) => onLine(d.toString()))
      proc.stderr.on('data', (d) => {
        const t = d.toString()
        err += t
        onLine(t)
      })
      proc.on('error', (e) => finish({ ok: false, error: installFailure(e.message) }))
      proc.on('exit', (code) => {
        // Force a fresh probe so the onboarding re-check sees the new binary.
        versionCache = null
        useCliDirs() // the new CLI's folder (~/.local/bin, npm's), for the probes that follow
        if (code !== 0) return finish({ ok: false, error: installFailure(err, code) })
        // Exit 0 is not enough: confirm the program is where the installer says.
        const bin = findBinary(BINARY[provider])
        if (bin === BINARY[provider])
          return finish({
            ok: false,
            error: 'The install finished but the program is missing. Try again.'
          })
        finish({ ok: true })
      })
    })()
  })
}

/**
 * Open Terminal and run the CLI's one-time interactive sign-in. The auth flow is
 * a TUI/browser handshake we can't do silently, but this makes it a single click
 * instead of "open your terminal and type this".
 */
const PATH_MARK = '# Added by Superagent so Terminal finds Claude Code'

/** Offer the ~/.zshrc line only on a Mac whose own Terminal would not find `claude`. */
async function pathStatus(): Promise<{ offer: boolean }> {
  if (process.platform !== 'darwin') return { offer: false }
  const dir = `${process.env.HOME || homedir()}/.local/bin`
  if (findBinary('claude') !== `${dir}/claude`) return { offer: false }
  // Ask as a new Terminal window would: a login shell started from the system's
  // PATH, not this app's (which already has ~/.local/bin, see useCliDirs).
  try {
    const out = await new Promise<string>((resolve, reject) =>
      execFile(
        '/bin/zsh',
        ['-lic', 'printf %s "$PATH"'],
        {
          encoding: 'utf8',
          timeout: 8000,
          env: {
            HOME: process.env.HOME || homedir(),
            USER: process.env.USER || '',
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin'
          }
        },
        (err, stdout) => (err ? reject(err) : resolve(stdout))
      )
    )
    if (out.split('\n').pop()!.split(':').includes(dir)) return { offer: false }
  } catch {
    // unknown: offer
  }
  try {
    if (readFileSync(`${process.env.HOME || homedir()}/.zshrc`, 'utf8').includes(PATH_MARK))
      return { offer: false }
  } catch {
    // no .zshrc yet
  }
  return { offer: true }
}

/** Append the PATH line to ~/.zshrc. Only ever called from the user's own click. */
function addToZshrc(): { ok: boolean; error?: string } {
  try {
    const rc = `${process.env.HOME || homedir()}/.zshrc`
    let cur = ''
    try {
      cur = readFileSync(rc, 'utf8')
    } catch {
      // new file
    }
    if (cur.includes(PATH_MARK)) return { ok: true }
    appendFileSync(
      rc,
      `${cur && !cur.endsWith('\n') ? '\n' : ''}\n${PATH_MARK}\nexport PATH="$HOME/.local/bin:$PATH"\n`
    )
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

export function registerEnvironmentIpc(): void {
  ipcMain.handle('env:path-status', () => pathStatus())
  ipcMain.handle('env:add-to-path', () => addToZshrc())
  ipcMain.handle('env:detect', () => detectEnvironment())
  // Async + cached — the sync variant blocked main for the shell + CLI startup,
  // which is exactly the beat where Settings is opening.
  ipcMain.handle('env:version', () => detectVersionAsync())
  // Warm the cache off the startup path so even the first Settings open is instant.
  void detectVersionAsync()

  // Install an agent, streaming progress to the caller's window.
  ipcMain.handle('env:install', (e, provider: AgentProvider) =>
    installProvider(provider, (line) => {
      const wc = e.sender as WebContents
      if (!wc.isDestroyed()) wc.send('env:install-progress', line)
    })
  )
  // Sign in, in a window of ours (agent-signin.ts). The old channel is kept
  // for callers that only fire it; it no longer opens Terminal.
  ipcMain.on('env:open-login', (e, provider: AgentProvider) => {
    void signInAgent(provider, BrowserWindow.fromWebContents(e.sender))
  })
  ipcMain.handle('env:sign-in', (e, provider: AgentProvider) =>
    signInAgent(provider, BrowserWindow.fromWebContents(e.sender))
  )
  ipcMain.on('env:cancel-sign-in', () => cancelAgentSignIn())
}
